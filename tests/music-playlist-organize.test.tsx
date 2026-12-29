// @vitest-environment jsdom
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { act, createElement, Fragment } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppBindings, Env } from '../src/worker/env'
import type { MusicHistorySummary } from '../src/shared/music/api'
import type { MusicFavoriteTrack, MusicPlaylist, MusicTrack } from '../src/shared/music/model'
import { SCHEMA_STATEMENTS, SCHEMA_MIGRATIONS } from '../src/worker/db/schema-statements'
import { errorResponse } from '../src/worker/lib/errors'
import { musicPlaylistRoutes } from '../src/worker/routes/music-playlists'
import { MUSIC_REQUIRED_COLUMNS } from '../src/worker/music/schema'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { musicText } from '../src/client/features/music/components/labels'
import { PlaylistMenu, type PlaylistMenuTriggerProps } from '../src/client/features/music/components/PlaylistMenu'
import { ConfirmHost } from '../src/client/components/overlay'
import { FavoritesPage } from '../src/client/features/music/pages/FavoritesPage'
import { PlaylistPage } from '../src/client/features/music/pages/PlaylistPage'
import { UserPage } from '../src/client/features/music/pages/UserPage'
import { useMusicLibrary } from '../src/client/features/music/store/library'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import { useUi } from '../src/client/store/ui'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const OWNER = 'a'.repeat(26)

function track(id: string, overrides: Partial<MusicTrack> = {}): MusicTrack {
  return {
    id,
    provider: 'upload',
    providerId: id,
    kind: 'song',
    title: `Track ${id}`,
    artists: [{ id: 'artist-1', name: 'Artist one' }],
    album: 'Album one',
    albumId: 'album-1',
    coverUrl: '',
    coverKey: '',
    durationMs: 185_000,
    format: 'mp3',
    bitrate: 320_000,
    size: 1_000,
    sha256: '',
    r2Key: `music/mp3/${id}.mp3`,
    source: 'upload',
    sourceQuality: 'original',
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  }
}

function playlist(id: string, overrides: Partial<MusicPlaylist> = {}): MusicPlaylist {
  return {
    id,
    ownerId: OWNER,
    role: 'owner',
    name: `Playlist ${id}`,
    description: '',
    coverUrl: '',
    provider: 'local',
    providerId: '',
    kind: 'manual',
    folderId: null,
    sortOrder: 0,
    pinnedAt: null,
    shareSlug: null,
    trackCount: 2,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  }
}

function buttonByText(scope: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => (button.textContent ?? '').trim() === text,
  )
}

function selectByLabel(scope: HTMLElement, label: string): HTMLSelectElement | null {
  return scope.querySelector(`select[aria-label="${label}"]`) as unknown as HTMLSelectElement | null
}

function setSelect(scope: HTMLElement, label: string, value: string): void {
  setInput(selectByLabel(scope, label) as unknown as Element | null, value)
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

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await Promise.resolve()
  })
}

let rendered: RenderedElement | null = null
let sqlite: DatabaseSync
let env: Env

function apiApp(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>()
  instance.onError((err, c) => errorResponse(c, err))
  instance.use('/api/music/*', async (c, next) => {
    c.set('userId', OWNER)
    await next()
  })
  instance.route('/api/music/library', musicPlaylistRoutes)
  return instance
}

async function request(method: string, path: string, body?: unknown): Promise<Response> {
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  return await apiApp().fetch(new Request(`http://localhost/api/music/library${path}`, init), env)
}

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  await initI18n()
  useUi.setState({ toasts: [] })
  useMusicLibrary.setState({
    favorites: [],
    favoritesTotal: 0,
    favoritesComplete: true,
    playlists: [],
    status: 'ready',
    playlistFolders: [],
    trackRevision: 0,
  })
  rendered = null
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = testBindings(makeD1(sqlite))
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  sqlite.close()
})

