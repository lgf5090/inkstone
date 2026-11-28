import { Hono, type Context } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { requireAuth } from '../middleware/auth'
import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'
import { newId } from '../lib/id'
import { hasExpectedImageSignature, readImageSize } from '../lib/image'
import { NAV_LIMITS, isNavId, isSafeIconValue, type NavBackupIcon } from '@shared/nav/model'
import { COMMON_FAVICON_PATHS } from '@shared/nav/favicon-paths'
import { NavFaviconSchema, NavIconCaptureSchema } from '@shared/nav/validation'
import { guardedFetch, readGuardedBytes } from './safe-fetch'
import { deleteNavObject, getNavObject, navIconObjectKey, putNavObject, selectNavStorage } from './storage'
import { withNavWriteLease } from './lease'
import { readBytesWithinLimit } from '../lib/request'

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

/** Candidates are probed this many at a time, and only until the whole walk runs out of budget. */
const PROBE_BATCH = 8
const PROBE_BUDGET_MS = 20_000
const ORPHAN_RETENTION_MS = 24 * 60 * 60 * 1000
const ICON_PRUNE_BATCH = 100

export const NAV_ICON_QUOTA = {
  maxIcons: 500,
  maxBytes: 10 * 1024 * 1024,
} as const

function userId(c: Context<AppBindings>): string {
  const id = c.get('userId') ?? c.get('user')?.id
  if (!id) throw ApiError.unauthenticated()
  return id
}

interface IconRow {
  id: string
  user_id: string
  object_key: string
  content_type: string
  byte_size: number
  width: number | null
  height: number | null
  source: string
  source_url: string | null
  created_at: number
}

function iconUrl(id: string): string {
  return `/api/nav/icons/${id}`
}

interface Sniffed {
  contentType: string
  extension: string
  width: number | null
  height: number | null
}

function avifSize(bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const walk = (start: number, end: number, depth: number): { width: number; height: number } | null => {
    let offset = start
    while (offset + 8 <= end) {
      const declared = view.getUint32(offset)
      const header = declared === 1 ? 16 : 8
      if (declared !== 0 && declared !== 1 && declared < header) return null
      if (offset + header > end) return null
      const size = declared === 0 ? end - offset : declared === 1 ? Number(view.getBigUint64(offset + 8)) : declared
      if (!Number.isSafeInteger(size) || size < header || offset + size > end) return null
      const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8))
      if (type === 'ispe') {
        if (size < 20) return null
        const width = view.getUint32(offset + 12)
        const height = view.getUint32(offset + 16)
        return width > 0 && height > 0 ? { width, height } : null
      }
      if (depth < 4 && (type === 'meta' || type === 'iprp')) {
        const found = walk(offset + header + (type === 'meta' ? 4 : 0), offset + size, depth + 1)
        if (found) return found
      }
      offset += size
    }
    return null
  }
  return walk(0, bytes.byteLength, 0)
}

export function sniffIcon(bytes: Uint8Array): Sniffed | null {
  if (bytes.length >= 4 && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0) {
    const count = bytes.length >= 6 ? bytes[4]! | (bytes[5]! << 8) : 0
    let width = 0
    let height = 0
    if (count > 0 && bytes.length >= 16) {
      width = bytes[6] === 0 ? 256 : bytes[6]!
      height = bytes[7] === 0 ? 256 : bytes[7]!
    }
    return { contentType: 'image/x-icon', extension: 'ico', width: width || null, height: height || null }
  }
  for (const contentType of ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'] as const) {
    if (!hasExpectedImageSignature(bytes, contentType)) continue
    const size = contentType === 'image/avif' ? avifSize(bytes) : readImageSize(bytes, contentType)
    // AVIF's dimensions live in an ispe box rather than a fixed raster header. Without one there is
    // no size check to enforce, so a malformed AVIF is rejected instead of being stored unchecked.
    if (contentType === 'image/avif' && !size) return null
    const extension = contentType === 'image/jpeg' ? 'jpg' : contentType.split('/')[1]!.replace('svg+xml', 'svg')
    return { contentType, extension, width: size?.width ?? null, height: size?.height ?? null }
  }
  return null
}

export async function assertNavIconQuota(env: AppBindings['Bindings'], user: string, incomingBytes = 0): Promise<void> {
  const usage = await env.DB.prepare('SELECT COUNT(*) AS count, COALESCE(SUM(byte_size), 0) AS bytes FROM nav_icons WHERE user_id = ?1')
    .bind(user).first<{ count: number; bytes: number }>()
  if (!usage || usage.count >= NAV_ICON_QUOTA.maxIcons || usage.bytes + incomingBytes > NAV_ICON_QUOTA.maxBytes) {
    throw new ApiError(413, 'payload_too_large', 'Icon storage quota exceeded')
  }
}

