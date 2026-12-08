import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'
import { sanitizedElement } from '../../../../lib/sanitized-dom'

/**
 * The request description is Markdown, and the editor's hint says so.
 *
 * This is deliberately not the note renderer: a description is documentation attached to a request,
 * so it gets headings, lists, code, tables and links, and nothing that needs a vault behind it. Raw
 * HTML is off, and the result is sanitized again — the description is imported with a workspace, so
 * it arrives from a file the reader may not have written.
 */
const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true,
  typographer: false,
})

const ALLOWED_TAGS = [
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'code', 'hr', 'br',
  'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'a', 'strong', 'em',
  'del', 's', 'img', 'span',
]

const ALLOWED_ATTR = ['href', 'title', 'target', 'rel', 'src', 'alt', 'loading', 'referrerpolicy', 'align']

const EXTERNAL_URL = /^(?:https?:|mailto:)/i
const IMAGE_URL = /^https?:/i

export function renderRequestDescription(source: string): string {
  if (!source.trim()) return ''
  const clean = DOMPurify.sanitize(md.render(source), {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button'],
    KEEP_CONTENT: true,
  })
  if (typeof document === 'undefined') return clean
  const root = sanitizedElement(clean)

  for (const link of Array.from(root.querySelectorAll('a'))) {
    const href = link.getAttribute('href') ?? ''
    // A relative or scheme-less target would navigate the app itself away from the workspace; only a
    // destination the reader can recognise is left clickable.
    if (!EXTERNAL_URL.test(href)) {
      link.removeAttribute('href')
      continue
    }
    link.setAttribute('target', '_blank')
    link.setAttribute('rel', 'noopener noreferrer')
  }

  for (const image of Array.from(root.querySelectorAll('img'))) {
    const src = image.getAttribute('src') ?? ''
    if (!IMAGE_URL.test(src)) {
      image.remove()
      continue
    }
    image.setAttribute('loading', 'lazy')
    image.setAttribute('referrerpolicy', 'no-referrer')
  }

  return root.innerHTML
}
