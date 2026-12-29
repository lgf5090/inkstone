import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppBindings, Env } from '../src/worker/env'
import type { MusicAlbumDetail } from '../src/shared/music/api'
import type { MusicTrack } from '../src/shared/music/model'
import { SCHEMA_STATEMENTS, SCHEMA_MIGRATIONS } from '../src/worker/db/schema-statements'
import { errorResponse } from '../src/worker/lib/errors'
import { MusicStore } from '../src/worker/music/store'
import { sanitizeUploadMetadata } from '../src/worker/music/metadata'
import { uploadCompletionBatch } from '../src/worker/music/upload-statements'
import { musicLibraryRoutes } from '../src/worker/routes/music-library'
import { MUSIC_REQUIRED_COLUMNS, MUSIC_REQUIRED_INDEXES } from '../src/worker/music/schema'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { AlbumPage } from '../src/client/features/music/pages/AlbumPage'
import { LocalMusicPage } from '../src/client/features/music/pages/LocalMusicPage'
import { EditTrackDialog } from '../src/client/features/music/components/EditTrackDialog'
import { BatchEditTracksDialog } from '../src/client/features/music/components/BatchEditTracksDialog'
import { groupAlbumTracksByDisc, orderAlbumTracks } from '../src/client/features/music/album-order'
import { buildStructuredMetadataPatch, structuredMetadataFromTrack } from '../src/client/features/music/metadata-fields'
import { metadataOf } from '../src/client/features/music/upload-metadata-local'
import { buildUploadInitMetadata } from '../src/shared/music/upload-metadata'
import { musicText } from '../src/client/features/music/components/labels'
import { emptyQueue } from '../src/client/features/music/player/queue'
import { useMusicLibrary } from '../src/client/features/music/store/library'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const OWNER = 'a'.repeat(26)

function trackFixture(id: string, overrides: Partial<MusicTrack> = {}): MusicTrack {
  return {
    id,
    provider: 'upload',
    providerId: id,
    kind: 'song',
    title: `Track ${id}`,
    artists: [{ id: '', name: 'Artist' }],
    album: 'Album',
    albumId: '',
    coverUrl: '',
    coverKey: '',
    durationMs: 180_000,
    format: 'flac',
    bitrate: 900_000,
    size: 1_000,
    sha256: '',
    r2Key: `music/flac/u/${id}.flac`,
    source: 'upload',
    sourceQuality: 'original',
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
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

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await Promise.resolve()
  })
}

let rendered: RenderedElement | null = null
let sqlite: DatabaseSync
let env: Env
let store: MusicStore

function apiApp(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>()
  instance.onError((err, c) => errorResponse(c, err))
  instance.use('/api/music/*', async (c, next) => {
    c.set('userId', OWNER)
    await next()
  })
  instance.route('/api/music/library', musicLibraryRoutes)
  return instance
}

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  await initI18n()
  useMusicLibrary.setState({ favorites: [], playlists: [], trackRevision: 0 })
  useMusicPlayer.setState({ queue: emptyQueue('order'), status: 'idle', positionMs: 0, durationMs: 0, sourceUrl: '' })
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = testBindings(makeD1(sqlite))
  store = new MusicStore(env.DB, OWNER)
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  sqlite.close()
})

