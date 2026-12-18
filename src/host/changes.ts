import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import type { Domain } from '../domain.ts'
import type { Workspace } from '../executor/workspace.ts'
import { ticketKey } from '../executor/workspace.ts'
import { sanitizeDetail, sanitizeSummary } from './activity.ts'
import { localGit } from './delivery.ts'
import type { Ref } from './github.ts'

export const MAX_FILE_DIFF_BYTES = 64 * 1024
export const MAX_AGGREGATE_DIFF_BYTES = 256 * 1024

export type WorkspaceChangesState = 'ok' | 'no-git' | 'missing'
export type ChangeFileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'typechange'

export interface ChangeFile {
  path: string
  status: ChangeFileStatus
  additions: number
  deletions: number
  binary: boolean
}

export interface ChangeDiff {
  path: string
  patch: string
  truncated: boolean
  binary: boolean
}

export interface TicketChangesResult {
  ticket: string
  state: WorkspaceChangesState
  baseCommit?: string
  baseBranch?: string
  branch?: string
  baseTree: string | null
  files: ChangeFile[]
  diffs: ChangeDiff[]
  truncated: boolean
}

interface EnvRow {
  directory: string | null
  branch: string | null
  baseBranch: string | null
  baseCommit: string | null
}

interface SavedWorkspace {
  workspace?: Workspace
}

export function headBytes(text: string, limit: number): { text: string; truncated: boolean } {
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length <= limit) return { text, truncated: false }
  let end = Math.max(0, limit)
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--
  return { text: bytes.toString('utf8', 0, end), truncated: true }
}

function mapStatus(code: string): ChangeFileStatus {
  const letter = code.charAt(0).toUpperCase()
  if (letter === 'A') return 'added'
  if (letter === 'D') return 'deleted'
  if (letter === 'R') return 'renamed'
  if (letter === 'T') return 'typechange'
  return 'modified'
}

function isDir(path: string | undefined | null): path is string {
  if (!path || !existsSync(path)) return false
  try {
    return lstatSync(path).isDirectory()
  } catch {
    return false
  }
}

function resolveGitDirFromDotGit(directory: string): string | undefined {
  const dotGit = join(directory, '.git')
  if (!existsSync(dotGit)) return undefined
  try {
    const st = lstatSync(dotGit)
    if (!st.isFile()) return undefined
    const content = readFileSync(dotGit, 'utf8')
    const match = /^gitdir:\s*(.+)$/m.exec(content)
    if (!match) return undefined
    const resolved = resolve(directory, match[1].trim())
    const dirResolved = resolve(directory)
    if (resolved === dirResolved || resolved.startsWith(dirResolved + sep)) return undefined
    return existsSync(resolved) ? resolved : undefined
  } catch {
    return undefined
  }
}

export class ChangesInspector {
  private readonly domain: Domain
  private readonly stateDir: string
  private readonly secrets: () => readonly string[]

  constructor(domain: Domain, stateDir: string, secrets: () => readonly string[] = () => []) {
    this.domain = domain
    this.stateDir = stateDir
    this.secrets = secrets
  }

  private resolveWorkspace(ticketId: string, liveWorkspace?: Workspace): Partial<Workspace> | undefined {
    const envRow = this.domain.db
      .prepare(
        'SELECT directory, branch, baseBranch, baseCommit FROM host_environment WHERE ticket=? ORDER BY seq DESC LIMIT 1',
      )
      .get(ticketId) as unknown as EnvRow | undefined

    let saved: Workspace | undefined
    try {
      const metaPath = join(this.stateDir, 'tickets', ticketKey(ticketId), 'workspace.json')
      if (existsSync(metaPath)) {
        const parsed = JSON.parse(readFileSync(metaPath, 'utf8')) as SavedWorkspace
        if (parsed.workspace?.ticketId === ticketId) saved = parsed.workspace
      }
    } catch {
      /* ignore corrupted metadata */
    }

    const directory = liveWorkspace?.directory ?? envRow?.directory ?? saved?.directory
    if (!directory) return undefined
    const branch = liveWorkspace?.branch ?? envRow?.branch ?? saved?.branch ?? undefined
    const baseBranch = liveWorkspace?.baseBranch ?? envRow?.baseBranch ?? saved?.baseBranch ?? undefined
    const baseCommit = liveWorkspace?.baseCommit ?? envRow?.baseCommit ?? saved?.baseCommit ?? undefined
    let gitDir = liveWorkspace?.gitDir
    if (!gitDir && saved?.directory === directory && saved.gitDir) gitDir = saved.gitDir
    if (!gitDir && isDir(directory)) gitDir = resolveGitDirFromDotGit(directory)

    return { ticketId, directory, branch, baseBranch, baseCommit, gitDir }
  }

