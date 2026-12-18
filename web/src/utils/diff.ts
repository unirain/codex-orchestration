export type DiffLineType = 'hunk' | 'ctx' | 'add' | 'del'

export interface ParsedDiffLine {
  key: string
  type: DiffLineType
  oldLine: number | null
  newLine: number | null
  text: string
  anchorLine: number | null
}

export interface SplitDiffRow {
  key: string
  hunkText?: string
  left: { line: number | null; text: string; type: 'ctx' | 'del' | 'empty' }
  right: { line: number | null; text: string; type: 'ctx' | 'add' | 'empty' }
  anchorLine: number | null
  anchorSnippet: string
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/

export function parseUnifiedDiff(patch: string): ParsedDiffLine[] {
  if (!patch) return []
  const rawLines = patch.split(/\r?\n/)
  const out: ParsedDiffLine[] = []
  let oldLine = 0
  let newLine = 0
  let inHunk = false

  for (let idx = 0; idx < rawLines.length; idx++) {
    const line = rawLines[idx]
    if (!inHunk && (line.startsWith('diff --git ') || line.startsWith('index ') || line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('new file ') || line.startsWith('deleted file ') || line.startsWith('similarity ') || line.startsWith('rename '))) {
      continue
    }

    const hunkMatch = HUNK_HEADER_RE.exec(line)
    if (hunkMatch) {
      oldLine = Number(hunkMatch[1])
      newLine = Number(hunkMatch[2])
      inHunk = true
      out.push({
        key: `h-${idx}`,
        type: 'hunk',
        oldLine: null,
        newLine: null,
        text: line,
        anchorLine: null,
      })
      continue
    }

    if (!inHunk) continue
    if (line === '\\ No newline at end of file') continue

    if (line.startsWith('+')) {
      const ln = newLine++
      out.push({
        key: `a-${idx}-${ln}`,
        type: 'add',
        oldLine: null,
        newLine: ln,
        text: line.slice(1),
        anchorLine: ln,
      })
    } else if (line.startsWith('-')) {
      const ln = oldLine++
      out.push({
        key: `d-${idx}-${ln}`,
        type: 'del',
        oldLine: ln,
        newLine: null,
        text: line.slice(1),
        anchorLine: ln,
      })
    } else {
      const o = oldLine++
      const n = newLine++
      const text = line.startsWith(' ') ? line.slice(1) : line
      out.push({
        key: `c-${idx}-${n}`,
        type: 'ctx',
        oldLine: o,
        newLine: n,
        text,
        anchorLine: n,
      })
    }
  }

  return out
}

export function buildSplitDiffRows(lines: ParsedDiffLine[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = []
  let i = 0

  while (i < lines.length) {
    const cur = lines[i]
    if (cur.type === 'hunk') {
      rows.push({
        key: cur.key,
        hunkText: cur.text,
        left: { line: null, text: '', type: 'empty' },
        right: { line: null, text: '', type: 'empty' },
        anchorLine: null,
        anchorSnippet: '',
      })
      i++
      continue
    }

    if (cur.type === 'ctx') {
      rows.push({
        key: cur.key,
        left: { line: cur.oldLine, text: cur.text, type: 'ctx' },
        right: { line: cur.newLine, text: cur.text, type: 'ctx' },
        anchorLine: cur.newLine ?? cur.oldLine,
        anchorSnippet: cur.text,
      })
      i++
      continue
    }

    const dels: ParsedDiffLine[] = []
    while (i < lines.length && lines[i].type === 'del') {
      dels.push(lines[i])
      i++
    }
    const adds: ParsedDiffLine[] = []
    while (i < lines.length && lines[i].type === 'add') {
      adds.push(lines[i])
      i++
    }

    const maxLen = Math.max(dels.length, adds.length)
    for (let j = 0; j < maxLen; j++) {
      const d = dels[j]
      const a = adds[j]
      const anchorLine = a?.newLine ?? d?.oldLine ?? null
      const anchorSnippet = a?.text ?? d?.text ?? ''
      rows.push({
        key: `s-${d?.key ?? 'e'}-${a?.key ?? 'e'}-${j}`,
        left: d
          ? { line: d.oldLine, text: d.text, type: 'del' }
          : { line: null, text: '', type: 'empty' },
        right: a
          ? { line: a.newLine, text: a.text, type: 'add' }
          : { line: null, text: '', type: 'empty' },
        anchorLine,
        anchorSnippet,
      })
    }
  }

  return rows
}
