// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { OfflineLibraryPanel } from '../src/client/features/music/components/OfflineLibraryPanel'
import { useMusicPlayer } from '../src/client/features/music/store/player'

const offlineMock = vi.hoisted(() => ({
  list: vi.fn(),
  pin: vi.fn(),
  remove: vi.fn(),
  blob: vi.fn(),
  estimate: vi.fn(),
  persist: vi.fn(),
}))

vi.mock('../src/client/features/music/offline/store', () => ({
  listOfflineTracks: offlineMock.list,
  setOfflinePinned: offlineMock.pin,
  removeOfflineTrack: offlineMock.remove,
  getOfflineBlob: offlineMock.blob,
  offlineStorageEstimate: offlineMock.estimate,
  requestPersistentStorage: offlineMock.persist,
  offlineUsage: (items: Array<{ size: number }>) => items.reduce((total, item) => total + item.size, 0),
}))

const track: MusicTrack = {
  id: 'offline-1', provider: 'upload', providerId: 'offline-1', kind: 'song', title: 'Offline track',
  artists: [{ id: 'artist', name: 'Artist' }], album: '', albumId: '', coverUrl: '', coverKey: '',
  durationMs: 60_000, format: 'wav', bitrate: null, size: 1_000, sha256: '', r2Key: 'offline.wav',
  source: 'upload', sourceQuality: '', createdAt: 0, updatedAt: 1,
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  await initI18n()
  offlineMock.list.mockResolvedValue([{
    key: 'user-1:offline-1', userId: 'user-1', trackId: track.id, track, mime: 'audio/wav', size: 1_000,
    sha256: 'hash', savedAt: 1, lastPlayedAt: 0, pinned: false,
  }])
  offlineMock.pin.mockResolvedValue(undefined)
  offlineMock.remove.mockResolvedValue(undefined)
  offlineMock.estimate.mockResolvedValue(null)
  offlineMock.persist.mockResolvedValue(false)
}, 30_000)

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

describe('OfflineLibraryPanel', () => {
  it('plays and pins a saved track without reading its blob', async () => {
    const play = vi.spyOn(useMusicPlayer.getState(), 'playTrack').mockResolvedValue(true)
    const changed = vi.fn()
    await act(async () => {
      rendered = renderElement(createElement(OfflineLibraryPanel, { userId: 'user-1', revision: 0, onChange: changed }))
      await Promise.resolve()
    })
    expect(rendered!.container.textContent).toContain('Offline track')
    const playButton = rendered!.container.querySelector<HTMLButtonElement>('button[aria-label="Play"]')!
    await act(async () => { playButton.click() })
    expect(play).toHaveBeenCalledWith(track)
    const pinButton = rendered!.container.querySelector<HTMLButtonElement>('button[aria-label="Keep offline copy"]')!
    await act(async () => { pinButton.click() })
    expect(offlineMock.pin).toHaveBeenCalledWith('user-1', track.id, true)
    expect(changed).toHaveBeenCalledOnce()
    expect(offlineMock.blob).not.toHaveBeenCalled()
  })
})
