import { useState } from 'react'
import { musicArtistNames, buildExportFilename } from '@shared/music/format'
import type { MusicSettings, MusicTrack } from '@shared/music/model'
import { confirm } from '../../../components/overlay'
import { useUi } from '../../../store/ui'
import { musicApi } from '../api'
import { useMusicLibrary } from '../store/library'
import { useMusicPlayer } from '../store/player'
import { findCrossSourceFallback } from '../player/cross-source-fallback'
import { sniffCoverMime, writeMp3Tags } from '../player/mp3-tags'
import { buildAudioSidecarZip } from '../download-bundle'
import { logger } from '../logger'
import { musicText } from './labels'
import { useLocalDeviceStore } from '../local-device/store'
import { LOCAL_DEVICE_SOURCE } from '../local-device/types'

export interface SongRowActions {
  findingSource: boolean
  fail: (title: string, error: unknown) => void
  findOtherSource: () => Promise<void>
  downloadToDevice: () => Promise<void>
  transferTo: (target: 'r2' | 'webdav' | 'alist') => void
  removeFromLibrary: () => Promise<void>
}

export function useSongRowActions(input: {
  track: MusicTrack
  settings: MusicSettings
  onRemoveTrack?: (track: MusicTrack) => void
}): SongRowActions {
  const { track, settings, onRemoveTrack } = input
  const [findingSource, setFindingSource] = useState(false)
  const requestDownload = useMusicLibrary((state) => state.requestDownload)
  const fail = (title: string, error: unknown): void => {
    useUi.getState().toast({ title, description: error instanceof Error ? error.message : String(error), tone: 'danger' })
  }

  const findOtherSource = async (): Promise<void> => {
    if (findingSource) return
    setFindingSource(true)
    try {
      const found = await findCrossSourceFallback(track, new Set([track.id]))
      if (!found) {
        useUi.getState().toast({ title: musicText('music.song.no_other_source'), tone: 'warning' })
        return
      }
      useUi.getState().toast({ title: musicText('music.song.cross_source_playing', { source: found.provider }), tone: 'success' })
      await useMusicPlayer.getState().playTrack(found, { autoplay: true })
    } catch (error) {
      fail(musicText('music.song.action_failed'), error)
    } finally {
      setFindingSource(false)
    }
  }

  const downloadToDevice = async (): Promise<void> => {
    const url = musicApi.streamUrl(track.id)
    let preview = false
    let refused = false
    try {
      // A preview is playable but must not be saved as the song; the stream route marks it before
      // the browser follows the provider's redirect.
      const probe = await musicApi.mediaProbe(url, { headers: { Range: 'bytes=0-0' }, signal: AbortSignal.timeout(4_000) })
      preview = probe.headers.get('x-music-free-trial') === '1'
      refused = !probe.ok && probe.status !== 206
      await probe.body?.cancel().catch((error: unknown) => {
        logger.warn('music/components/song-row-actions', '[inkstone] Music preview probe body could not be cancelled:', error)
      })
    } catch (error) {
      // The probe can fail when the worker hands playback to a provider CDN; the anchor below is
      // still the browser's own request and may work, so a probe failure must not block it.
      logger.warn('music/components/song-row-actions', '[inkstone] Music preview probe failed; the device download will be attempted:', error)
    }
    if (preview) {
      useUi.getState().toast({ title: musicText('music.song.preview_only'), tone: 'warning' })
      return
    }
    if (refused) {
      useUi.getState().toast({ title: musicText('music.song.action_failed'), tone: 'danger' })
      return
    }
    const extension = track.format || 'mp3'
    const filename = buildExportFilename(settings.downloadNameFormat, track, extension)
    const saveAnchor = (href: string): void => {
      const anchor = document.createElement('a')
      anchor.href = href
      anchor.download = filename
      anchor.rel = 'noopener'
      anchor.click()
    }
    if (settings.downloadZipBundle) {
      try {
        const response = await fetch(url)
        if (!response.ok) throw new Error('Audio download failed with ' + response.status)
        const raw = new Uint8Array(await response.arrayBuffer())
        if (raw.byteLength > 200 * 1024 * 1024) throw new Error('Audio download exceeds size limit')
        let lrc: string | undefined
        if (settings.downloadIncludeLyrics) {
          const lyric = await musicApi.lyrics(track.id)
          const body = (lyric.lrc || lyric.yrc || '').trim()
          if (body) lrc = body
        }
        let cover: { data: Uint8Array; mime: string } | undefined
        if (settings.downloadIncludeCover) {
          try {
            const coverResponse = await fetch(musicApi.coverUrl(track.id))
            if (coverResponse.ok) {
              const bytes = new Uint8Array(await coverResponse.arrayBuffer())
              if (bytes.byteLength > 0 && bytes.byteLength <= 2 * 1024 * 1024) cover = { data: bytes, mime: sniffCoverMime(bytes) }
            }
          } catch (error) {
            logger.warn('music/components/song-row-actions', '[inkstone] Cover omitted from ZIP bundle:', error)
          }
        }
        const baseName = filename.replace(/\.[^.]+$/, '')
        const zipped = buildAudioSidecarZip({
          baseName,
          audio: raw,
          ext: extension,
          ...(lrc ? { lrc } : {}),
          ...(cover ? { cover } : {}),
        })
        const zipBody = zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength) as ArrayBuffer
        const zipUrl = URL.createObjectURL(new Blob([zipBody], { type: 'application/zip' }))
        saveAnchor(zipUrl)
        window.setTimeout(() => URL.revokeObjectURL(zipUrl), 10_000)
        return
      } catch (error) {
        logger.warn('music/components/song-row-actions', '[inkstone] ZIP bundle failed; falling back to direct download:', error)
      }
    }
    if (extension !== 'mp3') {
      saveAnchor(url)
      return
    }
    try {
      const response = await fetch(url)
      if (!response.ok) throw new Error(`Audio download failed with ${response.status}`)
      const raw = new Uint8Array(await response.arrayBuffer())
      if (raw.byteLength > 200 * 1024 * 1024) {
        useUi.getState().toast({ title: musicText('music.song.tag_export_too_large'), tone: 'warning' })
        return
      }
      let lyrics: string | undefined
      try {
        const lyric = await musicApi.lyrics(track.id)
        const primary = lyric.lrc.trim() || lyric.yrc.trim()
        const combined = [primary, lyric.tlyric.trim()].filter(Boolean).join('\n\n')
        if (combined) lyrics = combined
      } catch (error) {
        logger.warn('music/components/song-row-actions', '[inkstone] Lyrics were omitted from the exported MP3 tag:', error)
      }
      let cover: { mime: string; data: Uint8Array } | undefined
      try {
        const coverResponse = await fetch(musicApi.coverUrl(track.id))
        if (coverResponse.ok) {
          const coverBytes = new Uint8Array(await coverResponse.arrayBuffer())
          if (coverBytes.byteLength > 0 && coverBytes.byteLength <= 2 * 1024 * 1024) {
            cover = { mime: sniffCoverMime(coverBytes), data: coverBytes }
          }
        }
      } catch (error) {
        logger.warn('music/components/song-row-actions', '[inkstone] Cover was omitted from the exported MP3 tag:', error)
      }
      const tagged = writeMp3Tags(raw, {
        title: track.title,
        artists: musicArtistNames(track),
        album: track.album,
        ...(lyrics ? { lyrics } : {}),
        ...(cover ? { cover } : {}),
      })
      const body = tagged.buffer.slice(tagged.byteOffset, tagged.byteOffset + tagged.byteLength) as ArrayBuffer
      const blobUrl = URL.createObjectURL(new Blob([body], { type: 'audio/mpeg' }))
      saveAnchor(blobUrl)
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1_000)
    } catch (error) {
      logger.warn('music/components/song-row-actions', '[inkstone] MP3 tagging failed; downloading original bytes:', error)
      saveAnchor(url)
    }
  }

  const transferTo = (target: 'r2' | 'webdav' | 'alist'): void => {
    const label = target === 'r2' ? 'R2' : target === 'webdav' ? 'WebDAV' : 'Alist'
    useUi.getState().toast({ title: musicText('music.song.transferring', { target: label }) })
    if (target === 'r2') {
      void requestDownload(track, settings.downloadQuality, settings.downloadFormat)
        .then(() => useUi.getState().toast({
          title: musicText('music.song.transfer_queued', { target: label }),
          tone: 'success',
        }))
        .catch((error: unknown) => fail(musicText('music.song.transfer_failed'), error))
      return
    }
    // A search row has not been saved yet, and the transfer route names a library row rather than a
    // provider identity. Save the snapshot first, exactly as the download queue does.
    void musicApi.upsertTracks([track])
      .then((answer) => {
        const libraryTrack = answer.tracks[0]
        if (!libraryTrack) throw new Error(musicText('music.song.transfer_failed'))
        return musicApi.transferTrack(libraryTrack.id, target)
      })
      .then((answer) => {
        useMusicLibrary.getState().bumpTrackRevision()
        const where = answer.mountName ? `${label} · ${answer.mountName}` : label
        useUi.getState().toast({
          title: musicText('music.song.transferred', { target: where }),
          tone: 'success',
        })
      })
      .catch((error: unknown) => fail(musicText('music.song.transfer_failed'), error))
  }

  const removeFromLibrary = async (): Promise<void> => {
    if (!onRemoveTrack) return
    if (track.source === LOCAL_DEVICE_SOURCE) {
      const approved = await confirm({
        title: musicText('music.song.remove_confirm_title'),
        description: musicText('music.song.remove_confirm_local_device', { title: track.title }),
        confirmLabel: musicText('music.song.remove'),
        tone: 'danger',
      })
      if (!approved) return
      try {
        await useMusicPlayer.getState().removeFromQueue(track.id)
        useLocalDeviceStore.getState().removeTracks([track.id])
        onRemoveTrack(track)
        useUi.getState().toast({ title: musicText('music.song.removed'), tone: 'success' })
      } catch (error) {
        fail(musicText('music.song.remove_failed'), error)
      }
      return
    }
    const approved = await confirm({
      title: musicText('music.song.remove_confirm_title'),
      description: musicText(
        track.provider === 'upload'
          ? 'music.song.remove_confirm_upload'
          : track.provider === 'netease'
            ? 'music.song.remove_confirm_online'
            : 'music.song.remove_confirm_reference',
        { title: track.title },
      ),
      confirmLabel: musicText('music.song.remove'),
      tone: 'danger',
    })
    if (!approved) return
    try {
      const answer = await musicApi.deleteTracks([track.id])
      if (!answer.removed.includes(track.id)) {
        throw new Error(musicText('music.song.remove_failed'))
      }
      await useMusicPlayer.getState().removeFromQueue(track.id)
      useMusicLibrary.getState().bumpTrackRevision()
      onRemoveTrack(track)
      useUi.getState().toast({ title: musicText('music.song.removed'), tone: 'success' })
    } catch (error) {
      fail(musicText('music.song.remove_failed'), error)
    }
  }

  return { findingSource, fail, findOtherSource, downloadToDevice, transferTo, removeFromLibrary }
}
