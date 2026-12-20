import { useCallback, useEffect, useRef } from 'react'
import type { MusicListeningRoomUpdate } from '@shared/music/api'
import { musicApi } from '../api'
import { ApiError } from '../../../lib/api'
import { MUSIC_ROOM_REALTIME_EVENT, type MusicRoomRealtimeDetail } from '../realtime-events'
import { selectCurrentTrack, useMusicPlayer } from './player'
import { useMusicListening } from './listening'
import { logger } from '../logger'

const POSITION_SYNC_MS = 10_000
const HEARTBEAT_MS = 15_000
const REFRESH_MS = 15_000
const DRIFT_TOLERANCE_MS = 3_000

export function useListeningRoomSync(): void {
  const playlistId = useMusicListening((state) => state.playlistId)
  const role = useMusicListening((state) => state.role)
  const room = useMusicListening((state) => state.room)
  const currentTrackId = useMusicPlayer((state) => selectCurrentTrack(state)?.id ?? null)
  const playerStatus = useMusicPlayer((state) => state.status)
  const writeQueue = useRef<Promise<void>>(Promise.resolve())
  const lastSignature = useRef<string | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    const state = useMusicListening.getState()
    if (!state.playlistId || !state.role) return
    try {
      const answer = await musicApi.listeningRoom(state.playlistId)
      if (useMusicListening.getState().playlistId !== state.playlistId) return
      useMusicListening.getState().apply(answer.room)
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.status === 403)) {
        if (useMusicListening.getState().playlistId === state.playlistId) {
          await useMusicListening.getState().leave()
        }
        return
      }
      logger.warn('music/store/use-listening-sync', '[inkstone] Listening room refresh failed:', error)
    }
  }, [])

  useEffect(() => {
    if (!playlistId) return
    const onRoom = (event: Event): void => {
      const detail = (event as CustomEvent<MusicRoomRealtimeDetail>).detail
      if (detail?.playlistId === playlistId) void refresh()
    }
    window.addEventListener(MUSIC_ROOM_REALTIME_EVENT, onRoom)
    const timer = window.setInterval(() => { void refresh() }, REFRESH_MS)
    return () => {
      window.removeEventListener(MUSIC_ROOM_REALTIME_EVENT, onRoom)
      window.clearInterval(timer)
    }
  }, [playlistId, refresh])

  const send = useCallback((input: Omit<MusicListeningRoomUpdate, 'expectedRevision'>): void => {
    writeQueue.current = writeQueue.current.then(async () => {
      const state = useMusicListening.getState()
      if (!state.playlistId || !state.room || state.role !== 'owner') return
      try {
        const answer = await musicApi.updateListeningRoom(state.playlistId, {
          ...input,
          expectedRevision: state.room.revision,
        })
        if (useMusicListening.getState().playlistId === state.playlistId) {
          useMusicListening.getState().apply(answer.room)
        }
      } catch (error) {
        logger.warn('music/store/use-listening-sync', '[inkstone] Listening room update failed:', error)
        await refresh()
      }
    })
  }, [refresh])

  useEffect(() => {
    if (!playlistId || role !== 'owner' || !room) {
      lastSignature.current = null
      return
    }
    const status = playerStatus === 'playing' || playerStatus === 'loading' ? 'playing' : 'paused'
    const signature = `${currentTrackId ?? ''}:${status}`
    if (lastSignature.current === signature) return
    lastSignature.current = signature
    send({ currentTrackId, status, positionMs: useMusicPlayer.getState().positionMs })
  }, [playlistId, role, room, currentTrackId, playerStatus, send])

  useEffect(() => {
    if (!playlistId || role !== 'owner') return
    const positionTimer = window.setInterval(() => {
      const state = useMusicListening.getState()
      if (!state.room || state.role !== 'owner') return
      const player = useMusicPlayer.getState()
      const status = player.status === 'playing' || player.status === 'loading' ? 'playing' : 'paused'
      send({
        currentTrackId: selectCurrentTrack(player)?.id ?? null,
        status,
        positionMs: player.positionMs,
      })
    }, POSITION_SYNC_MS)
    const heartbeatTimer = window.setInterval(() => {
      const state = useMusicListening.getState()
      if (!state.room || state.role !== 'owner') return
      const player = useMusicPlayer.getState()
      send({
        currentTrackId: selectCurrentTrack(player)?.id ?? null,
        status: player.status === 'playing' || player.status === 'loading' ? 'playing' : 'paused',
        positionMs: player.positionMs,
        heartbeat: true,
      })
    }, HEARTBEAT_MS)
    return () => {
      window.clearInterval(positionTimer)
      window.clearInterval(heartbeatTimer)
    }
  }, [playlistId, role, send])

  useEffect(() => {
    if (!playlistId || role !== 'editor' || !room) return
    let cancelled = false
    void (async () => {
      const player = useMusicPlayer.getState()
      if (!room.currentTrackId) {
        if (player.status === 'playing' || player.status === 'loading') player.pause()
        return
      }
      const tracks = await musicApi.playlistAll(playlistId, 'local')
      if (cancelled) return
      const track = tracks.find((entry) => entry.id === room.currentTrackId)
      if (!track) return
      const latest = useMusicPlayer.getState()
      const current = selectCurrentTrack(latest)
      if (current?.id !== track.id) {
        await latest.playTrack(track, {
          queue: tracks,
          autoplay: room.status === 'playing',
          startAtMs: room.positionMs,
        })
        return
      }
      if (room.status === 'paused' && (latest.status === 'playing' || latest.status === 'loading')) {
        latest.pause()
      } else if (room.status === 'playing' && latest.status !== 'playing' && latest.status !== 'loading') {
        await latest.toggle()
      }
      const elapsed = room.status === 'playing' ? Math.max(0, Date.now() - room.updatedAt) : 0
      const expected = Math.min(track.durationMs || Number.MAX_SAFE_INTEGER, room.positionMs + elapsed)
      if (Math.abs(useMusicPlayer.getState().positionMs - expected) > DRIFT_TOLERANCE_MS) {
        useMusicPlayer.getState().seek(expected)
      }
    })().catch((error: unknown) => {
      logger.warn('music/store/use-listening-sync', '[inkstone] Listening room follow failed:', error)
    })
    return () => { cancelled = true }
  }, [playlistId, role, room])
}
