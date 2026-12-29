// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Env } from '../src/worker/env'
import { MUSIC_SCHEMA_STATEMENTS } from '../src/worker/music/schema'
import { completeMusicUpload, startMusicUpload, uploadMusicPart } from '../src/worker/music/upload-store'
import { readImageSize } from '../src/worker/lib/image'
import { sha256HexOfBlob } from '../src/client/features/music/upload-hash'
import { prepareUploadCover, scaledCoverDimensions } from '../src/client/features/music/upload-cover'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket, type TestR2Bucket } from './doubles/bindings'

const OWNER = 'a'.repeat(26)
const MP3_BYTES = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])

let sqlite: DatabaseSync
let bucket: TestR2Bucket
let env: Env

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of MUSIC_SCHEMA_STATEMENTS) sqlite.exec(statement)
  sqlite.exec('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  bucket = testR2Bucket()
  env = testBindings(makeD1(sqlite), { FILES: bucket })
})

afterEach(() => {
  sqlite.close()
})

function queryValue<T>(sql: string, ...args: unknown[]): T {
  return sqlite.prepare(sql).get(...(args as never[])) as T
}

function box(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.byteLength)
  new DataView(out.buffer).setUint32(0, out.byteLength)
  out.set(new TextEncoder().encode(type), 4)
  out.set(payload, 8)
  return out
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.byteLength
  }
  return out
}

function avifHeader(width: number, height: number): Uint8Array {
  const ftyp = box('ftyp', concat(new TextEncoder().encode('avif'), new Uint8Array([0, 0, 0, 0])))
  const ispePayload = new Uint8Array(12)
  const view = new DataView(ispePayload.buffer)
  view.setUint32(0, 0)
  view.setUint32(4, width)
  view.setUint32(8, height)
  const metaPayload = concat(new Uint8Array([0, 0, 0, 0]), box('ispe', ispePayload))
  return concat(ftyp, box('meta', metaPayload))
}

describe('music upload sha256 and idempotency (P1-05/P1-06)', () => {
  it('incremental sha256 matches node crypto across chunk boundaries', async () => {
    const data = new Uint8Array(9 * 1024 * 1024 + 137).map((_, index) => index % 251)
    const blob = new Blob([data])
    const expected = createHash('sha256').update(data).digest('hex')
    expect(await sha256HexOfBlob(blob)).toBe(expected)
  })

  it('stores sha256 on the task and writes it to the completed track', async () => {
    const sha256 = createHash('sha256').update(MP3_BYTES).digest('hex')
    const init = await startMusicUpload(env, OWNER, {
      filename: 'song.mp3',
      mime: 'audio/mpeg',
      size: MP3_BYTES.byteLength,
      format: 'mp3',
      metadata: { title: 'Song', artists: ['Singer'] },
      sha256,
      clientToken: 'token-1',
    })
    expect(queryValue<{ sha256: string }>('SELECT sha256 FROM music_upload WHERE user_id = ? AND id = ?', OWNER, init.uploadId).sha256).toBe(sha256)
    await uploadMusicPart(env, OWNER, init.uploadId, 1, MP3_BYTES)
    const complete = await completeMusicUpload(env, OWNER, init.uploadId)
    expect(complete.track.sha256).toBe(sha256)
    const track = queryValue<{ sha256: string }>('SELECT sha256 FROM music_track WHERE user_id = ? AND id = ?', OWNER, init.uploadId)
    expect(track.sha256).toBe(sha256)
  })

  it('init is idempotent per clientToken and distinguishes name conflicts from busy slots', async () => {
    const base = {
      mime: 'audio/mpeg',
      size: MP3_BYTES.byteLength,
      format: 'mp3',
      metadata: { title: 'Song', artists: ['Singer'] },
      sha256: createHash('sha256').update(MP3_BYTES).digest('hex'),
    }
    const first = await startMusicUpload(env, OWNER, { ...base, filename: 'one.mp3', clientToken: 'stable-token' })
    const duplicate = await startMusicUpload(env, OWNER, { ...base, filename: 'one.mp3', clientToken: 'stable-token' })
    expect(duplicate.uploadId).toBe(first.uploadId)

    const conflict = await startMusicUpload(env, OWNER, { ...base, filename: 'one.mp3', clientToken: 'other-token' })
      .then(() => null, (error: unknown) => error as { status: number; code: string })
    expect(conflict?.status).toBe(409)
    expect(conflict?.code).toBe('music_upload_name_conflict')

    let busy: { status: number; code: string } | null = null
    for (let index = 0; index < 8; index += 1) {
      try {
        await startMusicUpload(env, OWNER, { ...base, filename: `fill-${index}.mp3`, clientToken: `fill-${index}` })
      } catch (error) {
        busy = error as { status: number; code: string }
        break
      }
    }
    expect(busy?.status).toBe(409)
    expect(busy?.code).toBe('music_upload_busy')
  })
})

describe('music cover normalization (P1-04)', () => {
  it('caps the long edge at 1200 px while preserving aspect ratio', () => {
    expect(scaledCoverDimensions(4000, 3000)).toEqual({ width: 1200, height: 900 })
    expect(scaledCoverDimensions(600, 800)).toEqual({ width: 600, height: 800 })
  })

  it('honors EXIF orientation through createImageBitmap and returns a JPEG cover', async () => {
    const originalBitmap = globalThis.createImageBitmap
    const originalCanvas = globalThis.OffscreenCanvas
    const drawn: Array<[number, number]> = []
    globalThis.createImageBitmap = (async () => ({ width: 3000, height: 4000, close: () => {} })) as unknown as typeof createImageBitmap
    globalThis.OffscreenCanvas = class {
      constructor(public width: number, public height: number) {}
      getContext() {
        return { drawImage: () => drawn.push([this.width, this.height]) }
      }
      async convertToBlob() {
        return new Blob([new Uint8Array(120 * 1024)], { type: 'image/jpeg' })
      }
    } as unknown as typeof OffscreenCanvas
    try {
      const result = await prepareUploadCover(new Blob([new Uint8Array(6 * 1024 * 1024)], { type: 'image/jpeg' }))
      expect(result.blob?.type).toBe('image/jpeg')
      expect(result.blob!.size).toBeLessThan(600 * 1024)
      expect(result.thumb?.type).toBe('image/jpeg')
      expect(drawn).toEqual([[144, 192], [900, 1200]])
    } finally {
      globalThis.createImageBitmap = originalBitmap
      globalThis.OffscreenCanvas = originalCanvas
    }
  })

  it('reads AVIF pixel dimensions from nested ispe boxes', () => {
    expect(readImageSize(avifHeader(1920, 1080), 'image/avif')).toEqual({ width: 1920, height: 1080 })
  })
})