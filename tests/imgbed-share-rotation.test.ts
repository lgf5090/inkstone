// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { makeD1 } from './doubles/d1-sqlite'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { createFileShare, resolveFileShare, rotateFileShare } from '../src/worker/imgbed/shares'
import { createAlbum, createAlbumShare, resolveAlbumShare, rotateAlbumShare } from '../src/worker/imgbed/albums'
import { insertFile } from '../src/worker/imgbed/store'

async function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const db = makeD1(sqlite)
  await insertFile(db, {
    id: 'photo.png', objectKey: 'imgbed/photo.png', fileName: 'photo.png', fileType: 'image/png', sizeBytes: 4,
    width: null, height: null, uploadIp: null, uploadAddress: null, source: 'cfr2', channel: 'CloudflareR2',
    channelName: 'R2', channelId: 'channel', uploaderId: null, createdAt: 1,
  })
  return { sqlite, db }
}

describe('imgbed share rotation', () => {
  it('rotates an album capability without changing its password or expiry', async () => {
    const { sqlite, db } = await setup()
    const album = await createAlbum(db, 'Album', '')
    const expiresAt = Date.now() + 60_000
    const oldToken = await createAlbumShare(db, album.id, { passwordHash: 'album-password-hash', expiresAt })
    const newToken = await rotateAlbumShare(db, album.id)
    expect(newToken).not.toBeNull()
    expect(newToken).not.toBe(oldToken)
    expect(await resolveAlbumShare(db, oldToken)).toBeNull()
    expect(await resolveAlbumShare(db, newToken!)).toMatchObject({ id: album.id, passwordHash: 'album-password-hash', expiresAt })
    sqlite.close()
  })

  it('revokes the old capability and preserves password and expiry on the new one', async () => {
    const { sqlite, db } = await setup()
    const expiresAt = Date.now() + 60_000
    const created = await createFileShare(db, { fileId: 'photo.png', passwordHash: 'password-hash', expiresAt })
    const rotated = await rotateFileShare(db, created.share.id)
    expect(rotated).not.toBeNull()
    expect(rotated!.token).not.toBe(created.token)
    expect(rotated!.share).toMatchObject({ fileId: 'photo.png', hasPassword: true, expiresAt, revokedAt: null })
    expect(await resolveFileShare(db, created.token)).toBeNull()
    expect(await resolveFileShare(db, rotated!.token)).not.toBeNull()
    expect(await rotateFileShare(db, created.share.id)).toBeNull()
    sqlite.close()
  })
})
