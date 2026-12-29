import { useEffect, useId, useState, type FormEvent, type ReactElement } from 'react'
import type { MusicTrack } from '@shared/music/model'
import { Button } from '../../../components/primitives'
import { Input } from '../../../components/form'
import { Modal } from '../../../components/overlay'
import { musicApi } from '../api'
import { useMusicPlayer } from '../store/player'
import { musicText } from './labels'
import { TrackMetadataFields } from './TrackMetadataFields'
import {
  EMPTY_STRUCTURED_METADATA,
  buildStructuredMetadataPatch,
  type StructuredMetadataValues,
} from '../metadata-fields'

export interface BatchEditResult {
  updated: number
  failed: number
  errors: Array<{ track: MusicTrack; message: string }>
}

/** Apply only the filled-in metadata fields to each selected library track. */
export function BatchEditTracksDialog({
  tracks,
  open,
  onClose,
  onBusyChange,
  onCompleted,
}: {
  tracks: readonly MusicTrack[]
  open: boolean
  onClose: () => void
  onBusyChange: (busy: boolean) => void
  onCompleted: (result: BatchEditResult) => void
}): ReactElement {
  const prefix = useId()
  const [title, setTitle] = useState('')
  const [artist, setArtist] = useState('')
  const [album, setAlbum] = useState('')
  const [metadata, setMetadata] = useState<StructuredMetadataValues>(EMPTY_STRUCTURED_METADATA)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<BatchEditResult | null>(null)

  useEffect(() => {
    if (!open) return
    setTitle('')
    setArtist('')
    setAlbum('')
    setMetadata(EMPTY_STRUCTURED_METADATA)
    setError(null)
    setResult(null)
  }, [open])

  const close = (): void => {
    if (busy) return
    onClose()
  }

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (busy || tracks.length === 0 || result) return
    const nextTitle = title.trim()
    const names = artist.split(/[/,]/).map((value) => value.trim()).filter(Boolean)
    const nextAlbum = album.trim()
    const structured = buildStructuredMetadataPatch(metadata, { clearEmpty: false })
    if (!structured.ok) {
      setError(musicText('music.edit.invalid_number'))
      return
    }
    if (!nextTitle && names.length === 0 && !nextAlbum && Object.keys(structured.patch).length === 0) {
      setError(musicText('music.batch_edit.field_required'))
      return
    }

    setBusy(true)
    setError(null)
    onBusyChange(true)
    const errors: BatchEditResult['errors'] = []
    let updated = 0
    try {
      for (const track of tracks) {
        const patch: Parameters<typeof musicApi.updateTrackMetadata>[1] = { ...structured.patch }
        if (nextTitle) patch.title = nextTitle
        if (names.length > 0) {
          patch.artists = names.map((name) => track.artists.find((entry) => entry.name === name) ?? { id: '', name })
        }
        if (nextAlbum) patch.album = nextAlbum
        try {
          const answer = await musicApi.updateTrackMetadata(track.id, patch)
          useMusicPlayer.getState().updateTrackSnapshot(answer.track)
          updated += 1
        } catch (reason) {
          errors.push({ track, message: reason instanceof Error ? reason.message : String(reason) })
        }
      }
      const summary = { updated, failed: errors.length, errors }
      setResult(summary)
      onCompleted(summary)
    } finally {
      setBusy(false)
      onBusyChange(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={close}
      title={musicText('music.batch_edit.title')}
      description={musicText('music.batch_edit.description', { count: tracks.length })}
      width={520}
      dismissible={!busy}
    >
      <form className="flex flex-col gap-[var(--sp-3)]" onSubmit={(event) => { void submit(event) }}>
        <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
          {musicText('music.batch_edit.hint')}
        </p>
        <div className="flex flex-col gap-[var(--sp-1)]">
          <label htmlFor={`${prefix}-title`} className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {musicText('music.edit.title_label')}
          </label>
          <Input
            id={`${prefix}-title`}
            data-autofocus
            value={title}
            maxLength={500}
            disabled={busy || result !== null}
            placeholder={musicText('music.batch_edit.keep_title')}
            onChange={(event) => setTitle(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-[var(--sp-1)]">
          <label htmlFor={`${prefix}-artist`} className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {musicText('music.edit.artist_label')}
          </label>
          <Input
            id={`${prefix}-artist`}
            value={artist}
            maxLength={500}
            disabled={busy || result !== null}
            placeholder={musicText('music.batch_edit.keep_artist')}
            onChange={(event) => setArtist(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-[var(--sp-1)]">
          <label htmlFor={`${prefix}-album`} className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {musicText('music.edit.album_label')}
          </label>
          <Input
            id={`${prefix}-album`}
            value={album}
            maxLength={500}
            disabled={busy || result !== null}
            placeholder={musicText('music.batch_edit.keep_album')}
            onChange={(event) => setAlbum(event.target.value)}
          />
        </div>
        <TrackMetadataFields
          idPrefix={`${prefix}-meta`}
          values={metadata}
          onChange={setMetadata}
          disabled={busy || result !== null}
          keepExisting
        />
        {error && (
          <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">
            {error}
          </p>
        )}
        {result && (
          <div role="status" className="flex flex-col gap-[var(--sp-2)]">
            <p className={result.failed > 0 ? 'text-[length:var(--text-12)] text-[var(--warning)]' : 'text-[length:var(--text-12)] text-[var(--success)]'}>
              {musicText('music.batch_edit.summary', { updated: result.updated, failed: result.failed })}
            </p>
            {result.errors.length > 0 && (
              <ul className="flex max-h-32 flex-col gap-1 overflow-y-auto text-[length:var(--text-12)] text-[var(--danger)]">
                {result.errors.map(({ track, message }) => (
                  <li key={track.id}>{musicText('music.batch_edit.failure', { title: track.title, message })}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        <div className="flex justify-end gap-[var(--sp-2)]">
          <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={close}>
            {musicText(result ? 'common.close' : 'common.cancel')}
          </Button>
          {!result && (
            <Button variant="primary" size="sm" type="submit" loading={busy}>
              {musicText('music.batch_edit.apply')}
            </Button>
          )}
        </div>
      </form>
    </Modal>
  )
}
