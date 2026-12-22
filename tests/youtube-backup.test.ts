// @vitest-environment node
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import type { ExecutionContext } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BACKUP_YOUTUBE_NAME,
  MARKDOWN_BACKUP_FORMAT,
  parseMarkdownBackupManifest,
  type MarkdownBackupManifest,
} from '../src/shared/backup-format'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import type { AppBindings, Env } from '../src/worker/env'
import { buildJsonExport, buildSnapshot, materializeSnapshot } from '../src/worker/backup/snapshot'
import { createBackupArchive } from '../src/worker/backup/archive'
import { applyBackupYouTube, readBackupYouTube } from '../src/worker/youtube/backup'
import { restoreMarkdownBackupFolder } from '../src/client/lib/backup-import'
import { transferRoutes } from '../src/worker/routes/transfer'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'
import type { ImportResult } from '../src/shared/types'

const ALICE = 'user-alice'
const BOB = 'user-bob'
const CHARLIE = 'user-charlie'
const EMPTY = 'user-empty'
const TAG = '00000000000000000000000001'
const VIDEO = 'video-000001'
const CHANNEL = 'UC0000000000000000000001'
const PLAYLIST = 'PL0000000000000000000001'
const SECRET = 'youtube-api-key-ciphertext'

const mocks = vi.hoisted(() => ({ userId: 'user-charlie' }))
vi.mock('../src/worker/middleware/auth', () => ({
  requireAuth: async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', mocks.userId)
    await next()
  },
}))
vi.mock('../src/worker/lib/lease', () => ({
  acquireLease: vi.fn(async () => Object.assign(async () => {}, { renew: async () => true })),
}))

const app = new Hono<AppBindings>()
app.onError((err, c) => errorResponse(c, err))
app.use('*', async (c, next) => {
  c.set('database', { ftsEnabled: false })
  await next()
})
app.route('/transfer', transferRoutes)

let sqlite: DatabaseSync
let db: D1Database
let env: Env

function videoData(owner: string) {
  return {
    id: VIDEO,
    title: `${owner} video`,
    description: `${owner} description`,
    publishedAt: '2026-01-02T03:04:05Z',
    channelId: CHANNEL,
    channelTitle: `${owner} channel`,
    thumbnailUrl: `https://example.com/${owner}.jpg`,
    thumbnailHighUrl: `https://example.com/${owner}-high.jpg`,
    duration: 'PT12M',
    viewCount: 12,
    likeCount: 3,
    commentCount: 1,
    tags: ['backup'],
    categoryId: '10',
    isLive: false,
  }
}

function channelData(owner: string) {
  return {
    id: CHANNEL,
    title: `${owner} channel`,
    description: `${owner} channel description`,
    customUrl: null,
    thumbnailUrl: `https://example.com/${owner}-channel.jpg`,
    subscriberCount: 4,
    videoCount: 1,
    uploadsPlaylistId: `UU${CHANNEL.slice(2)}`,
    publishedAt: '2025-01-02T03:04:05Z',
  }
}

function playlistData(owner: string) {
  return {
    id: PLAYLIST,
    title: `${owner} playlist`,
    description: `${owner} playlist description`,
    channelId: CHANNEL,
    channelTitle: `${owner} channel`,
    thumbnailUrl: `https://example.com/${owner}-playlist.jpg`,
    itemCount: 1,
    publishedAt: '2025-02-03T04:05:06Z',
  }
}

function seedUser(id: string): void {
  sqlite.prepare(
    `INSERT INTO users (id, username, password_hash, login, name, avatar_url, role, settings, created_at, last_seen_at)
     VALUES (?, ?, 'h', ?, ?, '', 'member', '{}', 1, 1)`,
  ).run(id, id, id, id)
}

function seedYouTube(owner: string): void {
  sqlite.prepare(
    `INSERT INTO youtube_tags (user_id, id, name, color, parent_id, sort_order, pinned, created_at)
     VALUES (?, ?, ?, '#2563eb', NULL, 1, 1, 10)`,
  ).run(owner, TAG, `${owner} tag`)
  sqlite.prepare(
    `INSERT INTO youtube_videos
       (user_id, id, title, thumbnail_url, channel_id, channel_title, data_json, tag_ids,
        pinned, favorited, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, 20, 30)`,
  ).run(
    owner,
    VIDEO,
    `${owner} video`,
    `https://example.com/${owner}.jpg`,
    CHANNEL,
    `${owner} channel`,
    JSON.stringify(videoData(owner)),
    JSON.stringify([TAG]),
    `${owner} notes`,
  )
  sqlite.prepare(
    `INSERT INTO youtube_channels
       (user_id, id, data_json, tag_ids, pinned, sort_order, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, 2, ?, 40, 50)`,
  ).run(owner, CHANNEL, JSON.stringify(channelData(owner)), JSON.stringify([TAG]), `${owner} channel notes`)
  sqlite.prepare(
    `INSERT INTO youtube_playlists
       (user_id, id, data_json, tag_ids, pinned, favorited, sort_order, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, 0, 3, ?, 60, 70)`,
  ).run(owner, PLAYLIST, JSON.stringify(playlistData(owner)), JSON.stringify([TAG]), `${owner} playlist notes`)
}

