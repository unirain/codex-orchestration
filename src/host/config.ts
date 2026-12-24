import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join, isAbsolute, dirname, resolve, sep } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { GithubConfig } from './github.ts'
import type { Preparation } from '../executor/workspace.ts'

export const DEFAULT_VERIFIER_TEST_PATHS: readonly string[] = ['tests/**', '**/*.test.*', '**/*.spec.*']

/**
 * OS-managed top-level root symlinks (notably macOS `/var -> private/var`, `/tmp -> private/tmp`,
 * `/etc -> private/etc`) that may safely appear in an ancestor chain when owned by root (uid 0).
 */
const ALLOWED_SYSTEM_ROOT_SYMLINKS: ReadonlySet<string> = new Set(['/var', '/tmp', '/etc'])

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
  evaluatorModel?: string
  researcherModel?: string
  verifierTestModel?: string
  verifierCheckModel?: string
  designSkillsDir?: string
  verifierTestPaths?: string[]
  allow?: string[]
  github?: GithubConfig
  excerptBytes?: number
}

const OPTIONAL_MODEL_FIELDS = [
  'mainModel',
  'workerModel',
  'designModel',
  'evaluatorModel',
  'researcherModel',
  'verifierTestModel',
  'verifierCheckModel',
] as const

export function resolveVerifierTestPaths(config?: Pick<Config, 'verifierTestPaths'>): string[] {
  return config?.verifierTestPaths !== undefined
    ? [...config.verifierTestPaths]
    : [...DEFAULT_VERIFIER_TEST_PATHS]
}

export function validateVerifierTestPaths(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    throw Error('verifierTestPaths must be an array of relative path/glob strings')
  }
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string' || !item.trim() || item.includes('\0')) {
      throw Error('verifierTestPaths entries must be non-empty strings without NUL bytes')
    }
    const normalized = item.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
    if (!normalized || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
      throw Error(`verifierTestPaths entry must be a relative path/glob: ${item}`)
    }
    if (normalized.split('/').some((seg) => seg === '..')) {
      throw Error(`verifierTestPaths entry must not contain parent traversal (..): ${item}`)
    }
    if (!seen.has(normalized)) {
      seen.add(normalized)
      out.push(normalized)
    }
  }
  return out
}

function isWithinOrEqualPath(rootDir: string, candidate: string): boolean {
  const normRoot = rootDir.length > 1 && rootDir.endsWith(sep) ? rootDir.slice(0, -1) : rootDir
  const normCand = candidate.length > 1 && candidate.endsWith(sep) ? candidate.slice(0, -1) : candidate
  if (normCand === normRoot) return true
  const prefix = normRoot === sep ? sep : normRoot + sep
  return normCand.startsWith(prefix)
}

function validateAncestorChain(normalizedDir: string, currentUid: number | undefined): void {
  let cur = dirname(normalizedDir)
  while (true) {
    let st
    try {
      st = lstatSync(cur)
    } catch {
      throw Error(`designSkillsDir ancestor directory does not exist: ${cur}`)
    }
    if (st.isSymbolicLink()) {
      const isAllowedSystemLink =
        dirname(cur) === '/' && ALLOWED_SYSTEM_ROOT_SYMLINKS.has(cur) && st.uid === 0
      if (!isAllowedSystemLink) {
        throw Error(`designSkillsDir ancestor must not be a symbolic link: ${cur}`)
      }
      let targetSt
      try {
        targetSt = statSync(cur)
      } catch {
        throw Error(`designSkillsDir system symlink target is inaccessible: ${cur}`)
      }
      if (!targetSt.isDirectory() || targetSt.uid !== 0) {
        throw Error(`designSkillsDir system symlink target is untrusted: ${cur}`)
      }
      const targetWritable = (targetSt.mode & 0o022) !== 0
      const targetSticky = (targetSt.mode & 0o1000) !== 0
      if (targetWritable && !targetSticky) {
        throw Error(`designSkillsDir system symlink target must not be group/world writable: ${cur}`)
      }
    } else {
      if (!st.isDirectory()) {
        throw Error(`designSkillsDir ancestor is not a directory: ${cur}`)
      }
      if (currentUid !== undefined && st.uid !== 0 && st.uid !== currentUid) {
        throw Error(`designSkillsDir ancestor directory must be owned by root or the current user: ${cur}`)
      }
      const groupOrWorldWritable = (st.mode & 0o022) !== 0
      const sticky = (st.mode & 0o1000) !== 0
      if (groupOrWorldWritable && !(sticky && st.uid === 0)) {
        throw Error(`designSkillsDir ancestor directory must not be group or world writable: ${cur}`)
      }
    }
    const parent = dirname(cur)
    if (parent === cur) break
    cur = parent
  }
}

