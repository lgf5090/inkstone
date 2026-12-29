/**
 * Playlist, playlist folder and playlist membership persistence for the music library.
 *
 * Each function takes the owning `MusicStore` as its first argument; the facade methods in
 * `store.ts` delegate here so database access stays scoped to the store's `user_id`.
 */
import type { MusicStoreContract as MusicStore } from '../store-contract'
import type { MusicPlaylist, MusicPlaylistFolder, MusicPlaylistItem } from '@shared/music/model'
import { MUSIC_LIMITS } from '@shared/music/constants'
import type { MusicPage } from '@shared/music/api'
import { ApiError } from '../../lib/errors'
import { newId } from '../../lib/id'
import { TRACK_COLUMNS_T, normalizeMusicPage, normalizeMusicLimit, musicPageOffset, pageOf, playlistTagsJson, toTrack, toPlaylist, toPlaylistFolder } from '../store-shared'
import { normalizePinyinQuery } from '@shared/pinyin-keys'

import type { MusicListOptions, MusicPlaylistInput, MusicPlaylistPatch, MusicPlaylistItemEntry, PlaylistFolderRow, PlaylistRow, PlaylistItemTrackRow } from '../store-shared'

export async function listPlaylistFolders(store: MusicStore): Promise<MusicPlaylistFolder[]> {
  const { results } = await store.db.prepare(
    `SELECT user_id, id, name, sort_order, created_at, updated_at
       FROM music_playlist_folder WHERE user_id = ?1
      ORDER BY sort_order, created_at, id`,
  ).bind(store.userId).all<PlaylistFolderRow>()
  return results.map(toPlaylistFolder)
}

export async function getPlaylistFolder(store: MusicStore, id: string): Promise<MusicPlaylistFolder | null> {
  const row = await store.db.prepare(
    `SELECT user_id, id, name, sort_order, created_at, updated_at
       FROM music_playlist_folder WHERE user_id = ?1 AND id = ?2`,
  ).bind(store.userId, id).first<PlaylistFolderRow>()
  return row ? toPlaylistFolder(row) : null
}

export async function createPlaylistFolder(store: MusicStore, name: string): Promise<MusicPlaylistFolder> {
  const current = await store.db.prepare(
    `SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM music_playlist_folder WHERE user_id = ?1`,
  ).bind(store.userId).first<{ next: number }>()
  const id = newId()
  const now = Date.now()
  await store.db.prepare(
    `INSERT INTO music_playlist_folder (user_id, id, name, sort_order, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?5)`,
  ).bind(store.userId, id, name, current?.next ?? 0, now).run()
  return { id, name, sortOrder: current?.next ?? 0, createdAt: now, updatedAt: now }
}

export async function updatePlaylistFolder(store: MusicStore, id: string, name: string): Promise<MusicPlaylistFolder | null> {
  const result = await store.db.prepare(
    `UPDATE music_playlist_folder SET name = ?3, updated_at = ?4 WHERE user_id = ?1 AND id = ?2`,
  ).bind(store.userId, id, name, Date.now()).run()
  if (!(result.meta.changes ?? 0)) return null
  return store.getPlaylistFolder(id)
}

export async function deletePlaylistFolder(store: MusicStore, id: string): Promise<boolean> {
  const now = Date.now()
  const results = await store.db.batch([
    store.db.prepare(
      `UPDATE music_playlist SET folder_id = NULL, updated_at = ?3 WHERE user_id = ?1 AND folder_id = ?2`,
    ).bind(store.userId, id, now),
    store.db.prepare(`DELETE FROM music_playlist_folder WHERE user_id = ?1 AND id = ?2`)
      .bind(store.userId, id),
  ])
  return Boolean(results[1]?.meta.changes)
}

