import DOMPurify from 'dompurify'
import { marked } from 'marked'

const ALLOWED_TAGS = [
  'p',
  'br',
  'strong',
  'b',
  'em',
  'i',
  'code',
  'pre',
  'blockquote',
  'ul',
  'ol',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'a',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'del',
  'span',
]

const ALLOWED_ATTR = ['href', 'title', 'target', 'rel', 'class']

const SAFE_URI_RE = /^(?:https?:|mailto:|\/|#)/i

let hookRegistered = false

function ensurePurifyHook(): void {
  if (hookRegistered) return
  if (typeof DOMPurify?.addHook === 'function') {
    DOMPurify.addHook('afterSanitizeAttributes', (node) => {
      if (node.tagName === 'A') {
        const href = node.getAttribute('href') ?? ''
        const trimmed = href.replace(/[\u0000-\u0020\u007f]+/g, '')
        if (!SAFE_URI_RE.test(trimmed)) {
          node.removeAttribute('href')
        } else {
          node.setAttribute('rel', 'noopener noreferrer')
          node.setAttribute('target', '_blank')
        }
      }
    })
    hookRegistered = true
  }
}

export function renderSafeMarkdown(markdown: string): string {
  if (!markdown) return ''
  ensurePurifyHook()
  const rawHtml = marked.parse(markdown, {
    async: false,
    gfm: true,
    breaks: true,
  }) as string

  const sanitized = DOMPurify.sanitize(rawHtml, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'textarea', 'svg', 'math'],
    FORBID_ATTR: ['style', 'srcdoc', 'formaction'],
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
  })

  return sanitized
}
