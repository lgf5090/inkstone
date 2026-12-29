import {
  MUSIC_PROVIDER_ID_MAX,
  musicAlistProviderId,
  musicTrackKey,
  musicWebdavProviderId,
  parseMusicAlistProviderId,
  parseMusicWebdavProviderId,
  type MusicTrack,
} from '@shared/music/model'
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { normalizeAlistPath } from './cloud/alist'
import { normalizeCloudPath } from './cloud/webdav'
import { MusicStore } from './store'
import { assertTrackLyricRelocationAllowed } from './repos/lyrics-repo'

export interface MusicCloudRelocationInput {
  trackId: string
  fromPath: string
  toPath: string
}

type CloudProvider = 'webdav' | 'alist'

function providerPath(provider: CloudProvider, rawPath: string): string {
  return provider === 'webdav'
    ? normalizeCloudPath(rawPath, { allowEmpty: false })
    : normalizeAlistPath(rawPath)
}

function providerId(provider: CloudProvider, identityId: string, path: string): string {
  return provider === 'webdav'
    ? musicWebdavProviderId(identityId, path)
    : musicAlistProviderId(identityId, path)
}

function cloudIdentity(track: MusicTrack): { provider: CloudProvider, identityId: string, path: string } {
  if (track.provider === 'webdav') {
    const parsed = parseMusicWebdavProviderId(track.providerId)
    if (parsed) return { provider: 'webdav', identityId: parsed.targetId, path: parsed.path }
  }
  if (track.provider === 'alist') {
    const parsed = parseMusicAlistProviderId(track.providerId)
    if (parsed) return { provider: 'alist', identityId: parsed.mountId, path: parsed.path }
  }
  throw ApiError.badRequest('Only WebDAV and Alist tracks can be moved.')
}

export async function relocateCloudTrack(
  env: Env,
  userId: string,
  input: MusicCloudRelocationInput,
  moveRemote: (fromPath: string, toPath: string) => Promise<boolean>,
): Promise<MusicTrack> {
  const store = new MusicStore(env.DB, userId)
  const track = await store.getTrack(input.trackId)
  if (!track) throw ApiError.notFound('That track does not exist')
  const identity = cloudIdentity(track)
  const fromPath = providerPath(identity.provider, input.fromPath)
  const toPath = providerPath(identity.provider, input.toPath)
  if (!toPath) throw ApiError.badRequest('Name a destination file inside the music folder.')
  if (fromPath === identity.path) {
    if (fromPath === toPath) throw ApiError.badRequest('The source and destination paths are the same.')
  } else {
    throw ApiError.conflict('The track no longer points at the source path. Refresh the library and try again.')
  }
  const nextProviderId = providerId(identity.provider, identity.identityId, toPath)
  if (nextProviderId.length > MUSIC_PROVIDER_ID_MAX) throw ApiError.badRequest('That destination path is too long.')
  const existing = await store.findTrack(track.provider, nextProviderId)
  if (existing && existing.id !== track.id) {
    throw ApiError.conflict('Another library track already points at the destination path.')
  }

  if (!(await moveRemote(fromPath, toPath))) {
    throw ApiError.notFound('That file no longer exists on the cloud drive.')
  }

  const oldKey = musicTrackKey(track.provider, track.providerId)
  const newKey = musicTrackKey(track.provider, nextProviderId)
  const now = Date.now()
  try {
    await assertTrackLyricRelocationAllowed(env.DB, userId, newKey)
    const results = await env.DB.batch([
      env.DB.prepare(
        `UPDATE music_track SET provider_id = ?3, updated_at = ?4
         WHERE user_id = ?1 AND id = ?2 AND provider_id = ?5`,
      ).bind(userId, track.id, nextProviderId, now, track.providerId),
      env.DB.prepare('UPDATE music_lyric SET track_key = ?3 WHERE user_id = ?1 AND track_key = ?2')
        .bind(userId, oldKey, newKey),
      env.DB.prepare('UPDATE music_lyric_ai SET track_key = ?3, updated_at = ?4 WHERE user_id = ?1 AND track_key = ?2')
        .bind(userId, oldKey, newKey, now),
      env.DB.prepare('UPDATE music_source_override SET track_key = ?3, updated_at = ?4 WHERE user_id = ?1 AND track_key = ?2')
        .bind(userId, oldKey, newKey, now),
    ])
    if (results[0]?.meta.changes !== 1) throw new Error('music_relocation_version_conflict')
  } catch (error) {
    try {
      await moveRemote(toPath, fromPath)
    } catch (compensationError) {
      console.error('[inkstone] Cloud music move compensation failed:', compensationError)
      throw new ApiError(
        502,
        'music_relocation_failed',
        'The file moved but its library references could not be updated, and the reverse move failed. Restore the previous path manually before retrying.',
      )
    }
    if (error instanceof ApiError) throw error
    throw new ApiError(
      502,
      'music_relocation_failed',
      'The file moved but its library references could not be updated. The previous path was restored; try again.',
    )
  }

  const relocated = await store.getTrack(track.id)
  if (!relocated) throw new Error('music_relocation_read_back_failed')
  return relocated
}
