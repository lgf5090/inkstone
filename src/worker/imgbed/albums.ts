import type { ImgbedFile } from '@shared/imgbed/model'
import { newSlug } from '../lib/id'
import { getFilesByIds } from './store'
import { newShareToken, shareIsValid, shareTokenHash, type ShareAccessRecord } from './share-access'

export const IMGBED_ALBUM_FILE_LIMIT = 500

export interface ImgbedAlbum {
  id: string
  name: string
  description: string
  coverFileId: string | null
  fileCount: number
  hasPublicShare: boolean
  shareHasPassword: boolean
  shareExpiresAt: number | null
  createdAt: number
  updatedAt: number
}

export interface ResolvedImgbedAlbumShare extends ShareAccessRecord {
  name: string
  description: string
  coverFileId: string | null
}

interface AlbumRow {
  id: string
  name: string
  description: string
  cover_file_id: string | null
  share_token_hash: string | null
  share_password_hash: string
  share_expires_at: number | null
  share_revoked_at: number | null
  created_at: number
  updated_at: number
  file_count?: number
  valid_cover_file_id?: string | null
}

function toAlbum(row: AlbumRow, now = Date.now()): ImgbedAlbum {
  const active = Boolean(row.share_token_hash) && row.share_revoked_at === null
    && (row.share_expires_at === null || row.share_expires_at > now)
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    coverFileId: row.valid_cover_file_id ?? null,
    fileCount: Number(row.file_count ?? 0),
    hasPublicShare: active,
    shareHasPassword: active && Boolean(row.share_password_hash),
    shareExpiresAt: row.share_expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

const ALBUM_SELECT = `SELECT a.*,
  (SELECT COUNT(*) FROM imgbed_album_files af JOIN imgbed_files f ON f.id = af.file_id AND f.deleted_at IS NULL
    WHERE af.album_id = a.id) AS file_count,
  CASE WHEN a.cover_file_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM imgbed_album_files af JOIN imgbed_files f ON f.id = af.file_id AND f.deleted_at IS NULL
     WHERE af.album_id = a.id AND af.file_id = a.cover_file_id
  ) THEN a.cover_file_id ELSE NULL END AS valid_cover_file_id
  FROM imgbed_albums a`

export async function listAlbums(db: D1Database): Promise<ImgbedAlbum[]> {
  const { results } = await db.prepare(
    `${ALBUM_SELECT} ORDER BY a.updated_at DESC, a.id DESC`,
  ).all<AlbumRow>()
  return (results ?? []).map((row) => toAlbum(row))
}

export async function getAlbum(db: D1Database, id: string): Promise<ImgbedAlbum | null> {
  const row = await db.prepare(
    `${ALBUM_SELECT} WHERE a.id = ?1`,
  ).bind(id).first<AlbumRow>()
  return row ? toAlbum(row) : null
}

export async function createAlbum(db: D1Database, name: string, description: string): Promise<ImgbedAlbum> {
  const now = Date.now()
  const id = newSlug()
  await db.prepare(
    'INSERT INTO imgbed_albums (id, name, description, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)',
  ).bind(id, name, description, now).run()
  return { id, name, description, coverFileId: null, fileCount: 0, hasPublicShare: false, shareHasPassword: false, shareExpiresAt: null, createdAt: now, updatedAt: now }
}

export async function updateAlbum(
  db: D1Database,
  id: string,
  patch: { name?: string; description?: string },
): Promise<boolean> {
  const sets: string[] = ['updated_at = ?2']
  const binds: unknown[] = [id, Date.now()]
  let index = 3
  if (patch.name !== undefined) { sets.push(`name = ?${index++}`); binds.push(patch.name) }
  if (patch.description !== undefined) { sets.push(`description = ?${index++}`); binds.push(patch.description) }
  const result = await db.prepare(`UPDATE imgbed_albums SET ${sets.join(', ')} WHERE id = ?1`)
    .bind(...binds as [unknown, ...unknown[]]).run()
  return (result.meta.changes ?? 0) > 0
}

export async function deleteAlbum(db: D1Database, id: string): Promise<boolean> {
  const result = await db.batch([
    db.prepare('DELETE FROM imgbed_album_files WHERE album_id = ?1').bind(id),
    db.prepare('DELETE FROM imgbed_albums WHERE id = ?1').bind(id),
  ])
  return (result[1]?.meta.changes ?? 0) > 0
}

export async function addAlbumFiles(db: D1Database, albumId: string, fileIds: readonly string[]): Promise<number> {
  const now = Date.now()
  const statements = [...new Set(fileIds)].map((fileId) => db.prepare(
    `INSERT OR IGNORE INTO imgbed_album_files (album_id, file_id, created_at, position)
     SELECT ?1, ?2, ?3, (SELECT COALESCE(MAX(position), -1) + 1 FROM imgbed_album_files WHERE album_id = ?1)
      WHERE EXISTS (SELECT 1 FROM imgbed_files WHERE id = ?2 AND deleted_at IS NULL)
        AND (SELECT COUNT(*) FROM imgbed_album_files WHERE album_id = ?1) < ?4`,
  ).bind(albumId, fileId, now, IMGBED_ALBUM_FILE_LIMIT))
  if (!statements.length) return 0
  const results = await db.batch([
    ...statements,
    db.prepare('UPDATE imgbed_albums SET updated_at = ?2 WHERE id = ?1').bind(albumId, now),
  ])
  return results.slice(0, statements.length).reduce((sum, result) => sum + (result.meta.changes ?? 0), 0)
}

export async function removeAlbumFiles(db: D1Database, albumId: string, fileIds: readonly string[]): Promise<number> {
  const unique = [...new Set(fileIds)]
  if (!unique.length) return 0
  const now = Date.now()
  const statements = unique.map((fileId) => db.prepare(
    'DELETE FROM imgbed_album_files WHERE album_id = ?1 AND file_id = ?2',
  ).bind(albumId, fileId))
  const album = await db.prepare('SELECT cover_file_id FROM imgbed_albums WHERE id = ?1').bind(albumId).first<{ cover_file_id: string | null }>()
  const clearCover = album?.cover_file_id !== null && unique.includes(album?.cover_file_id ?? '')
  const results = await db.batch([
    ...statements,
    ...(clearCover ? [db.prepare('UPDATE imgbed_albums SET cover_file_id = NULL WHERE id = ?1').bind(albumId)] : []),
    db.prepare('UPDATE imgbed_albums SET updated_at = ?2 WHERE id = ?1').bind(albumId, now),
  ])
  return results.slice(0, statements.length).reduce((sum, result) => sum + (result.meta.changes ?? 0), 0)
}

export async function reorderAlbumFiles(db: D1Database, albumId: string, fileIds: readonly string[]): Promise<boolean> {
  const unique = [...new Set(fileIds)]
  if (unique.length > IMGBED_ALBUM_FILE_LIMIT) return false
  const current = await getAlbumFileIds(db, albumId)
  if (current.length !== unique.length || current.some((id) => !unique.includes(id))) return false
  const now = Date.now()
  const results = await db.batch([
    ...unique.map((fileId, index) => db.prepare(
      'UPDATE imgbed_album_files SET position = ?3 WHERE album_id = ?1 AND file_id = ?2',
    ).bind(albumId, fileId, index)),
    db.prepare('UPDATE imgbed_albums SET updated_at = ?2 WHERE id = ?1').bind(albumId, now),
  ])
  return results.slice(0, unique.length).every((result) => (result.meta.changes ?? 0) === 1)
}

export async function setAlbumCover(db: D1Database, albumId: string, fileId: string | null): Promise<boolean> {
  if (fileId !== null && !await isFileInAlbum(db, albumId, fileId)) return false
  const result = await db.prepare(
    'UPDATE imgbed_albums SET cover_file_id = ?2, updated_at = ?3 WHERE id = ?1',
  ).bind(albumId, fileId, Date.now()).run()
  return (result.meta.changes ?? 0) > 0
}

export async function getAlbumFileIds(db: D1Database, albumId: string): Promise<string[]> {
  const { results } = await db.prepare(
    'SELECT file_id FROM imgbed_album_files WHERE album_id = ?1 ORDER BY position, created_at, file_id',
  ).bind(albumId).all<{ file_id: string }>()
  return (results ?? []).map((row) => row.file_id)
}

export async function getAlbumFiles(db: D1Database, albumId: string): Promise<ImgbedFile[]> {
  const ids = await getAlbumFileIds(db, albumId)
  const files = await getFilesByIds(db, ids)
  const byId = new Map(files.map((file) => [file.id, file]))
  return ids.map((id) => byId.get(id)).filter((file): file is ImgbedFile => Boolean(file))
}

export async function isFileInAlbum(db: D1Database, albumId: string, fileId: string): Promise<boolean> {
  const row = await db.prepare(
    'SELECT 1 AS present FROM imgbed_album_files WHERE album_id = ?1 AND file_id = ?2',
  ).bind(albumId, fileId).first<{ present: number }>()
  return row?.present === 1
}

export async function createAlbumShare(
  db: D1Database,
  albumId: string,
  input: { passwordHash: string; expiresAt: number | null },
): Promise<string> {
  const token = newShareToken()
  const tokenHash = await shareTokenHash(token)
  await db.prepare(
    `UPDATE imgbed_albums
        SET share_token_hash = ?2, share_password_hash = ?3, share_expires_at = ?4,
            share_revoked_at = NULL, updated_at = ?5
      WHERE id = ?1`,
  ).bind(albumId, tokenHash, input.passwordHash, input.expiresAt, Date.now()).run()
  return token
}

export async function rotateAlbumShare(db: D1Database, albumId: string): Promise<string | null> {
  const row = await db.prepare('SELECT share_token_hash, share_password_hash, share_expires_at FROM imgbed_albums WHERE id = ?1 AND share_token_hash IS NOT NULL AND share_revoked_at IS NULL').bind(albumId).first<AlbumRow>()
  if (!row?.share_token_hash) return null
  const token = newShareToken()
  const tokenHash = await shareTokenHash(token)
  const result = await db.prepare('UPDATE imgbed_albums SET share_token_hash = ?2, updated_at = ?3 WHERE id = ?1 AND share_token_hash = ?4').bind(albumId, tokenHash, Date.now(), row.share_token_hash).run()
  return (result.meta.changes ?? 0) > 0 ? token : null
}

export async function revokeAlbumShare(db: D1Database, albumId: string): Promise<boolean> {
  const result = await db.prepare(
    `UPDATE imgbed_albums
        SET share_token_hash = NULL, share_password_hash = '', share_expires_at = NULL,
            share_revoked_at = ?2, updated_at = ?2
      WHERE id = ?1 AND share_token_hash IS NOT NULL`,
  ).bind(albumId, Date.now()).run()
  return (result.meta.changes ?? 0) > 0
}

export async function resolveAlbumShare(db: D1Database, token: string): Promise<ResolvedImgbedAlbumShare | null> {
  const tokenHash = await shareTokenHash(token)
  const row = await db.prepare(
    `SELECT id, share_token_hash, share_password_hash, share_expires_at, share_revoked_at,
            name, description, cover_file_id, created_at, updated_at,
            CASE WHEN cover_file_id IS NOT NULL AND EXISTS (
              SELECT 1 FROM imgbed_album_files af JOIN imgbed_files f ON f.id = af.file_id AND f.deleted_at IS NULL
               WHERE af.album_id = imgbed_albums.id AND af.file_id = cover_file_id
            ) THEN cover_file_id ELSE NULL END AS valid_cover_file_id
       FROM imgbed_albums WHERE share_token_hash = ?1`,
  ).bind(tokenHash).first<AlbumRow>()
  if (!row || !row.share_token_hash) return null
  const share: ResolvedImgbedAlbumShare = {
    id: row.id,
    tokenHash: row.share_token_hash,
    passwordHash: row.share_password_hash,
    expiresAt: row.share_expires_at,
    revokedAt: row.share_revoked_at,
    name: row.name,
    description: row.description,
    coverFileId: row.valid_cover_file_id ?? null,
  }
  return shareIsValid(share) ? share : null
}
