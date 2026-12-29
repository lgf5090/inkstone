import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppBindings, Env } from '../src/worker/env'
import type { MusicSmartPlaylist, MusicTrack } from '../src/shared/music/model'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema-statements'
import { errorResponse } from '../src/worker/lib/errors'
import { MusicSmartPlaylistStore } from '../src/worker/music/smart-playlist-store'
import { musicRoutes } from '../src/worker/routes/music'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { SmartPlaylistPanel } from '../src/client/features/music/components/SmartPlaylistPanel'
import { musicText } from '../src/client/features/music/components/labels'
import { clearQueueContinuation, queueContinuationFor } from '../src/client/features/music/player/queue-continuation'
import { emptyQueue } from '../src/client/features/music/player/queue'
import { useMusicLibrary } from '../src/client/features/music/store/library'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const USER = 'smart-builder-owner'

function track(id: string, overrides: Partial<MusicTrack> = {}): MusicTrack {
  return {
    id, provider: 'upload', providerId: id, kind: 'song', title: `Track ${id}`,
    artists: [{ id: 'a', name: 'Artist' }], album: '', albumId: '', coverUrl: '', coverKey: '',
    durationMs: 60_000, format: 'mp3', bitrate: null, size: 100, sha256: '', r2Key: null,
    source: 'upload', sourceQuality: '', createdAt: 0, updatedAt: 0, ...overrides,
  }
}

function setInput(input: Element | null, value: string): void {
  if (!input) throw new Error('test input not found')
  const prototype = input.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')!.set!
  act(() => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

interface TestButton {
  textContent: string | null
  click: () => void
}

function buttonByText(root: unknown, text: string): TestButton {
  const nodes = (root as { querySelectorAll(selector: string): ArrayLike<TestButton> }).querySelectorAll('button')
  const found = Array.from(nodes).find((button) => button.textContent?.trim() === text)
  if (!found) throw new Error(`button not found: ${text}`)
  return found
}

let rendered: RenderedElement | null = null
let sqlite: DatabaseSync
let env: Env
let app: Hono<AppBindings>

async function post(path: string, body: unknown): Promise<Response> {
  return app.fetch(new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }), env)
}

beforeEach(async () => {
  await initI18n()
  clearQueueContinuation()
  useMusicLibrary.setState({ playlists: [], favorites: [], trackRevision: 0 })
  useMusicPlayer.setState({ queue: emptyQueue('order'), status: 'idle', positionMs: 0, durationMs: 0, sourceUrl: '' })
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const insert = sqlite.prepare(
    `INSERT INTO music_track (user_id, id, provider, provider_id, kind, title, artists, album, duration_ms, format, created_at, updated_at)
     VALUES (?, ?, 'upload', ?, 'song', ?, '[]', '', 60000, 'mp3', 1000, 1000)`,
  )
  for (let index = 0; index < 120; index += 1) insert.run(USER, `p-${index}`, `p-${index}`, `Track ${String(index).padStart(3, '0')}`)
  env = testBindings(makeD1(sqlite))
  const server = new Hono<AppBindings>()
  server.onError((error, c) => errorResponse(c, error))
  server.use('/api/music/*', async (c, next) => {
    c.set('userId', USER)
    c.set('user', {
      id: USER, username: USER, login: USER, name: USER, avatarUrl: '', role: 'owner', createdAt: 0, settingsRaw: '{}',
    })
    await next()
  })
  server.route('/api/music', musicRoutes)
  app = server
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  clearQueueContinuation()
  vi.restoreAllMocks()
  sqlite.close()
})

