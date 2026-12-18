import { readFileSync, realpathSync, lstatSync, readdirSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, isAbsolute, dirname, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import type { GithubConfig } from './github.ts'
import type { Preparation } from '../executor/workspace.ts'

export interface Config {
  repository: string
  repoDir: string
  actor: string
  image: string
  codex: string
  prepare?: Preparation
  modelKeyEnv: string
  provider: 'deepseek' | 'openai'
  mainModel?: string
  workerModel?: string
  designModel?: string
  allow?: string[]
  github?: GithubConfig
  excerptBytes?: number
}
export function loadConfig(file: string): Config {
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0)
    throw Error('Binding must be a trusted, current-user configuration file')
  const c = JSON.parse(readFileSync(file, 'utf8')) as Config
  for (const k of ['repository', 'repoDir', 'actor', 'image', 'codex', 'modelKeyEnv'] as const)
    if (typeof c[k] !== 'string' || !c[k].trim()) throw Error('Missing binding setting: ' + k)
  if (!isAbsolute(c.repoDir) || !isAbsolute(c.codex) || !/^\w+$/.test(c.modelKeyEnv))
    throw Error('Invalid checkout, executable or credential reference')
  if (!['deepseek', 'openai'].includes(c.provider)) throw Error('Unknown model provider')
  if (c.github && c.github.repo !== c.repository) throw Error('GitHub repository must match the binding')
  return { ...c, repoDir: realpathSync(c.repoDir) }
}
export function instanceDir(c: Config) {
  const root = process.env.ORCH_STATE_ROOT || join(homedir(), '.local', 'state', 'codex-orchestration')
  return join(root, createHash('sha256').update(c.repository).digest('hex').slice(0, 24))
}

export interface DiscoveredBinding {
  repoKey: string
  configFile: string
  config: Config
  defaultSelected: boolean
}
export interface ConfigWarning {
  path: string
  reason: string
}
export interface DiscoverBindingsResult {
  bindings: DiscoveredBinding[]
  warnings: ConfigWarning[]
}

function validateDirectory(dirPath: string): string | undefined {
  let st
  try {
    st = lstatSync(dirPath)
  } catch {
    return 'Configuration directory does not exist'
  }
  if (st.isSymbolicLink()) return 'Configuration directory must not be a symbolic link'
  if (!st.isDirectory()) return 'Configuration path is not a directory'
  if (st.uid !== process.getuid?.()) return 'Configuration directory must be owned by the current user'
  if ((st.mode & 0o022) !== 0) return 'Configuration directory must not be group or world writable'
  return undefined
}

function validateAndLoadFile(filePath: string): { config?: Config; warning?: ConfigWarning } {
  let st
  try {
    st = lstatSync(filePath)
  } catch {
    return { warning: { path: filePath, reason: 'Configuration file does not exist' } }
  }
  if (st.isSymbolicLink()) {
    return { warning: { path: filePath, reason: 'Configuration file must not be a symbolic link' } }
  }
  if (!st.isFile()) {
    return { warning: { path: filePath, reason: 'Configuration path is not a regular file' } }
  }
  if (st.uid !== process.getuid?.()) {
    return { warning: { path: filePath, reason: 'Configuration file must be owned by the current user' } }
  }
  if ((st.mode & 0o022) !== 0) {
    return { warning: { path: filePath, reason: 'Configuration file must not be group or world writable' } }
  }
  try {
    return { config: loadConfig(filePath) }
  } catch (e) {
    return { warning: { path: filePath, reason: e instanceof Error ? e.message : String(e) } }
  }
}