/**
 * Validates a trusted local `designSkillsDir` override (SEC-001):
 * - Absolute path without NUL bytes or `..` segments
 * - Leaf directory exists, is a real directory (not symlink), owned by current OS user, `mode & 0o022 === 0`
 * - Every ancestor directory up to `/` is validated against user-space intermediate symlinks and
 *   non-sticky group/world-writable directories (allowing root-owned OS root symlinks `/var`, `/tmp`, `/etc`
 *   and root-owned sticky directories such as `/private/tmp`)
 * - Resolved real path must NEVER point inside (or equal to) `realpathSync(repoDir)`
 */
export function validateTrustedDesignSkillsDir(dirPath: string, repoDir?: string): string {
  if (typeof dirPath !== 'string' || !dirPath.trim() || dirPath.includes('\0')) {
    throw Error('designSkillsDir must be a non-empty path without NUL bytes')
  }
  const trimmed = dirPath.trim()
  if (!isAbsolute(trimmed)) {
    throw Error('designSkillsDir must be an absolute path')
  }
  const rawSegments = trimmed.split('/').filter((s) => s.length > 0)
  if (rawSegments.some((s) => s === '..' || s === '.')) {
    throw Error('designSkillsDir must not contain relative (. or ..) path segments')
  }
  const normalized = rawSegments.length === 0 ? '/' : '/' + rawSegments.join('/')
  const currentUid = process.getuid?.()

  let leafStat
  try {
    leafStat = lstatSync(normalized)
  } catch {
    throw Error(`designSkillsDir does not exist: ${normalized}`)
  }
  if (leafStat.isSymbolicLink()) {
    throw Error('designSkillsDir must not be a symbolic link')
  }
  if (!leafStat.isDirectory()) {
    throw Error('designSkillsDir must be a directory')
  }
  if (currentUid !== undefined && leafStat.uid !== currentUid) {
    throw Error('designSkillsDir must be owned by the current user')
  }
  if ((leafStat.mode & 0o022) !== 0) {
    throw Error('designSkillsDir must not be group or world writable')
  }

  // Validate syntactic ancestor chain (catches intermediate symlinks before resolution).
  validateAncestorChain(normalized, currentUid)

  // Resolve realpath and validate the canonical chain + leaf as well.
  let realSkillsDir: string
  try {
    realSkillsDir = realpathSync(normalized)
  } catch {
    throw Error(`designSkillsDir cannot be resolved: ${normalized}`)
  }
  const realLeafStat = lstatSync(realSkillsDir)
  if (realLeafStat.isSymbolicLink() || !realLeafStat.isDirectory()) {
    throw Error('designSkillsDir resolved path must be a real directory')
  }
  if (currentUid !== undefined && realLeafStat.uid !== currentUid) {
    throw Error('designSkillsDir resolved directory must be owned by the current user')
  }
  if ((realLeafStat.mode & 0o022) !== 0) {
    throw Error('designSkillsDir resolved directory must not be group or world writable')
  }
  if (realSkillsDir !== normalized) {
    validateAncestorChain(realSkillsDir, currentUid)
  }

  if (repoDir !== undefined) {
    let realRepoDir: string
    try {
      realRepoDir = realpathSync(repoDir)
    } catch {
      throw Error(`Cannot resolve repoDir to verify designSkillsDir boundary: ${repoDir}`)
    }
    if (isWithinOrEqualPath(realRepoDir, realSkillsDir)) {
      throw Error('designSkillsDir must not point inside the target repository (repoDir)')
    }
  }

  return realSkillsDir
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
  const realRepoDir = realpathSync(c.repoDir)
  const normalizedModels: Partial<Pick<Config, (typeof OPTIONAL_MODEL_FIELDS)[number]>> = {}
  for (const field of OPTIONAL_MODEL_FIELDS) {
    const val = c[field]
    if (val !== undefined) {
      if (typeof val !== 'string' || !val.trim()) {
        throw Error('Invalid binding setting: ' + field)
      }
      normalizedModels[field] = val.trim()
    }
  }
  const designSkillsDir =
    c.designSkillsDir !== undefined
      ? validateTrustedDesignSkillsDir(c.designSkillsDir, realRepoDir)
      : undefined
  const verifierTestPaths =
    c.verifierTestPaths !== undefined
      ? validateVerifierTestPaths(c.verifierTestPaths)
      : [...DEFAULT_VERIFIER_TEST_PATHS]

  return {
    ...c,
    ...normalizedModels,
    repoDir: realRepoDir,
    ...(designSkillsDir !== undefined ? { designSkillsDir } : {}),
    verifierTestPaths,
  }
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

export interface WritableBindingTarget {
  writable: boolean
  dir?: string
  reason?: string
}

function ensurePrivateDir(dirPath: string): string | undefined {
  try {
    const st = lstatSync(dirPath)
    if (st.isSymbolicLink()) return 'Configuration directory must not be a symbolic link'
    if (!st.isDirectory()) return 'Configuration path is not a directory'
    if (st.uid !== process.getuid?.()) return 'Configuration directory must be owned by the current user'
    if ((st.mode & 0o022) !== 0) return 'Configuration directory must not be group or world writable'
    return undefined
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      return err instanceof Error ? err.message : String(err)
    }
    const parent = dirname(dirPath)
    if (parent && parent !== dirPath && !existsSync(parent)) {
      mkdirSync(parent, { recursive: true })
    }
    mkdirSync(dirPath, { mode: 0o700 })
    chmodSync(dirPath, 0o700)
    return validateDirectory(dirPath)
  }
}