export async function listPlaylists(store: MusicStore): Promise<MusicPlaylist[]> {
  // `m` matches at most one accepted membership row per (user, playlist) by its primary key, and `ic`
  // groups by the playlist owner's (user_id, playlist_id), so neither join multiplies playlist rows.
  const { results } = await store.db.prepare(
    `SELECT p.user_id AS owner_id, p.id, p.name, p.description, p.cover_url, p.cover_key, p.provider,
            p.provider_id, p.kind,
            CASE WHEN p.user_id = ?1 THEN p.folder_id ELSE NULL END AS folder_id,
            p.sort_order,
            CASE WHEN p.user_id = ?1 THEN p.pinned_at ELSE NULL END AS pinned_at,
            CASE WHEN p.user_id = ?1 THEN p.share_slug ELSE NULL END AS share_slug,
            CASE WHEN p.user_id = ?1 THEN p.share_expires_at ELSE NULL END AS share_expires_at,
            CASE WHEN p.user_id = ?1 THEN p.share_version ELSE NULL END AS share_version,
            CASE WHEN p.user_id = ?1 THEN p.share_mode ELSE NULL END AS share_mode,
            CASE WHEN p.user_id = ?1 THEN p.share_password_hash ELSE NULL END AS share_password_hash,
            p.tags,
            p.created_at,
            p.updated_at,
            CASE WHEN p.user_id = ?1 THEN 'owner' ELSE m.role END AS role,
            COALESCE(ic.track_count, 0) AS track_count
       FROM music_playlist p
       LEFT JOIN music_playlist_member m
         ON m.owner_user_id = p.user_id AND m.playlist_id = p.id
        AND m.user_id = ?1 AND m.status = 'accepted'
       LEFT JOIN (
         SELECT i.user_id, i.playlist_id, COUNT(*) AS track_count
           FROM music_playlist_item i
           JOIN music_track t
             ON t.user_id = i.user_id AND t.id = i.track_id AND t.deleted_at IS NULL
          WHERE i.user_id = ?1 OR i.user_id IN (
            SELECT owner_user_id FROM music_playlist_member WHERE user_id = ?1 AND status = 'accepted'
          )
          GROUP BY i.user_id, i.playlist_id
       ) ic ON ic.user_id = p.user_id AND ic.playlist_id = p.id
      WHERE p.user_id = ?1 OR m.user_id IS NOT NULL
      ORDER BY CASE WHEN p.user_id = ?1 THEN 0 ELSE 1 END,
               (p.pinned_at IS NULL), p.pinned_at DESC, p.sort_order, p.created_at, p.id`,
  ).bind(store.userId).all<PlaylistRow>()
  return results.map(toPlaylist)
}

export async function resolvePlaylistAccess(store: MusicStore, id: string): Promise<{ ownerId: string; role: 'owner' | 'editor' } | null> {
  const row = await store.db.prepare(
    `SELECT p.user_id AS owner_id,
            CASE WHEN p.user_id = ?1 THEN 'owner' ELSE m.role END AS role
       FROM music_playlist p
       LEFT JOIN music_playlist_member m
         ON m.owner_user_id = p.user_id AND m.playlist_id = p.id
        AND m.user_id = ?1 AND m.status = 'accepted'
      WHERE p.id = ?2 AND (p.user_id = ?1 OR m.user_id IS NOT NULL)
      ORDER BY CASE WHEN p.user_id = ?1 THEN 0 ELSE 1 END
      LIMIT 1`,
  ).bind(store.userId, id).first<{ owner_id: string; role: string }>()
  if (!row) return null
  // Whitelist only roles this deployment writes; an unknown member row never falls back to owner.
  if (row.role !== 'owner' && row.role !== 'editor') return null
  return { ownerId: row.owner_id, role: row.role }
}

export async function resolveTrackAccess(store: MusicStore, id: string): Promise<{ ownerId: string } | null> {
  if (await store.getTrack(id)) return { ownerId: store.userId }
  const row = await store.db.prepare(
    `SELECT i.user_id AS owner_id
       FROM music_playlist_item i
       JOIN music_playlist p ON p.user_id = i.user_id AND p.id = i.playlist_id
       LEFT JOIN music_playlist_member m
         ON m.owner_user_id = p.user_id AND m.playlist_id = p.id
        AND m.user_id = ?1 AND m.status = 'accepted'
      WHERE i.track_id = ?2
        AND (p.user_id = ?1 OR m.user_id IS NOT NULL)
      LIMIT 1`,
  ).bind(store.userId, id).first<{ owner_id: string }>()
  return row ? { ownerId: row.owner_id } : null
}