describe('smart playlist paging and snapshots (F-05)', () => {
  it('pages stable results and saves a snapshot as a regular playlist', async () => {
    const store = new MusicSmartPlaylistStore(env.DB, USER)
    const playlist = await store.create({
      name: 'Paged',
      rules: {
        version: 2, match: 'all', query: '', source: 'all', favoritesOnly: false, conditions: [],
        sort: 'title', limit: 120,
      },
    })
    const page1 = await post(`/api/music/library/smart-playlists/${playlist.id}/evaluate`, { page: 1, pageSize: 50 })
    expect(page1.status).toBe(200)
    const first = await page1.json() as { items: Array<{ id: string }>; total: number; page: number; pageSize: number; hasMore: boolean }
    expect(first).toMatchObject({ total: 120, page: 1, pageSize: 50, hasMore: true })
    expect(first.items).toHaveLength(50)
    expect(first.items[0]?.id).toBe('p-0')

    const page3 = await post(`/api/music/library/smart-playlists/${playlist.id}/evaluate`, { page: 3, pageSize: 50 })
    const third = await page3.json() as { items: Array<{ id: string }>; page: number; hasMore: boolean }
    expect(third).toMatchObject({ page: 3, hasMore: false })
    expect(third.items).toHaveLength(20)
    expect(third.items[0]?.id).toBe('p-100')
    expect((await post(`/api/music/library/smart-playlists/${playlist.id}/evaluate`, { page: 0, pageSize: 50 })).status).toBe(400)
    expect((await post(`/api/music/library/smart-playlists/${playlist.id}/evaluate`, { page: 1, pageSize: 101 })).status).toBe(400)

    const random = await store.create({
      name: 'Random',
      rules: {
        version: 2, match: 'all', query: '', source: 'all', favoritesOnly: false, conditions: [],
        sort: 'random', limit: 80,
      },
    })
    const randomAnswer = await post(`/api/music/library/smart-playlists/${random.id}/evaluate`, { page: 2, pageSize: 50 })
    const randomBody = await randomAnswer.json() as { items: unknown[]; page: number; hasMore: boolean }
    expect(randomBody.items).toHaveLength(80)
    expect(randomBody.page).toBe(1)
    expect(randomBody.hasMore).toBe(false)

    const snapshot = await post(`/api/music/library/smart-playlists/${playlist.id}/snapshot`, { name: 'Paged snapshot' })
    expect(snapshot.status).toBe(201)
    const snapshotBody = await snapshot.json() as { playlist: { id: string; name: string }; trackCount: number }
    expect(snapshotBody.playlist.name).toBe('Paged snapshot')
    expect(snapshotBody.trackCount).toBe(120)
    const row = sqlite.prepare('SELECT COUNT(*) AS n FROM music_playlist_item WHERE user_id = ? AND playlist_id = ?')
      .get(USER, snapshotBody.playlist.id) as { n: number }
    expect(row.n).toBe(120)
    expect((await store.list()).map((item) => item.name)).toContain('Paged')
  })
})

