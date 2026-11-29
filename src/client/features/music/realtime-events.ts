export const MUSIC_ROOM_REALTIME_EVENT = 'inkstone:music-room-change'

export interface MusicRoomRealtimeDetail {
  playlistId: string
  revision: number
  origin: string | null
}

export function emitMusicRoomRealtime(detail: MusicRoomRealtimeDetail): void {
  window.dispatchEvent(new CustomEvent<MusicRoomRealtimeDetail>(MUSIC_ROOM_REALTIME_EVENT, { detail }))
}
