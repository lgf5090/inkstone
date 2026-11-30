import type { InknotePublicShareResponse } from '@shared/inknote/api'
import type { InknoteNoteMeta, InknotePage, InknotePageContent, InknoteShare, InknoteShareRole } from '@shared/inknote/types'
import { sanitizePageForSave, serializePageContent } from '@shared/inknote/parse'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { createShareToken, hashOpaqueToken } from '../memos/tokens'
import { InknoteStore } from './store'

const SHARE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
const SHARE_URL_PREFIX = '/inknote/s/'
const MAX_SHARE_ID_ATTEMPTS = 5
const MAX_ACTIVE_SHARES_PER_NOTE = 20

export interface InknoteShareRow {
  id: string
  user_id: string
  note_id: string
  role: InknoteShareRole
  expires_at: number | null
  created_at: number
  revoked_at: number | null
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000)
}

function shareRole(value: unknown): InknoteShareRole {
  if (value === 'view' || value === 'edit') return value
  throw ApiError.badRequest('role must be view or edit')
}

function shareExpiry(value: unknown): number | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= nowSeconds()) {
    throw ApiError.badRequest('expiresAt must be a future Unix timestamp in seconds')
  }
  return value
}

async function ownedNote(db: D1Database, userId: string, noteId: string): Promise<void> {
  const row = await db.prepare('SELECT id, encrypted FROM inknote_notes WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL')
    .bind(userId, noteId).first<{ id: string; encrypted: number }>()
  if (!row) throw ApiError.notFound('Note not found')
  if (row.encrypted === 1) throw ApiError.conflict('Unlock the note before sharing it')
}

export async function createInknoteShare(db: D1Database, userId: string, noteId: string, roleValue: unknown, expiresAtValue?: unknown): Promise<InknoteShare> {
  const role = shareRole(roleValue)
  const expiresAt = shareExpiry(expiresAtValue)
  await ownedNote(db, userId, noteId)
  for (let attempt = 0; attempt < MAX_SHARE_ID_ATTEMPTS; attempt += 1) {
    const id = newId()
    const { token, hash } = await createShareToken()
    const { meta } = await db.prepare(
      `INSERT OR IGNORE INTO inknote_note_shares (id, user_id, note_id, token_hash, role, expires_at, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
        WHERE (SELECT COUNT(*) FROM inknote_note_shares WHERE user_id = ?2 AND note_id = ?3 AND revoked_at IS NULL) < ${MAX_ACTIVE_SHARES_PER_NOTE}`,
    ).bind(id, userId, noteId, hash, role, expiresAt, nowSeconds()).run()
    if (meta.changes > 0) {
      return { id, noteId, role, expiresAt, createdAt: nowSeconds(), url: `${SHARE_URL_PREFIX}${token}` }
    }
  }
  throw ApiError.conflict('Could not allocate a share id. Try again')
}

export async function listInknoteShares(db: D1Database, userId: string, noteId: string): Promise<InknoteShare[]> {
  await ownedNote(db, userId, noteId)
  const { results } = await db.prepare(
    `SELECT id, note_id, role, expires_at, created_at
       FROM inknote_note_shares
      WHERE user_id = ?1 AND note_id = ?2 AND revoked_at IS NULL
      ORDER BY created_at ASC, id ASC`,
  ).bind(userId, noteId).all<Omit<InknoteShareRow, 'user_id' | 'revoked_at'>>()
  return results.map((row) => ({
    id: row.id,
    noteId: row.note_id,
    role: row.role,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  }))
}

export async function revokeInknoteShare(db: D1Database, userId: string, noteId: string, shareId: string): Promise<boolean> {
  const { meta } = await db.prepare(
    `UPDATE inknote_note_shares SET revoked_at = ?4
      WHERE id = ?1 AND user_id = ?2 AND note_id = ?3 AND revoked_at IS NULL`,
  ).bind(shareId, userId, noteId, nowSeconds()).run()
  return meta.changes > 0
}