async function queueNavIconDeletion(env: AppBindings['Bindings'], user: string, objectKey: string): Promise<void> {
  await env.DB.prepare(`INSERT INTO nav_icon_deletions (user_id, object_key, created_at, attempts)
    VALUES (?1, ?2, ?3, 0) ON CONFLICT(user_id, object_key) DO NOTHING`)
    .bind(user, objectKey, Date.now()).run()
}

/** Object deletion is retryable only after its outbox row is durable. */
async function removeNavIconObject(env: AppBindings['Bindings'], user: string, objectKey: string): Promise<void> {
  try {
    const kind = selectNavStorage(env)
    if (!kind) throw new Error('Icon storage is not configured')
    await deleteNavObject(env, kind, objectKey)
  } catch (error) {
    try {
      await queueNavIconDeletion(env, user, objectKey)
    } catch (outboxError) {
      console.error('[inkstone] Failed to queue navigation icon deletion:', { objectKey, error, outboxError })
      throw new Error('Failed to queue navigation icon deletion', { cause: outboxError })
    }
    console.warn('[inkstone] Queued navigation icon deletion for retry:', { objectKey, error })
  }
}

async function insertIcon(
  c: Context<AppBindings>,
  bytes: Uint8Array,
  source: 'upload' | 'captured',
  sourceUrl: string | null,
): Promise<{ id: string; url: string; width: number | null; height: number | null }> {
  const kind = selectNavStorage(c.env)
  if (!kind) throw new ApiError(503, 'storage_unavailable', 'Icon storage is not configured')
  const sniffed = sniffIcon(bytes)
  if (!sniffed) throw new ApiError(415, 'nav_icon_invalid', 'Icon must be a PNG, JPEG, GIF, WebP, AVIF or ICO image')
  if (sniffed.width && sniffed.height && (sniffed.width > NAV_LIMITS.iconDimension || sniffed.height > NAV_LIMITS.iconDimension)) {
    throw new ApiError(413, 'payload_too_large', 'Icon dimensions are too large')
  }
  await assertNavIconQuota(c.env, userId(c), bytes.byteLength)
  const id = newId()
  const key = navIconObjectKey(id, sniffed.extension)
  await putNavObject(c.env, kind, key, bytes, sniffed.contentType)
  try {
    await c.env.DB.prepare(`INSERT INTO nav_icons (id, user_id, object_key, content_type, byte_size, width, height, source, source_url, created_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`)
      .bind(id, userId(c), key, sniffed.contentType, bytes.byteLength, sniffed.width, sniffed.height, source, sourceUrl, Date.now())
      .run()
  } catch (error) {
    await deleteNavObject(c.env, kind, key).catch(() => null)
    throw error
  }
  return { id, url: iconUrl(id), width: sniffed.width, height: sniffed.height }
}

export async function restoreNavIcon(env: AppBindings['Bindings'], user: string, icon: NavBackupIcon): Promise<void> {
  const existing = await env.DB.prepare('SELECT 1 FROM nav_icons WHERE user_id = ?1 AND id = ?2').bind(user, icon.id).first()
  if (existing) return
  if (icon.data.length > 1_500_000) throw ApiError.tooLarge('Icon is too large')
  let binary: string
  try {
    binary = atob(icon.data)
  } catch {
    throw new ApiError(400, 'nav_icon_invalid', 'Backup icon data is not valid base64')
  }
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0))
  if (!bytes.byteLength || bytes.byteLength > NAV_LIMITS.iconBytes) throw ApiError.tooLarge('Icon is too large')
  const sniffed = sniffIcon(bytes)
  if (!sniffed || sniffed.contentType !== icon.contentType) {
    throw new ApiError(400, 'nav_icon_invalid', 'Backup icon content does not match its declared type')
  }
  await assertNavIconQuota(env, user, bytes.byteLength)
  const kind = selectNavStorage(env)
  if (!kind) throw new ApiError(503, 'storage_unavailable', 'Icon storage is not configured')
  const key = navIconObjectKey(icon.id, sniffed.extension)
  await putNavObject(env, kind, key, bytes, sniffed.contentType)
  try {
    await env.DB.prepare(`INSERT INTO nav_icons (id, user_id, object_key, content_type, byte_size, width, height, source, source_url, created_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'captured', NULL, ?8)`)
      .bind(icon.id, user, key, sniffed.contentType, bytes.byteLength, sniffed.width, sniffed.height, Date.now()).run()
  } catch (error) {
    await deleteNavObject(env, kind, key).catch(() => null)
    throw error
  }
}

