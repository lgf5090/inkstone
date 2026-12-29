// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import type { AppBindings } from '../src/worker/env'
import { MusicStore } from '../src/worker/music/store'
import { musicRoutes } from '../src/worker/routes/music'
import { musicSharePublicRoutes } from '../src/worker/routes/music-share'
import { makeD1 } from './doubles/d1-sqlite'

const ALICE = 'a'.repeat(26)
const mocks = vi.hoisted(() => ({ userId: 'user-alice' }))

vi.mock('../src/worker/middleware/auth', () => ({
  requireAuth: async (c: { set: (key: string, value: string) => void }, next: () => Promise<void>) => {
    c.set('userId', mocks.userId)
    await next()
  },
  requireOwner: async (_c: unknown, next: () => Promise<void>) => {
    await next()
  },
}))

const SHARE_EXPIRES_AT_ALTER = 'ALTER TABLE music_playlist ADD COLUMN share_expires_at INTEGER'
const SHARE_VERSION_ALTER = 'ALTER TABLE music_playlist ADD COLUMN share_version INTEGER NOT NULL DEFAULT 1'
const DAY_MS = 86_400_000
const BASE_TIME = 1_800_000_000_000

let db: D1Database
const app = new Hono<AppBindings>()
app.onError((error, c) => errorResponse(c, error))
app.route('/api/music', musicRoutes)

const publicApp = new Hono<AppBindings>()
publicApp.onError((error, c) => errorResponse(c, error))
publicApp.route('/api/public/music', musicSharePublicRoutes)

function env(): AppBindings['Bindings'] {
  return { DB: db } as unknown as AppBindings['Bindings']
}

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  return app.request(`/api/music${path}`, init, env())
}

async function json<T>(response: Response): Promise<T> {
  return await response.json() as T
}

let clientSeq = 0
async function publicSend(slug: string, suffix = ''): Promise<Response> {
  clientSeq += 1
  const ip = `198.51.100.${(clientSeq % 200) + 1}`
  return publicApp.fetch(new Request(`http://localhost/api/public/music/playlists/${slug}${suffix}`, {
    headers: { 'cf-connecting-ip': ip },
  }), env())
}

async function createSharedPlaylist(body?: Record<string, unknown>) {
  const created = await json<{ id: string }>(await send('POST', '/library/playlists', { name: 'Lifecycle list' }))
  const response = await send('POST', `/library/playlists/${created.id}/share`, body)
  expect(response.status).toBe(200)
  const answer = await json<{
    url: string
    playlist: { id: string; shareSlug: string | null; shareExpiresAt?: number | null; shareVersion?: number }
  }>(response)
  return { id: created.id, slug: answer.playlist.shareSlug!, playlist: answer.playlist, url: answer.url }
}

