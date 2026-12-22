import { useEffect, useMemo, useRef, useState } from 'react'
import type { EmailAttachment } from '@shared/email/model'
import { textToEmailHtml } from '@shared/email/format'
import { t } from '../../lib/i18n'
import { useThemeDark } from '../../lib/hooks'
import { useSession } from '../../store/session'
import { Button } from '../../components/primitives'
import { sanitizeEmailHtml } from './email-markdown'
import { rewriteEmailCidSources } from './format'

const MIN_HEIGHT = 96
const MAX_HEIGHT = 20_000
const HTML_TAG = /<[a-z][\s\S]*>/i
const REMOTE_IMAGE_URL_RE = /^(?:https?:)?\/\//i
const REMOTE_SRCSET_URL_RE = /(^|,)\s*((?:https?:)?\/\/[^\s,]+)(\s+[^,]*)?/i
const REMOTE_SRCSET_REWRITE_RE = /(^|,)(\s*)((?:https?:)?\/\/[^\s,]+)(\s+[^,]+)?/gi
const IMAGE_PROXY_PATH = '/api/email/images?url='
const BLOCKED_IMAGE_SRC = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
/** Same-origin proxy and local data only: printing never loads a sender's URL directly. */
export const EMAIL_DOCUMENT_IMAGE_SOURCES = "'self' data: blob:"
const QUOTED_MIN_CHARS = 200
const QUOTE_MARKER_RE = /^-{2,}\s*(?:forwarded|original) message/i

/** A long quoted tail is folded behind `<details>`, which needs no script inside the sandbox. */
export function foldEmailQuote(html: string): string {
  if (typeof document === 'undefined' || !html) return html
  const template = document.createElement('template')
  template.innerHTML = html
  const container = template.content
  const children = [...container.children]
  let start = -1
  for (let index = children.length - 1; index >= 0; index -= 1) {
    if (children[index]!.tagName === 'BLOCKQUOTE') {
      start = index
      break
    }
  }
  if (start < 0) {
    start = children.findIndex((node) => QUOTE_MARKER_RE.test((node.textContent ?? '').trim()))
  }
  if (start < 0) return html
  const quoted = children.slice(start)
  const quotedChars = quoted.reduce((count, node) => count + (node.textContent ?? '').length, 0)
  if (quotedChars < QUOTED_MIN_CHARS) return html

  const details = document.createElement('details')
  details.className = 'email-quote'
  const summary = document.createElement('summary')
  summary.textContent = t('email.detail.quote_hidden')
  const body = document.createElement('div')
  body.className = 'email-quote-body'
  for (const node of quoted) {
    node.remove()
    body.appendChild(node)
  }
  details.appendChild(summary)
  details.appendChild(body)
  container.appendChild(details)
  return template.innerHTML
}

function parseEmailHtml(html: string): Document | null {
  if (typeof DOMParser === 'undefined') return null
  return new DOMParser().parseFromString(html, 'text/html')
}

function remoteImageTarget(url: string): string {
  const trimmed = url.trim()
  return trimmed.startsWith('//') ? `https:${trimmed}` : trimmed
}

function proxyImageUrl(url: string): string {
  return `${IMAGE_PROXY_PATH}${encodeURIComponent(remoteImageTarget(url))}`
}

function hasRemoteSrcset(srcset: string): boolean {
  return REMOTE_SRCSET_URL_RE.test(srcset)
}

function rewriteRemoteSrcset(srcset: string): string {
  return srcset.replace(
    REMOTE_SRCSET_REWRITE_RE,
    (_match, lead: string, gap: string, url: string, descriptor = '') =>
      `${lead}${gap}${proxyImageUrl(url)}${descriptor}`,
  )
}

/** True when the message contains a remote image in `src` or `srcset`, regardless of quoting or case. */
export function emailHasRemoteImages(html: string): boolean {
  const doc = parseEmailHtml(html)
  if (!doc) {
    return /<img\b[^>]*(?:\bsrc\s*=\s*["']?\s*(?:https?:)?\/\/|\bsrcset\s*=\s*["'][^"']*(?:https?:)?\/\/)/i.test(html)
  }
  for (const image of doc.querySelectorAll('img')) {
    const src = image.getAttribute('src')
    if (src && REMOTE_IMAGE_URL_RE.test(src.trim())) return true
    const srcset = image.getAttribute('srcset')
    if (srcset && hasRemoteSrcset(srcset)) return true
  }
  return false
}

/** Apply the reader's policy: proxy authorized images, replace blocked remote images locally. */
export function applyEmailRemoteImagePolicy(html: string, loadRemoteImages: boolean): string {
  const doc = parseEmailHtml(html)
  if (!doc) return html
  for (const image of doc.querySelectorAll('img')) {
    const src = image.getAttribute('src')
    if (src && REMOTE_IMAGE_URL_RE.test(src.trim())) {
      image.setAttribute('src', loadRemoteImages ? proxyImageUrl(src) : BLOCKED_IMAGE_SRC)
    }
    const srcset = image.getAttribute('srcset')
    if (!srcset) continue
    if (!loadRemoteImages) {
      image.removeAttribute('srcset')
    } else if (hasRemoteSrcset(srcset)) {
      image.setAttribute('srcset', rewriteRemoteSrcset(srcset))
    }
  }
  return doc.body.innerHTML
}