export function inspectWritableBindingTarget(target?: string): WritableBindingTarget {
  const explicit = target ?? process.env.ORCH_CONFIG
  if (explicit) {
    const resolved = resolve(explicit)
    try {
      const st = lstatSync(resolved)
      if (st.isSymbolicLink()) {
        return { writable: false, reason: '配置路径不能为符号链接' }
      }
      if (!st.isDirectory()) {
        return {
          writable: false,
          reason: '当前以单文件 --config 模式启动，不支持在界面增删多项目绑定；请不传 --config 或指定目录后启动。',
        }
      }
      const err = validateDirectory(resolved)
      if (err) return { writable: false, reason: err }
      return { writable: true, dir: resolved }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        if (resolved.toLowerCase().endsWith('.json')) {
          return {
            writable: false,
            reason: '当前 --config 指向单文件路径，不支持多项目绑定管理；请改为目录路径或不传 --config。',
          }
        }
        return { writable: true, dir: resolved }
      }
      return { writable: false, reason: err instanceof Error ? err.message : String(err) }
    }
  }
  const rootDir = join(homedir(), '.config', 'codex-orchestration')
  if (existsSync(rootDir)) {
    const rootErr = validateDirectory(rootDir)
    if (rootErr) return { writable: false, reason: rootErr }
  }
  const reposDir = join(rootDir, 'repos')
  if (existsSync(reposDir)) {
    const reposErr = validateDirectory(reposDir)
    if (reposErr) return { writable: false, reason: reposErr }
  }
  return { writable: true, dir: reposDir }
}

export class ConfigWriteError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

