import { useEffect, useId, useRef, useState, type FormEvent, type ReactElement } from 'react'
import type { MusicTrack } from '@shared/music/model'
import { Button } from '../../../components/primitives'
import { Input } from '../../../components/form'
import { Modal } from '../../../components/overlay'
import { useUi } from '../../../store/ui'
import { musicApi } from '../api'
import { completeMissingTrackAssets } from '../auto-assets'
import { useMusicLibrary } from '../store/library'
import { useMusicPlayer } from '../store/player'
import { UPLOAD_COVER_ACCEPT, acceptableUploadCover } from '../store/uploads'
import { prepareUploadCover } from '../upload-cover'
import { logger } from '../logger'
import { Cover } from './Cover'
import { TrackMetadataFields } from './TrackMetadataFields'
import { musicText } from './labels'
import {
  EMPTY_STRUCTURED_METADATA,
  buildStructuredMetadataPatch,
  structuredMetadataFromTrack,
  type StructuredMetadataValues,
} from '../metadata-fields'

/** Edit the display snapshot of a saved library track; provider identity and bytes stay unchanged. */
export function EditTrackDialog({
  track,
  open,
  onClose,
  onSaved,
}: {
  track: MusicTrack | null
  open: boolean
  onClose: () => void
  onSaved: (track: MusicTrack) => void
}): ReactElement {
  const prefix = useId()
  const coverInputRef = useRef<HTMLInputElement>(null)
  const [title, setTitle] = useState('')
  const [artist, setArtist] = useState('')
  const [album, setAlbum] = useState('')
  const [metadata, setMetadata] = useState<StructuredMetadataValues>(EMPTY_STRUCTURED_METADATA)
  const [coverTrack, setCoverTrack] = useState<MusicTrack | null>(track)
  const [busy, setBusy] = useState(false)
  const [coverBusy, setCoverBusy] = useState(false)
  const [autoBusy, setAutoBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setCoverTrack(track)
    if (!track) return
    setTitle(track.title)
    setArtist(track.artists.map((entry) => entry.name).join(' / '))
    setAlbum(track.album)
    setMetadata(structuredMetadataFromTrack(track))
    setError(null)
    setCoverBusy(false)
    setAutoBusy(false)
  }, [track])

  const applyCoverTrack = (updated: MusicTrack): void => {
    setCoverTrack(updated)
    useMusicPlayer.getState().updateTrackSnapshot(updated)
    useMusicLibrary.getState().bumpTrackRevision()
  }

  const close = (): void => {
    if (busy || coverBusy || autoBusy) return
    onClose()
  }

  const changeCover = async (file: File | undefined): Promise<void> => {
    if (!track || busy || coverBusy || autoBusy || !file) return
    const check = acceptableUploadCover(file)
    if (!check.blob) {
      setError(check.note ?? musicText('music.upload.cover_invalid'))
      return
    }
    setCoverBusy(true)
    setError(null)
    try {
      const prepared = await prepareUploadCover(check.blob)
      const answer = await musicApi.uploadTrackCover(track.id, prepared.blob ?? check.blob)
      applyCoverTrack(answer.track)
      if (prepared.thumb) {
        try {
          await musicApi.uploadTrackCoverThumb(track.id, prepared.thumb)
        } catch (thumbError) {
          logger.warn('music/EditTrackDialog', '[inkstone] Track cover thumbnail failed:', thumbError)
        }
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setCoverBusy(false)
      if (coverInputRef.current) coverInputRef.current.value = ''
    }
  }

  const completeAssets = async (): Promise<void> => {
    if (!track || busy || coverBusy || autoBusy) return
    setAutoBusy(true)
    setError(null)
    try {
      const result = await completeMissingTrackAssets(coverTrack ?? track)
      if (result.coverUpdated) applyCoverTrack(result.track)
      const filled = result.coverUpdated || result.lyricsMatched
      useUi.getState().toast({
        title: musicText(filled ? 'music.edit.auto_assets_done' : 'music.edit.auto_assets_none'),
        tone: filled ? 'success' : 'warning',
      })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setAutoBusy(false)
    }
  }

  const removeCover = async (): Promise<void> => {
    if (!track || busy || coverBusy || autoBusy || !coverTrack?.coverKey) return
    setCoverBusy(true)
    setError(null)
    try {
      const answer = await musicApi.deleteTrackCover(track.id)
      applyCoverTrack(answer.track)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setCoverBusy(false)
    }
  }

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!track || busy || coverBusy || autoBusy) return
    const nextTitle = title.trim()
    if (!nextTitle) {
      setError(musicText('music.edit.title_required'))
      return
    }
    const structured = buildStructuredMetadataPatch(metadata, { clearEmpty: true })
    if (!structured.ok) {
      setError(musicText('music.edit.invalid_number'))
      return
    }
    const names = artist.split(/[/,]/).map((value) => value.trim()).filter(Boolean)
    const artists = names.map((name) => track.artists.find((entry) => entry.name === name) ?? { id: '', name })
    setBusy(true)
    setError(null)
    try {
      const answer = await musicApi.updateTrackMetadata(track.id, {
        title: nextTitle,
        artists,
        album: album.trim(),
        ...structured.patch,
      })
      useMusicPlayer.getState().updateTrackSnapshot(answer.track)
      onSaved(answer.track)
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={close}
      title={musicText('music.edit.title')}
      description={musicText('music.edit.description')}
      width={520}
      dismissible={!busy && !coverBusy && !autoBusy}
    >
      <form className="flex flex-col gap-[var(--sp-3)]" onSubmit={(event) => { void submit(event) }}>
        <div className="flex items-center gap-[var(--sp-3)]">
          <Cover
            trackId={coverTrack?.coverKey ? coverTrack.id : undefined}
            version={coverTrack?.updatedAt}
            size="md"
            alt={musicText('music.edit.cover_label')}
          />
          <div className="flex min-w-0 flex-col gap-[var(--sp-2)]">
            <span className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
              {musicText('music.edit.cover_label')}
            </span>
            <div className="flex flex-wrap gap-[var(--sp-2)]">
              <Button
                variant="secondary"
                size="sm"
                type="button"
                loading={coverBusy}
                disabled={busy || coverBusy || autoBusy}
                onClick={() => coverInputRef.current?.click()}
              >
                {musicText('music.edit.cover_upload')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                type="button"
                disabled={busy || coverBusy || autoBusy || !coverTrack?.coverKey}
                onClick={() => { void removeCover() }}
              >
                {musicText('music.edit.cover_remove')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                type="button"
                loading={autoBusy}
                disabled={busy || coverBusy || autoBusy}
                onClick={() => { void completeAssets() }}
              >
                {musicText('music.edit.auto_assets')}
              </Button>
            </div>
          </div>
          <input
            ref={coverInputRef}
            type="file"
            accept={UPLOAD_COVER_ACCEPT}
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => { void changeCover(event.target.files?.[0]) }}
          />
        </div>
        <div className="flex flex-col gap-[var(--sp-1)]">
          <label htmlFor={`${prefix}-title`} className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {musicText('music.edit.title_label')}
          </label>
          <Input id={`${prefix}-title`} value={title} maxLength={500} disabled={busy || coverBusy || autoBusy} onChange={(event) => setTitle(event.target.value)} />
        </div>
        <div className="flex flex-col gap-[var(--sp-1)]">
          <label htmlFor={`${prefix}-artist`} className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {musicText('music.edit.artist_label')}
          </label>
          <Input id={`${prefix}-artist`} value={artist} maxLength={500} disabled={busy || coverBusy || autoBusy} onChange={(event) => setArtist(event.target.value)} />
        </div>
        <div className="flex flex-col gap-[var(--sp-1)]">
          <label htmlFor={`${prefix}-album`} className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {musicText('music.edit.album_label')}
          </label>
          <Input id={`${prefix}-album`} value={album} maxLength={500} disabled={busy || coverBusy || autoBusy} onChange={(event) => setAlbum(event.target.value)} />
        </div>
        <TrackMetadataFields
          idPrefix={`${prefix}-meta`}
          values={metadata}
          onChange={setMetadata}
          disabled={busy || coverBusy || autoBusy}
        />
        {error && (
          <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-[var(--sp-2)]">
          <Button variant="ghost" size="sm" type="button" disabled={busy || coverBusy || autoBusy} onClick={close}>
            {musicText('common.cancel')}
          </Button>
          <Button variant="primary" size="sm" type="submit" loading={busy} disabled={coverBusy || autoBusy}>
            {musicText('music.edit.save')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
