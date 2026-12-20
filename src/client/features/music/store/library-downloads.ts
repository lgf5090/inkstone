/**
 * Download request and upload-progress actions for the music library store.
 *
 * Downloads always save the track snapshot first so the queue has a library id to reference, and
 * progress events upsert rows while keeping the track snapshot already loaded on the device.
 */
import type { MusicDownload, MusicTrack } from '@shared/music/model'
import { MUSIC_LIBRARY_ERROR_KEYS, ENDPOINTS, MusicLibraryError, describe, musicRequest, requestBody, patchBody, unwrapDownload, downloadStatus } from './library-shared'
import type { DownloadAnswer, MusicLibrarySet, MusicLibraryGet } from './library-shared'
import type { MusicLibraryState } from './library'

export function createMusicDownloadActions(
  set: MusicLibrarySet,
  get: MusicLibraryGet,
): Pick<MusicLibraryState, 'requestDownload' | 'controlDownload' | 'upsertDownload' | 'upsertUpload' | 'removeUpload'> {
  return {
  async requestDownload(track, quality, format) {
    try {
      // The download route takes a library track id, not a provider id. Save the snapshot first so
      // a track opened from discovery has a row the queue can name.
      const saved = await musicRequest<{ tracks: MusicTrack[] }>(ENDPOINTS.tracks, requestBody({
        tracks: [track],
      }))
      const libraryTrack = saved.tracks[0]
      if (!libraryTrack) throw new MusicLibraryError(200, 'The track was not saved')
      const answer = await musicRequest<DownloadAnswer | MusicDownload>(ENDPOINTS.downloads, requestBody({
        trackId: libraryTrack.id,
        quality,
        format,
      }))
      const download = unwrapDownload(answer)
      if (!download) throw new MusicLibraryError(200, 'The download was not returned')
      set({
        downloads: [{ ...download, track: libraryTrack }, ...get().downloads.filter((entry) => entry.id !== download.id)],
        error: null,
        errorDetail: null,
      })
    } catch (error) {
      set({ error: MUSIC_LIBRARY_ERROR_KEYS.download, errorDetail: describe(error) })
      throw error
    }
  },

  async controlDownload(id, action) {
    const before = get().downloads
    const optimistic = before.map((entry) => (
      entry.id === id ? { ...entry, status: downloadStatus(action) } : entry
    ))
    set({ downloads: optimistic, error: null, errorDetail: null })
    try {
      const answer = await musicRequest<DownloadAnswer | MusicDownload>(
        `${ENDPOINTS.downloads}/${encodeURIComponent(id)}`,
        patchBody({ action }),
      )
      const download = unwrapDownload(answer)
      if (download) {
        set({
          downloads: get().downloads.map((entry) => (
            entry.id === id ? { ...download, track: entry.track } : entry
          )),
        })
      }
    } catch (error) {
      set({ downloads: before, error: MUSIC_LIBRARY_ERROR_KEYS.download, errorDetail: describe(error) })
    }
  },

  upsertDownload(download) {
    const existing = get().downloads.find((entry) => entry.id === download.id)
    set({
      downloads: [
        { ...download, track: existing?.track ?? null },
        ...get().downloads.filter((entry) => entry.id !== download.id),
      ],
    })
  },

  upsertUpload(upload) {
    const before = get().uploads
    const exists = before.some((entry) => entry.id === upload.id)
    set({ uploads: exists ? before.map((entry) => (entry.id === upload.id ? upload : entry)) : [upload, ...before] })
  },

  removeUpload(id) {
    set({ uploads: get().uploads.filter((entry) => entry.id !== id) })
  },
  }
}
