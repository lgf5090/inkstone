import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { LocalDevicePanel } from '../src/client/features/music/components/LocalDevicePanel'
import { musicText } from '../src/client/features/music/components/labels'
import {
  collectLocalDirectoryFiles,
  scanLocalDeviceSources,
  storedEntryOf,
  localDeviceTrackId,
  type LocalDeviceScanSource,
} from '../src/client/features/music/local-device/scan'
import {
  getLocalDeviceLyric,
  resolveLocalDevicePlaybackUrl,
  useLocalDeviceStore,
} from '../src/client/features/music/local-device/store'
import {
  localDeviceAudioUrl,
  registerLocalDeviceAudioUrl,
  registerLocalDeviceCoverUrl,
  revokeAllLocalDeviceUrls,
  revokeLocalDeviceCoverTrackUrl,
  revokeLocalDeviceUrl,
} from '../src/client/features/music/local-device/blob-urls'
import type {
  LocalDeviceDirectoryHandleLike,
  LocalDeviceFileHandleLike,
} from '../src/client/features/music/local-device/types'
import { resolvePlaybackSource } from '../src/client/features/music/player/source-resolve'
import { trackSource } from '../src/client/features/music/track-order'
import type { UploadMetadataResult } from '../src/client/features/music/upload-metadata-local'

vi.mock('../src/client/features/music/upload-metadata-local', () => ({
  parseUploadMetadataLocal: vi.fn(async (file: File): Promise<UploadMetadataResult> => ({
    ok: true,
    data: {
      title: file.name.replace(/\.[^.]+$/, ''),
      artists: ['Local Artist'],
      album: 'Local Album',
      durationMs: 120_000,
      format: file.name.toLowerCase().endsWith('.wav') ? 'wav' : 'mp3',
      bitrate: 320_000,
      cover: null,
      gainDb: 0,
      peak: 0,
      loudnessSource: null,
      lyrics: '',
      tlyric: '',
      albumArtist: 'Album Artist',
    },
  })),
}))

const METADATA: UploadMetadataResult = {
  ok: true,
  data: {
    title: 'Tagged Song',
    artists: ['Tagged Artist'],
    album: 'Tagged Album',
    durationMs: 180_000,
    format: 'mp3',
    bitrate: 192_000,
    cover: null,
    gainDb: 0,
    peak: 0,
    loudnessSource: null,
    lyrics: '',
    tlyric: '',
    albumArtist: 'Tagged Album Artist',
  },
}

let createObjectURL: ReturnType<typeof vi.fn>
let revokeObjectURL: ReturnType<typeof vi.fn>
let blobCounter = 0
let rendered: RenderedElement | null = null

function audioFile(name = 'song.mp3', content = 'audio-bytes', lastModified = 1_000): File {
  return new File([content], name, { type: name.endsWith('.wav') ? 'audio/wav' : 'audio/mpeg', lastModified })
}

function fileHandle(file: File): LocalDeviceFileHandleLike {
  return { name: file.name, kind: 'file', getFile: async () => file }
}

function directoryHandle(
  children: Array<LocalDeviceFileHandleLike | LocalDeviceDirectoryHandleLike>,
  name = 'root',
): LocalDeviceDirectoryHandleLike {
  return {
    name,
    kind: 'directory',
    entries: async function* () {
      for (const child of children) {
        yield [child.name, child] as [string, LocalDeviceFileHandleLike | LocalDeviceDirectoryHandleLike]
      }
    },
  }
}

function scanSources(audio: File, lrc: File | null, cover: File | null): LocalDeviceScanSource[] {
  const sources: LocalDeviceScanSource[] = [{ relativePath: `music/${audio.name}`, file: audio }]
  if (lrc) sources.push({ relativePath: `music/${lrc.name}`, file: lrc })
  if (cover) sources.push({ relativePath: `music/${cover.name}`, file: cover })
  return sources
}

beforeEach(async () => {
  await initI18n()
  blobCounter = 0
  createObjectURL = vi.fn(() => `blob:local-${++blobCounter}`)
  revokeObjectURL = vi.fn()
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: createObjectURL })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: revokeObjectURL })
  await useLocalDeviceStore.getState().clearAll()
})

afterEach(async () => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  revokeAllLocalDeviceUrls()
  await useLocalDeviceStore.getState().clearAll()
  vi.restoreAllMocks()
})