function rows<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[] {
  return sqlite.prepare(sql).all(...(params as never[])) as T[]
}

function one<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T | undefined {
  return sqlite.prepare(sql).get(...(params as never[])) as T | undefined
}

function executionContext(): ExecutionContext {
  return {
    waitUntil: () => {},
    passThroughOnException: () => {},
    props: {},
  }
}

async function importZip(userId: string, snapshot: Awaited<ReturnType<typeof buildSnapshot>>): Promise<Response> {
  const archive = createBackupArchive(snapshot)
  const bytes = new Uint8Array(await new Response(archive.stream).arrayBuffer())
  const form = new FormData()
  form.append('file', new File([bytes], archive.filename, { type: 'application/zip' }))
  mocks.userId = userId
  return app.request('/transfer/import', { method: 'POST', body: form as BodyInit }, { DB: db } as unknown as AppBindings['Bindings'], executionContext())
}

async function importJson(userId: string, bundle: unknown): Promise<Response> {
  const form = new FormData()
  form.append('file', new File([JSON.stringify(bundle)], 'inkstone-export.json', { type: 'application/json' }))
  mocks.userId = userId
  return app.request('/transfer/import', { method: 'POST', body: form as BodyInit }, { DB: db } as unknown as AppBindings['Bindings'], executionContext())
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
  env = testBindings(db)
  for (const user of [ALICE, BOB, CHARLIE, EMPTY]) seedUser(user)
  seedYouTube(ALICE)
  seedYouTube(BOB)
  sqlite.prepare(
    `INSERT INTO youtube_settings (id, api_key_ciphertext, region_code, daily_quota, updated_at)
     VALUES ('instance', ?, 'US', 12345, 1)`,
  ).run(SECRET)
  sqlite.prepare(
    `INSERT INTO youtube_quota_usage (date, endpoint, units, count)
     VALUES ('2026-11-28', 'search', 100, 100)`,
  ).run()
  mocks.userId = CHARLIE
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('YouTube ZIP backup and restore', () => {
  it('round-trips all user rows through the real ZIP import route without leaking deployment data', async () => {
    const snapshot = await buildSnapshot(env, ALICE, { snapshot: '20261128-120000-000' })
    const files = await materializeSnapshot(snapshot)
    const youtube = files.find((file) => file.path === BACKUP_YOUTUBE_NAME)
    expect(youtube).toBeDefined()
    const text = new TextDecoder().decode(youtube!.body)
    const document = JSON.parse(text)
    expect(document).toMatchObject({ app: 'inkstone', kind: 'youtube-library', version: 1 })
    expect(document.tags).toHaveLength(1)
    expect(document.videos).toHaveLength(1)
    expect(document.channels).toHaveLength(1)
    expect(document.playlists).toHaveLength(1)
    expect(document.videos[0].title).toBe('user-alice video')
    expect(text).not.toContain('user-bob')
    expect(text).not.toContain(SECRET)
    expect(text).not.toContain('quota')
    expect(text).not.toContain('api_key')

    const manifest = parseMarkdownBackupManifest(JSON.parse(new TextDecoder().decode(
      files.find((file) => file.path === 'manifest.json')!.body,
    )))
    expect(manifest?.version).toBe(5)
    expect(manifest?.youtube).toEqual({
      path: BACKUP_YOUTUBE_NAME,
      bytes: youtube!.body.byteLength,
      sha256: createHash('sha256').update(youtube!.body).digest('hex'),
    })

    const response = await importZip(CHARLIE, snapshot)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ warnings: [] })
    expect(rows('SELECT id, name FROM youtube_tags WHERE user_id = ?', CHARLIE)).toEqual([
      { id: TAG, name: 'user-alice tag' },
    ])
    expect(one('SELECT title, notes, tag_ids FROM youtube_videos WHERE user_id = ?', CHARLIE)).toEqual({
      title: 'user-alice video',
      notes: 'user-alice notes',
      tag_ids: JSON.stringify([TAG]),
    })
    expect(one('SELECT notes FROM youtube_channels WHERE user_id = ?', CHARLIE)).toEqual({ notes: 'user-alice channel notes' })
    expect(one('SELECT notes FROM youtube_playlists WHERE user_id = ?', CHARLIE)).toEqual({ notes: 'user-alice playlist notes' })
    expect(one('SELECT name FROM youtube_tags WHERE user_id = ?', BOB)).toEqual({ name: 'user-bob tag' })
    expect(one('SELECT api_key_ciphertext FROM youtube_settings WHERE id = ?', 'instance')).toEqual({ api_key_ciphertext: SECRET })
    expect(one('SELECT units FROM youtube_quota_usage WHERE endpoint = ?', 'search')).toEqual({ units: 100 })
  })

  it('keeps existing rows on conflict and makes repeated restores idempotent', async () => {
    const snapshot = await buildSnapshot(env, ALICE)
    expect((await importZip(CHARLIE, snapshot)).status).toBe(200)
    sqlite.prepare('UPDATE youtube_videos SET title = ?, notes = ? WHERE user_id = ?').run('Current title', 'Current notes', CHARLIE)
    expect((await importZip(CHARLIE, snapshot)).status).toBe(200)
    expect(one('SELECT title, notes FROM youtube_videos WHERE user_id = ?', CHARLIE)).toEqual({
      title: 'Current title',
      notes: 'Current notes',
    })
    expect(one('SELECT COUNT(*) AS count FROM youtube_videos WHERE user_id = ?', CHARLIE)).toEqual({ count: 1 })
  })

  it('omits youtube.json for an account with no saved rows', async () => {
    const snapshot = await buildSnapshot(env, EMPTY)
    const files = await materializeSnapshot(snapshot)
    expect(files.some((file) => file.path === BACKUP_YOUTUBE_NAME)).toBe(false)
    expect(await readBackupYouTube(db, EMPTY)).toBeNull()
  })

  it('sends the YouTube file through folder restore in its own verified batch', async () => {
    const snapshot = await buildSnapshot(env, ALICE)
    const files = (await materializeSnapshot(snapshot)).map((file) => {
      const body = new Uint8Array(file.body)
      const value = new File([body], file.path)
      Object.defineProperty(value, 'webkitRelativePath', { value: file.path })
      return value
    })
    const batches: Array<{ manifest: MarkdownBackupManifest; paths: string[] }> = []
    const result = await restoreMarkdownBackupFolder(files, async (_files, manifest, paths) => {
      batches.push({ manifest, paths })
      return {
        createdNotes: 0,
        updatedNotes: 0,
        skippedNotes: 0,
        createdFolders: 0,
        createdAttachments: 0,
        skippedAttachments: 0,
        warnings: [],
      } satisfies ImportResult
    })
    expect(result.warnings).toEqual([])
    expect(batches.find((batch) => batch.paths.includes(BACKUP_YOUTUBE_NAME))?.manifest.youtube).toBeDefined()
  })
})