describe('playlist tags backend (F-06)', () => {
  it('adds the tags column migration and validates, normalizes and patches playlist tags', async () => {
    expect(MUSIC_REQUIRED_COLUMNS.music_playlist).toContain('tags')
    expect(SCHEMA_MIGRATIONS.map((migration) => migration.version)).toContain(659)

    const created = await request('POST', '/playlists', {
      name: 'Tagged mix',
      tags: [' 通勤 ', '睡前', '通勤', ''],
    })
    expect(created.status).toBe(201)
    const playlistBody = await created.json() as MusicPlaylist
    expect(playlistBody.tags).toEqual(['通勤', '睡前'])

    const listed = await request('GET', '/playlists')
    expect(listed.status).toBe(200)
    const listedBody = await listed.json() as { items: MusicPlaylist[] }
    expect(listedBody.items.find((entry) => entry.id === playlistBody.id)?.tags).toEqual(['通勤', '睡前'])

    const patched = await request('PATCH', `/playlists/${playlistBody.id}`, { tags: ['华语', '通勤'] })
    expect(patched.status).toBe(200)
    expect((await patched.json() as MusicPlaylist).tags).toEqual(['华语', '通勤'])

    const cleared = await request('PATCH', `/playlists/${playlistBody.id}`, { tags: [] })
    expect((await cleared.json() as MusicPlaylist).tags).toBeUndefined()

    expect((await request('POST', '/playlists', { name: 'Bad', tags: 'not-list' })).status).toBe(400)
    expect((await request('POST', '/playlists', { name: 'Bad', tags: [1] })).status).toBe(400)
    expect((await request('POST', '/playlists', { name: 'Bad', tags: ['a'.repeat(41)] })).status).toBe(400)
    expect((await request('POST', '/playlists', {
      name: 'Bad',
      tags: Array.from({ length: 21 }, (_, index) => `tag-${index}`),
    })).status).toBe(400)
  })
})