describe('device-local music scanning (F-01)', () => {
  it('pairs same-stem lrc and cover, reuses unchanged entries and counts incremental changes', async () => {
    const lrc = new File(['[00:01.00]Hello local'], 'song.lrc', { type: 'text/plain', lastModified: 2_000 })
    const cover = new File([new Uint8Array([1, 2, 3])], 'song.jpg', { type: 'image/jpeg', lastModified: 3_000 })
    const sources = scanSources(audioFile(), lrc, cover)
    const parse = vi.fn(async () => METADATA)
    const coverUrls = new Map<string, string>()
    const createCoverUrl = vi.fn((trackId: string, _blob: Blob) => {
      const url = `blob:cover-${trackId}`
      coverUrls.set(trackId, url)
      return url
    })

    const first = await scanLocalDeviceSources({
      directoryId: 'dir-a',
      sources,
      previous: new Map(),
      createCoverUrl,
      parseMetadata: parse,
    })
    expect(first.summary).toMatchObject({ added: 1, updated: 0, unchanged: 0, removed: 0 })
    const entry = first.entries[0]!
    expect(entry.track.id).toBe(localDeviceTrackId('dir-a', 'music/song.mp3'))
    expect(entry.track.source).toBe('local-device')
    expect(entry.track.provider).toBe('upload')
    expect(entry.track.title).toBe('Tagged Song')
    expect(entry.track.artists).toEqual([{ id: '', name: 'Tagged Artist' }])
    expect(entry.track.albumArtist).toBe('Tagged Album Artist')
    expect(entry.track.durationMs).toBe(180_000)
    expect(entry.track.coverUrl).toBe(`blob:cover-${entry.track.id}`)
    expect(entry.lrcText).toBe('[00:01.00]Hello local')
    expect(entry.coverBlob).not.toBeNull()
    expect(parse).toHaveBeenCalledTimes(1)
    expect(trackSource(entry.track)).toBe('local-device')

    const previous = new Map([[entry.relativePath, storedEntryOf(entry)]])
    const second = await scanLocalDeviceSources({
      directoryId: 'dir-a',
      sources,
      previous,
      createCoverUrl,
      parseMetadata: parse,
    })
    expect(second.summary).toMatchObject({ added: 0, updated: 0, unchanged: 1, removed: 0 })
    expect(parse).toHaveBeenCalledTimes(1)

    const changedAudio = scanSources(audioFile('song.mp3', 'different-bytes', 4_000), lrc, cover)
    const third = await scanLocalDeviceSources({
      directoryId: 'dir-a',
      sources: changedAudio,
      previous: new Map([[entry.relativePath, storedEntryOf(entry)]]),
      createCoverUrl,
      parseMetadata: parse,
    })
    expect(third.summary).toMatchObject({ added: 0, updated: 1, unchanged: 0, removed: 0 })
    expect(parse).toHaveBeenCalledTimes(2)

    const removed = await scanLocalDeviceSources({
      directoryId: 'dir-a',
      sources: [],
      previous: new Map([[entry.relativePath, storedEntryOf(entry)]]),
      createCoverUrl,
      parseMetadata: parse,
    })
    expect(removed.summary).toMatchObject({ removed: 1, added: 0 })
  })

  it('walks nested folders read-only, skips hidden entries and reports unreadable files', async () => {
    const unreadable: LocalDeviceFileHandleLike = {
      name: 'broken.mp3',
      kind: 'file',
      getFile: async () => { throw new Error('permission denied') },
    }
    const nested = directoryHandle([
      fileHandle(audioFile('nested.mp3')),
      fileHandle(new File(['lyrics'], 'nested.lrc', { type: 'text/plain' })),
    ], 'nested')
    const root = directoryHandle([
      fileHandle(audioFile('top.mp3')),
      fileHandle(new File(['not audio'], 'notes.txt', { type: 'text/plain' })),
      fileHandle(new File(['hidden'], '.hidden.mp3')),
      unreadable,
      nested,
    ], 'root')
    const collection = await collectLocalDirectoryFiles(root)
    expect(collection.sources.map((source) => source.relativePath)).toEqual([
      'top.mp3',
      'nested/nested.mp3',
      'nested/nested.lrc',
    ])
    expect(collection.skipped).toBe(1)
    expect(collection.truncated).toBe(false)
  })

  it('marks a folder truncated when nesting exceeds the traversal depth', async () => {
    let deepest = directoryHandle([])
    for (let index = 0; index < 10; index += 1) {
      const child: LocalDeviceDirectoryHandleLike = { ...deepest, name: `d${index}` }
      deepest = directoryHandle([child])
    }
    const collection = await collectLocalDirectoryFiles(deepest)
    expect(collection.truncated).toBe(true)
    expect(collection.sources).toEqual([])
  })
})

