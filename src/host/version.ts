import { createHash } from 'node:crypto'
import { readdirSync, statSync } from 'node:fs'
import { extname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const DEFAULT_SRC_ROOT = fileURLToPath(new URL('..', import.meta.url))
const TRACKED_EXTS = new Set(['.ts', '.mjs', '.js'])
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git'])

export function computeCodeStamp(srcRoot = DEFAULT_SRC_ROOT): string {
  const override = process.env.ORCH_CODE_STAMP?.trim()
  if (override) return override

  const entries: string[] = []
  const walk = (dir: string) => {
    let items
    try {
      items = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const item of items) {
      if (SKIP_DIRS.has(item.name)) continue
      const full = join(dir, item.name)
      if (item.isDirectory()) {
        walk(full)
      } else if (item.isFile() && TRACKED_EXTS.has(extname(item.name))) {
        try {
          const st = statSync(full)
          entries.push(`${relative(srcRoot, full)}:${st.size}:${Math.floor(st.mtimeMs)}`)
        } catch {
          /* ignore transient file disappearance */
        }
      }
    }
  }

  walk(srcRoot)
  entries.sort()
  return createHash('sha256').update(entries.join('\n')).digest('hex').slice(0, 12)
}

/** Code fingerprint captured once when this Node process booted. */
export const PROCESS_CODE_STAMP = computeCodeStamp()
