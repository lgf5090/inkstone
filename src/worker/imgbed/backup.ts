export interface ImgbedBackupExtras {
  shares: {
    id: string
    fileId: string
    hasPassword: boolean
    expiresAt: number | null
    revokedAt: number | null
    createdAt: number
  }[]
  albums: {
    id: string
    name: string
    description: string
    coverFileId?: string | null
    hasPublicShare: boolean
    shareHasPassword: boolean
    shareExpiresAt: number | null
    createdAt: number
    updatedAt: number
  }[]
  albumFiles: { albumId: string; fileId: string; position?: number; createdAt: number }[]
  davDirectories: { path: string; createdAt: number; updatedAt: number }[]
  davProperties: { path: string; value: string; updatedAt: number }[]
}

export async function readBackupExtras(db: D1Database): Promise<ImgbedBackupExtras> {
  const [shares, albums, albumFiles, davDirectories, davProperties] = await Promise.all([
    db.prepare('SELECT id, file_id, password_hash, expires_at, revoked_at, created_at FROM imgbed_share_tokens ORDER BY created_at, id').all<{
      id: string; file_id: string; password_hash: string; expires_at: number | null; revoked_at: number | null; created_at: number
    }>(),
    db.prepare('SELECT id, name, description, cover_file_id, share_token_hash, share_password_hash, share_expires_at, created_at, updated_at FROM imgbed_albums ORDER BY created_at, id').all<{
      id: string; name: string; description: string; cover_file_id: string | null; share_token_hash: string | null; share_password_hash: string; share_expires_at: number | null; created_at: number; updated_at: number
    }>(),
    db.prepare('SELECT album_id, file_id, position, created_at FROM imgbed_album_files ORDER BY album_id, position, file_id').all<{ album_id: string; file_id: string; position: number; created_at: number }>(),
    db.prepare('SELECT path, created_at, updated_at FROM imgbed_dav_directories ORDER BY path').all<{ path: string; created_at: number; updated_at: number }>(),
    db.prepare('SELECT path, value, updated_at FROM imgbed_dav_properties ORDER BY path').all<{ path: string; value: string; updated_at: number }>(),
  ])
  return {
    shares: (shares.results ?? []).map((row) => ({
      id: row.id,
      fileId: row.file_id,
      hasPassword: Boolean(row.password_hash),
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      createdAt: row.created_at,
    })),
    albums: (albums.results ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      coverFileId: row.cover_file_id,
      hasPublicShare: Boolean(row.share_token_hash),
      shareHasPassword: Boolean(row.share_password_hash),
      shareExpiresAt: row.share_expires_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
    albumFiles: (albumFiles.results ?? []).map((row) => ({ albumId: row.album_id, fileId: row.file_id, position: row.position, createdAt: row.created_at })),
    davDirectories: (davDirectories.results ?? []).map((row) => ({ path: row.path, createdAt: row.created_at, updatedAt: row.updated_at })),
    davProperties: (davProperties.results ?? []).map((row) => ({ path: row.path, value: row.value, updatedAt: row.updated_at })),
  }
}

export async function restoreBackupExtras(
  db: D1Database,
  input: Partial<ImgbedBackupExtras>,
): Promise<{ albums: number; shares: number; albumFiles: number; davDirectories: number; davProperties: number }> {
  const now = Date.now()
  const albumStatements: D1PreparedStatement[] = (input.albums ?? []).map((album) => db.prepare(
    `INSERT INTO imgbed_albums (id, name, description, cover_file_id, share_token_hash, share_password_hash, share_expires_at, share_revoked_at, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, NULL, '', NULL, NULL, ?5, ?6)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, cover_file_id = excluded.cover_file_id,
       share_token_hash = NULL, share_password_hash = '', share_expires_at = NULL, share_revoked_at = NULL,
       created_at = excluded.created_at, updated_at = excluded.updated_at`,
  ).bind(album.id, album.name, album.description, album.coverFileId ?? null, album.createdAt, album.updatedAt))
  if (albumStatements.length) await db.batch(albumStatements)

  const membershipStatements: D1PreparedStatement[] = (input.albumFiles ?? []).map((item) => db.prepare(
    'INSERT OR IGNORE INTO imgbed_album_files (album_id, file_id, position, created_at) VALUES (?1, ?2, ?3, ?4)',
  ).bind(item.albumId, item.fileId, item.position ?? 0, item.createdAt))
  if (membershipStatements.length) await db.batch(membershipStatements)

  const shareStatements: D1PreparedStatement[] = (input.shares ?? []).map((share) => db.prepare(
    `INSERT INTO imgbed_share_tokens (id, token_hash, file_id, password_hash, expires_at, revoked_at, created_at)
     VALUES (?1, ?2, ?3, '', ?4, ?5, ?6)
     ON CONFLICT(id) DO UPDATE SET token_hash = excluded.token_hash, file_id = excluded.file_id, password_hash = '',
       expires_at = excluded.expires_at, revoked_at = excluded.revoked_at, created_at = excluded.created_at`,
  ).bind(share.id, `revoked:${share.id}`, share.fileId, share.expiresAt, share.revokedAt ?? now, share.createdAt))
  if (shareStatements.length) await db.batch(shareStatements)

  const directoryStatements: D1PreparedStatement[] = (input.davDirectories ?? []).map((directory) => db.prepare(
    `INSERT INTO imgbed_dav_directories (path, created_at, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT(path) DO UPDATE SET created_at = excluded.created_at, updated_at = excluded.updated_at`,
  ).bind(directory.path, directory.createdAt, directory.updatedAt))
  if (directoryStatements.length) await db.batch(directoryStatements)

  const propertyStatements: D1PreparedStatement[] = (input.davProperties ?? []).map((property) => db.prepare(
    `INSERT INTO imgbed_dav_properties (path, value, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT(path) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).bind(property.path, property.value, property.updatedAt))
  if (propertyStatements.length) await db.batch(propertyStatements)

  return {
    albums: albumStatements.length,
    shares: shareStatements.length,
    albumFiles: membershipStatements.length,
    davDirectories: directoryStatements.length,
    davProperties: propertyStatements.length,
  }
}
