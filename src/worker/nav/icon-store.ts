import { ApiError } from '../lib/errors'
import type { AppBindings } from '../env'
import { newId } from '../lib/id'
import { hasExpectedImageSignature, readImageSize } from '../lib/image'
import { NAV_ICON_PATH_PREFIX, NAV_LIMITS, navIconPath, type NavBackupIcon } from '@shared/nav/model'
import { deleteNavObject, navIconObjectKey, putNavObject, selectNavStorage } from './storage'
import { MAX_BATCH_STATEMENTS, inChunks } from './nav-store-support'

export const NAV_ICON_QUOTA = {
  maxIcons: 500,
  maxBytes: 10 * 1024 * 1024,
} as const

const ORPHAN_RETENTION_MS = 24 * 60 * 60 * 1000
const ICON_PRUNE_BATCH = 100

export interface IconRow {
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
    if (contentType === 'image/avif' && !size) return null
    const extension = contentType === 'image/jpeg' ? 'jpg' : contentType.split('/')[1]!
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

export async function queueNavObjectDeletions(db: D1Database, user: string, objectKeys: readonly string[]): Promise<void> {
  const keys = [...new Set(objectKeys)]
  if (!keys.length) return
  const now = Date.now()
  const statements = keys.map((key) => db.prepare(`INSERT INTO nav_icon_deletions (user_id, object_key, created_at, attempts)
    VALUES (?1, ?2, ?3, 0) ON CONFLICT(user_id, object_key) DO NOTHING`).bind(user, key, now))
  for (const chunk of inChunks(statements, MAX_BATCH_STATEMENTS)) await db.batch(chunk)
}

async function queueNavIconDeletion(env: AppBindings['Bindings'], user: string, objectKey: string): Promise<void> {
  await queueNavObjectDeletions(env.DB, user, [objectKey])
}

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

async function rollbackObject(env: AppBindings['Bindings'], key: string, error: unknown): Promise<void> {
  const kind = selectNavStorage(env)
  if (!kind) return
  try {
    await deleteNavObject(env, kind, key)
  } catch (rollbackError) {
    console.warn('[inkstone] Failed to roll back navigation icon object:', { key, error, rollbackError })
  }
}

export async function insertNavIcon(
  env: AppBindings['Bindings'],
  user: string,
  bytes: Uint8Array,
  source: 'upload' | 'captured',
  sourceUrl: string | null,
): Promise<{ id: string; url: string; width: number | null; height: number | null }> {
  const kind = selectNavStorage(env)
  if (!kind) throw new ApiError(503, 'storage_unavailable', 'Icon storage is not configured')
  const sniffed = sniffIcon(bytes)
  if (!sniffed) throw new ApiError(415, 'nav_icon_invalid', 'Icon must be a PNG, JPEG, GIF, WebP, AVIF or ICO image')
  if (sniffed.width && sniffed.height && (sniffed.width > NAV_LIMITS.iconDimension || sniffed.height > NAV_LIMITS.iconDimension)) {
    throw new ApiError(413, 'payload_too_large', 'Icon dimensions are too large')
  }
  await assertNavIconQuota(env, user, bytes.byteLength)
  const id = newId()
  const key = navIconObjectKey(id, sniffed.extension)
  await putNavObject(env, kind, key, bytes, sniffed.contentType)
  try {
    await env.DB.prepare(`INSERT INTO nav_icons (id, user_id, object_key, content_type, byte_size, width, height, source, source_url, created_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`)
      .bind(id, user, key, sniffed.contentType, bytes.byteLength, sniffed.width, sniffed.height, source, sourceUrl, Date.now())
      .run()
  } catch (error) {
    await rollbackObject(env, key, error)
    throw error
  }
  return { id, url: navIconPath(id), width: sniffed.width, height: sniffed.height }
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
    await rollbackObject(env, key, error)
    throw error
  }
}

export async function getNavIcon(env: AppBindings['Bindings'], user: string, id: string): Promise<IconRow | null> {
  return await env.DB.prepare('SELECT * FROM nav_icons WHERE user_id = ?1 AND id = ?2').bind(user, id).first<IconRow>()
}