export interface EmailReadingTheme {
  dark: boolean
  background: string
  text: string
  secondary: string
  tertiary: string
  border: string
  accent: string
  inset: string
  font: string
  mono: string
  width: string
  size: string
  line: string
}

const LIGHT_FALLBACK = {
  background: '#ffffff',
  text: '#1f2328',
  secondary: '#57606a',
  tertiary: '#6e7781',
  border: '#d8dee4',
  accent: '#0b6bcb',
  inset: '#f6f8fa',
}

const DARK_FALLBACK = {
  background: '#1b1d1f',
  text: '#e6e6e3',
  secondary: '#b7bcc2',
  tertiary: '#8d949c',
  border: '#33383d',
  accent: '#7aa2f7',
  inset: '#232629',
}

function token(style: CSSStyleDeclaration, name: string, fallback: string): string {
  return style.getPropertyValue(name).trim() || fallback
}

export function readingTheme(dark: boolean): EmailReadingTheme {
  const fallback = dark ? DARK_FALLBACK : LIGHT_FALLBACK
  if (typeof window === 'undefined') {
    return {
      dark,
      ...fallback,
      font: 'system-ui, -apple-system, "Segoe UI", sans-serif',
      mono: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      width: '72ch',
      size: '16px',
      line: '1.65',
    }
  }
  const style = getComputedStyle(document.documentElement)
  return {
    dark,
    background: token(style, '--bg-surface', fallback.background),
    text: token(style, '--text-primary', fallback.text),
    secondary: token(style, '--text-secondary', fallback.secondary),
    tertiary: token(style, '--text-tertiary', fallback.tertiary),
    border: token(style, '--border-subtle', fallback.border),
    accent: token(style, '--accent', fallback.accent),
    inset: token(style, '--bg-inset', fallback.inset),
    font: token(style, '--font-ui', 'system-ui, -apple-system, "Segoe UI", sans-serif'),
    mono: token(style, '--font-mono', 'ui-monospace, SFMono-Regular, Menlo, monospace'),
    width: token(style, '--prose-width', '72ch'),
    size: token(style, '--prose-size', '16px'),
    line: token(style, '--prose-line', '1.65'),
  }
}

function readingStyle(theme: EmailReadingTheme): string {
  return [
    `:root{color-scheme:${theme.dark ? 'dark' : 'light'}}`,
    `html,body{margin:0;padding:0;background:${theme.background};color:${theme.text}}`,
    `body{font-family:${theme.font};font-size:${theme.size};line-height:${theme.line};overflow-wrap:anywhere}`,
    `.email-reading{box-sizing:border-box;max-width:${theme.width};margin:0 auto;padding:16px 20px 24px;overflow-x:auto}`,
    '.email-reading>:first-child{margin-top:0}',
    '.email-reading>:last-child{margin-bottom:0}',
    '.email-reading p{margin:0 0 0.72em;text-wrap:pretty}',
    '.email-reading h1,.email-reading h2,.email-reading h3,.email-reading h4,.email-reading h5,.email-reading h6{margin:1.45em 0 0.44em;font-weight:600;line-height:1.3;color:inherit}',
    '.email-reading h1{font-size:1.65em}.email-reading h2{font-size:1.4em}.email-reading h3{font-size:1.2em}',
    '.email-reading h4,.email-reading h5,.email-reading h6{font-size:1em}',
    '.email-reading ul,.email-reading ol{margin:0 0 0.72em;padding-left:1.5em}',
    '.email-reading li+li{margin-top:0.18em}',
    `.email-reading blockquote{margin:1em 0;padding-left:1em;border-left:3px solid ${theme.border};color:${theme.secondary}}`,
    `.email-quote{margin:1em 0}`,
    `.email-quote summary{cursor:pointer;color:${theme.secondary};font-size:0.9em;padding:2px 0;list-style-position:inside}`,
    `.email-quote[open] summary{margin-bottom:0.6em}`,
    `.email-quote-body blockquote{margin-top:0}`,
    `.email-reading a{color:${theme.accent};text-decoration:underline;text-underline-offset:2px}`,
    `.email-reading code{font-family:${theme.mono};font-size:0.9em;background:${theme.inset};padding:0.12em 0.32em;border-radius:4px}`,
    `.email-reading pre{margin:1em 0;padding:12px;background:${theme.inset};border:1px solid ${theme.border};border-radius:8px;white-space:pre-wrap;overflow-x:auto}`,
    '.email-reading pre code{background:none;padding:0}',
    '.email-reading table{max-width:100%;border-collapse:collapse;margin:1em 0;font-size:0.92em}',
    `.email-reading th,.email-reading td{border:1px solid ${theme.border};padding:6px 8px;text-align:left;vertical-align:top}`,
    `.email-reading hr{margin:1.5em 0;border:0;border-top:1px solid ${theme.border}}`,
    '.email-reading img{max-width:100%;height:auto;border-radius:4px}',
    `.email-reading mark{background:${theme.inset};color:inherit}`,
  ].join('')
}