export async function getPlaylist(store: MusicStore, id: string): Promise<MusicPlaylist | null> {
  const row = await store.playlistRow(id)
  return row ? toPlaylist(row) : null
}

export async function createPlaylist(store: MusicStore, input: MusicPlaylistInput): Promise<MusicPlaylist> {
  const folderId = input.folderId || null
  if (folderId && !(await store.getPlaylistFolder(folderId))) {
    throw ApiError.notFound('That playlist folder does not exist')
  }
  const now = Date.now()
  let sortOrder = input.sortOrder
  if (sortOrder === undefined) {
    const row = await store.db.prepare(
      `SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM music_playlist WHERE user_id = ?1`,
    ).bind(store.userId).first<{ next: number }>()
    sortOrder = row?.next ?? 0
  }
  const id = newId()
  await store.db.prepare(
    `INSERT INTO music_playlist
       (user_id, id, name, description, cover_url, provider, provider_id, kind, folder_id, sort_order, tags, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)`,
  ).bind(
    store.userId,
    id,
    input.name,
    input.description ?? '',
    input.coverUrl ?? '',
    input.provider ?? 'local',
    input.providerId ?? '',
    input.kind ?? 'manual',
    folderId,
    sortOrder,
    playlistTagsJson(input.tags) ?? '[]',
    now,
  ).run()
  return (await store.getPlaylist(id))!
}

export async function updatePlaylist(
  store: MusicStore,
  id: string,
  patch: MusicPlaylistPatch,
  expectedUpdatedAt?: number,
): Promise<MusicPlaylist | null> {
  const result = await store.db.prepare(
    `UPDATE music_playlist SET
       name = COALESCE(?3, name),
       description = COALESCE(?4, description),
       cover_url = COALESCE(?5, cover_url),
       cover_key = COALESCE(?6, cover_key),
       sort_order = COALESCE(?7, sort_order),
       updated_at = ?8,
       tags = COALESCE(?10, tags)
     WHERE user_id = ?1 AND id = ?2 AND (?9 IS NULL OR updated_at = ?9)`,
  ).bind(
    store.userId,
    id,
    patch.name ?? null,
    patch.description ?? null,
    patch.coverUrl ?? null,
    patch.coverKey ?? null,
    patch.sortOrder ?? null,
    Date.now(),
    expectedUpdatedAt ?? null,
    playlistTagsJson(patch.tags),
  ).run()
  if (!(result.meta.changes ?? 0)) {
    if (expectedUpdatedAt !== undefined && await store.playlistExists(id)) {
      throw new ApiError(409, 'conflict', 'The playlist changed since it was loaded')
    }
    return null
  }
  return store.getPlaylist(id)
}

export async function setPlaylistFolder(store: MusicStore, id: string, folderId: string | null): Promise<MusicPlaylist | null> {
  if (folderId && !(await store.getPlaylistFolder(folderId))) {
    throw ApiError.notFound('That playlist folder does not exist')
  }
  const result = await store.db.prepare(
    `UPDATE music_playlist SET folder_id = ?3, updated_at = ?4 WHERE user_id = ?1 AND id = ?2`,
  ).bind(store.userId, id, folderId, Date.now()).run()
  if (!(result.meta.changes ?? 0)) return null
  return store.getPlaylist(id)
}

export async function setPlaylistPinned(store: MusicStore, id: string, pinned: boolean): Promise<MusicPlaylist | null> {
  const now = Date.now()
  const result = await store.db.prepare(
    `UPDATE music_playlist SET
       pinned_at = CASE WHEN ?3 = 1 THEN COALESCE(pinned_at, ?4) ELSE NULL END,
       updated_at = ?5
     WHERE user_id = ?1 AND id = ?2`,
  ).bind(store.userId, id, pinned ? 1 : 0, now, now).run()
  if (!(result.meta.changes ?? 0)) return null
  return store.getPlaylist(id)
}

