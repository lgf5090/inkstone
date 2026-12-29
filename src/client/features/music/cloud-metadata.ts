/**
 * Fill duration, artwork and embedded lyrics on tracks imported from WebDAV or Alist.
 *
 * An import is a reference, not a copy, so the library row starts with only a filename. The browser
 * reads a bounded prefix of the reference's own stream, parses tags and posts the result back. The
 * audio itself never enters R2, and a file whose tags cannot be read still keeps a playable row.
 */
import type { MusicTrack } from '@shared/music/model'
import { ApiError } from '../../lib/api'
import { musicApi } from './api'
import { useMusicLibrary } from './store/library'
import { useMusicPlayer } from './store/player'
import { logger } from './logger'
import { decodeLyricBytes } from './lyrics/lyric-import'
import { hasLyricTimestamps, mergeSidecarLyrics } from './upload-sidecars'
import { remoteSidecarPathsForTrack, type RemoteSidecarEntry } from './remote-sidecars'
import type { UploadMetadata } from './upload-metadata'

/**
 * Only concurrent in-tab parses are tracked in memory. The authority for "already scanned" is the
 * persisted `metadata_scanned_at` column on the track row, so a reload or another isolate never
 * re-downloads an 8 MB prefix just because a file has no embedded cover.
 */
const inFlight = new Set<string>()
const MAX_AUTO_TRACKS = 20
const MAX_PARALLEL = 2

export interface EnrichImportedOptions {
  /** Automatic page loads repair a bounded slice; an explicit batch can pass a larger limit. */
  limit?: number
  /** User-triggered tag rescan: re-reads already-scanned tracks without clobbering manual edits. */
  force?: boolean
  /** Current remote directory listing, used to pair same-folder `.lrc` and cover sidecars. */
  listing?: readonly RemoteSidecarEntry[]
  /** Reports scrape progress for the manual batch action. */
  onProgress?: (done: number, total: number) => void
}

function imported(track: MusicTrack): boolean {
  return track.provider === 'webdav' || track.provider === 'alist'
}

function pending(track: MusicTrack, force: boolean): boolean {
  if (!imported(track) || inFlight.has(track.id)) return false
  return force || track.metadataScannedAt == null
}

async function markScanFailed(
  track: MusicTrack,
  scanError: string,
  options: EnrichImportedOptions,
): Promise<void> {
  const flags = options.force ? { force: true, scanError } : { background: true, scanError }
  try {
    await musicApi.attachImportedMetadata(track.id, {
      title: track.title,
      artists: track.artists.map((artist) => artist.name),
      album: track.album,
      albumArtist: track.albumArtist ?? '',
      durationMs: track.durationMs,
      bitrate: track.bitrate,
      gainDb: track.gainDb ?? 0,
      peak: track.peak ?? 0,
      loudnessSource: track.loudnessSource ?? null,
      lyrics: '',
      cover: null,
    }, flags)
  } catch (error) {
    // Best-effort status report: a transport failure here is already handled by the caller's reload
    // and must not interrupt the remaining tracks in this batch.
    logger.warn('music/cloud-metadata', '[inkstone] Could not record imported metadata scan failure:', error)
  }
}

async function applyRemoteSidecars(
  track: MusicTrack,
  embedded: UploadMetadata,
  listing: readonly RemoteSidecarEntry[],
): Promise<{ data: UploadMetadata; lyricSource: 'embedded' | 'sidecar' }> {
  const paths = remoteSidecarPathsForTrack(track, listing)
  let data = embedded
  let lyricSource: 'embedded' | 'sidecar' = 'embedded'
  if (paths.lrcPath) {
    try {
      const blob = await musicApi.importedSidecar(track.id, 'lrc', paths.lrcPath)
      const sidecarLyric = decodeLyricBytes(new Uint8Array(await blob.arrayBuffer())).trim()
      const merged = mergeSidecarLyrics(embedded.lyrics, sidecarLyric)
      if (merged !== embedded.lyrics) {
        data = { ...data, lyrics: merged }
        if (hasLyricTimestamps(sidecarLyric)) lyricSource = 'sidecar'
      }
    } catch (error) {
      logger.warn('music/cloud-metadata', '[inkstone] Remote lyric sidecar could not be read:', error)
    }
  }
  if (paths.coverPath && !data.cover) {
    try {
      const cover = await musicApi.importedSidecar(track.id, 'cover', paths.coverPath)
      if (cover.size > 0) data = { ...data, cover }
    } catch (error) {
      logger.warn('music/cloud-metadata', '[inkstone] Remote cover sidecar could not be read:', error)
    }
  }
  return { data, lyricSource }
}

