// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { Env } from '../src/worker/env'
import { MusicStore } from '../src/worker/music/store'
import {
  MusicUploadStore,
  abortMusicUpload,
  completeMusicUpload,
  startMusicUpload,
  uploadMusicPart,
} from '../src/worker/music/upload-store'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket, type TestR2Bucket } from './doubles/bindings'

const OWNER = 'a'.repeat(26)
const MP3_BYTES = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])

let sqlite: DatabaseSync
let bucket: TestR2Bucket
let env: Env

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((res) => { resolve = res })
  return { promise, resolve }
}

async function settle<T>(promise: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  try {
    return { ok: true, value: await promise }
  } catch (error) {
    return { ok: false, error }
  }
}

function expectConflict(error: unknown): void {
  expect(error).toBeInstanceOf(Error)
  expect((error as { status?: number }).status).toBe(409)
}

function statusOf(id: string): string | undefined {
  return (sqlite.prepare('SELECT status FROM music_upload WHERE user_id = ? AND id = ?').get(OWNER, id) as { status: string } | undefined)?.status
}

function uploadTrackCount(id: string): number {
  return (sqlite.prepare('SELECT COUNT(*) AS count FROM music_track WHERE user_id = ? AND provider_id = ? AND deleted_at IS NULL')
    .get(OWNER, id) as { count: number }).count
}

function partRowCount(id: string): number {
  return (sqlite.prepare('SELECT COUNT(*) AS count FROM music_upload_part WHERE user_id = ? AND upload_id = ?')
    .get(OWNER, id) as { count: number }).count
}

async function seedUpload(title = 'Song'): Promise<string> {
  const init = await startMusicUpload(env, OWNER, {
    filename: `${title.toLowerCase()}.mp3`,
    mime: 'audio/mpeg',
    size: MP3_BYTES.byteLength,
    format: 'mp3',
    metadata: { title, artists: ['Singer'] },
  })
  await uploadMusicPart(env, OWNER, init.uploadId, 1, MP3_BYTES)
  return init.uploadId
}

function pauseMultipartMerge(mergeStarted: { resolve: () => void }, releaseMerge: { promise: Promise<void> }): void {
  const realResume = bucket.resumeMultipartUpload.bind(bucket)
  bucket.resumeMultipartUpload = (key, uploadId) => {
    const session = realResume(key, uploadId)
    return {
      ...session,
      complete: async (parts: R2UploadedPart[]) => {
        mergeStarted.resolve()
        await releaseMerge.promise
        return session.complete(parts)
      },
    }
  }
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  bucket = testR2Bucket()
  env = testBindings(makeD1(sqlite), { FILES: bucket })
})

afterEach(() => {
  vi.restoreAllMocks()
  sqlite.close()
})