navIconRoutes.post('/icons', async (c) => {
  const user = userId(c)
  await assertAttemptBudget(() => consumeAttemptBudget(c.env.DB, [
    { key: `nav-icon:${user}`, maxAttempts: 60, windowMs: 60_000 },
  ]))
  const declared = Number(c.req.header('content-length') ?? 0)
  if (declared > NAV_LIMITS.iconBytes + 64 * 1024) throw new ApiError(413, 'payload_too_large', 'Icon is too large')
  const body = await readBytesWithinLimit(c.req.raw.body, NAV_LIMITS.iconBytes + 64 * 1024)
  const form = await new Response(body, { headers: c.req.raw.headers }).formData().catch(() => null)
  const file = form?.get('file')
  if (!(file instanceof File)) throw ApiError.badRequest('A file field is required')
  if (file.size <= 0 || file.size > NAV_LIMITS.iconBytes) throw new ApiError(413, 'payload_too_large', 'Icon is too large')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const icon = await insertIcon(c, bytes, 'upload', null)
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
  const icon = await insertIcon(c, bytes, 'captured', parsed.data.url)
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
  const icon = await insertIcon(c, bytes, 'captured', found)
  const domain = new URL(found).hostname.toLowerCase()
  await c.env.DB.prepare(`INSERT INTO nav_favicons (user_id, domain, icon, updated_at) VALUES (?1, ?2, ?3, ?4)
    ON CONFLICT(user_id, domain) DO UPDATE SET icon = excluded.icon, updated_at = excluded.updated_at`)
    .bind(user, domain, icon.url, Date.now()).run()
  return c.json({ icon })
})

/** HEAD is enough to learn a path exists; most sites answer 404 quickly for the ones that do not. */
async function probeCandidate(url: string): Promise<'hit' | 'miss' | 'blocked'> {
  const result = await guardedFetch(url, { method: 'HEAD', timeoutMs: 4000, maxRedirects: 2 })
  if (result.error === 'blocked_target') return 'blocked'
  if (result.error) return 'miss'
  await result.response.body?.cancel().catch(() => null)
  return result.response.ok ? 'hit' : 'miss'
}

navIconRoutes.get('/icons/:id', async (c) => {
  const id = c.req.param('id')
  if (!isNavId(id)) throw ApiError.notFound('Icon not found')
  const row = await c.env.DB.prepare('SELECT * FROM nav_icons WHERE user_id = ?1 AND id = ?2').bind(userId(c), id).first<IconRow>()
  if (!row) throw ApiError.notFound('Icon not found')
  const kind = selectNavStorage(c.env)
  if (!kind) throw new ApiError(503, 'storage_unavailable', 'Icon storage is not configured')
  const object = await getNavObject(c.env, kind, row.object_key)
  if (!object) throw ApiError.notFound('Icon not found')
  if (object.etag && c.req.header('if-none-match') === object.etag) return new Response(null, { status: 304 })
  const headers = new Headers({
    'Content-Type': row.content_type,
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': 'inline',
    'Cache-Control': 'private, no-cache',
  })
  if (object.size !== null) headers.set('Content-Length', String(object.size))
  if (object.etag) headers.set('ETag', object.etag)
  return new Response(object.body as BodyInit, { headers })
})

navIconRoutes.delete('/icons/:id', async (c) => {
  const id = c.req.param('id')
  if (!isNavId(id)) throw ApiError.notFound('Icon not found')
  const user = userId(c)
  const row = await c.env.DB.prepare('SELECT * FROM nav_icons WHERE user_id = ?1 AND id = ?2').bind(user, id).first<IconRow>()
  if (!row) throw ApiError.notFound('Icon not found')
  const url = iconUrl(id)
  const used = await c.env.DB.prepare(`SELECT 1 FROM nav_links WHERE user_id = ?1 AND icon = ?2
    UNION ALL SELECT 1 FROM nav_categories WHERE user_id = ?1 AND icon = ?2 LIMIT 1`).bind(user, url).first()
  if (used) throw ApiError.conflict('Icon is still in use')
  await c.env.DB.prepare('DELETE FROM nav_favicons WHERE user_id = ?1 AND icon = ?2').bind(user, url).run()
  await c.env.DB.prepare('DELETE FROM nav_icons WHERE user_id = ?1 AND id = ?2').bind(user, id).run()
  await removeNavIconObject(c.env, user, row.object_key)
  return c.json({ ok: true })
})

