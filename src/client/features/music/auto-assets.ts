/**
 * Best-effort completion of missing artwork and lyrics for uploaded local tracks.
 *
 * Sidecars and embedded tags always win; this only runs for fields that are still empty after the
 * upload finished. Online matching uses the same high-confidence gates as the manual lyric match so a
 * nearby live version or a namesake covers are never written silently.
 */
import { rankConfidentLyricCandidates, rankLyricCandidates } from '@shared/music/lyric-match'
import type { MusicTrack } from '@shared/music/model'
import { ApiError } from '../../lib/api'
import { logger } from './logger'
import { musicApi } from './api'
import { prepareUploadCover } from './upload-cover'
import { sniffImageMime } from './upload-metadata-local'
import { useMusicLibrary } from './store/library'
import { useMusicPlayer } from './store/player'

const LOCAL_ASSET_PROVIDERS = new Set(['upload', 'download', 'webdav', 'alist'])
const AUTO_SEARCH_LIMIT = 15
const AUTO_SEARCH_SOURCES_MAX = 6

export interface CompleteMissingAssetsOptions {
  /** Known empty lyric/cover state from the upload metadata; omit to inspect the library. */
  lyricsPresent?: boolean
  coverPresent?: boolean
  signal?: AbortSignal
}

export interface CompleteMissingAssetsResult {
  track: MusicTrack
  lyricsMatched: boolean
  coverUpdated: boolean
}

async function lyricsAlreadyPresent(track: MusicTrack): Promise<boolean> {
  try {
    const answer = await musicApi.lyrics(track.id)
    return Boolean(answer.lrc?.trim() || answer.tlyric?.trim() || answer.yrc?.trim())
  } catch (reason) {
    // A 404 is the normal "no lyric yet" answer for an uploaded track; other failures must not
    // overwrite whatever the lyric store already holds.
    return !(reason instanceof ApiError && reason.status === 404)
  }
}

async function findConfidentCoverUrl(track: MusicTrack, signal?: AbortSignal): Promise<string | null> {
  const keywords = [track.title, ...track.artists.map((artist) => artist.name)].join(' ').trim()
  if (!keywords) return null
  let sources: string[] = []
  try {
    const providers = await musicApi.providers(signal)
    sources = providers.items
      .filter((provider) => provider.enabled && provider.capabilities.search !== false)
      .map((provider) => provider.id)
      .filter((id) => id !== 'local')
      .slice(0, AUTO_SEARCH_SOURCES_MAX)
  } catch (error) {
    logger.debug('music/auto-assets', '[inkstone] Could not list sources for automatic cover matching:', error)
  }
  let result
  try {
    result = await musicApi.search('song', keywords, 1, AUTO_SEARCH_LIMIT, signal, sources)
  } catch (error) {
    if (sources.length === 0) throw error
    result = await musicApi.search('song', keywords, 1, AUTO_SEARCH_LIMIT, signal)
  }
  const tracks = result.tracks ?? []
  const ranked = rankLyricCandidates(track, tracks)
  for (const candidate of rankConfidentLyricCandidates(track, ranked)) {
    const matched = tracks.find((item) => item.provider === candidate.provider && item.providerId === candidate.providerId)
    if (matched?.coverUrl) return matched.coverUrl
  }
  return null
}

async function autoCover(track: MusicTrack, signal?: AbortSignal): Promise<MusicTrack | null> {
  const coverUrl = await findConfidentCoverUrl(track, signal)
  if (!coverUrl) return null
  const response = await fetch(musicApi.providerCoverUrl(coverUrl), { credentials: 'same-origin', signal })
  if (!response.ok) throw new Error(`The matched cover answered ${response.status}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  // Providers sometimes label PNG bytes as JPEG; the server validates the signature, so trust the
  // bytes and hand it a blob whose declared type matches what it actually contains.
  const declared = response.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream'
  const blob = new Blob([bytes], { type: sniffImageMime(bytes, declared) })
  const prepared = await prepareUploadCover(blob)
  const coverBlob = prepared.blob ?? blob
  const answer = await musicApi.uploadTrackCover(track.id, coverBlob, undefined, signal)
  if (prepared.thumb) {
    try {
      await musicApi.uploadTrackCoverThumb(track.id, prepared.thumb)
    } catch (error) {
      // The cover itself is already stored; a missing thumbnail only costs image weight.
      logger.debug('music/auto-assets', '[inkstone] Automatic cover thumbnail could not be stored:', error)
    }
  }
  return answer.track
}

export async function completeMissingTrackAssets(
  track: MusicTrack,
  options: CompleteMissingAssetsOptions = {},
): Promise<CompleteMissingAssetsResult> {
  let updated = track
  let lyricsMatched = false
  let coverUpdated = false
  const lyricsKnownEmpty = options.lyricsPresent === false
  const providerSupportsAutoAssets = track.kind === 'song' && LOCAL_ASSET_PROVIDERS.has(track.provider)
  const needsLyrics = providerSupportsAutoAssets
    && (lyricsKnownEmpty || (options.lyricsPresent === undefined && !(await lyricsAlreadyPresent(track))))
  if (needsLyrics) {
    try {
      await musicApi.matchLyrics(track.id)
      lyricsMatched = true
    } catch (error) {
      if (!(error instanceof ApiError && (error.status === 404 || error.status === 409))) {
        logger.debug('music/auto-assets', '[inkstone] Automatic lyric matching did not finish:', error)
      }
    }
  }

  const coverKnownPresent = options.coverPresent === true || Boolean(track.coverKey || track.coverUrl)
  if (providerSupportsAutoAssets && !coverKnownPresent) {
    try {
      const withCover = await autoCover(track, options.signal)
      if (withCover) {
        updated = withCover
        coverUpdated = true
      }
    } catch (error) {
      logger.debug('music/auto-assets', '[inkstone] Automatic cover matching did not finish:', error)
    }
  }
  if (lyricsMatched || coverUpdated) {
    useMusicLibrary.getState().bumpTrackRevision()
    if (coverUpdated) useMusicPlayer.getState().updateTrackSnapshot(updated)
  }
  return { track: updated, lyricsMatched, coverUpdated }
}