describe('music upload completing state machine', () => {
  it('claimCompletion moves the row to completing so parts, cover, abort and re-claim are refused', async () => {
    const id = await seedUpload()
    const uploads = new MusicUploadStore(env.DB, OWNER)

    expect(await uploads.claimCompletion(id)).toBe(true)
    const snapshot = await uploads.get(id)
    expect(snapshot?.upload.status).toBe('completing')
    expect(snapshot?.r2UploadId).toBeNull()
    const page = await uploads.listPage()
    expect(page.items.find((item) => item.id === id)?.status).toBe('completing')

    expect(await uploads.addPart(id, { partNumber: 1, etag: 'late', size: MP3_BYTES.byteLength })).toBe(false)
    expect(await uploads.setCoverKey(id, 'music/cover/test.jpg')).toBe(false)
    expect(await uploads.markAborted(id)).toBe(false)
    expect(await uploads.claimCompletion(id)).toBe(false)
    expect(statusOf(id)).toBe('completing')
  })

  it('markCompleted only runs from completing and never wipes parts when the claim is missing', async () => {
    const uploadingId = await seedUpload('Uploading')
    const uploads = new MusicUploadStore(env.DB, OWNER)

    await expect(uploads.markCompleted(uploadingId, {
      trackId: 'track-1', format: 'mp3', size: MP3_BYTES.byteLength,
    })).rejects.toThrow()
    expect(partRowCount(uploadingId)).toBe(1)
    expect(statusOf(uploadingId)).toBe('uploading')

    const abortedId = await seedUpload('Aborted')
    expect(await uploads.markAborted(abortedId)).toBe(true)
    await expect(uploads.markCompleted(abortedId, {
      trackId: 'track-2', format: 'mp3', size: MP3_BYTES.byteLength,
    })).rejects.toThrow()
    expect(statusOf(abortedId)).toBe('aborted')

    const completingId = await seedUpload('Completing')
    expect(await uploads.claimCompletion(completingId)).toBe(true)
    await uploads.markCompleted(completingId, { trackId: completingId, format: 'mp3', size: MP3_BYTES.byteLength })
    expect(statusOf(completingId)).toBe('completed')
    expect(partRowCount(completingId)).toBe(0)
  })

  it('returns 409 to abort arriving during the merge and finishes completed with track and audio intact', async () => {
    const id = await seedUpload()
    const mergeStarted = deferred()
    const releaseMerge = deferred()
    pauseMultipartMerge(mergeStarted, releaseMerge)

    const settledComplete = settle(completeMusicUpload(env, OWNER, id))
    let abortError: unknown = null
    try {
      await mergeStarted.promise
      expect(statusOf(id)).toBe('completing')
      await abortMusicUpload(env, OWNER, id).catch((error: unknown) => { abortError = error })
    } finally {
      releaseMerge.resolve()
    }

    const completed = await settledComplete
    expect(completed.ok).toBe(true)
    expectConflict(abortError)
    if (!completed.ok) throw completed.error
    expect(completed.value.upload.status).toBe('completed')
    expect(completed.value.track.id).toBe(id)
    const r2Key = completed.value.track.r2Key
    expect(r2Key).toBeTruthy()
    expect(statusOf(id)).toBe('completed')
    expect(uploadTrackCount(id)).toBe(1)
    expect(r2Key && bucket.objects.has(r2Key)).toBe(true)
    expect(partRowCount(id)).toBe(0)
  })

  it('keeps an abort that claimed first terminal while the competing completion fails with 409', async () => {
    const id = await seedUpload()
    const claimReached = deferred()
    const releaseClaim = deferred()
    const realClaim = MusicUploadStore.prototype.claimCompletion
    vi.spyOn(MusicUploadStore.prototype, 'claimCompletion').mockImplementation(async function (this: MusicUploadStore, uploadId: string) {
      claimReached.resolve()
      await releaseClaim.promise
      return realClaim.call(this, uploadId)
    })

    const settledComplete = settle(completeMusicUpload(env, OWNER, id))
    await claimReached.promise
    await abortMusicUpload(env, OWNER, id)
    releaseClaim.resolve()
    const outcome = await settledComplete
    expect(outcome.ok).toBe(false)
    if (outcome.ok) throw new Error('Expected completion to conflict after abort claimed the upload')
    expectConflict(outcome.error)

    expect(statusOf(id)).toBe('aborted')
    expect(uploadTrackCount(id)).toBe(0)
    expect(bucket.objects.size).toBe(0)
    expect(partRowCount(id)).toBe(0)
  })

  it('stays consistent under concurrent double complete, abort and part uploads', async () => {
    let completed = 0
    let aborted = 0

    for (let iteration = 0; iteration < 30; iteration += 1) {
      const id = await seedUpload(`Race ${iteration}`)
      const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
      const runComplete = async () => {
        if (iteration % 2 === 1) await delay(2)
        return completeMusicUpload(env, OWNER, id)
      }
      const runAbort = async () => {
        if (iteration % 2 === 0) await delay(2)
        return abortMusicUpload(env, OWNER, id)
      }
      const runPart = async () => {
        await delay(Math.floor(Math.random() * 4))
        return uploadMusicPart(env, OWNER, id, 1, MP3_BYTES)
      }

      await Promise.allSettled([runComplete(), runComplete(), runAbort(), runPart()])

      const row = sqlite.prepare('SELECT status, track_id, r2_key FROM music_upload WHERE user_id = ? AND id = ?')
        .get(OWNER, id) as { status: string; track_id: string | null; r2_key: string }
      const store = new MusicStore(env.DB, OWNER)
      if (row.status === 'completed') {
        completed += 1
        expect(uploadTrackCount(id)).toBe(1)
        expect(row.track_id).toBe(id)
        expect(bucket.objects.has(row.r2_key)).toBe(true)
        expect(await store.getTrack(id)).not.toBeNull()
        expect(partRowCount(id)).toBe(0)
      } else if (row.status === 'aborted' || row.status === 'failed') {
        if (row.status === 'aborted') aborted += 1
        expect(uploadTrackCount(id)).toBe(0)
        expect(row.track_id).toBeNull()
        expect(bucket.objects.has(row.r2_key)).toBe(false)
        expect(await store.getTrack(id)).toBeNull()
      } else {
        throw new Error(`Unexpected final upload status ${row.status}`)
      }
    }

    expect(completed).toBeGreaterThan(0)
    expect(aborted).toBeGreaterThan(0)
  })

  it('never deletes committed R2 audio or the track when the post-commit read-back fails', async () => {
    const id = await seedUpload()
    const originalGet = MusicUploadStore.prototype.get
    vi.spyOn(MusicUploadStore.prototype, 'get').mockImplementation(async function (this: MusicUploadStore, uploadId: string) {
      if (statusOf(uploadId) === 'completed') throw new Error('simulated post-commit D1 read outage')
      return originalGet.call(this, uploadId)
    })

    const result = await completeMusicUpload(env, OWNER, id)
    expect(result.upload.status).toBe('completed')
    expect(result.track.id).toBe(id)

    vi.restoreAllMocks()
    const store = new MusicStore(env.DB, OWNER)
    expect(statusOf(id)).toBe('completed')
    expect(uploadTrackCount(id)).toBe(1)
    expect(await store.getTrack(id)).not.toBeNull()
    expect(result.track.r2Key && bucket.objects.has(result.track.r2Key)).toBe(true)
  })

  it('rejects instead of faking success when the completing lease is lost before markCompleted', async () => {
    const id = await seedUpload()
    const headReached = deferred()
    const releaseHead = deferred()
    const realHead = bucket.head.bind(bucket)
    let pauseNextHead = true
    bucket.head = async (key: string) => {
      if (pauseNextHead) {
        pauseNextHead = false
        headReached.resolve()
        await releaseHead.promise
      }
      return realHead(key)
    }

    const settledComplete = settle(completeMusicUpload(env, OWNER, id))
    try {
      await headReached.promise
      expect(statusOf(id)).toBe('completing')
      sqlite.prepare(`UPDATE music_upload SET status = 'failed' WHERE user_id = ? AND id = ?`).run(OWNER, id)
    } finally {
      releaseHead.resolve()
    }
    const outcome = await settledComplete
    expect(outcome.ok).toBe(false)

    expect(statusOf(id)).toBe('failed')
    expect(uploadTrackCount(id)).toBe(0)
    expect(bucket.objects.size).toBe(0)
  })
})