async function enrichOne(track: MusicTrack, options: EnrichImportedOptions): Promise<boolean> {
  const { parseRemoteTrackMetadata } = await import('./upload-metadata')
  const flags = options.force ? { force: true } : { background: true }
  const parsed = await parseRemoteTrackMetadata({
    id: track.id,
    title: track.title,
    format: track.format,
    size: track.size,
  })
  if (!parsed.ok) {
    logger.warn('music/cloud-metadata', '[inkstone] Imported music metadata could not be read:', parsed.error)
    // Persist the failure stamp and a safe code (never the raw upstream message, which can hold
    // signed URLs or credentials) so future sessions do not retry the broken file indefinitely.
    await markScanFailed(track, 'metadata_unreadable', options)
    return true
  }
  const sidecarResult = options.listing && options.listing.length > 0
    ? await applyRemoteSidecars(track, parsed.data, options.listing)
    : { data: parsed.data, lyricSource: 'embedded' as const }
  const attachFlags = sidecarResult.lyricSource === 'sidecar'
    ? { ...flags, lyricSource: 'sidecar' as const }
    : flags
  let answer
  try {
    answer = await musicApi.attachImportedMetadata(track.id, sidecarResult.data, attachFlags)
  } catch (error) {
    // A malformed embedded or sidecar image should not cost the row its duration and lyrics.
    if (!(error instanceof ApiError) || error.status !== 415 || !sidecarResult.data.cover) throw error
    logger.warn('music/cloud-metadata', '[inkstone] Imported music cover was refused; saving the other tags:', error)
    answer = await musicApi.attachImportedMetadata(track.id, { ...sidecarResult.data, cover: null }, attachFlags)
  }
  // A restored or already-playing queue holds the old snapshot; refresh it so the bar and queue
  // show the duration and cover the row now has.
  useMusicPlayer.getState().updateTrackSnapshot(answer.track)
  return true
}

/** Returns how many rows updated their scan state, so the caller reloads only when something changed. */
export async function enrichImportedTracks(
  tracks: readonly MusicTrack[],
  options: EnrichImportedOptions = {},
): Promise<number> {
  const force = options.force === true
  const batch = tracks
    .filter((track) => pending(track, force))
    .slice(0, options.limit ?? MAX_AUTO_TRACKS)
  if (batch.length === 0) return 0
  // Reserved synchronously before the first await so concurrent callers in this tab never overlap;
  // released in finally so a failed in-tab attempt can still be retried if the user asks for it.
  for (const track of batch) inFlight.add(track.id)
  options.onProgress?.(0, batch.length)

  let completed = 0
  let processed = 0
  let cursor = 0
  const worker = async (): Promise<void> => {
    while (cursor < batch.length) {
      const track = batch[cursor++]
      if (!track) return
      try {
        if (await enrichOne(track, options)) completed += 1
      } catch (error) {
        // Best-effort per-row enrichment: log the failed row and continue with the rest of the batch.
        logger.warn('music/cloud-metadata', '[inkstone] Imported music metadata could not be saved:', error)
      } finally {
        inFlight.delete(track.id)
        processed += 1
        options.onProgress?.(processed, batch.length)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(MAX_PARALLEL, batch.length) }, worker))
  if (completed > 0) useMusicLibrary.getState().bumpTrackRevision()
  return completed
}