function validateNewConfig(input: Config): Config {
  if (!input || typeof input !== 'object') {
    throw new ConfigWriteError('BAD_REQUEST', '绑定配置必须是对象')
  }
  const repository = typeof input.repository === 'string' ? input.repository.trim() : ''
  const repoDirRaw = typeof input.repoDir === 'string' ? input.repoDir.trim() : ''
  const actor = typeof input.actor === 'string' ? input.actor.trim() : ''
  const image = typeof input.image === 'string' ? input.image.trim() : ''
  const codex = typeof input.codex === 'string' ? input.codex.trim() : ''
  const modelKeyEnv = typeof input.modelKeyEnv === 'string' ? input.modelKeyEnv.trim() : ''
  const provider = input.provider

  if (!repository || !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repository)) {
    throw new ConfigWriteError('BAD_REQUEST', '仓库标识须为 owner/name 格式（如 org/my-app 或 local/my-app）')
  }
  if (!repoDirRaw || !isAbsolute(repoDirRaw)) {
    throw new ConfigWriteError('BAD_REQUEST', '本地项目目录必须是绝对路径')
  }
  let realRepoDir: string
  try {
    const st = statSync(repoDirRaw)
    if (!st.isDirectory()) throw new Error('not a directory')
    realRepoDir = realpathSync(repoDirRaw)
  } catch {
    throw new ConfigWriteError('BAD_REQUEST', `本地项目目录不存在或无法访问：${repoDirRaw}`)
  }
  if (!actor) throw new ConfigWriteError('BAD_REQUEST', '请填写操作者标识 (actor)')
  if (!image) throw new ConfigWriteError('BAD_REQUEST', '请填写编码容器镜像名 (image)')
  if (!codex || !isAbsolute(codex)) {
    throw new ConfigWriteError('BAD_REQUEST', 'Codex 可执行文件路径必须是绝对路径')
  }
  if (!existsSync(codex)) {
    throw new ConfigWriteError('BAD_REQUEST', `找不到指定的 Codex 可执行文件：${codex}`)
  }
  if (provider !== 'deepseek' && provider !== 'openai') {
    throw new ConfigWriteError('BAD_REQUEST', '模型提供方仅支持 openai 或 deepseek')
  }
  if (!/^\w+$/.test(modelKeyEnv)) {
    throw new ConfigWriteError('BAD_REQUEST', '模型凭据环境变量名仅允许字母、数字与下划线（切勿填密钥明文）')
  }

  const normalized: Config = {
    repository,
    repoDir: realRepoDir,
    actor,
    image,
    codex,
    provider,
    modelKeyEnv,
  }

  if (input.prepare && typeof input.prepare === 'object') {
    const kind = input.prepare.kind
    if (kind === 'git') {
      const baseBranch =
        typeof input.prepare.baseBranch === 'string' && input.prepare.baseBranch.trim()
          ? input.prepare.baseBranch.trim()
          : undefined
      normalized.prepare = baseBranch ? { kind: 'git', baseBranch } : { kind: 'git' }
    } else if (kind === 'empty') {
      normalized.prepare = { kind: 'empty' }
    } else if (kind === 'command') {
      const command = typeof input.prepare.command === 'string' ? input.prepare.command.trim() : ''
      if (!command) throw new ConfigWriteError('BAD_REQUEST', '自定义准备命令不能为空')
      normalized.prepare = { kind: 'command', command }
    } else {
      throw new ConfigWriteError('BAD_REQUEST', '未知的工作区准备模式')
    }
  }

  if (Array.isArray(input.allow)) {
    normalized.allow = input.allow
      .map((s) => (typeof s === 'string' ? s.trim() : ''))
      .filter(Boolean)
  }

  if (typeof input.mainModel === 'string' && input.mainModel.trim()) {
    normalized.mainModel = input.mainModel.trim()
  }
  if (typeof input.workerModel === 'string' && input.workerModel.trim()) {
    normalized.workerModel = input.workerModel.trim()
  }
  if (typeof input.designModel === 'string' && input.designModel.trim()) {
    normalized.designModel = input.designModel.trim()
  }
  if (typeof input.evaluatorModel === 'string' && input.evaluatorModel.trim()) {
    normalized.evaluatorModel = input.evaluatorModel.trim()
  }
  if (typeof input.researcherModel === 'string' && input.researcherModel.trim()) {
    normalized.researcherModel = input.researcherModel.trim()
  }
  if (typeof input.verifierTestModel === 'string' && input.verifierTestModel.trim()) {
    normalized.verifierTestModel = input.verifierTestModel.trim()
  }
  if (typeof input.verifierCheckModel === 'string' && input.verifierCheckModel.trim()) {
    normalized.verifierCheckModel = input.verifierCheckModel.trim()
  }
  if (input.designSkillsDir !== undefined) {
    try {
      normalized.designSkillsDir = validateTrustedDesignSkillsDir(input.designSkillsDir, realRepoDir)
    } catch (err) {
      throw new ConfigWriteError('BAD_REQUEST', err instanceof Error ? err.message : String(err))
    }
  }
  if (input.verifierTestPaths !== undefined) {
    try {
      normalized.verifierTestPaths = validateVerifierTestPaths(input.verifierTestPaths)
    } catch (err) {
      throw new ConfigWriteError('BAD_REQUEST', err instanceof Error ? err.message : String(err))
    }
  }
  if (typeof input.excerptBytes === 'number' && Number.isSafeInteger(input.excerptBytes) && input.excerptBytes > 0) {
    normalized.excerptBytes = input.excerptBytes
  }

  if (input.github && typeof input.github === 'object') {
    const account = typeof input.github.account === 'string' ? input.github.account.trim() : ''
    const gh = typeof input.github.gh === 'string' ? input.github.gh.trim() : ''
    const configDir = typeof input.github.configDir === 'string' ? input.github.configDir.trim() : ''
    if (account || gh || configDir) {
      if (!account || !gh || !configDir) {
        throw new ConfigWriteError('BAD_REQUEST', '配置远端 GitHub 写入时需同时填写 account、gh 路径与专用 configDir')
      }
      if (!isAbsolute(gh) || !isAbsolute(configDir)) {
        throw new ConfigWriteError('BAD_REQUEST', 'GitHub gh 与 configDir 必须为绝对路径')
      }
      normalized.github = {
        repo: repository,
        account,
        gh,
        configDir,
      }
    }
  }

  return normalized
}