describe('structured metadata schema, parsing and API (F-04)', () => {
  it('ships the new columns, indexes and incremental migrations', () => {
    expect(MUSIC_REQUIRED_COLUMNS.music_track).toEqual(expect.arrayContaining([
      'album_artist', 'genre', 'year', 'disc_no', 'track_no', 'composer', 'rating',
    ]))
    expect(MUSIC_REQUIRED_INDEXES).toEqual(expect.arrayContaining([
      'idx_music_track_genre', 'idx_music_track_year', 'idx_music_track_rating', 'idx_music_track_album_order',
    ]))
    const versions = SCHEMA_MIGRATIONS.map((migration) => migration.version)
    expect(versions).toEqual(expect.arrayContaining([655, 656, 657, 658]))
  })

  it('parses embedded tags, clamps server input and carries fields through upload completion', async () => {
    const parsed = metadataOf({
      common: {
        title: 'Tagged',
        artists: ['Tag Artist'],
        album: 'Tag Album',
        albumartist: 'Tag Album Artist',
        genre: ['Rock', 'Indie'],
        composer: ['Composer One', 'Composer Two'],
        year: 2020,
        disk: { no: 2, of: 2 },
        track: { no: 5, of: 10 },
        rating: [{ rating: 0.8 }],
      },
      format: { duration: 180, bitrate: 900_000, container: 'FLAC' },
    } as unknown as Parameters<typeof metadataOf>[0], 'Fallback', 180_000, 'flac')
    expect(parsed).toMatchObject({
      genre: 'Rock / Indie',
      composer: 'Composer One / Composer Two',
      year: 2020,
      discNo: 2,
      trackNo: 5,
      rating: 4,
    })

    const wire = buildUploadInitMetadata({
      title: 'Song',
      artists: ['Artist'],
      album: 'Album',
      albumArtist: 'Album Artist',
      genre: 'Jazz',
      year: 2021,
      discNo: 1,
      trackNo: 3,
      composer: 'Composer',
      rating: 5,
    })
    expect(wire).toMatchObject({
      albumArtist: 'Album Artist', genre: 'Jazz', year: 2021, discNo: 1, trackNo: 3, composer: 'Composer', rating: 5,
    })
    const legacy = buildUploadInitMetadata({ title: 'Legacy' })
    expect(legacy).not.toHaveProperty('genre')

    const cleaned = sanitizeUploadMetadata({
      title: 'Clean',
      genre: '  Electronic  ',
      year: 2022,
      discNo: 2,
      trackNo: 4,
      composer: '  Someone  ',
      rating: 6,
    }, 'fallback')
    expect(cleaned).toMatchObject({ genre: 'Electronic', year: 2022, discNo: 2, trackNo: 4, composer: 'Someone' })
    expect(cleaned.rating).toBeUndefined()

    const batch = uploadCompletionBatch(env.DB, OWNER, 'up-structured', cleaned, {
      format: 'flac',
      size: 64,
      r2Key: 'music/flac/u/up-structured.flac',
      coverKey: null,
    })
    expect(batch.row).toMatchObject({ genre: 'Electronic', year: 2022, disc_no: 2, track_no: 4, composer: 'Someone' })
    await env.DB.batch(batch.statements)
    expect(await store.getTrack('up-structured')).toMatchObject({
      genre: 'Electronic', year: 2022, discNo: 2, trackNo: 4, composer: 'Someone',
    })
  })

  it('persists and edits structured fields through the store, preserving them on provider upsert rescan', async () => {
    const created = await store.upsertTrack({
      provider: 'upload',
      providerId: 'structured-1',
      kind: 'song',
      title: 'Structured',
      format: 'flac',
      r2Key: 'music/flac/u/structured-1.flac',
      source: 'upload',
      albumArtist: 'Album Artist',
      genre: 'Rock',
      year: 2019,
      discNo: 1,
      trackNo: 2,
      composer: 'Composer',
      rating: 3,
    })
    expect(created).toMatchObject({
      albumArtist: 'Album Artist', genre: 'Rock', year: 2019, discNo: 1, trackNo: 2, composer: 'Composer', rating: 3,
    })
    const updated = await store.updateTrackMetadata(created.id, {
      genre: 'Jazz', year: 2021, discNo: null, trackNo: 9, composer: '', rating: 5,
    })
    expect(updated).toMatchObject({ genre: 'Jazz', year: 2021, trackNo: 9, rating: 5 })
    expect(updated?.discNo ?? null).toBeNull()
    expect(updated?.composer ?? '').toBe('')

    const rescanned = await store.attachEmbeddedMetadata(created.id, {
      title: 'Structured',
      artists: created.artists,
      album: 'Album',
      durationMs: 180_000,
      bitrate: 900_000,
      coverKey: '',
      genre: 'Pop',
      onlyMissing: true,
    })
    expect(rescanned?.genre).toBe('Jazz')

    const batchSaved = await store.upsertTracks([{
      provider: 'upload',
      providerId: 'structured-2',
      title: 'Second',
      format: 'mp3',
      source: 'upload',
      genre: 'Ambient',
      year: 2018,
      discNo: 2,
      trackNo: 7,
      composer: 'C2',
      rating: 4,
    }])
    expect(batchSaved[0]).toMatchObject({
      genre: 'Ambient', year: 2018, discNo: 2, trackNo: 7, composer: 'C2', rating: 4,
    })
  })

  it('validates and updates the fields through PATCH /api/music/library/tracks/:id', async () => {
    const track = await store.upsertTrack({
      provider: 'upload',
      providerId: 'patch-1',
      kind: 'song',
      title: 'Patch me',
      format: 'flac',
      r2Key: 'music/flac/u/patch-1.flac',
      source: 'upload',
    })
    const response = await apiApp().fetch(new Request(`http://localhost/api/music/library/tracks/${track.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        albumArtist: 'Album Artist', genre: 'Classical', year: 2023, discNo: 2, trackNo: 8,
        composer: 'Bach', rating: 5,
      }),
    }), env)
    expect(response.status).toBe(200)
    const body = await response.json() as { track: MusicTrack }
    expect(body.track).toMatchObject({
      albumArtist: 'Album Artist', genre: 'Classical', year: 2023, discNo: 2, trackNo: 8, composer: 'Bach', rating: 5,
    })

    const cleared = await apiApp().fetch(new Request(`http://localhost/api/music/library/tracks/${track.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ genre: '', year: 0, discNo: null, trackNo: '', composer: '', rating: 0 }),
    }), env)
    expect(cleared.status).toBe(200)
    const clearedBody = await cleared.json() as { track: MusicTrack }
    expect(clearedBody.track.genre ?? '').toBe('')
    expect(clearedBody.track.year ?? null).toBeNull()
    expect(clearedBody.track.discNo ?? null).toBeNull()
    expect(clearedBody.track.trackNo ?? null).toBeNull()
    expect(clearedBody.track.rating ?? null).toBeNull()

    for (const invalid of [{ rating: 6 }, { year: 'abc' }, { discNo: 1000 }, { trackNo: -1 }]) {
      const answer = await apiApp().fetch(new Request(`http://localhost/api/music/library/tracks/${track.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(invalid),
      }), env)
      expect(answer.status).toBe(400)
    }
  })
})

describe('structured metadata UI and album ordering (F-04)', () => {
  it('orders album tracks and groups discs only when tags exist', () => {
    const tracks = [
      trackFixture('d2t1', { discNo: 2, trackNo: 1 }),
      trackFixture('d1t2', { discNo: 1, trackNo: 2 }),
      trackFixture('d1t1', { discNo: 1, trackNo: 1 }),
      trackFixture('untagged'),
    ]
    expect(orderAlbumTracks(tracks).map((track) => track.id)).toEqual(['d1t1', 'd1t2', 'untagged', 'd2t1'])
    const groups = groupAlbumTracksByDisc(tracks)
    expect(groups.map((group) => group.disc)).toEqual([1, 2])
    expect(groups[0]?.tracks.map((track) => track.id)).toEqual(['d1t1', 'd1t2', 'untagged'])
    expect(groups[1]?.tracks.map((track) => track.id)).toEqual(['d2t1'])
    expect(groupAlbumTracksByDisc([trackFixture('a'), trackFixture('b')])).toEqual([])
  })

  it('renders album disc groups with disc headings in AlbumPage', async () => {
    const detail: MusicAlbumDetail = {
      album: { id: 'album-1', name: 'Double Disc', coverUrl: '', artists: ['Artist'], publishTime: 0, trackCount: 3 },
      description: '',
      total: 3,
      hasMore: false,
      tracks: [
        trackFixture('t2', { title: 'Second Disc Song', albumId: 'album-1', discNo: 2, trackNo: 1 }),
        trackFixture('t1', { title: 'First Disc Two', albumId: 'album-1', discNo: 1, trackNo: 2 }),
        trackFixture('t0', { title: 'First Disc One', albumId: 'album-1', discNo: 1, trackNo: 1 }),
      ],
    }
    vi.spyOn(musicApi, 'album').mockResolvedValue(detail)
    vi.spyOn(musicApi, 'lyrics').mockResolvedValue({ lrc: '', tlyric: '', yrc: '', source: 'upload', fetchedAt: 1 })
    vi.spyOn(useMusicPlayer.getState(), 'playTrack').mockResolvedValue(true)
    rendered = renderElement(createElement(AlbumPage, { id: 'album-1' }))
    await flush()
    await vi.waitFor(() => expect(rendered!.container.textContent).toContain('Double Disc'))
    const text = rendered.container.textContent ?? ''
    expect(text).toContain(musicText('music.album.disc', { number: 1 }))
    expect(text).toContain(musicText('music.album.disc', { number: 2 }))
    const rowTitles = [...rendered.container.querySelectorAll('.music-row__title')]
      .map((node) => node.textContent?.trim())
      .filter(Boolean)
    expect(rowTitles).toEqual(['First Disc One', 'First Disc Two', 'Second Disc Song'])
  })

  it('submits structured fields from EditTrackDialog and keeps empty batch fields untouched', async () => {
    const original = trackFixture('edit-1', {
      albumArtist: 'Old Album Artist',
      genre: 'Old genre',
      year: 2001,
      discNo: 1,
      trackNo: 1,
      composer: 'Old composer',
      rating: 2,
    })
    expect(structuredMetadataFromTrack(original)).toMatchObject({
      albumArtist: 'Old Album Artist', genre: 'Old genre', year: '2001', discNo: '1', trackNo: '1', composer: 'Old composer', rating: '2',
    })
    expect(buildStructuredMetadataPatch({
      albumArtist: '', discNo: '', trackNo: '0', genre: '', year: '', composer: '', rating: '',
    }, { clearEmpty: false })).toEqual({ ok: true, patch: { trackNo: null } })
    expect(buildStructuredMetadataPatch({
      albumArtist: '', discNo: '1', trackNo: '', genre: '', year: '2020', composer: '', rating: '6',
    }, { clearEmpty: true })).toEqual({ ok: false })

    const update = vi.spyOn(musicApi, 'updateTrackMetadata').mockResolvedValue({ track: original })
    rendered = renderElement(createElement(EditTrackDialog, {
      track: original,
      open: true,
      onClose: vi.fn(),
      onSaved: vi.fn(),
    }))
    setInput(document.body.querySelector('input[id$="-genre"]'), 'Electronic')
    setInput(document.body.querySelector('input[id$="-year"]'), '2024')
    setInput(document.body.querySelector('input[id$="-rating"]'), '5')
    await act(async () => {
      document.body.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(update).toHaveBeenCalledWith('edit-1', expect.objectContaining({
      genre: 'Electronic', year: 2024, rating: 5, albumArtist: 'Old Album Artist', discNo: 1, trackNo: 1, composer: 'Old composer',
    }))
    rendered.unmount()
    rendered = null
    document.body.innerHTML = ''

    const batchUpdate = vi.spyOn(musicApi, 'updateTrackMetadata').mockResolvedValue({ track: original })
    rendered = renderElement(createElement(BatchEditTracksDialog, {
      tracks: [original],
      open: true,
      onClose: vi.fn(),
      onBusyChange: vi.fn(),
      onCompleted: vi.fn(),
    }))
    setInput(document.body.querySelector('input[id$="-genre"]'), 'Chamber')
    await act(async () => {
      document.body.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await Promise.resolve()
    })
    expect(batchUpdate).toHaveBeenCalledWith('edit-1', { genre: 'Chamber' })
  })

  it('filters and sorts the local library by genre, year and rating', async () => {
    const tracks = [
      trackFixture('lib-1', { title: 'Alpha Rock', genre: 'Rock', year: 2019, rating: 2 }),
      trackFixture('lib-2', { title: 'Beta Jazz', genre: 'Jazz', year: 2024, rating: 5 }),
      trackFixture('lib-3', { title: 'Gamma Rock', genre: 'Rock', year: 2024, rating: 4 }),
    ]
    vi.spyOn(musicApi, 'tracks').mockImplementation(async (provider) => ({
      items: provider === 'upload' ? tracks : [],
      total: provider === 'upload' ? tracks.length : 0,
      hasMore: false,
    }))
    vi.spyOn(musicApi, 'lyrics').mockResolvedValue({ lrc: '', tlyric: '', yrc: '', source: 'upload', fetchedAt: 1 })
    rendered = renderElement(createElement(LocalMusicPage))
    await flush()
    await vi.waitFor(() => expect(rendered!.container.textContent).toContain('Alpha Rock'))
    const rowTitles = (): string[] => [...rendered!.container.querySelectorAll('.music-row__title')]
      .map((node) => node.textContent?.trim() ?? '')
    expect(rowTitles()).toEqual(['Alpha Rock', 'Beta Jazz', 'Gamma Rock'])

    setInput(rendered.container.querySelector(`select[aria-label="${musicText('music.local.filter_genre')}"]`), 'Rock')
    await vi.waitFor(() => expect(rowTitles()).toEqual(['Alpha Rock', 'Gamma Rock']))
    setInput(rendered.container.querySelector(`select[aria-label="${musicText('music.local.filter_year')}"]`), '2024')
    await vi.waitFor(() => expect(rowTitles()).toEqual(['Gamma Rock']))
    setInput(rendered.container.querySelector(`select[aria-label="${musicText('music.local.filter_rating')}"]`), '4')
    await vi.waitFor(() => expect(rowTitles()).toEqual(['Gamma Rock']))

    setInput(rendered.container.querySelector(`select[aria-label="${musicText('music.local.filter_genre')}"]`), '')
    setInput(rendered.container.querySelector(`select[aria-label="${musicText('music.local.filter_year')}"]`), '')
    setInput(rendered.container.querySelector(`select[aria-label="${musicText('music.local.filter_rating')}"]`), '')
    setInput(rendered.container.querySelector(`select[aria-label="${musicText('music.local.sort_by')}"]`), 'year')
    await vi.waitFor(() => expect(rowTitles()).toEqual(['Beta Jazz', 'Gamma Rock', 'Alpha Rock']))
    setInput(rendered.container.querySelector(`select[aria-label="${musicText('music.local.sort_by')}"]`), 'rating')
    await vi.waitFor(() => expect(rowTitles()).toEqual(['Beta Jazz', 'Gamma Rock', 'Alpha Rock']))
  })
})