function makeRepoKeys(items: Array<{ configFile: string; config: Config }>): DiscoveredBinding[] {
  const baseCounts = new Map<string, number>()
  const baseFor = (repo: string) => repo.replace(/\//g, '__').replace(/[^A-Za-z0-9._-]/g, '_')
  for (const item of items) {
    const base = baseFor(item.config.repository)
    baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1)
  }
  return items.map((item, idx) => {
    const base = baseFor(item.config.repository)
    const repoKey =
      (baseCounts.get(base) ?? 0) > 1
        ? `${base}--${createHash('sha256').update(item.config.repository).digest('hex').slice(0, 8)}`
        : base
    return {
      repoKey,
      configFile: item.configFile,
      config: item.config,
      defaultSelected: idx === 0,
    }
  })
}

export function discoverBindings(target?: string): DiscoverBindingsResult {
  const warnings: ConfigWarning[] = []
  const candidates: string[] = []
  const explicit = target ?? process.env.ORCH_CONFIG

  if (explicit) {
    const resolved = resolve(explicit)
    let st
    try {
      st = lstatSync(resolved)
    } catch {
      return { bindings: [], warnings: [{ path: resolved, reason: 'Configuration path does not exist' }] }
    }
    if (st.isSymbolicLink()) {
      return {
        bindings: [],
        warnings: [{ path: resolved, reason: 'Configuration path must not be a symbolic link' }],
      }
    }
    if (st.isDirectory()) {
      const dirErr = validateDirectory(resolved)
      if (dirErr) return { bindings: [], warnings: [{ path: resolved, reason: dirErr }] }
      const files = readdirSync(resolved)
        .filter((name) => name.endsWith('.json'))
        .sort()
      for (const name of files) candidates.push(join(resolved, name))
    } else {
      const parentDir = dirname(resolved)
      const parentErr = validateDirectory(parentDir)
      if (parentErr) return { bindings: [], warnings: [{ path: parentDir, reason: parentErr }] }
      candidates.push(resolved)
    }
  } else {
    const rootDir = join(homedir(), '.config', 'codex-orchestration')
    if (!existsSync(rootDir)) {
      try {
        lstatSync(rootDir)
      } catch {
        return { bindings: [], warnings: [] }
      }
    }
    const rootErr = validateDirectory(rootDir)
    if (rootErr) return { bindings: [], warnings: [{ path: rootDir, reason: rootErr }] }

    const primaryFile = join(rootDir, 'binding.json')
    let hasPrimary = false
    try {
      lstatSync(primaryFile)
      hasPrimary = true
    } catch {
      hasPrimary = false
    }
    if (hasPrimary) candidates.push(primaryFile)

    const reposDir = join(rootDir, 'repos')
    let hasReposDir = false
    try {
      lstatSync(reposDir)
      hasReposDir = true
    } catch {
      hasReposDir = false
    }
    if (hasReposDir) {
      const reposErr = validateDirectory(reposDir)
      if (reposErr) {
        warnings.push({ path: reposDir, reason: reposErr })
      } else {
        const repoFiles = readdirSync(reposDir)
          .filter((name) => name.endsWith('.json'))
          .sort()
        for (const name of repoFiles) candidates.push(join(reposDir, name))
      }
    }
  }

  const loaded: Array<{ configFile: string; config: Config }> = []
  for (const filePath of candidates) {
    const res = validateAndLoadFile(filePath)
    if (res.warning) warnings.push(res.warning)
    else if (res.config) loaded.push({ configFile: filePath, config: res.config })
  }

  const byRepo = new Map<string, Array<{ configFile: string; config: Config }>>()
  for (const item of loaded) {
    const group = byRepo.get(item.config.repository) ?? []
    group.push(item)
    byRepo.set(item.config.repository, group)
  }

  const unique: Array<{ configFile: string; config: Config }> = []
  for (const [repo, group] of byRepo) {
    if (group.length > 1) {
      for (const conflict of group) {
        warnings.push({
          path: conflict.configFile,
          reason: `Duplicate repository binding "${repo}" conflicts with another configuration file`,
        })
      }
      continue
    }
    unique.push(group[0])
  }

  return {
    bindings: makeRepoKeys(unique),
    warnings,
  }
}