export async function setPlaylistShare(
  store: MusicStore,
  id: string,
  slug: string | null,
  expiresAt: number | null = null,
): Promise<MusicPlaylist | null> {
  const result = await store.db.prepare(
    `UPDATE music_playlist SET share_slug = ?3, share_expires_at = ?4, updated_at = ?5
      WHERE user_id = ?1 AND id = ?2`,
  ).bind(store.userId, id, slug, slug === null ? null : expiresAt, Date.now()).run()
  if (!(result.meta.changes ?? 0)) return null
  return store.getPlaylist(id)
}

export async function getPlaylistSharePasswordHash(store: MusicStore, id: string): Promise<string> {
  const row = await store.db.prepare(
    `SELECT share_password_hash FROM music_playlist WHERE id = ?1 AND share_slug IS NOT NULL LIMIT 1`,
  ).bind(id).first<{ share_password_hash: string }>()
  return row?.share_password_hash ?? ''
}

export async function setPlaylistShareOptions(
  store: MusicStore,
  id: string,
  options: { mode?: 'catalog' | 'stream'; passwordHash?: string },
): Promise<MusicPlaylist | null> {
  const updates: string[] = []
  const binds: unknown[] = [store.userId, id]
  if (options.mode !== undefined) {
    binds.push(options.mode)
    updates.push(`share_mode = ?${binds.length}`)
  }
  if (options.passwordHash !== undefined) {
    binds.push(options.passwordHash)
    updates.push(`share_password_hash = ?${binds.length}`)
  }
  if (updates.length === 0) return store.getPlaylist(id)
  binds.push(Date.now())
  const result = await store.db.prepare(
    `UPDATE music_playlist SET ${updates.join(', ')}, updated_at = ?${binds.length}
      WHERE user_id = ?1 AND id = ?2`,
  ).bind(...binds).run()
  if (!(result.meta.changes ?? 0)) return null
  return store.getPlaylist(id)
}

export async function rotatePlaylistShare(
  store: MusicStore,
  id: string,
  slug: string,
  expiresAt?: number | null,
): Promise<MusicPlaylist | null> {
  const result = await store.db.prepare(
    `UPDATE music_playlist SET
       share_slug = ?3,
       share_version = COALESCE(share_version, 1) + 1,
       share_expires_at = CASE WHEN ?4 THEN ?5 ELSE share_expires_at END,
       updated_at = ?6
     WHERE user_id = ?1 AND id = ?2`,
  ).bind(store.userId, id, slug, expiresAt !== undefined ? 1 : 0, expiresAt ?? null, Date.now()).run()
  if (!(result.meta.changes ?? 0)) return null
  return store.getPlaylist(id)
}

export async function findPlaylistByShareSlug(store: MusicStore, slug: string): Promise<{ userId: string; playlist: MusicPlaylist } | null> {
  const row = await store.db.prepare(
    `SELECT p.user_id, p.id, p.name, p.description, p.cover_url, p.cover_key, p.provider,
            p.provider_id, p.kind, p.folder_id, p.sort_order, p.pinned_at, p.share_slug, p.created_at,
            p.share_expires_at, p.share_version, p.share_mode, p.share_password_hash, p.updated_at,
            (SELECT COUNT(*) FROM music_playlist_item i
              JOIN music_track t ON t.user_id = i.user_id AND t.id = i.track_id AND t.deleted_at IS NULL
              WHERE i.user_id = p.user_id AND i.playlist_id = p.id) AS track_count
       FROM music_playlist p WHERE p.share_slug = ?1`,
  ).bind(slug).first<PlaylistRow>()
  if (!row) return null
  return { userId: row.user_id, playlist: toPlaylist(row) }
}

