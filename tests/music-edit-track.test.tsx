// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { EditTrackDialog } from '../src/client/features/music/components/EditTrackDialog'
import { useMusicPlayer } from '../src/client/features/music/store/player'

function track(): MusicTrack {
  return {
    id: 'track-1',
    provider: 'netease',
    providerId: '42',
    kind: 'song',
    title: 'Original title',
    artists: [{ id: 'artist-1', name: 'Original artist' }],
    album: 'Original album',
    albumId: 'album-1',
    coverUrl: '',
    coverKey: '',
    durationMs: 185_000,
    format: 'mp3',
    bitrate: 320_000,
    size: 1_000,
    sha256: '',
    r2Key: null,
    source: 'netease',
    sourceQuality: 'exhigh',
    createdAt: 1,
    updatedAt: 1,
  }
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  localStorage.clear()
  await initI18n()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('EditTrackDialog player synchronization', () => {
  it('updates the current queue snapshot and MediaSession after saving metadata', async () => {
    const original = track()
    const edited: MusicTrack = {
      ...original,
      title: 'Edited title',
      artists: [{ id: 'artist-1', name: 'Edited artist' }],
      album: 'Edited album',
      updatedAt: 2,
    }
    useMusicPlayer.setState({
      queue: { tracks: [original], index: 0, mode: 'order', original: null },
      status: 'paused',
      positionMs: 1_000,
      durationMs: original.durationMs,
      rate: 1,
    })
    vi.spyOn(musicApi, 'updateTrackMetadata').mockResolvedValue({ track: edited })

    class MediaMetadataStub {
      readonly title: string
      readonly artist: string
      readonly album: string
      constructor(init: MediaMetadataInit) {
        this.title = init.title ?? ''
        this.artist = init.artist ?? ''
        this.album = init.album ?? ''
      }
    }
    const mediaSession = {
      metadata: null as unknown,
      playbackState: 'none',
      setActionHandler: vi.fn(),
      setPositionState: vi.fn(),
    }
    vi.stubGlobal('MediaMetadata', MediaMetadataStub)
    Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: mediaSession })
    const onSaved = vi.fn()
    const onClose = vi.fn()

    rendered = renderElement(createElement(EditTrackDialog, {
      track: original,
      open: true,
      onClose,
      onSaved,
    }))
    const title = document.body.querySelector<HTMLInputElement>('input:not([type="file"])')!
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setValue.call(title, edited.title)
      title.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      document.body.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    expect(onSaved).toHaveBeenCalledWith(edited)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(useMusicPlayer.getState().queue.tracks[0]).toEqual(edited)
    expect(mediaSession.metadata).toBeInstanceOf(MediaMetadataStub)
    expect(mediaSession.metadata).toMatchObject({
      title: edited.title,
      artist: 'Edited artist',
      album: edited.album,
    })
  })
})
