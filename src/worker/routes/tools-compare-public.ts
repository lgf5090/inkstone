/**
 * The public face of a shared comparison.
 *
 * A shared comparison is a slug and nothing else: `/tc/<slug>` answers a self-contained page, and
 * `/api/tools/compare/public/<slug>/asset/<side>` serves the two files. The page carries no script and
 * no remote resource, so a reader can open it without a session and nothing on it can reach into this
 * deployment.
 */
import { Hono, type Context } from 'hono'
import { COMPARE_KINDS } from '@shared/tools/compare/types'
import { CompareOptionError, computeTextDiff, diffSummaryLine, formatUnifiedPatch } from '@shared/tools/compare/engine'
import { CompareStore } from '../tools/compare/store'
import { checkRateLimit } from '../lib/rate-limit'
import { contentDisposition } from '../lib/http-range'
import type { AppBindings } from '../env'

export const comparePublicRoutes = new Hono<AppBindings>()
export const comparePublicPageRoutes = new Hono<AppBindings>()

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
}

const PALETTE = {
  surface: '#faf9f7',
  ink: '#1f1d1a',
  muted: '#6b6a66',
  rule: '#ddd9d2',
  card: '#fff',
  chipRule: '#d8d4cd',
  codeSurface: '#f2f1ee',
  darkSurface: '#17181a',
  darkInk: '#e8e6e1',
  darkCard: '#1f2124',
  darkRule: '#33363b',
  darkMuted: '#9aa0a6',
  darkCode: '#111214',
} as const

const PUBLIC_STYLE = `
  :root { color-scheme: light dark; }
  body { margin: 0; padding: 24px; font: 14px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; background: ${PALETTE.surface}; color: ${PALETTE.ink}; }
  .wrap { max-width: 1080px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px; }
  h1 { font-size: 22px; margin: 0; }
  .muted { color: ${PALETTE.muted}; font-size: 13px; }
  .card { border: 1px solid ${PALETTE.rule}; border-radius: 10px; padding: 16px; background: ${PALETTE.card}; }
  .stats { display: flex; flex-wrap: wrap; gap: 8px; }
  .pill { border: 1px solid ${PALETTE.chipRule}; border-radius: 999px; padding: 3px 10px; font-size: 12px; }
  pre { overflow: auto; max-height: 70vh; padding: 12px; border-radius: 8px; background: ${PALETTE.codeSurface}; font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; word-break: break-word; }
  .images { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 16px; }
  .images figure { margin: 0; display: flex; flex-direction: column; gap: 8px; }
  .images img { max-width: 100%; height: auto; border-radius: 8px; border: 1px solid ${PALETTE.chipRule}; background: repeating-conic-gradient(#e9e7e2 0 25%, transparent 0 50%) 50% / 16px 16px; }
  figcaption { font-size: 12px; overflow-wrap: anywhere; }
  @media (prefers-color-scheme: dark) { body { background: ${PALETTE.darkSurface}; color: ${PALETTE.darkInk}; } .card { background: ${PALETTE.darkCard}; border-color: ${PALETTE.darkRule}; } .muted { color: ${PALETTE.darkMuted}; } pre { background: ${PALETTE.darkCode}; } }
`

/** A shared text comparison this large is summarized instead of diffed on the public page. */
const PUBLIC_TEXT_LIMIT = 1024 * 1024

const PUBLIC_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/avif'])