export function buildEmailDocument(
  body: string,
  attachments: readonly EmailAttachment[],
  subject: string,
  theme: EmailReadingTheme,
  options: { loadRemoteImages?: boolean } = {},
): string {
  const source = HTML_TAG.test(body) ? body : textToEmailHtml(body)
  const rewritten = rewriteEmailCidSources(source, attachments)
  const allowed = applyEmailRemoteImagePolicy(rewritten, Boolean(options.loadRemoteImages))
  const sanitized = sanitizeEmailHtml(allowed) || `<p>${t('email.detail.empty_body')}</p>`
  const content = foldEmailQuote(sanitized)
  const imageSources = EMAIL_DOCUMENT_IMAGE_SOURCES
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    '<meta name="referrer" content="no-referrer">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${imageSources}; style-src 'unsafe-inline'; script-src 'none'; font-src data:; media-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'">`,
    `<title>${escapeHtml(subject)}</title>`,
    `<style>${readingStyle(theme)}</style>`,
    `</head><body><div class="email-reading">${content}</div></body></html>`,
  ].join('')
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function EmailFrame({ body, attachments, subject, trustRemoteImages = false, onTrustSender }: {
  body: string
  attachments: readonly EmailAttachment[]
  subject: string
  trustRemoteImages?: boolean
  onTrustSender?: () => void
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(MIN_HEIGHT)
  const [loadRemoteImages, setLoadRemoteImages] = useState(trustRemoteImages)
  const dark = useThemeDark()
  const appearance = useSession((state) => state.settings.appearance)
  const hasRemoteImages = useMemo(
    () => emailHasRemoteImages(rewriteEmailCidSources(body, attachments)),
    [attachments, body],
  )
  const document = useMemo(
    () => buildEmailDocument(body, attachments, subject, readingTheme(dark), { loadRemoteImages }),
    [attachments, body, dark, loadRemoteImages, subject, appearance.proseFont, appearance.proseLineHeight, appearance.proseSize, appearance.proseWidth],
  )

  useEffect(() => {
    setLoadRemoteImages(trustRemoteImages)
  }, [body, attachments, trustRemoteImages])

  useEffect(() => {
    setHeight(MIN_HEIGHT)
  }, [document])

  useEffect(() => {
    const iframe = frame.current
    if (!iframe) return
    let observer: ResizeObserver | null = null
    let timers: number[] = []
    let contentWindow: Window | null = null
    const measure = (): void => {
      const doc = iframe.contentDocument
      if (!doc?.documentElement) return
      const next = Math.max(
        doc.documentElement.scrollHeight,
        doc.body?.scrollHeight ?? 0,
        doc.body?.offsetHeight ?? 0,
      )
      if (!Number.isFinite(next)) return
      setHeight(Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.round(next))))
    }
    const attach = (): void => {
      measure()
      for (const timer of timers) window.clearTimeout(timer)
      timers = [250, 1000, 2500].map((delay) => window.setTimeout(measure, delay))
      contentWindow?.removeEventListener?.('load', measure, true)
      contentWindow = iframe.contentWindow
      contentWindow?.addEventListener?.('load', measure, true)
      const doc = iframe.contentDocument
      if (!doc?.documentElement || typeof ResizeObserver !== 'function') return
      observer?.disconnect()
      observer = new ResizeObserver(measure)
      if (doc.body) observer.observe(doc.body)
      observer.observe(doc.documentElement)
      for (const image of doc.images) image.addEventListener('load', measure)
    }
    iframe.addEventListener('load', attach)
    attach()
    window.addEventListener('resize', measure)
    return () => {
      iframe.removeEventListener('load', attach)
      window.removeEventListener('resize', measure)
      contentWindow?.removeEventListener?.('load', measure, true)
      for (const timer of timers) window.clearTimeout(timer)
      observer?.disconnect()
    }
  }, [document])

  return (
    <div className="space-y-2">
      {hasRemoteImages && !loadRemoteImages && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-2 text-[length:var(--text-12)] text-[var(--text-secondary)]">
          <span>{t('email.detail.remote_images_blocked')}</span>
          <span className="flex items-center gap-1.5">
            {onTrustSender && (
              <Button size="sm" variant="ghost" onClick={onTrustSender}>
                {t('email.detail.trust_sender')}
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={() => setLoadRemoteImages(true)}>
              {t('email.detail.load_remote_images')}
            </Button>
          </span>
        </div>
      )}
      <iframe
        ref={frame}
        title={t('email.a11y.message_body', { subject })}
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        srcDoc={document}
        className="email-frame email-frame-auto"
        style={{ height }}
      />
    </div>
  )
}