describe('YouTube JSON export and import', () => {
  it('exports the same scoped user data and restores it into another account', async () => {
    const bytes = await buildJsonExport(env, ALICE)
    const text = new TextDecoder().decode(bytes)
    const bundle = JSON.parse(text)
    expect(bundle.youtube.tags[0].name).toBe('user-alice tag')
    expect(bundle.youtube.videos[0].data.title).toBe('user-alice video')
    expect(bundle.youtube.channels[0].data.title).toBe('user-alice channel')
    expect(bundle.youtube.playlists[0].data.title).toBe('user-alice playlist')
    expect(text).not.toContain('user-bob')
    expect(text).not.toContain(SECRET)
    expect(text).not.toContain('quota')
    expect(text).not.toContain('api_key')

    const response = await importJson(CHARLIE, bundle)
    expect(response.status).toBe(200)
    expect(one('SELECT title FROM youtube_videos WHERE user_id = ?', CHARLIE)).toEqual({ title: 'user-alice video' })
    expect(one('SELECT name FROM youtube_tags WHERE user_id = ?', BOB)).toEqual({ name: 'user-bob tag' })
  })

  it('leaves youtube out of an empty account export', async () => {
    const bundle = JSON.parse(new TextDecoder().decode(await buildJsonExport(env, EMPTY)))
    expect(bundle.youtube).toBeUndefined()
  })
})

