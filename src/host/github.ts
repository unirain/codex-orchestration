// Host-only adapter. The caller resolves the ticket, workspace and authorized target.
import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { promisify } from 'node:util'

const exec = promisify(execFile)
export interface GithubConfig {
  repo: string
  account: string
  gh: string
  configDir: string
}
export interface Ref {
  ticket: string
  branch: string
  base: string
  directory: string
  gitDir: string
}
export interface Pull {
  number: number
  repo: string
  headRepo: string
  author: string
  branch: string
  base: string
  commit: string
  title: string
  body: string
  draft: boolean
  closedAt: string | null
  merged: boolean
}
export interface CreatedBranch {
  branch: string
  ref: string
  commit: string
}
export type GitHubBranchErrorCode =
  | 'INVALID_BRANCH_NAME'
  | 'INVALID_BASE_COMMIT'
  | 'BRANCH_ALREADY_EXISTS'
export class GitHubBranchError extends Error {
  readonly code: GitHubBranchErrorCode
  readonly branch?: string
  readonly baseCommit?: string
  readonly status?: string
  constructor(
    code: GitHubBranchErrorCode,
    message: string,
    details?: { branch?: string; baseCommit?: string; status?: string },
  ) {
    super(`${code}: ${message}`)
    this.name = 'GitHubBranchError'
    this.code = code
    this.branch = details?.branch
    this.baseCommit = details?.baseCommit
    this.status = details?.status
  }
}
export function assertValidBranchName(branch: string): string {
  if (typeof branch !== 'string' || !branch || branch.length > 255 || branch.trim() !== branch) {
    throw new GitHubBranchError('INVALID_BRANCH_NAME', 'Branch name must be a non-empty trimmed ref', {
      branch: String(branch ?? ''),
    })
  }
  if (
    branch.startsWith('-') ||
    branch.startsWith('refs/') ||
    branch === '@' ||
    branch === 'HEAD' ||
    branch.startsWith('/') ||
    branch.endsWith('/') ||
    branch.endsWith('.') ||
    branch.includes('//') ||
    branch.includes('..') ||
    branch.includes('@{') ||
    /[\x00-\x20\x7f~^:?*[\\]/.test(branch)
  ) {
    throw new GitHubBranchError('INVALID_BRANCH_NAME', `Invalid Git branch name: ${branch}`, { branch })
  }
  for (const segment of branch.split('/')) {
    if (!segment || segment.startsWith('.') || segment.endsWith('.lock')) {
      throw new GitHubBranchError('INVALID_BRANCH_NAME', `Invalid Git branch segment: ${branch}`, { branch })
    }
  }
  return branch
}
export function assertValidCommitSha(baseCommit: string): string {
  if (typeof baseCommit !== 'string' || !/^[0-9a-f]{40}$/i.test(baseCommit)) {
    throw new GitHubBranchError(
      'INVALID_BASE_COMMIT',
      'baseCommit must be a valid 40-character hexadecimal Git commit SHA',
      { baseCommit: typeof baseCommit === 'string' ? baseCommit : String(baseCommit ?? '') },
    )
  }
  return baseCommit.toLowerCase()
}
export interface Remote {
  verify(): Promise<void>
  head(branch: string): Promise<string | null>
  createBranch?(branch: string, baseCommit: string): Promise<CreatedBranch>
  push(ref: Ref, commit: string): Promise<void>
  lookup(ref: Ref): Promise<Pull[]>
  read(number: number): Promise<Pull>
  create(ref: Ref, title: string, body: string, draft: boolean): Promise<Pull>
  edit(number: number, title: string, body: string): Promise<void>
  ready(number: number): Promise<void>
}
export interface CommandFailure {
  code?: number | string
  stderr?: string
  stdout?: string
}
export class RetryLater extends Error {
  delayMs: number
  constructor(delayMs: number) {
    super('GitHub requested a later poll')
    this.delayMs = delayMs
  }
}
export class GitHub implements Remote {
  config: GithubConfig
  env: NodeJS.ProcessEnv
  constructor(config: GithubConfig) {
    if (!/^[a-z\d][a-z\d-]*\/[\w.-]+$/i.test(config.repo) || !config.account.trim())
      throw Error('Invalid repository binding')
    if (![config.gh, config.configDir].every(isAbsolute))
      throw Error('Dedicated gh executable and config directory must be absolute')
    if (realpathSync(config.configDir) === homedir() + '/.config/gh')
      throw Error('Use a dedicated gh config directory')
    this.config = { ...config, configDir: realpathSync(config.configDir), gh: realpathSync(config.gh) }
    this.env = {
      PATH: process.env.PATH,
      LANG: 'C',
      GH_CONFIG_DIR: this.config.configDir,
      GH_HOST: 'github.com',
      GH_PROMPT_DISABLED: '1',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
    }
  }
  private async api(path: string, args: string[] = []) {
    const headers = /\/pulls\/\d+$/.test(path) && !args.includes('--method')
    try {
      const { stdout } = await exec(
        this.config.gh,
        ['api', '--hostname', 'github.com', path, ...args, ...(headers ? ['--include'] : [])],
        { env: this.env, timeout: 30000, maxBuffer: 4 * 1024 * 1024 },
      )
      const body = headers ? stdout.replace(/^HTTP\/[^]*?\r?\n\r?\n/, '') : stdout
      return JSON.parse(body)
    } catch (err) {
      const failure = err as CommandFailure
      const status = failure.stderr?.match(/HTTP (\d{3})/)?.[1]
      const header = (failure.stdout ?? '').split(/\r?\n\r?\n/)[0]
      const retry = header.match(/^retry-after:\s*(.+)/im)?.[1]?.trim()
      if (status === '429' || (status === '403' && (retry || /rate limit/i.test(failure.stderr ?? '')))) {
        const seconds = Number(retry)
        const retryMs = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retry ?? '') - Date.now()
        const resetMs = Number(header.match(/^x-ratelimit-reset:\s*(\d+)/im)?.[1]) * 1000 - Date.now()
        throw new RetryLater(Math.max(60000, retryMs || 0, resetMs || 0))
      }
      const combined = `${failure.stderr ?? ''}\n${failure.stdout ?? ''}`
      const alreadyExists = status === '422' && /reference already exists/i.test(combined)
      throw Object.assign(Error('GitHub API request failed' + (status ? ' (HTTP ' + status + ')' : '')), {
        status,
        alreadyExists,
      })
    }
  }
  private async verifyIdentity() {
    const user = await this.api('user')
    if (user.login !== this.config.account) throw Error('Dedicated GitHub identity mismatch')
  }
  async verify() {
    await this.verifyIdentity()
    const repo = await this.api('repos/' + this.config.repo)
    if (repo.full_name.toLowerCase() !== this.config.repo.toLowerCase() || repo.permissions?.push !== true)
      throw Error('Repository identity or push permission mismatch')
  }
  async head(branch: string) {
    try {
      return String(
        (
          await this.api(
            'repos/' +
              this.config.repo +
              '/git/ref/heads/' +
              branch.split('/').map(encodeURIComponent).join('/'),
          )
        ).object.sha,
      )
    } catch (e) {
      if ((e as { status?: string }).status === '404') return null
      throw e
    }
  }
  async createBranch(branch: string, baseCommit: string): Promise<CreatedBranch> {
    assertValidBranchName(branch)
    const commit = assertValidCommitSha(baseCommit)
    await this.verify()
    const existing = await this.head(branch)
    if (existing !== null) {
      throw new GitHubBranchError(
        'BRANCH_ALREADY_EXISTS',
        `Remote branch ${branch} already exists`,
        { branch, baseCommit: commit, status: '422' },
      )
    }
    const expectedRef = 'refs/heads/' + branch
    try {
      const created = await this.api('repos/' + this.config.repo + '/git/refs', [
        '--method',
        'POST',
        '-f',
        'ref=' + expectedRef,
        '-f',
        'sha=' + commit,
      ])
      const ref = typeof created?.ref === 'string' ? created.ref : ''
      const sha = typeof created?.object?.sha === 'string' ? created.object.sha : ''
      if (ref !== expectedRef || sha.toLowerCase() !== commit) {
        throw Error('GitHub branch creation response mismatch')
      }
      return { branch, ref, commit: sha.toLowerCase() }
    } catch (err) {
      if (err instanceof GitHubBranchError) throw err
      const failure = err as { status?: string; alreadyExists?: boolean }
      if (failure.alreadyExists) {
        throw new GitHubBranchError(
          'BRANCH_ALREADY_EXISTS',
          `Remote branch ${branch} already exists`,
          { branch, baseCommit: commit, status: '422' },
        )
      }
      if (failure.status === '422') {
        const raced = await this.head(branch).catch(() => null)
        if (raced !== null) {
          throw new GitHubBranchError(
            'BRANCH_ALREADY_EXISTS',
            `Remote branch ${branch} already exists`,
            { branch, baseCommit: commit, status: '422' },
          )
        }
      }
      throw err
    }
  }
  async push(ref: Ref, commit: string) {
    // Disable hooks and use only the bound HTTPS server and specific gh helper.
    const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'"
    const args = [
      '--git-dir=' + ref.gitDir,
      '--work-tree=' + ref.directory,
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'credential.helper=',
      '-c',
      'credential.helper=!' + quote(this.config.gh) + ' auth git-credential',
      '-c',
      'protocol.allow=never',
      '-c',
      'protocol.https.allow=always',
      'push',
      '--no-verify',
      'https://github.com/' + this.config.repo + '.git',
      commit + ':refs/heads/' + ref.branch,
    ]
    try {
      await exec('git', args, { env: this.env, timeout: 90000 })
    } catch {
      throw Error('Ticket push failed; reconcile remote head before retry')
    }
  }
  private parse(p: any): Pull {
    return {
      number: p.number,
      repo: p.base.repo.full_name,
      headRepo: p.head.repo?.full_name ?? '',
      author: p.user.login,
      branch: p.head.ref,
      base: p.base.ref,
      commit: p.head.sha,
      title: p.title,
      body: p.body ?? '',
      draft: p.draft,
      closedAt: p.closed_at,
      merged: Boolean(p.merged_at),
    }
  }
  async lookup(ref: Ref) {
    const q = new URLSearchParams({
      state: 'all',
      head: this.config.repo.split('/')[0] + ':' + ref.branch,
      base: ref.base,
      per_page: '100',
    })
    return (await this.api('repos/' + this.config.repo + '/pulls?' + q)).map((p: unknown) =>
      this.parse(p),
    ) as Pull[]
  }
  async read(n: number) {
    await this.verifyIdentity()
    return this.parse(await this.api('repos/' + this.config.repo + '/pulls/' + n))
  }
  async create(ref: Ref, title: string, body: string, draft: boolean) {
    return this.parse(
      await this.api('repos/' + this.config.repo + '/pulls', [
        '--method',
        'POST',
        '-f',
        'head=' + ref.branch,
        '-f',
        'base=' + ref.base,
        '-f',
        'title=' + title,
        '-f',
        'body=' + body,
        '-F',
        'draft=' + String(draft),
      ]),
    )
  }
  async edit(n: number, title: string, body: string) {
    await this.api('repos/' + this.config.repo + '/pulls/' + n, [
      '--method',
      'PATCH',
      '-f',
      'title=' + title,
      '-f',
      'body=' + body,
    ])
  }
  async ready(n: number) {
    try {
      await exec(this.config.gh, ['pr', 'ready', String(n), '--repo', this.config.repo], {
        env: this.env,
        timeout: 30000,
      })
    } catch {
      throw Error('Cannot confirm PR marked ready')
    }
  }
}
