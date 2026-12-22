import { Hono, type Context } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { requireAuth } from '../middleware/auth'
import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'
import { NAV_LIMITS, isNavId, isSafeIconValue } from '@shared/nav/model'
import { COMMON_FAVICON_PATHS } from '@shared/nav/favicon-paths'
import { NavFaviconSchema, NavIconCaptureSchema } from '@shared/nav/validation'
import { guardedFetch, readGuardedBytes } from './safe-fetch'
import { getNavObject, selectNavStorage } from './storage'
import { withNavWriteLease } from './lease'
import { readBytesWithinLimit } from '../lib/request'
import { deleteNavIcon, getNavFavicon, getNavIcon, insertNavIcon, saveNavFavicon } from './icon-store'

export const navIconRoutes = new Hono<AppBindings>()
navIconRoutes.use('*', requireAuth)
navIconRoutes.use('*', async (c, next) => {
  const path = c.req.path
  if (path.startsWith('/api/nav/icons') || path === '/api/nav/favicon') {
    await withNavWriteLease(c, next)
    return
  }
  await next()
})

const PROBE_BATCH = 8
const PROBE_BUDGET_MS = 20_000

function userId(c: Context<AppBindings>): string {
  const id = c.get('userId') ?? c.get('user')?.id
  if (!id) throw ApiError.unauthenticated()
  return id
}

navIconRoutes.post('/icons', async (c) => {
  const user = userId(c)
  await assertAttemptBudget(() => consumeAttemptBudget(c.env.DB, [
    { key: `nav-icon:${user}`, maxAttempts: 60, windowMs: 60_000 },
  ]))
  const declared = Number(c.req.header('content-length') ?? 0)
  if (declared > NAV_LIMITS.iconBytes + 64 * 1024) throw new ApiError(413, 'payload_too_large', 'Icon is too large')
  const body = await readBytesWithinLimit(c.req.raw.body, NAV_LIMITS.iconBytes + 64 * 1024)
  const form = await new Response(body, { headers: c.req.raw.headers }).formData().catch((error) => {
    console.warn('[inkstone] Navigation icon upload body could not be parsed:', error)
    return null
  })
  const file = form?.get('file')
  if (!(file instanceof File)) throw ApiError.badRequest('A file field is required')
  if (file.size <= 0 || file.size > NAV_LIMITS.iconBytes) throw new ApiError(413, 'payload_too_large', 'Icon is too large')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const icon = await insertNavIcon(c.env, user, bytes, 'upload', null)
  return c.json({ icon })
})

navIconRoutes.post('/icons/capture', async (c) => {
  const user = userId(c)
  await assertAttemptBudget(() => consumeAttemptBudget(c.env.DB, [
    { key: `nav-icon:${user}`, maxAttempts: 60, windowMs: 60_000 },
  ]))
  const raw = await c.req.json().catch(() => null)
  const parsed = NavIconCaptureSchema.safeParse(raw)
  if (!parsed.success) throw ApiError.badRequest('A valid url is required')
  const result = await guardedFetch(parsed.data.url, { method: 'GET', timeoutMs: 8000, maxRedirects: 3 })
  if (result.error) {
    const status = result.error === 'blocked_target' ? 400 : 502
    throw new ApiError(status as 400 | 502, result.error === 'blocked_target' ? 'nav_blocked_target' : 'internal', `Icon fetch failed: ${result.error}`)
  }
  if (!result.response.ok) throw new ApiError(502, 'internal', `Icon fetch failed: HTTP ${result.response.status}`)
  const bytes = await readGuardedBytes(result.response, NAV_LIMITS.capturedIconBytes)
  if (!bytes || !bytes.byteLength) throw new ApiError(413, 'payload_too_large', 'Icon is too large or empty')
  const icon = await insertNavIcon(c.env, user, bytes, 'captured', parsed.data.url)
  return c.json({ icon })
})

/**
 * Find the site's own logo by asking the candidate paths from here instead of from the reader's browser.
 *
 * The client used to walk the whole candidate list with `new Image()`, which meant up to 76 requests
 * straight from the reader to a third-party origin: their IP and browsing exposed, no way to cancel, and —
 * because a browser request never passes the host guard — a free intranet port probe for anyone who typed
 * a private address into the URL field. Doing it here puts every candidate behind the same resolver check
 * and budget as the rest of the outbound surface, and answers in one round trip.
 */
