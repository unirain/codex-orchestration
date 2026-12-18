import { spawn } from 'node:child_process'
import { closeSync, openSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { instanceDir, type Config } from './config.ts'
import { connect, privateDir, type Endpoint } from './server.ts'

const defaultCliPath = fileURLToPath(new URL('../cli.ts', import.meta.url))

export interface LaunchOptions {
  timeoutMs?: number
  cliPath?: string
  env?: NodeJS.ProcessEnv
}

export async function connectHost(config: Config): Promise<Endpoint | undefined> {
  const dir = instanceDir(config)
  privateDir(dir)
  return connect(dir, config.repository)
}

export async function connectOrStartHost(
  config: Config,
  configFile: string,
  options: LaunchOptions = {},
): Promise<Endpoint> {
  const dir = instanceDir(config)
  privateDir(dir)
  let info = await connect(dir, config.repository)
  if (info) return info

  const log = openSync(join(dir, 'startup.log'), 'a', 0o600)
  const child = spawn(
    process.execPath,
    [options.cliPath ?? defaultCliPath, '--config', configFile, 'daemon'],
    { detached: true, stdio: ['ignore', log, log], env: options.env ?? process.env },
  )
  closeSync(log)
  child.unref()

  const attempts = Math.max(1, Math.ceil((options.timeoutMs ?? 18_000) / 120))
  for (let n = 0; n < attempts && !info; n++) {
    await delay(120)
    info = await connect(dir, config.repository)
  }
  if (!info) {
    let tail = ''
    try {
      tail = readFileSync(join(dir, 'startup.log'), 'utf8').slice(-512)
    } catch {
      /* startup log may not exist if spawn failed */
    }
    throw Error('Host startup failed: ' + tail)
  }
  return info
}

export const ensureHost = connectOrStartHost