function isRegexRefusal(err: unknown): boolean {
  if (!(err instanceof CompareOptionError)) return false
  return err.message === 'Invalid regular expression' || err.message.includes('too complex')
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const KIND_LABELS: Readonly<Record<(typeof COMPARE_KINDS)[number], string>> = {
  text: 'Text comparison',
  dir: 'Directory comparison',
  image: 'Image comparison',
  binary: 'Binary comparison',
}

function kindLabel(kind: string): string {
  return (COMPARE_KINDS as readonly string[]).includes(kind) ? KIND_LABELS[kind as (typeof COMPARE_KINDS)[number]] : 'Comparison'
}

function prefersChinese(acceptLanguage: string | undefined): boolean {
  return Boolean(acceptLanguage && /(^|,)\s*zh/i.test(acceptLanguage))
}

function htmlShell(title: string, body: string, acceptLanguage?: string): string {
  const lang = prefersChinese(acceptLanguage) ? 'zh-CN' : 'en'
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>${PUBLIC_STYLE}</style>
</head>
<body><div class="wrap">${body}</div></body>
</html>`
}

function notFoundPage(): string {
  return htmlShell('Comparison not found', '<h1>Comparison not found</h1><p class="muted">This share link was revoked, expired or never existed.</p>')
}

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS },
  })
}

function tooManyRequests(retryAfterSec: number): Response {
  return new Response('Too many requests. Try again shortly.', {
    status: 429,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': String(retryAfterSec), ...SECURITY_HEADERS },
  })
}

function clientIp(c: Context<AppBindings>): string {
  return c.req.header('cf-connecting-ip') ?? c.req.header('x-real-ip') ?? 'anonymous'
}

function decodeText(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
  } catch {
    return null
  }
}

comparePublicPageRoutes.get('/:slug', async (c: Context<AppBindings>) => {
  const limit = checkRateLimit(`compare-public:${clientIp(c)}`, 60, 60_000)
  if (!limit.ok) return tooManyRequests(limit.retryAfterSec)
  const shared = await CompareStore.findSharedProject(c.env.DB, c.req.param('slug') ?? '')
  if (!shared) return htmlResponse(notFoundPage(), 404)
  const { project, left, right } = shared
  const acceptLanguage = c.req.header('Accept-Language')
  const render = (body: string, status = 200) => htmlResponse(htmlShell(project.name, body, acceptLanguage), status)

  const header = `<header><h1>${escapeHtml(project.name)}</h1>
    <p class="muted">${escapeHtml(kindLabel(project.kind))} · shared comparison${
      left ? ` · ${escapeHtml(left.filename)}` : ''
    }${right ? ` ↔ ${escapeHtml(right.filename)}` : ''}</p></header>`

  if (project.kind === 'text' || project.kind === 'image') {
    if (!left || !right) return htmlResponse(notFoundPage(), 404)
  }

  let body = ''
  switch (project.kind) {
    case 'text': {
      if (!left || !right) return htmlResponse(notFoundPage(), 404)
      const tooLarge = left.size > PUBLIC_TEXT_LIMIT || right.size > PUBLIC_TEXT_LIMIT
      if (tooLarge) {
        body = `${header}<section class="card"><p>These files are too large to render a patch on a public page.</p>
          <p class="muted">${escapeHtml(left.filename)} · ${left.size} bytes · ${escapeHtml(right.filename)} · ${right.size} bytes</p></section>`
        break
      }
      const [leftObject, rightObject] = await Promise.all([
        c.env.FILES?.get(left.r2_key),
        c.env.FILES?.get(right.r2_key),
      ])
      if (!leftObject || !rightObject) return htmlResponse(notFoundPage(), 404)
      const leftText = decodeText(new Uint8Array(await leftObject.arrayBuffer()))
      const rightText = decodeText(new Uint8Array(await rightObject.arrayBuffer()))
      if (leftText === null || rightText === null) {
        body = `${header}<section class="card"><p>One of these files is not valid UTF-8 text, so no patch can be rendered here.</p></section>`
        break
      }
      let diff
      let note = ''
      try {
        diff = computeTextDiff(leftText, rightText, project.options)
      } catch (err) {
        if (isRegexRefusal(err)) {
          diff = computeTextDiff(leftText, rightText, { ...project.options, ignoreRegex: '' })
          note = '<p class="muted">The saved ignore pattern could not be applied; this patch ignores it.</p>'
        } else if (err instanceof CompareOptionError) {
          body = `${header}<section class="card"><p>This comparison could not be rendered: ${escapeHtml(err.message)}.</p></section>`
          break
        } else {
          throw err
        }
      }
      const patch = formatUnifiedPatch(diff, left.filename, right.filename)
      body = `${header}<section class="card"><div class="stats">
        <span class="pill">${diff.stats.added} added</span>
        <span class="pill">${diff.stats.removed} removed</span>
        <span class="pill">${diff.stats.changed} changed</span>
        <span class="pill">${diff.stats.changedBlocks} blocks</span>
        <span class="pill">${diff.stats.same} unchanged</span>
        </div><p class="muted">${escapeHtml(diffSummaryLine(diff.stats))}</p>${note}</section>
        <section class="card"><pre>${escapeHtml(patch || 'The two files are identical.')}</pre></section>`
      break
    }
    case 'image': {
      if (!left || !right) return htmlResponse(notFoundPage(), 404)
      const slug = encodeURIComponent(project.share_slug ?? '')
      body = `${header}<section class="images">
        <figure><img src="/api/tools/compare/public/${slug}/asset/left" alt="Left image"><figcaption>${escapeHtml(left.filename)}</figcaption></figure>
        <figure><img src="/api/tools/compare/public/${slug}/asset/right" alt="Right image"><figcaption>${escapeHtml(right.filename)}</figcaption></figure>
        </section>`
      break
    }
    case 'binary': {
      body = `${header}<section class="card"><p>${escapeHtml(left?.filename ?? 'Left')} · ${left?.size ?? 0} bytes · <code>${escapeHtml(left?.sha256 ?? '—')}</code></p>
        <p>${escapeHtml(right?.filename ?? 'Right')} · ${right?.size ?? 0} bytes · <code>${escapeHtml(right?.sha256 ?? '—')}</code></p>
        <p class="muted">${left?.sha256 === right?.sha256 ? 'Identical bytes' : 'Different bytes'}</p></section>`
      break
    }
    case 'dir': {
      const counts = project.summary.dirCounts
      body = `${header}<section class="card"><div class="stats">
        <span class="pill">same ${counts?.same ?? 0}</span>
        <span class="pill">different ${counts?.different ?? 0}</span>
        <span class="pill">left only ${counts?.leftOnly ?? 0}</span>
        <span class="pill">right only ${counts?.rightOnly ?? 0}</span>
        </div><p class="muted">Directory comparison shared as a summary.</p></section>`
      break
    }
    default:
      return htmlResponse(notFoundPage(), 404)
  }

  return render(body)
})

comparePublicRoutes.get('/public/:slug/asset/:side', async (c) => {
  const limit = checkRateLimit(`compare-public-asset:${clientIp(c)}`, 120, 60_000)
  if (!limit.ok) return tooManyRequests(limit.retryAfterSec)
  const side = c.req.param('side')
  if (side !== 'left' && side !== 'right') return new Response('Not found', { status: 404 })
  const asset = await CompareStore.sharedAsset(c.env.DB, c.req.param('slug') ?? '', side)
  if (!asset) return new Response('Not found', { status: 404 })
  const object = await c.env.FILES?.get(asset.r2_key)
  if (!object) return new Response('Not found', { status: 404 })
  const safeType = PUBLIC_IMAGE_MIMES.has(asset.mime) ? asset.mime : 'application/octet-stream'
  return new Response(object.body, {
    headers: {
      'Content-Type': safeType,
      'Content-Length': String(object.size),
      'Content-Disposition': contentDisposition(safeType, asset.filename),
      'Cache-Control': 'private, no-store',
      ...SECURITY_HEADERS,
    },
  })
})