export async function getSharedPlaylistMeta(store: MusicStore, slug: string): Promise<{
  name: string
  description: string
  coverUrl: string
  coverKey: string
} | null> {
  const row = await store.db.prepare(
    `SELECT name, description, cover_url, cover_key FROM music_playlist
      WHERE share_slug = ?1 AND (share_expires_at IS NULL OR share_expires_at > ?2)`,
  ).bind(slug, Date.now()).first<{ name: string; description: string; cover_url: string; cover_key: string }>()
  return row
    ? { name: row.name, description: row.description, coverUrl: row.cover_url, coverKey: row.cover_key }
    : null
}

export async function getPlaylistCoverKey(store: MusicStore, id: string): Promise<string | null> {
  const row = await store.db.prepare(
    `SELECT cover_key FROM music_playlist WHERE user_id = ?1 AND id = ?2`,
  ).bind(store.userId, id).first<{ cover_key: string }>()
  return row?.cover_key || null
}

export async function deletePlaylist(store: MusicStore, id: string): Promise<boolean> {
  const results = await store.db.batch([
    store.db.prepare(`DELETE FROM music_playlist_member WHERE owner_user_id = ?1 AND playlist_id = ?2`)
      .bind(store.userId, id),
    store.db.prepare(`DELETE FROM music_playlist_item WHERE user_id = ?1 AND playlist_id = ?2`)
      .bind(store.userId, id),
    store.db.prepare(`DELETE FROM music_playlist WHERE user_id = ?1 AND id = ?2`)
      .bind(store.userId, id),
    store.db.prepare(`DELETE FROM music_recent
      WHERE user_id = ?1 AND kind = 'playlist' AND provider_id = ?2`)
      .bind(store.userId, id),
  ])
  return Boolean(results[2]?.meta.changes)
}

export async function reorderPlaylists(store: MusicStore, ids: readonly string[]): Promise<number> {
  const unique = [...new Set(ids)].filter(Boolean)
  if (!unique.length) return 0
  const now = Date.now()
  const statements = unique.map((id, index) => store.db.prepare(
    `UPDATE music_playlist SET sort_order = ?3, updated_at = ?4 WHERE user_id = ?1 AND id = ?2`,
  ).bind(store.userId, id, index, now))
  return store.runStatements(statements)
}