export function saveBinding(
  input: Config,
  target?: string,
): { binding: DiscoveredBinding; warnings: ConfigWarning[] } {
  const targetInfo = inspectWritableBindingTarget(target)
  if (!targetInfo.writable || !targetInfo.dir) {
    throw new ConfigWriteError('CONFIG_READONLY', targetInfo.reason ?? '配置目录不可写')
  }

  const normalized = validateNewConfig(input)

  const existing = discoverBindings(target)
  if (existing.bindings.some((b) => b.config.repository === normalized.repository)) {
    throw new ConfigWriteError(
      'REPO_ALREADY_EXISTS',
      `仓库 "${normalized.repository}" 已存在绑定配置，请勿重复添加`,
    )
  }

  const explicit = target ?? process.env.ORCH_CONFIG
  if (!explicit) {
    const rootDir = join(homedir(), '.config', 'codex-orchestration')
    const rootErr = ensurePrivateDir(rootDir)
    if (rootErr) throw new ConfigWriteError('CONFIG_UNTRUSTED', rootErr)
  }
  const dirErr = ensurePrivateDir(targetInfo.dir)
  if (dirErr) throw new ConfigWriteError('CONFIG_UNTRUSTED', dirErr)

  const slug = normalized.repository
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'project'
  let filePath = join(targetInfo.dir, `${slug}.json`)
  if (existsSync(filePath)) {
    const suffix = createHash('sha256').update(normalized.repository).digest('hex').slice(0, 8)
    filePath = join(targetInfo.dir, `${slug}-${suffix}.json`)
  }
  try {
    lstatSync(filePath)
    throw new ConfigWriteError('REPO_ALREADY_EXISTS', `目标配置文件已存在：${filePath}`)
  } catch (err) {
    if (err instanceof ConfigWriteError) throw err
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw new ConfigWriteError('CONFIG_WRITE_FAILED', err instanceof Error ? err.message : String(err))
    }
  }

  const tmpPath = join(targetInfo.dir, `.tmp-${randomUUID()}.json`)
  const serialized = JSON.stringify(normalized, null, 2) + '\n'
  try {
    writeFileSync(tmpPath, serialized, { mode: 0o600, encoding: 'utf8' })
    chmodSync(tmpPath, 0o600)
    renameSync(tmpPath, filePath)
    loadConfig(filePath)
  } catch (err) {
    try {
      unlinkSync(tmpPath)
    } catch {
      /* ignore */
    }
    try {
      unlinkSync(filePath)
    } catch {
      /* ignore */
    }
    throw new ConfigWriteError(
      'CONFIG_WRITE_FAILED',
      err instanceof Error ? err.message : String(err),
    )
  }

  const refreshed = discoverBindings(target)
  const created = refreshed.bindings.find((b) => b.config.repository === normalized.repository)
  if (!created) {
    throw new ConfigWriteError('CONFIG_WRITE_FAILED', '配置已写入但未能通过受信任发现校验')
  }
  return { binding: created, warnings: refreshed.warnings }
}

export function removeBinding(configFile: string, target?: string): void {
  const targetInfo = inspectWritableBindingTarget(target)
  if (!targetInfo.writable || !targetInfo.dir) {
    throw new ConfigWriteError('CONFIG_READONLY', targetInfo.reason ?? '配置目录不可写')
  }

  const resolvedFile = resolve(configFile)
  let st
  try {
    st = lstatSync(resolvedFile)
  } catch {
    throw new ConfigWriteError('NOT_FOUND', '目标绑定配置文件不存在')
  }
  if (st.isSymbolicLink() || !st.isFile() || st.uid !== process.getuid?.()) {
    throw new ConfigWriteError('CONFIG_UNTRUSTED', '拒绝删除非当前用户普通配置文件')
  }

  const realParent = realpathSync(dirname(resolvedFile))
  const explicit = target ?? process.env.ORCH_CONFIG
  const allowedDirs = [resolve(targetInfo.dir)]
  const defaultPrimary = !explicit
    ? resolve(join(homedir(), '.config', 'codex-orchestration', 'binding.json'))
    : null

  const insideManagedDir = allowedDirs.some((dir) => {
    const realDir = existsSync(dir) ? realpathSync(dir) : dir
    return realParent === realDir && resolvedFile.endsWith('.json')
  })
  const isDefaultPrimary =
    defaultPrimary !== null &&
    existsSync(dirname(defaultPrimary)) &&
    realParent === realpathSync(dirname(defaultPrimary)) &&
    resolvedFile.endsWith(`${sep}binding.json`)

  if (!insideManagedDir && !isDefaultPrimary) {
    throw new ConfigWriteError('CONFIG_UNTRUSTED', '仅允许移除受信任配置目录内的绑定文件')
  }

  unlinkSync(resolvedFile)
}
