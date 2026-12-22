import { execFile } from 'node:child_process'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { userInfo } from 'node:os'
import { basename, isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { inspectWritableBindingTarget, type Config } from '../host/config.ts'

const execFileAsync = promisify(execFile)

export interface EnvHint {
  name: string
  provider: 'deepseek' | 'openai'
  configured: boolean
}

export interface ProjectDefaults {
  canManageBindings: boolean
  manageDisabledReason?: string
  writableDir?: string
  actor: string
  image: string
  codex: string
  provider: 'deepseek' | 'openai'
  modelKeyEnv: string
  gh: string
  envHints: EnvHint[]
  pickerSupported: boolean
}

export interface ProjectProbeResult {
  valid: boolean
  error?: string
  repoDir?: string
  isGitRepo?: boolean
  currentBranch?: string | null
  suggestedRepository?: string
  suggestedPrepareKind?: 'git' | 'empty'
  alreadyBound?: boolean
}

export interface PickDirectoryResult {
  supported: boolean
  cancelled: boolean
  path: string | null
  error?: string
}

async function runQuick(cmd: string, args: string[], timeoutMs = 2000): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(cmd, args, {
      timeout: timeoutMs,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    })
    const out = stdout.trim()
    return out || null
  } catch {
    return null
  }
}

async function findExecutable(
  name: string,
  preferred: string[],
  fallbacks: string[],
  chooseBest?: (candidates: string[]) => Promise<string | null>,
): Promise<string> {
  const seen = new Set<string>()
  const ordered: string[] = []
  const add = (p: string | null | undefined) => {
    const trimmed = p?.trim()
    if (!trimmed || !isAbsolute(trimmed) || seen.has(trimmed) || !existsSync(trimmed)) return
    seen.add(trimmed)
    ordered.push(trimmed)
  }

  for (const p of preferred) add(p)
  const whichAll = await runQuick('which', ['-a', name])
  if (whichAll) {
    for (const line of whichAll.split(/\r?\n/)) add(line)
  }
  const whichOne = await runQuick('which', [name])
  add(whichOne)
  for (const p of fallbacks) add(p)

  if (ordered.length === 0) return ''
  if (chooseBest) {
    const picked = await chooseBest(ordered)
    if (picked) return picked
  }
  return ordered[0]
}

async function detectCodexVersion(binPath: string): Promise<string | null> {
  const out = await runQuick(binPath, ['--version'])
  if (!out) return null
  const m = /(\d+\.\d+\.\d+)/.exec(out)
  return m ? m[1] : null
}

const TESTED_CODEX_VERSIONS = new Set(['0.171.0', '0.172.0', '0.179.0'])

