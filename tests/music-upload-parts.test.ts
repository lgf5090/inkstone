// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MUSIC_SCHEMA_STATEMENTS } from '../src/worker/music/schema'
import { MusicUploadStore } from '../src/worker/music/upload-store'
import { sanitizeUploadMetadata } from '../src/worker/music/metadata'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync
let uploads: MusicUploadStore

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of MUSIC_SCHEMA_STATEMENTS) sqlite.exec(statement)
  uploads = new MusicUploadStore(makeD1(sqlite), 'u1')
})

afterEach(() => {
  sqlite.close()
})

async function start(id: string, size = 3 * 8 * 1024 * 1024): Promise<void> {
  const inserted = await uploads.insert({
    id,
    filename: 'song.flac',
    mime: 'audio/flac',
    size,
    format: 'flac',
    r2Key: `music/flac/u1/${id}.flac`,
    r2UploadId: `r2-${id}`,
    metadata: sanitizeUploadMetadata(undefined, 'Song'),
  })
  expect(inserted).toBe(true)
}

function partRows(): number {
  return (sqlite.prepare(`SELECT COUNT(*) AS count FROM music_upload_part WHERE user_id = 'u1'`).get() as { count: number }).count
}

describe('music upload parts', () => {
  it('keeps every part when two writes land together', async () => {
    await start('u-1')
    const results = await Promise.all([
      uploads.addPart('u-1', { partNumber: 1, etag: 'etag-1', size: 10 }),
      uploads.addPart('u-1', { partNumber: 2, etag: 'etag-2', size: 20 }),
    ])
    expect(results).toEqual([true, true])
    const snapshot = await uploads.get('u-1')
    expect(snapshot?.parts).toEqual([
      { partNumber: 1, etag: 'etag-1', size: 10 },
      { partNumber: 2, etag: 'etag-2', size: 20 },
    ])
  })

  it('replaces a part that is uploaded again instead of duplicating it', async () => {
    await start('u-1')
    expect(await uploads.addPart('u-1', { partNumber: 1, etag: 'old', size: 10 })).toBe(true)
    expect(await uploads.addPart('u-1', { partNumber: 1, etag: 'new', size: 11 })).toBe(true)
    expect((await uploads.get('u-1'))?.parts).toEqual([{ partNumber: 1, etag: 'new', size: 11 }])
    expect(partRows()).toBe(1)
  })

  it('refuses parts once the task stopped accepting them', async () => {
    await start('u-1')
    expect(await uploads.addPart('u-1', { partNumber: 1, etag: 'etag-1', size: 10 })).toBe(true)
    await uploads.markAborted('u-1')
    expect(await uploads.addPart('u-1', { partNumber: 2, etag: 'etag-2', size: 20 })).toBe(false)
    expect(partRows()).toBe(0)
    expect((await uploads.get('u-1'))?.upload.status).toBe('aborted')
  })

  it('backfills parts recorded in the legacy JSON column on first read', async () => {
    await start('u-1')
    const legacy = [
      { partNumber: 2, etag: 'etag-2', size: 20 },
      { partNumber: 1, etag: 'etag-1', size: 10 },
    ]
    sqlite.prepare(`UPDATE music_upload SET parts_json = ? WHERE user_id = 'u1' AND id = 'u-1'`).run(JSON.stringify(legacy))
    expect((await uploads.get('u-1'))?.parts).toEqual([
      { partNumber: 1, etag: 'etag-1', size: 10 },
      { partNumber: 2, etag: 'etag-2', size: 20 },
    ])
    expect(partRows()).toBe(2)
    expect(await uploads.addPart('u-1', { partNumber: 3, etag: 'etag-3', size: 30 })).toBe(true)
    expect((await uploads.get('u-1'))?.parts.map((part) => part.partNumber)).toEqual([1, 2, 3])
  })

  it('drops part rows when the task completes, fails or aborts', async () => {
    await start('u-1')
    await start('u-2')
    await start('u-3')
    for (const id of ['u-1', 'u-2', 'u-3']) {
      expect(await uploads.addPart(id, { partNumber: 1, etag: 'etag-1', size: 10 })).toBe(true)
    }
    await uploads.markFailed('u-1', 'broken')
    expect(await uploads.claimCompletion('u-2')).toBe(true)
    await uploads.markCompleted('u-2', { trackId: 't-2', format: 'flac', size: 10 })
    await uploads.markAborted('u-3')
    expect(partRows()).toBe(0)
    expect((await uploads.get('u-1'))?.upload.status).toBe('failed')
    expect((await uploads.get('u-2'))?.upload.status).toBe('completed')
    expect((await uploads.get('u-3'))?.upload.status).toBe('aborted')
  })
})