export async function listPlaylistItems(store: MusicStore, 
  playlistId: string,
  options: MusicListOptions = {},
): Promise<MusicPage<MusicPlaylistItemEntry> | null> {
  if (!(await store.playlistExists(playlistId))) return null
  const page = normalizeMusicPage(options.page)
  const limit = normalizeMusicLimit(options.limit)
  const offset = musicPageOffset(page, limit)
  const rawQuery = typeof options.q === 'string' ? options.q.trim().slice(0, 128) : ''
  // `~` escapes LIKE's own wildcards so a typed % or _ matches literally; every value stays bound.
  const literalPattern = rawQuery ? `%${rawQuery.replace(/[~%_]/g, '~$&')}%` : ''
  if (literalPattern && new TextEncoder().encode(literalPattern).byteLength > 50) {
    throw ApiError.badRequest('The playlist search is too long')
  }
  const literalPrefix = rawQuery ? `${rawQuery.replace(/[~%_]/g, '~$&')}%` : ''
  const pinyinQuery = normalizePinyinQuery(rawQuery)
  const pinyinPattern = pinyinQuery ? `%${pinyinQuery}%` : ''
  const pinyinPrefix = pinyinQuery ? `${pinyinQuery}%` : ''
  const literalMatches = (index: string) => `(t.title LIKE ?${index} ESCAPE '~' OR t.album LIKE ?${index} ESCAPE '~'
    OR EXISTS (SELECT 1 FROM json_each(t.artists) AS artist
                WHERE json_extract(artist.value, '$.name') LIKE ?${index} ESCAPE '~'))`
  const pinyinMatches = (index: string) => `(t.search_pinyin LIKE ?${index} ESCAPE '~'
    OR t.search_initials LIKE ?${index} ESCAPE '~')`
  const matches = (literalIndex: string, pinyinIndex: string) => `(?${literalIndex} = '' OR ${literalMatches(literalIndex)}
    OR (?${pinyinIndex} <> '' AND ${pinyinMatches(pinyinIndex)}))`
  const totalRow = await store.db.prepare(
    `SELECT COUNT(*) AS count FROM music_playlist_item i
      JOIN music_track t ON t.user_id = i.user_id AND t.id = i.track_id AND t.deleted_at IS NULL
     WHERE i.user_id = ?1 AND i.playlist_id = ?2 AND ${matches('3', '4')}`,
  ).bind(store.userId, playlistId, literalPattern, pinyinPattern).first<{ count: number }>()
  const total = totalRow?.count ?? 0
  const { results } = await store.db.prepare(
    `SELECT i.playlist_id, i.track_id, i.position, i.added_at, ${TRACK_COLUMNS_T}
       FROM music_playlist_item i
       JOIN music_track t ON t.user_id = i.user_id AND t.id = i.track_id AND t.deleted_at IS NULL
      WHERE i.user_id = ?1 AND i.playlist_id = ?2 AND ${matches('5', '6')}
      ORDER BY CASE
                 WHEN ?7 <> '' AND ${literalMatches('7')} THEN 0
                 WHEN ?8 <> '' AND ${pinyinMatches('8')} THEN 1
                 ELSE 2
               END,
               i.position, i.track_id
      LIMIT ?3 OFFSET ?4`,
  ).bind(
    store.userId,
    playlistId,
    limit,
    offset,
    literalPattern,
    pinyinPattern,
    literalPrefix,
    pinyinPrefix,
  ).all<PlaylistItemTrackRow>()
  const items = results.map((row) => ({
    playlistId: row.playlist_id,
    trackId: row.track_id,
    position: row.position,
    addedAt: row.added_at,
    track: toTrack(row),
  }))
  return pageOf(items, total, offset)
}

export async function addPlaylistItem(store: MusicStore, playlistId: string, trackId: string): Promise<MusicPlaylistItem | null> {
  if (!(await store.playlistExists(playlistId))) return null
  if (!(await store.getTrack(trackId))) return null
  const existing = await store.playlistItemRow(playlistId, trackId)
  if (existing) return existing
  const countRow = await store.db.prepare(
    `SELECT COUNT(*) AS count FROM music_playlist_item WHERE user_id = ?1 AND playlist_id = ?2`,
  ).bind(store.userId, playlistId).first<{ count: number }>()
  if ((countRow?.count ?? 0) >= MUSIC_LIMITS.playlistItems) {
    throw ApiError.badRequest('The playlist has reached its item limit')
  }
  const maxRow = await store.db.prepare(
    `SELECT COALESCE(MAX(position), 0) AS max FROM music_playlist_item WHERE user_id = ?1 AND playlist_id = ?2`,
  ).bind(store.userId, playlistId).first<{ max: number }>()
  const item: MusicPlaylistItem = {
    playlistId,
    trackId,
    position: (maxRow?.max ?? 0) + 1,
    addedAt: Date.now(),
  }
  await store.db.prepare(
    `INSERT INTO music_playlist_item (user_id, playlist_id, track_id, position, added_at)
     SELECT ?1, ?2, ?3, ?4, ?5
      WHERE EXISTS (SELECT 1 FROM music_playlist WHERE user_id = ?1 AND id = ?2)
        AND EXISTS (SELECT 1 FROM music_track WHERE user_id = ?1 AND id = ?3 AND deleted_at IS NULL)
     ON CONFLICT DO NOTHING`,
  ).bind(store.userId, playlistId, trackId, item.position, item.addedAt).run()
  return item
}