beforeEach(() => {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const columns = sqlite.prepare('PRAGMA table_info(music_playlist)').all() as Array<{ name: string }>
  const names = new Set(columns.map((column) => column.name))
  if (!names.has('share_expires_at')) sqlite.exec(SHARE_EXPIRES_AT_ALTER)
  if (!names.has('share_version')) sqlite.exec(SHARE_VERSION_ALTER)
  db = makeD1(sqlite)
  mocks.userId = ALICE
  clientSeq = 0
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('playlist share lifecycle', () => {
  it('enforces a 7-day expiry on public reads and cover, and restores access when changed to never expire', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const shared = await createSharedPlaylist({ expiresInDays: 7 })
    expect(shared.playlist.shareExpiresAt).toBe(BASE_TIME + 7 * DAY_MS)
    expect(shared.url).toContain(`/m/${shared.slug}`)

    const before = await publicSend(shared.slug)
    expect(before.status).toBe(200)
    expect(before.headers.get('cache-control')).toContain('no-store')
    expect((await publicSend(shared.slug, '/cover')).status).toBe(404)

    vi.setSystemTime(BASE_TIME + 8 * DAY_MS)
    const after = await publicSend(shared.slug)
    expect(after.status).toBe(404)
    expect(after.headers.get('cache-control')).toContain('no-store')
    expect((await publicSend(shared.slug, '/cover')).status).toBe(404)
    expect(await new MusicStore(db, '').getSharedPlaylistMeta(shared.slug)).toBeNull()

    const extended = await send('POST', `/library/playlists/${shared.id}/share`, { expiresInDays: null })
    expect(extended.status).toBe(200)
    const updated = await json<{ playlist: { shareSlug: string; shareExpiresAt?: number | null } }>(extended)
    expect(updated.playlist.shareSlug).toBe(shared.slug)
    expect(updated.playlist.shareExpiresAt ?? null).toBeNull()
    expect((await publicSend(shared.slug)).status).toBe(200)
  })

  it('keeps legacy POST share idempotent and updates expiry only when explicitly passed', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const created = await createSharedPlaylist()
    expect(created.playlist.shareExpiresAt ?? null).toBeNull()
    expect(created.playlist.shareVersion).toBe(1)

    const repeat = await send('POST', `/library/playlists/${created.id}/share`)
    expect(repeat.status).toBe(200)
    const repeated = await json<{ playlist: { shareSlug: string; shareExpiresAt?: number | null } }>(repeat)
    expect(repeated.playlist.shareSlug).toBe(created.slug)

    vi.setSystemTime(BASE_TIME + DAY_MS)
    const rescheduled = await send('POST', `/library/playlists/${created.id}/share`, { expiresInDays: 30 })
    expect(rescheduled.status).toBe(200)
    const body = await json<{ playlist: { shareSlug: string; shareExpiresAt?: number | null } }>(rescheduled)
    expect(body.playlist.shareSlug).toBe(created.slug)
    expect(body.playlist.shareExpiresAt).toBe(BASE_TIME + DAY_MS + 30 * DAY_MS)

    const plainAgain = await json<{ playlist: { shareExpiresAt?: number | null } }>(
      await send('POST', `/library/playlists/${created.id}/share`),
    )
    expect(plainAgain.playlist.shareExpiresAt).toBe(body.playlist.shareExpiresAt)
  })

  it.each([5, 0, -7, 7.5, '7'])('rejects non-whitelist expiresInDays %s with 400', async (days) => {
    const created = await json<{ id: string }>(await send('POST', '/library/playlists', { name: 'Bad expiry' }))
    const response = await send('POST', `/library/playlists/${created.id}/share`, { expiresInDays: days })
    expect(response.status).toBe(400)
  })

  it('rejects a non-boolean rotate flag with 400', async () => {
    const created = await json<{ id: string }>(await send('POST', '/library/playlists', { name: 'Bad rotate' }))
    expect((await send('POST', `/library/playlists/${created.id}/share`, { rotate: 'yes' })).status).toBe(400)
  })

  it('rotates slug and increments shareVersion atomically, then revokes the new link', async () => {
    const shared = await createSharedPlaylist()
    const versionBefore = shared.playlist.shareVersion ?? 1

    const rotated = await send('POST', `/library/playlists/${shared.id}/share`, { rotate: true })
    expect(rotated.status).toBe(200)
    const body = await json<{ url: string; playlist: { shareSlug: string; shareVersion?: number } }>(rotated)
    const nextSlug = body.playlist.shareSlug
    expect(nextSlug).toBeTruthy()
    expect(nextSlug).not.toBe(shared.slug)
    expect(body.playlist.shareVersion).toBe(versionBefore + 1)
    expect(body.url).toContain(`/m/${nextSlug}`)

    expect((await publicSend(shared.slug)).status).toBe(404)
    expect((await publicSend(nextSlug)).status).toBe(200)

    const revoked = await send('DELETE', `/library/playlists/${shared.id}/share`)
    expect(revoked.status).toBe(200)
    expect((await json<{ playlist: { shareSlug: string | null } }>(revoked)).playlist.shareSlug).toBeNull()
    expect((await publicSend(nextSlug)).status).toBe(404)
  })

  it('keeps rotate and expiry scoped to the owner playlist', async () => {
    const shared = await createSharedPlaylist()
    mocks.userId = 'b'.repeat(26)
    expect((await send('POST', `/library/playlists/${shared.id}/share`, { rotate: true })).status).toBe(404)
    expect((await send('POST', `/library/playlists/${shared.id}/share`, { expiresInDays: 7 })).status).toBe(404)
    expect((await publicSend(shared.slug)).status).toBe(200)
  })

  it('warns once per isolate when metering falls back to the in-memory budget', async () => {
    const shared = await createSharedPlaylist()
    vi.resetModules()
    const freshModule = await import('../src/worker/routes/music-share')
    const freshApp = new Hono<AppBindings>()
    freshApp.onError((error, c) => errorResponse(c, error))
    freshApp.route('/api/public/music', freshModule.musicSharePublicRoutes)

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for (let index = 0; index < 3; index += 1) {
        const response = await freshApp.fetch(new Request(`http://localhost/api/public/music/playlists/${shared.slug}`, {
          headers: { 'cf-connecting-ip': `203.0.113.${60 + index}` },
        }), env())
        expect(response.status).toBe(200)
      }
      const fallbackWarnings = warn.mock.calls.filter((args) => String(args[0]).includes('Music share limiter'))
      expect(fallbackWarnings).toHaveLength(1)
    } finally {
      warn.mockRestore()
    }
  })
})