export async function deleteNavIcon(env: AppBindings['Bindings'], user: string, id: string): Promise<void> {
  const row = await getNavIcon(env, user, id)
  if (!row) throw ApiError.notFound('Icon not found')
  const url = navIconPath(id)
  const used = await env.DB.prepare(`SELECT 1 FROM nav_links WHERE user_id = ?1 AND icon = ?2
    UNION ALL SELECT 1 FROM nav_categories WHERE user_id = ?1 AND icon = ?2 LIMIT 1`).bind(user, url).first()
  if (used) throw ApiError.conflict('Icon is still in use')
  await env.DB.prepare('DELETE FROM nav_favicons WHERE user_id = ?1 AND icon = ?2').bind(user, url).run()
  await env.DB.prepare('DELETE FROM nav_icons WHERE user_id = ?1 AND id = ?2').bind(user, id).run()
  await removeNavIconObject(env, user, row.object_key)
}

/** Positive favicon lookups are cached per isolate; changed favicons drop their entry on save. */
const FAVICON_CACHE_TTL_MS = 60 * 60_000
const FAVICON_CACHE_LIMIT = 500
const faviconCache = new Map<string, { icon: string; expiresAt: number }>()

function faviconCacheKey(user: string, domain: string): string {
  return `${user}\n${domain}`
}

export async function getNavFavicon(env: AppBindings['Bindings'], user: string, domain: string): Promise<string | null> {
  const cacheKey = faviconCacheKey(user, domain)
  const cached = faviconCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) return cached.icon
  const row = await env.DB.prepare('SELECT icon FROM nav_favicons WHERE user_id = ?1 AND domain = ?2').bind(user, domain).first<{ icon: string }>()
  if (!row) return null
  if (row.icon.startsWith(NAV_ICON_PATH_PREFIX)) {
    const id = row.icon.slice(NAV_ICON_PATH_PREFIX.length)
    const exists = await env.DB.prepare('SELECT 1 FROM nav_icons WHERE user_id = ?1 AND id = ?2').bind(user, id).first()
    if (!exists) {
      await env.DB.prepare('DELETE FROM nav_favicons WHERE user_id = ?1 AND domain = ?2').bind(user, domain).run()
      return null
    }
  }
  if (faviconCache.size >= FAVICON_CACHE_LIMIT) {
    const oldest = faviconCache.keys().next().value
    if (oldest !== undefined) faviconCache.delete(oldest)
  }
  faviconCache.set(cacheKey, { icon: row.icon, expiresAt: Date.now() + FAVICON_CACHE_TTL_MS })
  return row.icon
}

export async function saveNavFavicon(env: AppBindings['Bindings'], user: string, domain: string, icon: string): Promise<void> {
  await env.DB.prepare(`INSERT INTO nav_favicons (user_id, domain, icon, updated_at) VALUES (?1, ?2, ?3, ?4)
    ON CONFLICT(user_id, domain) DO UPDATE SET icon = excluded.icon, updated_at = excluded.updated_at`)
    .bind(user, domain, icon, Date.now()).run()
  faviconCache.delete(faviconCacheKey(user, domain))
}

export async function pruneOrphanIcons(env: AppBindings['Bindings']): Promise<number> {
  const cutoff = Date.now() - ORPHAN_RETENTION_MS
  const { results } = await env.DB.prepare(`SELECT i.user_id, i.id, i.object_key FROM nav_icons i
    WHERE i.created_at < ?1
      AND NOT EXISTS (SELECT 1 FROM nav_links l WHERE l.user_id = i.user_id AND l.icon = '${NAV_ICON_PATH_PREFIX}' || i.id)
      AND NOT EXISTS (SELECT 1 FROM nav_categories c WHERE c.user_id = i.user_id AND c.icon = '${NAV_ICON_PATH_PREFIX}' || i.id)
      AND NOT EXISTS (SELECT 1 FROM nav_favicons f WHERE f.user_id = i.user_id AND f.icon = '${NAV_ICON_PATH_PREFIX}' || i.id)
    LIMIT ?2`).bind(cutoff, ICON_PRUNE_BATCH).all<{ user_id: string; id: string; object_key: string }>()
  let removed = 0
  for (const row of results) {
    try {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM nav_favicons WHERE user_id = ?1 AND icon = ?2').bind(row.user_id, navIconPath(row.id)),
        env.DB.prepare('DELETE FROM nav_icons WHERE user_id = ?1 AND id = ?2').bind(row.user_id, row.id),
      ])
      await removeNavIconObject(env, row.user_id, row.object_key)
      removed += 1
    } catch (error) {
      console.warn('[inkstone] Failed to remove navigation icon metadata:', { id: row.id, error })
    }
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