export async function addPlaylistItems(store: MusicStore, playlistId: string, trackIds: readonly string[]): Promise<number | null> {
  if (!(await store.playlistExists(playlistId))) return null
  const unique = [...new Set(trackIds)].filter(Boolean)
  if (!unique.length) return 0
  const owned = new Set((await store.getTracks(unique)).map((track) => track.id))
  const candidates = unique.filter((id) => owned.has(id))
  if (!candidates.length) return 0

  const existingRows = await store.db.prepare(
    `SELECT track_id FROM music_playlist_item WHERE user_id = ?1 AND playlist_id = ?2`,
  ).bind(store.userId, playlistId).all<{ track_id: string }>()
  const existing = new Set(existingRows.results.map((row) => row.track_id))
  const toAdd = candidates.filter((id) => !existing.has(id))
  if (!toAdd.length) return 0

  const countRow = await store.db.prepare(
    `SELECT COUNT(*) AS count FROM music_playlist_item WHERE user_id = ?1 AND playlist_id = ?2`,
  ).bind(store.userId, playlistId).first<{ count: number }>()
  const count = countRow?.count ?? 0
  if (count + toAdd.length > MUSIC_LIMITS.playlistItems) {
    throw ApiError.badRequest('The playlist would exceed its item limit')
  }

  const maxRow = await store.db.prepare(
    `SELECT COALESCE(MAX(position), 0) AS max FROM music_playlist_item WHERE user_id = ?1 AND playlist_id = ?2`,
  ).bind(store.userId, playlistId).first<{ max: number }>()
  const base = maxRow?.max ?? 0
  const addedAt = Date.now()
  const statements = toAdd.map((trackId, index) => store.db.prepare(
    `INSERT INTO music_playlist_item (user_id, playlist_id, track_id, position, added_at)
     SELECT ?1, ?2, ?3, ?4, ?5
      WHERE EXISTS (SELECT 1 FROM music_playlist WHERE user_id = ?1 AND id = ?2)
        AND EXISTS (SELECT 1 FROM music_track WHERE user_id = ?1 AND id = ?3 AND deleted_at IS NULL)
     ON CONFLICT DO NOTHING`,
  ).bind(store.userId, playlistId, trackId, base + index + 1, addedAt))
  return store.runStatements(statements)
}

export async function removePlaylistItem(store: MusicStore, playlistId: string, trackId: string): Promise<boolean> {
  const item = await store.playlistItemRow(playlistId, trackId)
  if (!item) return false
  const results = await store.db.batch([
    store.db.prepare(
      `DELETE FROM music_playlist_item WHERE user_id = ?1 AND playlist_id = ?2 AND track_id = ?3`,
    ).bind(store.userId, playlistId, trackId),
    store.db.prepare(
      `UPDATE music_playlist_item SET position = position - 1
        WHERE user_id = ?1 AND playlist_id = ?2 AND position > ?3`,
    ).bind(store.userId, playlistId, item.position),
  ])
  return ((results[0]?.meta.changes as number | undefined) ?? 0) > 0
}

export async function reorderPlaylistItems(store: MusicStore, playlistId: string, trackIds: readonly string[]): Promise<number | null> {
  if (!(await store.playlistExists(playlistId))) return null
  const unique = [...new Set(trackIds.map((id) => id.trim()).filter(Boolean))]
  if (!unique.length) return 0
  const encoded = JSON.stringify(unique)
  // One statement over `json_each` instead of one UPDATE per id: a long playlist would otherwise
  // spend hundreds of D1 subrequests and could only be partially applied.
  const statements = [
    store.db.prepare(
      `UPDATE music_playlist_item
          SET position = (
            SELECT CAST(json_each.key AS INTEGER) + 1
              FROM json_each(?3) WHERE json_each.value = music_playlist_item.track_id
          )
        WHERE user_id = ?1 AND playlist_id = ?2
          AND track_id IN (SELECT value FROM json_each(?3))`,
    ).bind(store.userId, playlistId, encoded),
    store.db.prepare(`UPDATE music_playlist SET updated_at = ?3 WHERE user_id = ?1 AND id = ?2`)
      .bind(store.userId, playlistId, Date.now()),
  ]
  const results = await store.db.batch(statements)
  return results[0]?.meta.changes ?? 0
}
