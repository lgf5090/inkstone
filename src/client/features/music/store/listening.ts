import { create } from 'zustand'
import type { MusicListeningRoom } from '@shared/music/api'
import { musicApi } from '../api'
import { useMusicPlayer } from './player'
import { logger } from '../logger'

interface MusicListeningState {
  playlistId: string | null
  role: 'owner' | 'editor' | null
  room: MusicListeningRoom | null
  loading: boolean
  error: string | null
  load: (playlistId: string, role: 'owner' | 'editor') => Promise<void>
  start: (playlistId: string, trackId: string | null) => Promise<void>
  apply: (room: MusicListeningRoom | null) => void
  leave: () => Promise<void>
}

let loadSequence = 0

export const useMusicListening = create<MusicListeningState>((set, get) => ({
  playlistId: null,
  role: null,
  room: null,
  loading: false,
  error: null,
  async load(playlistId, role) {
    const request = ++loadSequence
    set({ loading: true, error: null })
    try {
      const { room } = await musicApi.listeningRoom(playlistId)
      if (request !== loadSequence) return
      set(room
        ? { playlistId, role, room, loading: false, error: null }
        : { playlistId: null, role: null, room: null, loading: false, error: null })
    } catch (error) {
      if (request !== loadSequence) return
      set({
        playlistId: null,
        role: null,
        room: null,
        loading: false,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  },
  async start(playlistId, trackId) {
    loadSequence += 1
    set({ loading: true, error: null })
    const player = useMusicPlayer.getState()
    const status = trackId && (player.status === 'playing' || player.status === 'loading') ? 'playing' : 'paused'
    try {
      const { room } = await musicApi.updateListeningRoom(playlistId, {
        expectedRevision: 0,
        currentTrackId: trackId,
        status,
        positionMs: trackId ? player.positionMs : 0,
      })
      set({ playlistId, role: 'owner', room, loading: false, error: null })
    } catch (error) {
      set({ loading: false, error: error instanceof Error ? error.message : String(error) })
      throw error
    }
  },
  apply(room) {
    if (!room) {
      set({ playlistId: null, role: null, room: null })
      return
    }
    if (get().playlistId !== room.playlistId) return
    set({ room })
  },
  async leave() {
    loadSequence += 1
    const { playlistId, role } = get()
    set({ playlistId: null, role: null, room: null, loading: false, error: null })
    if (!playlistId || role !== 'owner') return
    try {
      await musicApi.closeListeningRoom(playlistId)
    } catch (error) {
      logger.warn('music/store/listening', '[inkstone] Listening room close failed:', error)
    }
  },
}))