describe('smart playlist visual builder UI (F-05)', () => {
  it('builds all/any multi-field conditions, random sort and limit into V2 rules', async () => {
    vi.spyOn(musicApi, 'smartPlaylists').mockResolvedValue({ items: [] })
    const create = vi.spyOn(musicApi, 'createSmartPlaylist').mockResolvedValue({
      id: 'smart-new', name: 'Rule mix', rules: {
        version: 2, match: 'any', query: '', source: 'all', favoritesOnly: false, conditions: [], sort: 'random', limit: 42,
      }, createdAt: 1, updatedAt: 1,
    })
    rendered = renderElement(createElement(SmartPlaylistPanel))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    act(() => { buttonByText(rendered!.container, musicText('music.smart.create')).click() })
    setInput(document.body.querySelector('input[id$="-name"]'), 'Rule mix')
    act(() => { buttonByText(document.body, musicText('music.smart.match_any')).click() })

    act(() => { buttonByText(document.body, musicText('music.smart.condition_add')).click() })
    setInput(document.body.querySelector(`select[aria-label="${musicText('music.smart.condition_field', { index: 1 })}"]`), 'genre')
    setInput(document.body.querySelector(`input[aria-label="${musicText('music.smart.condition_value', { index: 1 })}"]`), 'Rock')

    act(() => { buttonByText(document.body, musicText('music.smart.condition_add')).click() })
    setInput(document.body.querySelector(`select[aria-label="${musicText('music.smart.condition_field', { index: 2 })}"]`), 'durationMs')
    setInput(document.body.querySelector(`select[aria-label="${musicText('music.smart.condition_op', { index: 2 })}"]`), 'between')
    setInput(document.body.querySelector(`input[aria-label="${musicText('music.smart.condition_between_min', { index: 2 })}"]`), '60000')
    setInput(document.body.querySelector(`input[aria-label="${musicText('music.smart.condition_between_max', { index: 2 })}"]`), '120000')

    act(() => { buttonByText(document.body, musicText('music.smart.condition_add')).click() })
    setInput(document.body.querySelector(`select[aria-label="${musicText('music.smart.condition_field', { index: 3 })}"]`), 'favorite')
    setInput(document.body.querySelector('select[id$="-builder-sort"]'), 'random')
    setInput(document.body.querySelector('input[id$="-builder-limit"]'), '42')

    await act(async () => {
      document.body.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await Promise.resolve()
    })
    expect(create).toHaveBeenCalledWith('Rule mix', expect.objectContaining({
      version: 2,
      match: 'any',
      sort: 'random',
      limit: 42,
      conditions: [
        { field: 'genre', op: 'contains', value: 'Rock' },
        { field: 'durationMs', op: 'between', value: [60000, 120000] },
        { field: 'favorite', op: 'isTrue', value: true },
      ],
    }))
  })

  it('pages evaluated tracks, continues the queue and saves/edits smart playlists', async () => {
    const playlist: MusicSmartPlaylist = {
      id: 'smart-page', name: 'Paged UI', rules: {
        version: 2, match: 'all', query: '', source: 'all', favoritesOnly: false,
        conditions: [{ field: 'genre', op: 'contains', value: 'Rock' }], sort: 'title', limit: 120,
      }, createdAt: 1, updatedAt: 1,
    }
    vi.spyOn(musicApi, 'smartPlaylists').mockResolvedValue({ items: [playlist] })
    const page1Tracks = Array.from({ length: 50 }, (_, index) => track(`ui-${index}`, { title: `UI ${index}` }))
    const page2Tracks = [track('ui-50', { title: 'UI 50' })]
    const evaluate = vi.spyOn(musicApi, 'evaluateSmartPlaylist').mockImplementation(async (_id, paging) => {
      if (paging?.page === 2) return { items: page2Tracks, total: 51, page: 2, pageSize: 50, hasMore: false }
      return { items: page1Tracks, total: 51, page: 1, pageSize: 50, hasMore: true }
    })
    const snapshot = vi.spyOn(musicApi, 'snapshotSmartPlaylist').mockResolvedValue({ playlist: {} as never, trackCount: 51 })
    const update = vi.spyOn(musicApi, 'updateSmartPlaylist').mockResolvedValue({ ...playlist, name: 'Paged UI edited' })
    vi.spyOn(useMusicLibrary.getState(), 'load').mockResolvedValue(undefined)
    const playTrack = vi.spyOn(useMusicPlayer.getState(), 'playTrack').mockResolvedValue(true)

    rendered = renderElement(createElement(SmartPlaylistPanel))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    act(() => { buttonByText(rendered!.container, 'Paged UI').click() })
    await vi.waitFor(() => expect(evaluate).toHaveBeenCalledWith('smart-page', { page: 1, pageSize: 50 }))
    await vi.waitFor(() => expect(rendered!.container.textContent).toContain('UI 0'))

    const continuation = queueContinuationFor({ tracks: page1Tracks })
    expect(continuation).toBeNull()
    const row = rendered.container.querySelector<HTMLButtonElement>('.music-row__main')
    expect(row).not.toBeNull()
    await act(async () => { row!.click() })
    await vi.waitFor(() => expect(playTrack).toHaveBeenCalled())
    const active = queueContinuationFor({ tracks: page1Tracks })
    expect(active?.hasMore()).toBe(true)
    const nextPage = await active!.loadNext()
    expect(nextPage.map((entry) => entry.id)).toEqual(['ui-50'])
    expect(evaluate).toHaveBeenCalledWith('smart-page', { page: 2, pageSize: 50 })

    const pagerNext = document.body.querySelector<HTMLButtonElement>(`button[aria-label="${musicText('music.pager.next')}"]`)
    expect(pagerNext).not.toBeNull()
    act(() => { pagerNext!.click() })
    await vi.waitFor(() => expect(rendered!.container.textContent).toContain('UI 50'))

    act(() => { buttonByText(rendered!.container, musicText('music.smart.snapshot')).click() })
    const snapshotInput = document.body.querySelector<HTMLInputElement>('input[id$="-snapshot"]')!
    expect(snapshotInput.value).toContain(musicText('music.smart.snapshot_default_suffix'))
    setInput(snapshotInput, 'Saved copy')
    await act(async () => {
      snapshotInput.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await Promise.resolve()
    })
    expect(snapshot).toHaveBeenCalledWith('smart-page', 'Saved copy')

    const edit = document.body.querySelector<HTMLButtonElement>(
      `button[aria-label="${musicText('music.smart.edit_action')}"]`,
    )!
    act(() => { edit.click() })
    setInput(document.body.querySelector('input[id$="-name"]'), 'Paged UI edited')
    await act(async () => {
      document.body.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await Promise.resolve()
    })
    expect(update).toHaveBeenCalledWith('smart-page', {
      name: 'Paged UI edited',
      rules: expect.objectContaining({
        version: 2,
        conditions: [{ field: 'genre', op: 'contains', value: 'Rock' }],
      }),
    })
  })
})
