import type { MusicTrack } from '@shared/music/model'
import { request } from '../../lib/api'

export interface MusicCloudMoveInput {
  trackId: string
  fromPath: string
  toPath: string
}

export function moveCloudTrack(input: MusicCloudMoveInput): Promise<{ track: MusicTrack }> {
  return request<{ track: MusicTrack }>('/api/music/drive/cloud/move', {
    method: 'POST',
    body: input,
    timeoutMs: 30_000,
  })
}
