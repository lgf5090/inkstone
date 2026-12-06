/**
 * `/api/cloudflare/browser-render` — one URL, one rendering mode.
 *
 * The response is the render itself (a data URL, HTML, Markdown or a link list) with the browser
 * time it cost. Every refusal is an `ApiError`: the client's ordinary error path already shows the
 * sentence and the status, and a second envelope would only give it two shapes to read.
 */
import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { createAuditLog } from '../../cloudflare/audit'
import { accountHasFeature, loadAccount } from '../../cloudflare/accounts'
import { cfFetch } from '../../cloudflare/cf-api'
import {
  renderWithFailover,
  RENDER_BROWSERS,
  RENDER_MODES,
  type RenderBrowser,
  type RenderMode,
} from '../../cloudflare/browser-render'

export const browserRenderRouter = new Hono<AppBindings>()

const SNAPSHOT_FORMATS = new Set(['content', 'screenshot', 'markdown', 'accessibilityTree'])
const CRAWL_FORMATS = new Set(['html', 'markdown', 'json'])
const JOB_ID = /^[A-Za-z0-9_-]{1,128}$/

browserRenderRouter.post('/', async (c) => {
  const userId = c.get('userId')
  const body = await c.req.json().catch(() => null) as {
    url?: unknown
    mode?: unknown
    browser?: unknown
    accountId?: unknown
    prompt?: unknown
    schema?: unknown
    selectors?: unknown
    formats?: unknown
    limit?: unknown
    depth?: unknown
  } | null
  const url = typeof body?.url === 'string' ? body.url.trim() : ''
  if (!url) throw ApiError.badRequest('A URL is required')
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw ApiError.badRequest('That URL is not a valid address')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw ApiError.badRequest('Only http and https addresses can be rendered')
  }

  const mode = (body?.mode ?? 'screenshot') as RenderMode
  if (!RENDER_MODES.includes(mode)) {
    throw ApiError.badRequest(`Unknown rendering mode: ${String(body?.mode)}`)
  }
  const browser = (body?.browser ?? 'chrome') as RenderBrowser
  if (!RENDER_BROWSERS.includes(browser)) {
    throw ApiError.badRequest(`Unknown browser engine: ${String(body?.browser)}`)
  }
  const accountId = typeof body?.accountId === 'string' && body.accountId ? body.accountId : undefined

  let schema: Record<string, unknown> | undefined
  if (mode === 'json') {
    if (body?.schema !== undefined) {
      if (!body.schema || typeof body.schema !== 'object' || Array.isArray(body.schema)) {
        throw ApiError.badRequest('schema must be a JSON object')
      }
      if (JSON.stringify(body.schema).length > 64 * 1024) throw ApiError.badRequest('schema is too large')
      schema = body.schema as Record<string, unknown>
    }
    if ((typeof body?.prompt !== 'string' || !body.prompt.trim()) && !schema) {
      throw ApiError.badRequest('A prompt or schema is required for JSON extraction')
    }
  }
  let selectors: string[] | undefined
  if (mode === 'scrape') {
    if (!Array.isArray(body?.selectors) || body.selectors.length === 0 || body.selectors.length > 20) {
      throw ApiError.badRequest('selectors must be an array of 1 to 20 selectors')
    }
    selectors = body.selectors.map((selector) => {
      if (typeof selector !== 'string' || !selector.trim() || selector.length > 512) {
        throw ApiError.badRequest('Each selector must be a non-empty string of at most 512 characters')
      }
      return selector.trim()
    })
  }
  let formats: string[] | undefined
  if (mode === 'snapshot' || mode === 'crawl') {
    if (body?.formats !== undefined) {
      if (!Array.isArray(body.formats)) throw ApiError.badRequest('formats must be an array')
      const allowed = mode === 'snapshot' ? SNAPSHOT_FORMATS : CRAWL_FORMATS
      formats = body.formats.map((format) => {
        if (typeof format !== 'string' || !allowed.has(format)) {
          throw ApiError.badRequest(`Unsupported format for ${mode}: ${String(format)}`)
        }
        return format
      })
    }
  }
  const limit = mode === 'crawl' && body?.limit !== undefined ? Number(body.limit) : undefined
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 500)) {
    throw ApiError.badRequest('limit must be an integer between 1 and 500')
  }
  const depth = mode === 'crawl' && body?.depth !== undefined ? Number(body.depth) : undefined
  if (depth !== undefined && (!Number.isInteger(depth) || depth < 0 || depth > 10)) {
    throw ApiError.badRequest('depth must be an integer between 0 and 10')
  }

  const outcome = await renderWithFailover(c.env, userId, {
    url,
    mode,
    browser,
    accountId,
    ...(typeof body?.prompt === 'string' && body.prompt.trim() ? { prompt: body.prompt.trim().slice(0, 4096) } : {}),
    ...(schema ? { schema } : {}),
    ...(selectors ? { selectors } : {}),
    ...(formats ? { formats } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(depth !== undefined ? { depth } : {}),
  })
  await createAuditLog(
    c.env,
    userId,
    outcome.accountId,
    'browser_render',
    url,
    `mode=${mode} browser=${browser} ${Math.round(outcome.result.browserMsUsed)}ms`,
    'success',
  )
  return c.json({ ...outcome.result, accountId: outcome.accountId })
})

browserRenderRouter.get('/crawl/:jobId', async (c) => {
  const userId = c.get('userId')
  const jobId = c.req.param('jobId')
  if (!JOB_ID.test(jobId)) throw ApiError.badRequest('Invalid crawl job id')
  const accountId = c.req.query('accountId') ?? ''
  if (!accountId) throw ApiError.badRequest('accountId is required to read a crawl job')
  const account = await loadAccount(c.env, userId, accountId)
  if (!accountHasFeature(account.row, 'browser_render')) {
    throw ApiError.badRequest('That account does not have browser rendering enabled')
  }
  const cfAccountId = account.row.cf_account_id
  if (!cfAccountId) throw ApiError.badRequest('That account has no Cloudflare account id yet')
  const body = await cfFetch<{ result?: unknown }>(
    account.auth,
    `/accounts/${cfAccountId}/browser-rendering/crawl/${encodeURIComponent(jobId)}`,
    { timeoutMs: 60_000 },
  )
  return c.json({ result: body.result ?? body })
})
