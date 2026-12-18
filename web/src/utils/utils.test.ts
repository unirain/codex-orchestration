import { describe, expect, it } from 'vitest'
import { buildSplitDiffRows, parseUnifiedDiff } from './diff.ts'
import { renderSafeMarkdown } from './markdown.ts'

describe('markdown XSS sanitization (SEC-004)', () => {
  it('strips script tags, inline event handlers, and dangerous javascript/vbscript URIs', () => {
    const malicious = [
      '正常文本 **加粗**',
      '<script>window.__xss = 1; alert(1)</script>',
      '<img src="x" onerror="alert(2)" />',
      '[恶意链接](javascript:alert(3))',
      '[VB链接](vbscript:msgbox(4))',
      '[Data链接](data:text/html,<script>alert(5)</script>)',
      '[安全链接](https://example.com/docs)',
    ].join('\n\n')

    const html = renderSafeMarkdown(malicious)
    expect(html).toContain('<strong>加粗</strong>')
    expect(html).not.toMatch(/<script/i)
    expect(html).not.toMatch(/onerror/i)
    expect(html).not.toMatch(/javascript:/i)
    expect(html).not.toMatch(/vbscript:/i)
    expect(html).not.toMatch(/data:text\/html/i)
    expect(html).toContain('href="https://example.com/docs"')
    expect(html).toContain('rel="noopener noreferrer"')
  })
})

describe('unified and split diff parser', () => {
  it('parses unified diff lines and builds aligned split rows', () => {
    const patch = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -10,3 +10,3 @@',
      ' const a = 1',
      '-const b = 2',
      '+const b = 3',
      ' return a + b',
    ].join('\n')

    const parsed = parseUnifiedDiff(patch)
    expect(parsed).toHaveLength(5)
    expect(parsed[0].type).toBe('hunk')
    expect(parsed[1]).toMatchObject({ type: 'ctx', oldLine: 10, newLine: 10, text: 'const a = 1' })
    expect(parsed[2]).toMatchObject({ type: 'del', oldLine: 11, newLine: null, text: 'const b = 2' })
    expect(parsed[3]).toMatchObject({ type: 'add', oldLine: null, newLine: 11, text: 'const b = 3' })

    const split = buildSplitDiffRows(parsed)
    expect(split).toHaveLength(4)
    expect(split[2].left).toMatchObject({ line: 11, type: 'del', text: 'const b = 2' })
    expect(split[2].right).toMatchObject({ line: 11, type: 'add', text: 'const b = 3' })
  })
})
