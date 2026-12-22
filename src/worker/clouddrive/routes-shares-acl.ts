/** Share row shapes and access/statistics helpers for CloudDrive share links. */
import type { Context } from 'hono'
import { getCookie } from 'hono/cookie'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { sha256Hex } from '../lib/encoding'
import { requestClientIp } from '../lib/request'
import { newId } from '../lib/id'

export interface  ShareRow {
  slug: string
  user_id: string
  target_kind: 'file' | 'folder'
  file_id: string | null
  mount_id: string
  path: string
  name: string
  size: number | null
  mime: string | null
  password_hash: string | null
  expires_at: number | null
  max_views: number | null
  views: number
  max_downloads: number | null
  downloads: number
  allow_download: number
  allow_list: number
  is_enabled: number
  created_at: number
  last_accessed_at: number | null
  revoked_at: number | null
}

export interface  FileRow {
  id: string
  name: string
  path: string
  category: string
  mime: string
  size: number
  storage_key: string | null
  storage_kind: string
  modified_at: number
  kind: string
}

export const SESSION_MS = 2 * 60 * 60 * 1000

export const DAY_MS = 86_400_000

export interface  ShareExpiryPolicy {
  shareDefaultExpiryDays: number
  shareMaxExpiryDays: number
}

export function  shareExpiry(value: unknown, policy: ShareExpiryPolicy, now: number): number | null {
  if (value === undefined || value === null) {
    const days = Math.min(policy.shareDefaultExpiryDays, policy.shareMaxExpiryDays)
    return days > 0 ? now + days * DAY_MS : null
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) throw ApiError.badRequest('expiresAt must be a timestamp')
  if (value <= now) throw ApiError.badRequest('The expiry is in the past')
  if (value > now + policy.shareMaxExpiryDays * DAY_MS) throw ApiError.badRequest('The expiry exceeds the maximum allowed')
  return value
}

export async function  shareCookieName(slug: string): Promise<string> {
  return `clouddrive_share_${(await sha256Hex(`clouddrive-share-cookie:${slug}`)).slice(0, 16)}`
}

export const VISIT_DEDUPE_MS = 60 * 60 * 1000

export const SHARE_LIST_PAGE = 200

export const SHARE_PAGE_SIZE = 100

export async function  visitHash(c: Context<AppBindings>, slug: string): Promise<string> {
  const digest = await sha256Hex(`${requestClientIp(c.req.raw)}|${slug}|clouddrive-share-visit`)
  return digest.slice(0, 32)
}

export async function  recordView(c: Context<AppBindings>, share: ShareRow): Promise<void> {
  const now = Date.now()
  const ipHash = await visitHash(c, share.slug)
  const seen = await c.env.DB.prepare(
    `SELECT 1 AS hit FROM CloudDrive_share_visits
      WHERE user_id = ?1 AND slug = ?2 AND kind = 'view' AND ip_hash = ?3 AND at > ?4`,
  ).bind(share.user_id, share.slug, ipHash, now - VISIT_DEDUPE_MS).first<{ hit: number }>()
  if (seen) {
    // The budget was already spent by this visitor's counted view; a link that has since run out must
    // still refuse them, and the row this caller handed over already says whether it has.
    if (share.max_views !== null && share.views >= share.max_views) {
      throw new ApiError(403, 'clouddrive_share_expired', 'This link has reached its limit')
    }
    return
  }
  const result = await c.env.DB.prepare(
    `UPDATE CloudDrive_shares SET views = views + 1, last_accessed_at = ?1
      WHERE slug = ?2 AND (max_views IS NULL OR views < max_views)`,
  ).bind(now, share.slug).run()
  if (!result.meta.changes) throw new ApiError(403, 'clouddrive_share_expired', 'This link has reached its limit')
  await c.env.DB.prepare(
    `INSERT INTO CloudDrive_share_visits (id, user_id, slug, kind, path, bytes, ip_hash, at)
     VALUES (?1,?2,?3,'view',NULL,NULL,?4,?5)`,
  ).bind(newId(), share.user_id, share.slug, ipHash, now).run()
}

export async function  shareUnlocked(c: Context<AppBindings>, share: ShareRow): Promise<boolean> {
  if (!share.password_hash) return true
  const sessionId = getCookie(c, await shareCookieName(share.slug))
  if (!sessionId) return false
  const session = await c.env.DB.prepare(
    `SELECT password_hash FROM CloudDrive_share_sessions WHERE id = ?1 AND slug = ?2 AND user_id = ?3 AND expires_at > ?4`,
  ).bind(sessionId, share.slug, share.user_id, Date.now()).first<{ password_hash: string }>()
  return Boolean(session && session.password_hash === share.password_hash)
}