describe('playlist organize UI (F-06)', () => {
  it('edits playlist tags from the playlist menu and sends the deduplicated list', async () => {
    const updatePlaylist = vi.fn(async () => true)
    useMusicLibrary.setState({ updatePlaylist })
    const current = playlist('p1', { tags: ['旧标签'] })
    const menuProps = {
      playlist: current,
      children: (trigger: PlaylistMenuTriggerProps) => createElement('button', { type: 'button', ...trigger }, 'Open menu'),
    }
    rendered = renderElement(createElement(PlaylistMenu, menuProps))
    act(() => buttonByText(rendered!.container, 'Open menu')!.click())
    act(() => buttonByText(document.body, musicText('music.playlist.edit'))!.click())
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement
    expect(dialog).not.toBeNull()
    const tagsInput = dialog.querySelector(`input[placeholder="${musicText('music.playlist.tags_placeholder')}"]`) as HTMLInputElement | null
    expect(tagsInput?.value).toBe('旧标签')
    setInput(tagsInput, '通勤， 睡前, 通勤')
    act(() => buttonByText(dialog, musicText('common.save'))!.click())
    await flush()

    expect(updatePlaylist).toHaveBeenCalledWith('p1', expect.objectContaining({
      name: current.name,
      tags: ['通勤', '睡前'],
    }))
  })

  it('shows playlist tags, sorts the view and handles batch enqueue, move and remove', async () => {
    const current = playlist('p1', { name: 'Road trip', tags: ['通勤', '旅行'] })
    const target = playlist('p2', { name: 'Sleep' })
    useMusicLibrary.setState({ playlists: [current, target] })
    const tracks = [
      track('b', { title: 'Bravo', genre: 'Rock', year: 2021, rating: 3 }),
      track('a', { title: 'Alpha', genre: 'Pop', year: 2020, rating: 5 }),
    ]
    const playlistApi = vi.spyOn(musicApi, 'playlist').mockResolvedValue({
      playlist: {
        id: current.id, provider: 'local', providerId: '', name: current.name,
        description: '', coverUrl: '', trackCount: tracks.length,
      },
      tracks,
      total: tracks.length,
      hasMore: false,
    })
    const appendToQueue = vi.fn()
    vi.spyOn(useMusicPlayer.getState(), 'appendToQueue').mockImplementation(appendToQueue)
    const addPlaylistItems = vi.spyOn(musicApi, 'addPlaylistItems').mockResolvedValue({ items: [tracks[1]!] })
    const removePlaylistTrack = vi.spyOn(useMusicLibrary.getState(), 'removePlaylistTrack').mockResolvedValue(true)
    rendered = renderElement(createElement(Fragment, null, createElement(PlaylistPage, { id: current.id }), createElement(ConfirmHost)))
    await flush()

    expect(playlistApi).toHaveBeenCalledWith(current.id, 'local', 1, 100, expect.any(AbortSignal), '')
    expect(rendered.container.textContent).toContain('通勤')
    expect(rendered.container.textContent).toContain('旅行')

    const root = rendered.container
    setSelect(root, musicText('music.playlist.view_sort'), 'title')
    const rowTitles = (): string[] => [...root.querySelectorAll<HTMLButtonElement>('.music-row__main')]
      .map((button) => button.textContent ?? '')
    expect(rowTitles()[0]).toContain('Alpha')
    expect(rowTitles()[1]).toContain('Bravo')

    const enterSelection = (): void => {
      act(() => root.querySelector<HTMLButtonElement>(
        `button[aria-label="${musicText('music.playlist.select_mode')}"]`,
      )!.click())
    }
    const selectFirstRow = (): void => {
      act(() => root.querySelector<HTMLButtonElement>('.music-row__main')!.click())
    }

    enterSelection()
    selectFirstRow()
    act(() => buttonByText(root, musicText('music.playlist.batch_enqueue'))!.click())
    expect(appendToQueue).toHaveBeenCalledWith(tracks[1])

    enterSelection()
    selectFirstRow()
    act(() => buttonByText(root, musicText('music.playlist.batch_move'))!.click())
    const moveDialog = document.querySelector('[role="dialog"]') as HTMLElement
    act(() => buttonByText(moveDialog, musicText('music.playlist.batch_move_confirm'))!.click())
    await flush()
    expect(addPlaylistItems).toHaveBeenCalledWith(target.id, [tracks[1]])
    expect(removePlaylistTrack).toHaveBeenCalledWith(current.id, 'a')

    enterSelection()
    selectFirstRow()
    act(() => buttonByText(root, musicText('music.playlist.batch_remove'))!.click())
    const confirmDialog = document.querySelector('[role="dialog"]') as HTMLElement
    act(() => buttonByText(confirmDialog, musicText('music.playlist.batch_remove'))!.click())
    await flush()
    expect(removePlaylistTrack).toHaveBeenCalledWith(current.id, 'a')
    expect(useUi.getState().toasts.at(-1)).toMatchObject({ tone: 'success' })
  })
})

