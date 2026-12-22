import { spawn } from 'node:child_process'
import { closeSync, openSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { instanceDir, type Config } from './config.ts'
import { connect, invoke, privateDir, type Endpoint } from './server.ts'

const defaultCliPath = fileURLToPath(new URL('../cli.ts', import.meta.url))

export interface LaunchOptions {
  timeoutMs?: number
  cliPath?: string
  env?: NodeJS.ProcessEnv
  /** When set, daemon monitors parent PID and exits cleanly if the parent dies. */
  parentPid?: number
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
  const spawnArgs = [options.cliPath ?? defaultCliPath, '--config', configFile, 'daemon']
  if (typeof options.parentPid === 'number' && Number.isSafeInteger(options.parentPid) && options.parentPid > 1) {
    spawnArgs.push('--parent-pid', String(options.parentPid))
  }
  const child = spawn(process.execPath, spawnArgs, {
    detached: true,
    stdio: ['ignore', log, log],
    env: options.env ?? process.env,
  })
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

export async function stopEndpoint(
  dir: string,
  repository: string,
  endpoint: Endpoint,
  timeoutMs = 3_000,
): Promise<boolean> {
  try {
    await invoke(endpoint, 'stop', {})
  } catch {
    return false
  }
  const deadline = Date.now() + Math.max(200, timeoutMs)
  while (Date.now() < deadline) {
    const still = await connect(dir, repository).catch(() => undefined)
    if (!still || still.url !== endpoint.url || still.key !== endpoint.key) return true
    await delay(80)
  }
  return true
}

export async function stopHost(
  config: Config,
  options: { timeoutMs?: number } = {},
): Promise<boolean> {
  const dir = instanceDir(config)
  privateDir(dir)
  const endpoint = await connect(dir, config.repository)
  if (!endpoint) return false
  return stopEndpoint(dir, config.repository, endpoint, options.timeoutMs ?? 3_000)
}

export const ensureHost = connectOrStartHost