describe('device-local blob ownership and session store (F-01)', () => {
  it('reuses and revokes audio and cover blob URLs', () => {
    const audioUrl = registerLocalDeviceAudioUrl('track-a', new Blob(['audio']))
    expect(audioUrl).toBe('blob:local-1')
    expect(registerLocalDeviceAudioUrl('track-a', new Blob(['other']))).toBe(audioUrl)
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    revokeLocalDeviceUrl(audioUrl)
    expect(revokeObjectURL).toHaveBeenCalledWith(audioUrl)
    expect(localDeviceAudioUrl('track-a')).toBeUndefined()
    revokeLocalDeviceUrl('blob:unrelated')
    expect(revokeObjectURL).toHaveBeenCalledTimes(1)

    const coverUrl = registerLocalDeviceCoverUrl('track-a', new Blob(['c1']))
    const replacedUrl = registerLocalDeviceCoverUrl('track-a', new Blob(['c2']))
    expect(replacedUrl).not.toBe(coverUrl)
    expect(revokeObjectURL).toHaveBeenCalledWith(coverUrl)
    revokeLocalDeviceCoverTrackUrl('track-a')
    expect(revokeObjectURL).toHaveBeenCalledWith(replacedUrl)
  })

  it('connects picked files without uploading and resolves playback, lyrics and removal locally', async () => {
    const song = audioFile('local.mp3')
    const lrc = new File(['[00:01.00]Local line'], 'local.lrc')
    const cover = new File([new Uint8Array([1, 2, 3])], 'local.jpg', { type: 'image/jpeg' })
    const result = await useLocalDeviceStore.getState().connectFiles([song, cover, lrc])
    expect(result).toEqual({ ok: true, error: null })
    const track = useLocalDeviceStore.getState().tracks[0]!
    expect(track.source).toBe('local-device')
    expect(track.title).toBe('local')
    expect(track.coverUrl).toBeTruthy()
    expect(getLocalDeviceLyric(track.id)?.lrc).toBe('[00:01.00]Local line')

    const url = await resolveLocalDevicePlaybackUrl(track.id)
    expect(url).toMatch(/^blob:local-/)
    expect(await resolveLocalDevicePlaybackUrl(track.id)).toBe(url)
    const source = await resolvePlaybackSource(track)
    expect(source).toEqual({ url, offline: true })

    useLocalDeviceStore.getState().removeTracks([track.id])
    expect(useLocalDeviceStore.getState().tracks).toEqual([])
    expect(revokeObjectURL).toHaveBeenCalledWith(url)
  })

  it('connects a picked folder and restores permission through the directory handle', async () => {
    const requestPermission = vi.fn()
      .mockResolvedValueOnce('denied')
      .mockResolvedValueOnce('granted')
    const handle: LocalDeviceDirectoryHandleLike & { requestPermission: typeof requestPermission } = {
      ...directoryHandle([fileHandle(audioFile('picked.wav'))], 'Picked'),
      requestPermission,
    }
    const original = Object.getOwnPropertyDescriptor(window, 'showDirectoryPicker')
    Object.defineProperty(window, 'showDirectoryPicker', {
      configurable: true,
      writable: true,
      value: vi.fn(async () => handle),
    })
    try {
      const result = await useLocalDeviceStore.getState().connectDirectory()
      expect(result).toEqual({ ok: true, error: null })
      const directory = useLocalDeviceStore.getState().directories[0]!
      expect(directory.name).toBe('Picked')
      expect(directory.kind).toBe('directory')
      expect(directory.permission).toBe('granted')
      expect(directory.fileCount).toBe(1)
      expect(useLocalDeviceStore.getState().tracks[0]?.format).toBe('wav')

      const denied = await useLocalDeviceStore.getState().restorePermission(directory.id)
      expect(denied.ok).toBe(false)
      expect(useLocalDeviceStore.getState().directories[0]?.permission).toBe('denied')
      const restored = await useLocalDeviceStore.getState().restorePermission(directory.id)
      expect(restored).toEqual({ ok: true, error: null })
      expect(useLocalDeviceStore.getState().directories[0]?.permission).toBe('granted')
      expect(requestPermission).toHaveBeenCalledTimes(2)

      await useLocalDeviceStore.getState().removeDirectory(directory.id)
      expect(useLocalDeviceStore.getState().directories).toEqual([])
      expect(useLocalDeviceStore.getState().tracks).toEqual([])
    } finally {
      if (original) Object.defineProperty(window, 'showDirectoryPicker', original)
      else delete (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker
    }
  })

  it('rejects a file selection without playable audio and keeps the session empty', async () => {
    const text = new File(['plain text'], 'notes.txt', { type: 'text/plain' })
    const result = await useLocalDeviceStore.getState().connectFiles([text])
    expect(result.ok).toBe(false)
    expect(useLocalDeviceStore.getState().tracks).toEqual([])
  })

  it('keeps directory actions local when removing a picked-files group', async () => {
    const song = audioFile('local-panel.mp3')
    await useLocalDeviceStore.getState().connectFiles([song])
    const directory = useLocalDeviceStore.getState().directories[0]!
    expect(directory.kind).toBe('files')
    await useLocalDeviceStore.getState().removeDirectory(directory.id)
    expect(useLocalDeviceStore.getState().directories).toEqual([])
  })

  it('renders the local-device panel with the picked session group and fallback guidance', async () => {
    await useLocalDeviceStore.getState().connectFiles([audioFile('panel.mp3')])
    rendered = renderElement(createElement(LocalDevicePanel))
    await act(async () => { await Promise.resolve() })
    const text = rendered.container.textContent ?? ''
    expect(text).toContain(musicText('music.local.device_title'))
    expect(text).toContain(musicText('music.local.device_pick_files'))
    expect(text).toContain(musicText('music.local.device_files_group'))
    expect(text).toContain(musicText('music.local.device_remove'))
    expect(text).toContain(musicText('music.local.device_unsupported'))
    expect(
      [...rendered.container.querySelectorAll('button')]
        .some((button) => button.textContent?.trim() === musicText('music.local.device_rescan')),
    ).toBe(false)
  })
})