describe('favorites and user playlist filters (F-06)', () => {
  it('filters favorites by artist, source, format, genre, year and offline availability', async () => {
    const offlineModule = await import('../src/client/features/music/offline/store')
    vi.spyOn(offlineModule, 'listOfflineTracks').mockResolvedValue([{
      key: 'u1:2',
      userId: 'u1',
      trackId: '2',
      track: track('2'),
      mime: 'audio/mpeg',
      size: 1,
      sha256: '',
      savedAt: 0,
      lastPlayedAt: 0,
      pinned: false,
    }])
    const favorite = (id: string, overrides: Partial<MusicTrack> = {}): MusicFavoriteTrack => ({
      ...track(id, overrides),
      pinnedAt: null,
    })
    const favorites = [
      favorite('1', {
        title: 'Rock Upload',
        artists: [{ id: 'a1', name: 'Alice' }],
        source: 'upload',
        format: 'flac',
        genre: 'Rock',
        year: 2020,
      }),
      favorite('2', {
        title: 'Pop Netease',
        artists: [{ id: 'a2', name: 'Bob' }],
        provider: 'netease',
        providerId: '2',
        source: 'netease',
        r2Key: null,
        format: 'mp3',
        genre: 'Pop',
        year: 2022,
      }),
      favorite('3', {
        title: 'Jazz Local',
        artists: [{ id: 'a1', name: 'Alice' }],
        provider: 'upload',
        providerId: '3',
        r2Key: null,
        source: 'local-device',
        format: 'ogg',
        genre: 'Jazz',
        year: 2021,
      }),
    ]
    useMusicLibrary.setState({
      status: 'ready',
      favorites,
      favoritesTotal: favorites.length,
      favoritesComplete: true,
      loadAllFavorites: vi.fn(async () => undefined),
    })
    rendered = renderElement(createElement(FavoritesPage))
    await flush()

    const root = rendered.container
    const rowTitles = (): string => [...root.querySelectorAll<HTMLButtonElement>('.music-row__main')]
      .map((button) => button.querySelector<HTMLElement>('.music-row__title')?.textContent ?? button.textContent ?? '')
      .join('|')
    expect(root.querySelectorAll('.music-row__main').length).toBe(3)

    setSelect(root, musicText('music.favorites.filter_artist'), 'Alice')
    expect(rowTitles()).toContain('Rock Upload')
    expect(rowTitles()).not.toContain('Pop Netease')

    setSelect(root, musicText('music.favorites.filter_source'), 'online')
    expect(root.querySelectorAll('.music-row__main').length).toBe(0)
    act(() => buttonByText(root, musicText('music.favorites.clear_filters'))!.click())
    expect(root.querySelectorAll('.music-row__main').length).toBe(3)

    setSelect(root, musicText('music.favorites.filter_format'), 'flac')
    expect(rowTitles()).toContain('Rock Upload')
    act(() => buttonByText(root, musicText('music.favorites.clear_filters'))!.click())

    setSelect(root, musicText('music.local.filter_genre'), 'Pop')
    expect(rowTitles()).toContain('Pop Netease')
    act(() => buttonByText(root, musicText('music.favorites.clear_filters'))!.click())

    setSelect(root, musicText('music.local.filter_year'), '2022')
    expect(rowTitles()).toContain('Pop Netease')
    act(() => buttonByText(root, musicText('music.favorites.clear_filters'))!.click())

    act(() => buttonByText(root, musicText('music.favorites.filter_offline'))!.click())
    expect(rowTitles()).toContain('Pop Netease')
    expect(rowTitles()).not.toContain('Rock Upload')
  })

  it('filters the account playlist shelf by playlist tag and shows tags on cards', async () => {
    const playlists = [
      playlist('p1', { name: 'Commute mix', tags: ['通勤'] }),
      playlist('p2', { name: 'Sleep mix', tags: ['睡前'] }),
    ]
    useMusicLibrary.setState({ playlists })
    vi.spyOn(musicApi, 'account').mockResolvedValue({ account: null } as Awaited<ReturnType<typeof musicApi.account>>)
    vi.spyOn(musicApi, 'historySummary').mockResolvedValue({
      days: [], totalPlays: 0, activeDays: 0, topTracks: [], mostActiveDay: null, latest: null,
    } satisfies MusicHistorySummary)
    rendered = renderElement(createElement(UserPage, { page: { kind: 'me' } }))
    await flush()

    expect(rendered.container.textContent).toContain('Commute mix')
    expect(rendered.container.textContent).toContain('通勤')
    const filter = selectByLabel(rendered.container, musicText('music.playlist.filter_tag'))
    expect(filter).not.toBeNull()
    setSelect(rendered.container, musicText('music.playlist.filter_tag'), '通勤')
    expect(rendered.container.textContent).toContain('Commute mix')
    expect(rendered.container.textContent).not.toContain('Sleep mix')
  })
})