navIconRoutes.post('/icons/probe', async (c) => {
  const user = userId(c)
  const raw = await c.req.json().catch(() => null)
  const parsed = NavIconCaptureSchema.safeParse(raw)
  if (!parsed.success) throw ApiError.badRequest('A valid url is required')
  let origin: string
  try {
    origin = new URL(parsed.data.url).origin
  } catch {
    throw ApiError.badRequest('A valid url is required')
  }
  const candidates = COMMON_FAVICON_PATHS.filter((path) => !path.endsWith('.svg'))
  const probeCost = candidates.length * 3
  await assertAttemptBudget(() => consumeAttemptBudget(c.env.DB, [
    { key: `nav-icon-probe:${user}`, maxAttempts: probeCost * 20, windowMs: 60_000, amount: probeCost },
  ]))
  const deadline = Date.now() + PROBE_BUDGET_MS
  let found: string | null = null
  for (let index = 0; index < candidates.length && !found; index += PROBE_BATCH) {
    if (Date.now() > deadline) break
    const batch = candidates.slice(index, index + PROBE_BATCH).map((path) => `${origin}${path}`)
    const probes = await Promise.all(batch.map(probeCandidate))
    // A refusal is not a miss: answering "no icon found" for a blocked address would let a caller read
    // the guard's decisions as an absence, which is the same oracle the literal check exists to remove.
    if (probes.includes('blocked')) throw new ApiError(400, 'nav_blocked_target', 'That address is not reachable from this deployment')
    found = batch[probes.findIndex((probe) => probe === 'hit')] ?? null
  }
  if (!found) throw new ApiError(404, 'nav_icon_not_found', 'No site icon was found at the usual paths')
  const result = await guardedFetch(found, { method: 'GET', timeoutMs: 8000, maxRedirects: 3 })
  if (result.error || !result.response.ok) {
    throw new ApiError(502, 'internal', `Icon fetch failed: ${result.error ?? `HTTP ${result.response.status}`}`)
  }
  const bytes = await readGuardedBytes(result.response, NAV_LIMITS.capturedIconBytes)
  if (!bytes || !bytes.byteLength) throw new ApiError(413, 'payload_too_large', 'Icon is too large or empty')
  const icon = await insertNavIcon(c.env, user, bytes, 'captured', found)
  const domain = new URL(found).hostname.toLowerCase()
  await saveNavFavicon(c.env, user, domain, icon.url)
  return c.json({ icon })
})

/** HEAD is enough to learn a path exists; most sites answer 404 quickly for the ones that do not. */
async function probeCandidate(url: string): Promise<'hit' | 'miss' | 'blocked'> {
  const result = await guardedFetch(url, { method: 'HEAD', timeoutMs: 4000, maxRedirects: 2 })
  if (result.error === 'blocked_target') return 'blocked'
  if (result.error) return 'miss'
  await result.response.body?.cancel().catch((error) => {
    console.warn('[inkstone] Navigation icon probe response could not be cancelled:', error)
  })
  return result.response.ok ? 'hit' : 'miss'
}

navIconRoutes.get('/icons/:id', async (c) => {
  const id = c.req.param('id')
  if (!isNavId(id)) throw ApiError.notFound('Icon not found')
  const row = await getNavIcon(c.env, userId(c), id)
  if (!row) throw ApiError.notFound('Icon not found')
  const kind = selectNavStorage(c.env)
  if (!kind) throw new ApiError(503, 'storage_unavailable', 'Icon storage is not configured')
  const object = await getNavObject(c.env, kind, row.object_key)
  if (!object) throw ApiError.notFound('Icon not found')
  const headers = new Headers({
    'Content-Type': row.content_type,
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': 'inline',
    'Cache-Control': 'private, max-age=31536000, immutable',
  })
  if (object.size !== null) headers.set('Content-Length', String(object.size))
  if (object.etag) headers.set('ETag', object.etag)
  if (object.etag && c.req.header('if-none-match') === object.etag) {
    headers.delete('Content-Length')
    return new Response(null, { status: 304, headers })
  }
  return new Response(object.body as BodyInit, { headers })
})

navIconRoutes.delete('/icons/:id', async (c) => {
  const id = c.req.param('id')
  if (!isNavId(id)) throw ApiError.notFound('Icon not found')
  await deleteNavIcon(c.env, userId(c), id)
  return c.json({ ok: true })
})

navIconRoutes.get('/favicon', async (c) => {
  const domain = (c.req.query('domain') ?? '').trim().toLowerCase()
  if (!/^[a-z0-9.-]{1,253}$/.test(domain)) throw ApiError.badRequest('Invalid domain')
  const icon = await getNavFavicon(c.env, userId(c), domain)
  return c.json({ icon }, 200, { 'Cache-Control': icon ? 'private, max-age=600' : 'no-store' })
})

navIconRoutes.post('/favicon', async (c) => {
  const raw = await c.req.json().catch(() => null)
  const parsed = NavFaviconSchema.safeParse(raw)
  if (!parsed.success) throw ApiError.badRequest('Invalid favicon cache entry')
  if (!isSafeIconValue(parsed.data.icon)) throw ApiError.badRequest('Unsupported icon')
  await saveNavFavicon(c.env, userId(c), parsed.data.domain.toLowerCase(), parsed.data.icon)
  return c.json({ ok: true })
})