describe('YouTube backup validation and compatibility', () => {
  it('rejects duplicate ids and dangling tag references before writing any rows', async () => {
    const source = JSON.parse((await readBackupYouTube(db, ALICE))!)
    const duplicate = structuredClone(source)
    duplicate.tags.push(structuredClone(duplicate.tags[0]))
    await expect(applyBackupYouTube(db, CHARLIE, duplicate)).rejects.toThrow(/duplicate tags/)
    expect(one('SELECT COUNT(*) AS count FROM youtube_tags WHERE user_id = ?', CHARLIE)).toEqual({ count: 0 })

    const dangling = structuredClone(source)
    dangling.videos[0].tagIds = ['00000000000000000000000002']
    await expect(applyBackupYouTube(db, CHARLIE, dangling)).rejects.toThrow(/tag references/)
    expect(one('SELECT COUNT(*) AS count FROM youtube_videos WHERE user_id = ?', CHARLIE)).toEqual({ count: 0 })
  })

  it('restores libraries larger than one insert window without dropping rows', async () => {
    const source = JSON.parse((await readBackupYouTube(db, ALICE))!)
    source.videos = Array.from({ length: 17 }, (_, index) => {
      const video = structuredClone(source.videos[0])
      video.id = `video-${String(index + 2).padStart(6, '0')}`
      video.data.id = video.id
      return video
    })
    const summary = await applyBackupYouTube(db, CHARLIE, source)
    expect(summary).toEqual({ tags: 1, videos: 17, channels: 1, playlists: 1, complete: true })
    expect(one('SELECT COUNT(*) AS count FROM youtube_videos WHERE user_id = ?', CHARLIE)).toEqual({ count: 17 })
  })

  it('preserves liveBroadcastContent through export and restore and rejects unknown values', async () => {
    const source = JSON.parse((await readBackupYouTube(db, ALICE))!)
    source.videos[0].data.liveBroadcastContent = 'upcoming'
    const summary = await applyBackupYouTube(db, CHARLIE, source)
    expect(summary.complete).toBe(true)
    const exported = JSON.parse((await readBackupYouTube(db, CHARLIE))!)
    expect(exported.videos[0].data.liveBroadcastContent).toBe('upcoming')

    const invalid = structuredClone(source)
    invalid.videos[0].data.liveBroadcastContent = 'premiere'
    await expect(applyBackupYouTube(db, BOB, invalid)).rejects.toThrow(/live broadcast/)
  })

  it('reports a partial restore when a later insert batch fails', async () => {
    const source = JSON.parse((await readBackupYouTube(db, ALICE))!)
    source.videos = Array.from({ length: 1_281 }, (_, index) => {
      const video = structuredClone(source.videos[0])
      video.id = `video-${String(index + 2).padStart(6, '0')}`
      video.data.id = video.id
      return video
    })
    const originalBatch = db.batch.bind(db)
    let batches = 0
    const partialDb = {
      ...db,
      batch: async (statements: Parameters<D1Database['batch']>[0]) => {
        batches += 1
        if (batches === 2) throw new Error('simulated failure')
        return originalBatch(statements)
      },
    } as D1Database

    const summary = await applyBackupYouTube(partialDb, CHARLIE, source)
    expect(summary).toEqual({ tags: 1, videos: 1_264, channels: 0, playlists: 0, complete: false })
    expect(one('SELECT COUNT(*) AS count FROM youtube_videos WHERE user_id = ?', CHARLIE)).toEqual({ count: 1_264 })
  })

  it('rejects cyclic tag hierarchies', async () => {
    const source = JSON.parse((await readBackupYouTube(db, ALICE))!)
    source.tags[0].parentId = TAG
    await expect(applyBackupYouTube(db, CHARLIE, source)).rejects.toThrow(/cyclic/)
    expect(one('SELECT COUNT(*) AS count FROM youtube_tags WHERE user_id = ?', CHARLIE)).toEqual({ count: 0 })
  })

  it('continues to accept version 4 manifests without a YouTube entry', () => {
    const parsed = parseMarkdownBackupManifest({
      format: MARKDOWN_BACKUP_FORMAT,
      version: 4,
      appVersion: '0.9.0',
      createdAt: new Date(1).toISOString(),
      snapshot: '20261128-120000-000',
      notes: [],
      attachments: [],
    })
    expect(parsed?.version).toBe(4)
    expect(parsed?.youtube).toBeUndefined()
  })

  it('does not accept a YouTube entry in an older format version', () => {
    expect(parseMarkdownBackupManifest({
      format: MARKDOWN_BACKUP_FORMAT,
      version: 4,
      appVersion: '0.9.0',
      createdAt: new Date(1).toISOString(),
      snapshot: '20261128-120000-000',
      notes: [],
      attachments: [],
      youtube: { path: BACKUP_YOUTUBE_NAME, bytes: 2, sha256: '0'.repeat(64) },
    })).toBeNull()
  })
})