  async inspect(
    ticketId: string,
    options: { path?: string; liveWorkspace?: Workspace } = {},
  ): Promise<TicketChangesResult> {
    if (options.path !== undefined) {
      if (typeof options.path !== 'string' || !options.path.trim() || options.path.includes('\0')) {
        throw new Error('Invalid file path')
      }
    }

    const ws = this.resolveWorkspace(ticketId, options.liveWorkspace)
    if (!ws || !isDir(ws.directory)) {
      return {
        ticket: ticketId,
        state: 'missing',
        baseTree: null,
        files: [],
        diffs: [],
        truncated: false,
      }
    }

    const dirResolved = realpathSync(ws.directory)
    if (
      !ws.gitDir ||
      !existsSync(ws.gitDir) ||
      realpathSync(ws.gitDir) === dirResolved ||
      realpathSync(ws.gitDir).startsWith(dirResolved + sep)
    ) {
      return {
        ticket: ticketId,
        state: 'no-git',
        baseTree: null,
        files: [],
        diffs: [],
        truncated: false,
      }
    }

    const ref: Ref = {
      ticket: ticketId,
      directory: dirResolved,
      gitDir: realpathSync(ws.gitDir),
      branch: ws.branch ?? 'HEAD',
      base: ws.baseBranch ?? 'HEAD',
    }

    const tempDir = mkdtempSync(join(this.stateDir, 'changes-idx-'))
    const indexFile = join(tempDir, 'index')
    const secrets = this.secrets()

    try {
      let head: string
      try {
        head = await localGit(ref, ['rev-parse', 'HEAD'])
      } catch {
        return {
          ticket: ticketId,
          state: 'no-git',
          baseTree: null,
          files: [],
          diffs: [],
          truncated: false,
        }
      }

      await localGit(ref, ['read-tree', head], indexFile)
      await localGit(ref, ['add', '--all', '--', '.'], indexFile)
      const baseTree = await localGit(ref, ['write-tree'], indexFile)

      let compareBase = head
      if (ws.baseCommit) {
        try {
          compareBase = await localGit(ref, ['rev-parse', '--verify', ws.baseCommit + '^{commit}'])
        } catch {
          compareBase = head
        }
      } else if (ws.baseBranch) {
        try {
          compareBase = await localGit(ref, ['rev-parse', '--verify', ws.baseBranch + '^{commit}'])
        } catch {
          compareBase = head
        }
      }

      const statusRaw = await localGit(ref, ['diff', '--name-status', '-z', '--no-renames', compareBase, baseTree])
      const numstatRaw = await localGit(ref, ['diff', '--numstat', '-z', '--no-renames', compareBase, baseTree])

      const statsMap = new Map<string, { additions: number; deletions: number; binary: boolean }>()
      if (numstatRaw) {
        for (const record of numstatRaw.split('\0').filter(Boolean)) {
          const parts = record.split('\t')
          if (parts.length < 3) continue
          const [addStr, delStr, ...pathParts] = parts
          const filePath = pathParts.join('\t')
          const binary = addStr === '-' || delStr === '-'
          statsMap.set(filePath, {
            additions: binary ? 0 : Number.parseInt(addStr, 10) || 0,
            deletions: binary ? 0 : Number.parseInt(delStr, 10) || 0,
            binary,
          })
        }
      }

      const files: ChangeFile[] = []
      if (statusRaw) {
        const tokens = statusRaw.split('\0').filter(Boolean)
        for (let i = 0; i + 1 < tokens.length; i += 2) {
          const status = mapStatus(tokens[i])
          const rawPath = tokens[i + 1]
          const stats = statsMap.get(rawPath) ?? { additions: 0, deletions: 0, binary: false }
          files.push({
            path: sanitizeSummary(rawPath, secrets),
            status,
            additions: stats.additions,
            deletions: stats.deletions,
            binary: stats.binary,
          })
        }
      }

      // Keep raw paths paired for git diff invocations when sanitization did not alter path,
      // while preserving exact relative paths for git lookup.
      const rawPaths = new Map<string, string>()
      if (statusRaw) {
        const tokens = statusRaw.split('\0').filter(Boolean)
        for (let i = 0; i + 1 < tokens.length; i += 2) {
          const rawPath = tokens[i + 1]
          rawPaths.set(sanitizeSummary(rawPath, secrets), rawPath)
        }
      }

      const diffs: ChangeDiff[] = []
      let aggregateTruncated = false

      const fetchSingleDiff = async (file: ChangeFile, budget: number): Promise<ChangeDiff> => {
        const gitPath = rawPaths.get(file.path) ?? file.path
        let rawPatch = ''
        let bufferTruncated = false
        try {
          rawPatch = await localGit(ref, ['diff', '--no-color', '--no-ext-diff', compareBase, baseTree, '--', gitPath])
        } catch {
          rawPatch = '[Diff unavailable or exceeded process buffer]'
          bufferTruncated = true
        }
        const cleaned = sanitizeDetail(rawPatch, secrets)
        const bounded = headBytes(cleaned, budget)
        return {
          path: file.path,
          patch: bounded.text,
          truncated: bounded.truncated || bufferTruncated,
          binary: file.binary,
        }
      }

      if (options.path !== undefined) {
        const target = files.find((f) => f.path === options.path || rawPaths.get(f.path) === options.path)
        if (target) {
          const diff = await fetchSingleDiff(target, MAX_FILE_DIFF_BYTES)
          diffs.push(diff)
          aggregateTruncated = diff.truncated
        }
      } else {
        let remaining = MAX_AGGREGATE_DIFF_BYTES
        for (let i = 0; i < files.length; i++) {
          if (remaining <= 0) {
            aggregateTruncated = true
            break
          }
          const file = files[i]
          const budget = Math.min(MAX_FILE_DIFF_BYTES, remaining)
          const diff = await fetchSingleDiff(file, budget)
          const used = Buffer.byteLength(diff.patch, 'utf8')
          remaining -= used
          if (diff.truncated) aggregateTruncated = true
          diffs.push(diff)
          if (remaining <= 0 && i + 1 < files.length) {
            aggregateTruncated = true
            break
          }
        }
      }

      return {
        ticket: ticketId,
        state: 'ok',
        baseCommit: compareBase,
        ...(ws.baseBranch ? { baseBranch: ws.baseBranch } : {}),
        ...(ws.branch ? { branch: ws.branch } : {}),
        baseTree,
        files,
        diffs,
        truncated: aggregateTruncated,
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  }
}