export function parseGitRemoteRepository(rawUrl: string): string | null {
  const cleaned = rawUrl.trim()
  if (!cleaned) return null
  // SSH style: git@github.com:owner/repo.git
  const sshMatch = /^(?:[^@\s]+@)?[^:\s/]+:([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/.exec(cleaned)
  if (sshMatch) {
    const candidate = sshMatch[1]
    if (/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(candidate)) return candidate
  }
  // URL style: https://[user:pass@]host/owner/repo.git or ssh://...
  try {
    const parsed = new URL(cleaned)
    const parts = parsed.pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '').split('/')
    if (parts.length >= 2) {
      const candidate = `${parts[parts.length - 2]}/${parts[parts.length - 1]}`
      if (/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(candidate)) return candidate
    }
  } catch {
    /* ignore malformed URL */
  }
  return null
}

function sanitizeSegment(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned || 'project'
}

export async function probeProjectSetup(options: {
  repoDir?: string
  configPath?: string
  existingConfigs: Config[]
}): Promise<{ defaults: ProjectDefaults; probe?: ProjectProbeResult }> {
  const targetInfo = inspectWritableBindingTarget(options.configPath)
  const existing = options.existingConfigs

  const envMap = new Map<string, EnvHint>()
  envMap.set('DEEPSEEK_API_KEY', {
    name: 'DEEPSEEK_API_KEY',
    provider: 'deepseek',
    configured: Boolean(process.env.DEEPSEEK_API_KEY?.trim()),
  })
  envMap.set('OPENAI_API_KEY', {
    name: 'OPENAI_API_KEY',
    provider: 'openai',
    configured: Boolean(process.env.OPENAI_API_KEY?.trim()),
  })
  for (const cfg of existing) {
    if (!envMap.has(cfg.modelKeyEnv)) {
      envMap.set(cfg.modelKeyEnv, {
        name: cfg.modelKeyEnv,
        provider: cfg.provider,
        configured: Boolean(process.env[cfg.modelKeyEnv]?.trim()),
      })
    }
  }
  const envHints = Array.from(envMap.values())

  const [codex, gh, gitGlobalUser] = await Promise.all([
    findExecutable(
      'codex',
      existing.map((c) => c.codex),
      ['/opt/homebrew/bin/codex', '/usr/local/bin/codex'],
      async (candidates) => {
        for (const candidate of candidates) {
          const ver = await detectCodexVersion(candidate)
          if (ver && TESTED_CODEX_VERSIONS.has(ver)) return candidate
        }
        return candidates[0] ?? null
      },
    ),
    findExecutable(
      'gh',
      existing.map((c) => c.github?.gh ?? ''),
      ['/opt/homebrew/bin/gh', '/usr/local/bin/gh'],
    ),
    runQuick('git', ['config', '--global', 'user.name']),
  ])

  let defaultActor = existing[0]?.actor || gitGlobalUser || ''
  if (!defaultActor) {
    try {
      defaultActor = userInfo().username || 'local-owner'
    } catch {
      defaultActor = 'local-owner'
    }
  }

  const configuredHint = envHints.find((h) => h.configured)
  const defaultProvider: 'deepseek' | 'openai' =
    existing[0]?.provider ?? configuredHint?.provider ?? 'openai'
  const defaultModelKeyEnv =
    existing[0]?.modelKeyEnv ??
    configuredHint?.name ??
    (defaultProvider === 'deepseek' ? 'DEEPSEEK_API_KEY' : 'OPENAI_API_KEY')

  const defaults: ProjectDefaults = {
    canManageBindings: targetInfo.writable,
    ...(targetInfo.reason ? { manageDisabledReason: targetInfo.reason } : {}),
    ...(targetInfo.dir ? { writableDir: targetInfo.dir } : {}),
    actor: defaultActor,
    image: existing[0]?.image || 'orch-local/codex-node:0.171.0',
    codex,
    provider: defaultProvider,
    modelKeyEnv: defaultModelKeyEnv,
    gh,
    envHints,
    pickerSupported: process.platform === 'darwin',
  }

  if (options.repoDir === undefined || !options.repoDir.trim()) {
    return { defaults }
  }

  const rawDir = options.repoDir.trim()
  if (!isAbsolute(rawDir)) {
    return {
      defaults,
      probe: {
        valid: false,
        error: '请输入本地项目的绝对路径（如 /Users/you/workspace/my-project）',
      },
    }
  }

  let realDir: string
  try {
    const st = statSync(rawDir)
    if (!st.isDirectory()) {
      return { defaults, probe: { valid: false, error: '该路径不是文件夹' } }
    }
    realDir = realpathSync(rawDir)
  } catch {
    return { defaults, probe: { valid: false, error: '目录不存在或无访问权限' } }
  }

  const insideGit = await runQuick('git', ['-C', realDir, 'rev-parse', '--is-inside-work-tree'])
  const isGitRepo = insideGit === 'true'
  let suggestedRepository = `local/${sanitizeSegment(basename(realDir))}`
  let currentBranch: string | null = null

  if (isGitRepo) {
    const [remoteUrl, branch, localUser] = await Promise.all([
      runQuick('git', ['-C', realDir, 'remote', 'get-url', 'origin']),
      runQuick('git', ['-C', realDir, 'symbolic-ref', '--short', 'HEAD']),
      runQuick('git', ['-C', realDir, 'config', 'user.name']),
    ])
    if (remoteUrl) {
      const parsed = parseGitRemoteRepository(remoteUrl)
      if (parsed) suggestedRepository = parsed
    }
    currentBranch = branch
    if (localUser && !existing[0]?.actor) {
      defaults.actor = localUser
    }
  }

  const alreadyBound = existing.some(
    (c) => c.repoDir === realDir || c.repository === suggestedRepository,
  )

  return {
    defaults,
    probe: {
      valid: true,
      repoDir: realDir,
      isGitRepo,
      currentBranch,
      suggestedRepository,
      suggestedPrepareKind: isGitRepo ? 'git' : 'empty',
      alreadyBound,
    },
  }
}

export async function pickLocalDirectory(): Promise<PickDirectoryResult> {
  if (process.platform !== 'darwin') {
    return {
      supported: false,
      cancelled: false,
      path: null,
      error: '当前系统不支持原生目录选择器，请直接粘贴本地绝对路径。',
    }
  }
  try {
    const { stdout } = await execFileAsync(
      'osascript',
      ['-e', 'POSIX path of (choose folder with prompt "选择要绑定的本地项目目录")'],
      { timeout: 60_000 },
    )
    const raw = stdout.trim()
    if (!raw) return { supported: true, cancelled: true, path: null }
    const normalized = raw.length > 1 ? raw.replace(/\/+$/, '') : raw
    return { supported: true, cancelled: false, path: normalized }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const stderr = (err as { stderr?: string })?.stderr ?? ''
    if (/-128|User canceled|用户已取消/i.test(msg) || /-128|User canceled|用户已取消/i.test(stderr)) {
      return { supported: true, cancelled: true, path: null }
    }
    return {
      supported: true,
      cancelled: false,
      path: null,
      error: '无法打开系统文件夹选择器，请直接粘贴本地绝对路径。',
    }
  }
}
