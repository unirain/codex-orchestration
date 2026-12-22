import { spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline/promises'
import { readable } from './terminal/presentation.ts'
import { discoverBindings, loadConfig, instanceDir } from './host/config.ts'
import { connectOrStartHost, stopHost } from './host/launch.ts'
import { connect, invoke, lockInstance, privateDir, serve } from './host/server.ts'

async function main(args: string[]) {
  let explicitConfig: string | undefined = process.env.ORCH_CONFIG ? resolve(process.env.ORCH_CONFIG) : undefined
  let configFile =
    explicitConfig || join(homedir(), '.config', 'codex-orchestration', 'binding.json')
  if (args[0] === '--config') {
    if (!args[1]) throw Error('Missing config path')
    configFile = resolve(args[1])
    explicitConfig = configFile
    args = args.slice(2)
  }
  const [action, ...words] = args
  const usage =
    'orch [--config PATH] chat | web [--port N] [--no-open] [--keep-daemons] | stop-all | say MESSAGE | status | trace TRIGGER | reassess TRIGGER | show TICKET | pause TICKET | resume TICKET | clear-excerpts TICKET | track-pr TICKET N | role-model ROLE MODEL | grant | revoke | stop'
  if (action === '--help') {
    console.log(usage)
    return
  }
  if (action === 'stop-all') {
    const discovered = discoverBindings(explicitConfig)
    const stopped: string[] = []
    const alreadyStopped: string[] = []
    for (const b of discovered.bindings) {
      const ok = await stopHost(b.config)
      if (ok) stopped.push(b.config.repository)
      else alreadyStopped.push(b.config.repository)
    }
    if (!process.stdout.isTTY) {
      console.log(JSON.stringify({ stopped, alreadyStopped }, null, 2))
    } else if (stopped.length > 0) {
      console.log('Stopped hosts: ' + stopped.join(', '))
    } else {
      console.log('No running hosts found')
    }
    return
  }
  if (action === 'web') {
    let port: number | undefined
    let shouldOpen = true
    let keepDaemons = process.env.ORCH_KEEP_DAEMONS === '1'
    let webConfig = explicitConfig
    for (let i = 0; i < words.length; i++) {
      const flag = words[i]
      if (flag === '--no-open') {
        shouldOpen = false
      } else if (flag === '--keep-daemons') {
        keepDaemons = true
      } else if (flag === '--port') {
        const raw = words[++i]
        const parsed = Number(raw)
        if (!raw || !Number.isSafeInteger(parsed) || parsed < 0 || parsed > 65535) {
          throw Error('Invalid --port value')
        }
        port = parsed
      } else if (flag === '--config') {
        const raw = words[++i]
        if (!raw) throw Error('Missing config path')
        webConfig = resolve(raw)
      } else {
        throw Error(usage)
      }
    }
    const { createWebGateway } = await import('./web/gateway.ts')
    const gateway = await createWebGateway({ configPath: webConfig, port, keepDaemons })
    console.log('Local Web Workbench: ' + gateway.launchUrl)
    if (keepDaemons) {
      console.log('Daemon mode: detached (--keep-daemons; daemons remain running after exit)')
    } else {
      console.log('Daemon mode: managed (daemons stop automatically on exit; pass --keep-daemons to detach)')
    }
    if (shouldOpen && process.platform === 'darwin') {
      spawn('open', [gateway.launchUrl], { detached: true, stdio: 'ignore' }).unref()
    }
    let closing = false
    const shutdown = async () => {
      if (closing) return
      closing = true
      await gateway.close()
      process.exitCode = 0
    }
    process.once('SIGTERM', () => void shutdown())
    process.once('SIGINT', () => void shutdown())
    return
  }
  const config = loadConfig(configFile),
    dir = instanceDir(config)
  privateDir(dir)
  if (action === 'daemon') {
    let parentPid: number | undefined
    for (let i = 0; i < words.length; i++) {
      if (words[i] === '--parent-pid') {
        const parsed = Number(words[++i])
        if (Number.isSafeInteger(parsed) && parsed > 1) parentPid = parsed
      }
    }
    let release
    try {
      release = lockInstance(dir)
    } catch (e) {
      if (String(e).includes('already owns')) return
      throw e
    }
    let stopHttp: (() => Promise<void>) | undefined
    let parentWatch: NodeJS.Timeout | undefined
    const { Host } = await import('./host/runtime.ts')
    const host = new Host(config, dir)
    let shuttingDown = false
    const shutdown = async () => {
      if (shuttingDown) return
      shuttingDown = true
      if (parentWatch) {
        clearInterval(parentWatch)
        parentWatch = undefined
      }
      try {
        await stopHttp?.()
        await host.close()
      } finally {
        release()
        process.exitCode = 0
      }
    }
    try {
      await host.initialize()
      stopHttp = await serve(dir, config.repository, async (cmd, body) => {
        if (cmd === 'stop') {
          setTimeout(() => void shutdown(), 30)
          return { status: 'stopping' }
        }
        return host.command(cmd, body)
      })
      if (parentPid !== undefined) {
        parentWatch = setInterval(() => {
          try {
            process.kill(parentPid!, 0)
          } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code === 'ESRCH') {
              void shutdown()
            }
          }
        }, 1_500)
        parentWatch.unref()
      }
      process.once('SIGTERM', () => void shutdown())
      process.once('SIGINT', () => void shutdown())
    } catch (e) {
      if (parentWatch) clearInterval(parentWatch)
      await host.close()
      release()
      throw e
    }
    return
  }
  let info = await connect(dir, config.repository)
  if (!info) {
    if (action === 'stop') {
      console.log('Host is stopped')
      return
    }
    info = await connectOrStartHost(config, configFile)
  }
  async function request(name: string, body: Record<string, unknown> = {}) {
    try {
      return await invoke(info!, name, body)
    } catch (e) {
      // The following poll or idempotent retry uses the newly authenticated endpoint.
      const current = await connect(dir, config.repository)
      if (current) info = current
      throw e
    }
  }
  async function command(name: string, body: Record<string, unknown>) {
    if (!process.stdout.isTTY) {
      console.log(JSON.stringify(await request(name, body), null, 2))
      return
    }
    let result = await request(name, body)
    if (name === 'status' || name === 'show') {
      try {
        const view = await request('chat-view')
        if (name === 'status') result = view
        else
          result = {
            ...result,
            status: view.tickets.find((t: { id: string }) => t.id === body.ticket)?.status,
          }
      } catch (e) {
        if (!['Unknown Ticket', 'Unknown operation', 'Unknown command'].includes((e as Error).message))
          throw e
      }
    }
    console.log(readable(name, result))
  }
  if (!action || action === 'chat') {
    if (process.stdin.isTTY && process.stdout.isTTY) {
      const { terminalChat } = await import('./terminal/chat.ts')
      await terminalChat(request, dir, config.repository)
      return
    }
    const input = createInterface({ input: process.stdin, output: process.stdout })
    let cursor = 0,
      reading = false
    const readMessages = async () => {
      if (reading) return
      reading = true
      try {
        for (const row of await invoke(info!, 'events', { after: cursor })) {
          console.log((row.ticket ? '[' + row.ticket + '] ' : '') + row.text)
          cursor = row.seq
        }
      } catch (e) {
        console.error((e as Error).message)
      } finally {
        reading = false
      }
    }
    await readMessages()
    const listen = setInterval(() => void readMessages(), 750)
    try {
      for await (const line of input) {
        if (line === '/exit') break
        if (line === '/status') await command('status', {})
        else if (/^\/(show|pause|resume|clear-excerpts)\s+\S+$/.test(line)) {
          const [name, ticket] = line.slice(1).split(/\s+/)
          await command(name, { ticket })
        } else if (line.trim()) await command('say', { id: randomUUID(), text: line })
      }
    } finally {
      clearInterval(listen)
      input.close()
    }
  } else if (action === 'say') await command(action, { id: randomUUID(), text: words.join(' ') })
  else if (['trace', 'reassess'].includes(action) && words.length === 1)
    await command(action, { trigger: words[0] })
  else if (action === 'track-pr' && words.length === 2)
    await command(action, { ticket: words[0], pr: Number(words[1]) })
  else if (action === 'role-model' && words.length === 2)
    await command(action, { role: words[0], model: words[1] === 'default' ? '' : words[1] })
  else if (['status', 'grant', 'revoke', 'stop'].includes(action)) await command(action, {})
  else if (['show', 'pause', 'resume', 'clear-excerpts'].includes(action) && words[0])
    await command(action, { ticket: words[0] })
  else throw Error(usage)
}
main(process.argv.slice(2)).catch((err) => {
  console.error(err.message)
  process.exitCode = 1
})