export async function findInknoteShareByToken(db: D1Database, token: unknown): Promise<InknoteShareRow | null> {
  if (typeof token !== 'string' || !SHARE_TOKEN_PATTERN.test(token)) return null
  return await db.prepare(
    `SELECT s.id, s.user_id, s.note_id, s.role, s.expires_at, s.created_at, s.revoked_at
       FROM inknote_note_shares s
       JOIN inknote_notes n ON n.id = s.note_id AND n.user_id = s.user_id
      WHERE s.token_hash = ?1 AND s.revoked_at IS NULL
        AND (s.expires_at IS NULL OR s.expires_at > ?2)
        AND n.deleted_at IS NULL
      LIMIT 1`,
  ).bind(await hashOpaqueToken(token), nowSeconds()).first<InknoteShareRow>()
}

export async function sharedInknoteAssetIds(db: D1Database, share: InknoteShareRow): Promise<Set<string>> {
  const { results } = await db.prepare(
    `SELECT r.asset_id FROM inknote_page_asset_refs r
       JOIN inknote_pages p ON p.user_id = r.user_id AND p.id = r.page_id
      WHERE p.user_id = ?1 AND p.note_id = ?2
      UNION
      SELECT cover_asset_id FROM inknote_notes WHERE user_id = ?1 AND id = ?2 AND cover_asset_id IS NOT NULL
      UNION
      SELECT asset_id FROM inknote_note_sources WHERE user_id = ?1 AND note_id = ?2`,
  ).bind(share.user_id, share.note_id).all<{ asset_id: string }>()
  return new Set(results.map((row) => row.asset_id))
}

function publicAssetUrl(token: string, assetId: string): string {
  return `/api/inknote/public/shares/${token}/assets/${assetId}`
}

function publicContent(content: InknotePageContent, token: string): InknotePageContent {
  return {
    ...content,
    images: content.images.map((image) => ({ ...image, url: publicAssetUrl(token, image.assetId) })),
    bg: content.bg ? { ...content.bg, url: publicAssetUrl(token, content.bg.assetId) } : null,
  }
}

function publicNote(note: InknoteNoteMeta, token: string): InknoteNoteMeta {
  return {
    ...note,
    coverUrl: note.coverAssetId ? publicAssetUrl(token, note.coverAssetId) : null,
    sourcePdf: note.sourcePdf ? { ...note.sourcePdf, url: publicAssetUrl(token, note.sourcePdf.assetId) } : undefined,
  }
}

export async function readInknotePublicShare(db: D1Database, token: string): Promise<InknotePublicShareResponse> {
  const share = await findInknoteShareByToken(db, token)
  if (!share) throw ApiError.notFound('Share not found')
  const response = await new InknoteStore(db, share.user_id).getNoteWithPages(share.note_id, 'all')
  if (!response || response.note.encrypted) throw ApiError.notFound('Share not found')
  return {
    share: { id: share.id, noteId: share.note_id, role: share.role, expiresAt: share.expires_at, createdAt: share.created_at },
    note: publicNote(response.note, token),
    pages: response.pages.map((page: InknotePage) => ({ ...page, content: publicContent(page.content, token) })),
  }
}

export async function saveInknoteSharedPage(db: D1Database, token: string, pageId: string, raw: string, baseRev: number): Promise<{ rev: number; updatedAt: number; searchText: string; dropped: number }> {
  const share = await findInknoteShareByToken(db, token)
  if (!share) throw ApiError.notFound('Share not found')
  if (share.role !== 'edit') throw ApiError.forbidden('This share is read-only')
  const restored = raw.replaceAll(`/api/inknote/public/shares/${token}/assets/`, '/api/inknote/assets/')
  const parsed = sanitizePageForSave(restored)
  if (!parsed.ok) throw ApiError.badRequest('The page content is invalid')
  const allowed = await sharedInknoteAssetIds(db, share)
  for (const assetId of parsed.result.assetIds) {
    if (!allowed.has(assetId)) throw ApiError.forbidden('The page references an asset outside this share')
  }
  const content = {
    ...parsed.result.content,
    images: parsed.result.content.images.map((image) => ({ ...image, url: `/api/inknote/assets/${image.assetId}` })),
    bg: parsed.result.content.bg ? { ...parsed.result.content.bg, url: `/api/inknote/assets/${parsed.result.content.bg.assetId}` } : null,
  }
  return await new InknoteStore(db, share.user_id).savePageContent(share.note_id, pageId, serializePageContent(content), baseRev)
}