navIconRoutes.get('/favicon', async (c) => {
  const domain = (c.req.query('domain') ?? '').trim().toLowerCase()
  if (!/^[a-z0-9.-]{1,253}$/.test(domain)) throw ApiError.badRequest('Invalid domain')
  const row = await c.env.DB.prepare('SELECT icon FROM nav_favicons WHERE user_id = ?1 AND domain = ?2').bind(userId(c), domain).first<{ icon: string }>()
  if (!row) return c.json({ icon: null })
  const match = /^\/api\/nav\/icons\/([0-9a-hjkmnp-tv-z]{26})$/.exec(row.icon)
  if (match) {
    const exists = await c.env.DB.prepare('SELECT 1 FROM nav_icons WHERE user_id = ?1 AND id = ?2').bind(userId(c), match[1]).first()
    if (!exists) {
      await c.env.DB.prepare('DELETE FROM nav_favicons WHERE user_id = ?1 AND domain = ?2').bind(userId(c), domain).run()
      return c.json({ icon: null })
    }
  }
  return c.json({ icon: row.icon })
})

navIconRoutes.post('/favicon', async (c) => {
  const raw = await c.req.json().catch(() => null)
  const parsed = NavFaviconSchema.safeParse(raw)
  if (!parsed.success) throw ApiError.badRequest('Invalid favicon cache entry')
  if (!isSafeIconValue(parsed.data.icon)) throw ApiError.badRequest('Unsupported icon')
  await c.env.DB.prepare(`INSERT INTO nav_favicons (user_id, domain, icon, updated_at) VALUES (?1, ?2, ?3, ?4)
    ON CONFLICT(user_id, domain) DO UPDATE SET icon = excluded.icon, updated_at = excluded.updated_at`)
    .bind(userId(c), parsed.data.domain.toLowerCase(), parsed.data.icon, Date.now())
    .run()
  return c.json({ ok: true })
})

export async function pruneOrphanIcons(env: AppBindings['Bindings']): Promise<number> {
  const cutoff = Date.now() - ORPHAN_RETENTION_MS
  const { results } = await env.DB.prepare(`SELECT i.user_id, i.id, i.object_key FROM nav_icons i
    WHERE i.created_at < ?1
      AND NOT EXISTS (SELECT 1 FROM nav_links l WHERE l.user_id = i.user_id AND l.icon = '/api/nav/icons/' || i.id)
      AND NOT EXISTS (SELECT 1 FROM nav_categories c WHERE c.user_id = i.user_id AND c.icon = '/api/nav/icons/' || i.id)
      AND NOT EXISTS (SELECT 1 FROM nav_favicons f WHERE f.user_id = i.user_id AND f.icon = '/api/nav/icons/' || i.id)
    LIMIT ?2`).bind(cutoff, ICON_PRUNE_BATCH).all<{ user_id: string; id: string; object_key: string }>()
  let removed = 0
  for (const row of results) {
    try {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM nav_favicons WHERE user_id = ?1 AND icon = ?2').bind(row.user_id, iconUrl(row.id)),
        env.DB.prepare('DELETE FROM nav_icons WHERE user_id = ?1 AND id = ?2').bind(row.user_id, row.id),
      ])
    } catch (error) {
      console.warn('[inkstone] Failed to remove navigation icon metadata:', { id: row.id, error })
      continue
    }
    await removeNavIconObject(env, row.user_id, row.object_key)
    removed += 1
  }
  return removed
}

export async function retryNavIconDeletions(env: AppBindings['Bindings']): Promise<number> {
  const kind = selectNavStorage(env)
  if (!kind) return 0
  const { results } = await env.DB.prepare('SELECT user_id, object_key, attempts FROM nav_icon_deletions ORDER BY created_at ASC LIMIT ?1')
    .bind(ICON_PRUNE_BATCH).all<{ user_id: string; object_key: string; attempts: number }>()
  let removed = 0
  for (const row of results) {
    try {
      await deleteNavObject(env, kind, row.object_key)
      await env.DB.prepare('DELETE FROM nav_icon_deletions WHERE user_id = ?1 AND object_key = ?2')
        .bind(row.user_id, row.object_key).run()
      removed += 1
    } catch (error) {
      await env.DB.prepare('UPDATE nav_icon_deletions SET attempts = attempts + 1 WHERE user_id = ?1 AND object_key = ?2')
        .bind(row.user_id, row.object_key).run()
      console.warn('[inkstone] Navigation icon deletion retry failed:', { objectKey: row.object_key, attempts: row.attempts + 1, error })
    }
  }
  return removed
}