export async function  countDownload(c: Context<AppBindings>, share: ShareRow, path: string, bytes: number): Promise<void> {
  const now = Date.now()
  const ipHash = await visitHash(c, share.slug)
  // A browser asks for the same object again when a preview reloads or a range request follows the
  // first one. Charge one visitor/file/window, not one HTTP request; another file in a folder link is
  // still a separate download. The marker insert and counter update share one transaction, so two
  // simultaneous requests cannot both pass a read-then-write dedupe check.
  const visitId = newId()
  const results = await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO CloudDrive_share_visits (id, user_id, slug, kind, path, bytes, ip_hash, at)
       SELECT ?1, ?2, ?3, 'download', ?4, ?5, ?6, ?7
        WHERE NOT EXISTS (
          SELECT 1 FROM CloudDrive_share_visits
           WHERE user_id = ?2 AND slug = ?3 AND kind = 'download'
             AND path = ?4 AND ip_hash = ?6 AND at > ?8
        )
        AND EXISTS (
          SELECT 1 FROM CloudDrive_shares
           WHERE user_id = ?2 AND slug = ?3
             AND (max_downloads IS NULL OR downloads < max_downloads)
        )`,
    ).bind(visitId, share.user_id, share.slug, path, bytes, ipHash, now, now - VISIT_DEDUPE_MS),
    c.env.DB.prepare(
      `UPDATE CloudDrive_shares SET downloads = downloads + 1
        WHERE user_id = ?1 AND slug = ?2
          AND EXISTS (SELECT 1 FROM CloudDrive_share_visits WHERE user_id = ?1 AND id = ?3)`,
    ).bind(share.user_id, share.slug, visitId),
  ])
  if (Number(results[1]?.meta.changes ?? 0) > 0) return

  const [seen, current] = await Promise.all([
    c.env.DB.prepare(
      `SELECT 1 AS hit FROM CloudDrive_share_visits
        WHERE user_id = ?1 AND slug = ?2 AND kind = 'download' AND path = ?3 AND ip_hash = ?4 AND at > ?5`,
    ).bind(share.user_id, share.slug, path, ipHash, now - VISIT_DEDUPE_MS).first<{ hit: number }>(),
    c.env.DB.prepare(
      `SELECT max_downloads, downloads FROM CloudDrive_shares WHERE user_id = ?1 AND slug = ?2`,
    ).bind(share.user_id, share.slug).first<{ max_downloads: number | null; downloads: number }>(),
  ])
  if (seen) {
    if (current && current.max_downloads !== null && current.downloads >= current.max_downloads) {
      throw new ApiError(403, 'clouddrive_share_expired', 'This link has reached its download limit')
    }
    return
  }
  if (!current) throw ApiError.notFound('Share not found')
  throw new ApiError(403, 'clouddrive_share_expired', 'This link has reached its download limit')
}

export async function  shareBySlug(c: Context<AppBindings>, slug: string): Promise<ShareRow | null> {
  return await c.env.DB.prepare(`SELECT * FROM CloudDrive_shares WHERE slug = ?1`).bind(slug).first<ShareRow>()
}

export function  toShareView(row: ShareRow) {
  return {
    slug: row.slug,
    url: `/d/${row.slug}`,
    targetKind: row.target_kind,
    fileId: row.file_id,
    name: row.name,
    size: row.size,
    mime: row.mime,
    hasPassword: Boolean(row.password_hash),
    expiresAt: row.expires_at,
    views: row.views,
    maxViews: row.max_views,
    downloads: row.downloads,
    maxDownloads: row.max_downloads,
    allowDownload: row.allow_download === 1,
    allowList: row.allow_list === 1,
    isEnabled: row.is_enabled === 1,
    createdAt: row.created_at,
    lastAccessedAt: row.last_accessed_at,
    revokedAt: row.revoked_at,
  }
}

export function  positiveIntOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isSafeInteger(number) && number > 0 ? number : null
}

export async function  readJson(c: Context<AppBindings>): Promise<Record<string, unknown>> {
  const body = await c.req.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw ApiError.badRequest('A JSON object is required')
  return body as Record<string, unknown>
}
