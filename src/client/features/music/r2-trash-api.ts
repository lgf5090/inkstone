import type { MusicDriveBatchResult, MusicDriveR2Impact, MusicDriveR2Listing } from '@shared/music/api'
import { request } from '../../lib/api'

export const r2TrashApi = {
  list: (page = 1) => request<MusicDriveR2Listing>(`/api/music/drive/r2/trash?page=${page}`),
  trash: (keys: readonly string[]) =>
    request<MusicDriveBatchResult>('/api/music/drive/r2/trash', { method: 'POST', body: { keys } }),
  restore: (keys: readonly string[]) =>
    request<MusicDriveBatchResult>('/api/music/drive/r2/restore', { method: 'POST', body: { keys } }),
  purge: (keys: readonly string[]) =>
    request<MusicDriveBatchResult>('/api/music/drive/r2/purge', { method: 'POST', body: { keys } }),
  impact: (keys: readonly string[], action: 'trash' | 'purge') =>
    request<MusicDriveR2Impact>('/api/music/drive/r2/impact', { method: 'POST', body: { keys, action } }),
}
