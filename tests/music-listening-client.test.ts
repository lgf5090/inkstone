// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicListeningRoom } from '../src/shared/music/api'
import { installTestGlobals } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { useMusicListening } from '../src/client/features/music/store/listening'

const room: MusicListeningRoom = {
  playlistId: 'playlist-1', currentTrackId: 'track-1', status: 'playing', positionMs: 1_000,
  revision: 2, updatedAt: 1, hostSeenAt: 1, expiresAt: 2,
}

beforeEach(() => {
  installTestGlobals()
  useMusicListening.setState({ playlistId: null, role: null, room: null, loading: false, error: null })
  vi.restoreAllMocks()
})

describe('music listening store', () => {
  it('closes an owned room on the server before clearing local state', async () => {
    vi.spyOn(musicApi, 'closeListeningRoom').mockResolvedValue({ ok: true })
    useMusicListening.setState({ playlistId: 'playlist-1', role: 'owner', room })
    await useMusicListening.getState().leave()
    expect(musicApi.closeListeningRoom).toHaveBeenCalledWith('playlist-1')
    expect(useMusicListening.getState()).toMatchObject({ playlistId: null, role: null, room: null })
  })

  it('does not close an owned room when an editor leaves', async () => {
    vi.spyOn(musicApi, 'closeListeningRoom').mockResolvedValue({ ok: true })
    useMusicListening.setState({ playlistId: 'playlist-1', role: 'editor', room })
    await useMusicListening.getState().leave()
    expect(musicApi.closeListeningRoom).not.toHaveBeenCalled()
  })

  it('ignores a room response that arrives after the listener leaves', async () => {
    let resolve!: (value: { room: MusicListeningRoom }) => void
    vi.spyOn(musicApi, 'listeningRoom').mockImplementation(() => new Promise((done) => { resolve = done }))
    const loading = useMusicListening.getState().load('playlist-1', 'owner')
    await useMusicListening.getState().leave()
    resolve({ room })
    await loading
    expect(useMusicListening.getState()).toMatchObject({ playlistId: null, role: null, room: null })
  })
})
