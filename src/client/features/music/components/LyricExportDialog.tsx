import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { Download, FileArchive } from 'lucide-react'
import type { MusicTrack } from '@shared/music/model'
import { buildExportFilename } from '@shared/music/format'
import { Button } from '../../../components/primitives'
import { Segmented, Switch } from '../../../components/form'
import { Modal } from '../../../components/overlay'
import { musicApi } from '../api'
import { useMusicSettings } from '../store/settings'
import { logger } from '../logger'
import { buildLyricExportText, type LyricExportFormat, type LyricLineEnding, type LyricExportMode } from '../lyrics/export'
import { useLyricOffset } from '../lyrics/offset'
import { buildAudioSidecarZip, downloadBlobFile } from '../download-bundle'
import { sniffCoverMime } from '../player/mp3-tags'
import { musicText } from './labels'

interface LyricAnswer {
  lrc: string
  tlyric: string
  yrc: string
  roma?: string
}

export function LyricExportDialog({ track, open, onClose }: { track: MusicTrack; open: boolean; onClose: () => void }): ReactElement {
  const [lyric, setLyric] = useState<LyricAnswer | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [mode, setMode] = useState<LyricExportMode>('bilingual')
  const [format, setFormat] = useState<LyricExportFormat>('lrc')
  const [lineEnding, setLineEnding] = useState<LyricLineEnding>('crlf')
  const [bom, setBom] = useState(false)
  const [zipBusy, setZipBusy] = useState(false)
  const settings = useMusicSettings((state) => state.server)
  const scriptVariant = useMusicSettings((state) => state.local.lyrics.scriptVariant)
  const [lyricOffset] = useLyricOffset(track)
  const [applyOffset, setApplyOffset] = useState(true)

  const loadLyric = (): void => {
    setLoading(true)
    setError('')
    musicApi.lyrics(track.id)
      .then((answer) => setLyric({ lrc: answer.lrc || '', tlyric: answer.tlyric || '', yrc: answer.yrc || '', roma: answer.roma || '' }))
      .catch((cause: unknown) => {
        setLyric(null)
        setError(musicText('music.song.download_lyrics_failed') + ': ' + (cause instanceof Error ? cause.message : String(cause)))
      })
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    if (!open) return
    loadLyric()
    // Only refetch when dialog opens or another track is shown.
  }, [open, track.id])

  const text = useMemo(() => lyric
    ? buildLyricExportText(
        { lrc: lyric.lrc, tlyric: lyric.tlyric, yrc: lyric.yrc, roma: lyric.roma },
        // Player lookup uses position + lyricOffset, so the baked timestamp shift is -lyricOffset.
        { mode, format, lineEnding, bom, offsetMs: applyOffset ? -lyricOffset : 0, scriptVariant },
      )
    : '', [lyric, mode, format, lineEnding, bom, applyOffset, lyricOffset, scriptVariant])

  const downloadText = (): void => {
    if (!lyric) return
    if (!text.trim()) {
      setError(musicText('music.song.lyrics_unavailable'))
      return
    }
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
    downloadBlobFile(blob, buildExportFilename(settings.downloadNameFormat, track, format))
  }

  const downloadZip = async (): Promise<void> => {
    if (!lyric || zipBusy) return
    setZipBusy(true)
    setError('')
    try {
      const lrcText = buildLyricExportText(
        { lrc: lyric.lrc, tlyric: lyric.tlyric, yrc: lyric.yrc, roma: lyric.roma },
        { mode, format: 'lrc', lineEnding: 'lf', bom: false, offsetMs: applyOffset ? -lyricOffset : 0, scriptVariant },
      )
      if (!lrcText.trim()) {
        setError(musicText('music.song.lyrics_unavailable'))
        return
      }
      const audioResponse = await fetch(musicApi.streamUrl(track.id))
      if (!audioResponse.ok) throw new Error('Audio download failed with ' + audioResponse.status)
      const audio = new Uint8Array(await audioResponse.arrayBuffer())
      let cover: { data: Uint8Array; mime: string } | undefined
      try {
        const coverResponse = await fetch(musicApi.coverUrl(track.id))
        if (coverResponse.ok) {
          const bytes = new Uint8Array(await coverResponse.arrayBuffer())
          if (bytes.byteLength > 0 && bytes.byteLength <= 2 * 1024 * 1024) {
            cover = { data: bytes, mime: sniffCoverMime(bytes) }
          }
        }
      } catch (cause) {
        logger.warn('music/components/LyricExportDialog', '[inkstone] Cover was omitted from lyric ZIP:', cause)
      }
      const baseFilename = buildExportFilename(settings.downloadNameFormat, track, track.format || 'mp3')
      const baseName = baseFilename.replace(/\.[^.]+$/, '')
      const zipped = buildAudioSidecarZip({
        baseName,
        audio,
        ext: track.format || 'mp3',
        lrc: lrcText,
        ...(cover ? { cover } : {}),
      })
      const body = zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength) as ArrayBuffer
      downloadBlobFile(new Blob([body], { type: 'application/zip' }), baseName + '.zip')
    } catch (cause) {
      logger.warn('music/components/LyricExportDialog', '[inkstone] Audio and lyric ZIP failed:', cause)
      setError(musicText('music.lyric_export.zip_failed'))
    } finally {
      setZipBusy(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={musicText('music.lyric_export.title', { title: track.title })} width={560}>
      <div className="flex flex-col gap-[var(--sp-3)]">
        <div className="flex flex-wrap gap-[var(--sp-3)]">
          <Segmented
            value={mode}
            options={[
              { value: 'original', label: musicText('music.lyric_export.mode_original') },
              { value: 'translation', label: musicText('music.lyric_export.mode_translation') },
              { value: 'bilingual', label: musicText('music.lyric_export.mode_bilingual') },
            ]}
            onChange={(next: LyricExportMode) => setMode(next)}
            label={musicText('music.lyric_export.mode')}
          />
          <Segmented
            value={format}
            options={[
              { value: 'lrc', label: 'LRC' },
              { value: 'yrc', label: 'YRC' },
              { value: 'txt', label: 'TXT' },
            ]}
            onChange={(next: LyricExportFormat) => setFormat(next)}
            label={musicText('music.lyric_export.format')}
          />
          <Segmented
            value={lineEnding}
            options={[
              { value: 'crlf', label: 'CRLF' },
              { value: 'lf', label: 'LF' },
            ]}
            onChange={(next: LyricLineEnding) => setLineEnding(next)}
            label={musicText('music.lyric_export.line_ending')}
          />
        </div>
        <div className="flex flex-wrap items-center gap-[var(--sp-2)]">
          <Switch checked={bom} onChange={setBom} label={musicText('music.lyric_export.bom')} />
          <span className="text-[length:var(--text-12)] text-[var(--text-primary)]">{musicText('music.lyric_export.bom')}</span>
          <Switch checked={applyOffset} onChange={setApplyOffset} label={musicText('music.lyric_export.apply_offset')} />
          <span className="text-[length:var(--text-12)] text-[var(--text-primary)]">{musicText('music.lyric_export.apply_offset')}</span>
        </div>

        {loading && <p role="status" className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{musicText('music.lyric_export.loading')}</p>}
        {error && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p>}
        {lyric && (
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-[var(--sp-2)] text-[length:var(--text-11)] text-[var(--text-secondary)]">
            {text || musicText('music.lyric_export.preview_empty')}
          </pre>
        )}

        <div className="flex flex-wrap justify-end gap-[var(--sp-2)]">
          <Button size="sm" variant="secondary" icon={<Download size={14} />} disabled={!lyric || loading} onClick={downloadText}>
            {musicText('music.lyric_export.download_text')}
          </Button>
          <Button size="sm" icon={<FileArchive size={14} />} loading={zipBusy} disabled={!lyric || loading} onClick={() => void downloadZip()}>
            {musicText('music.lyric_export.download_zip')}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
