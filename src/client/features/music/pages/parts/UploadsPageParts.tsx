import { useId, useRef, useState, type ChangeEvent, type ReactElement } from 'react'
import { Pause, Pencil, Play, RotateCcw, Upload, X } from 'lucide-react'
import type { MusicUpload, MusicUploadStatus } from '@shared/music/model'
import { formatBytes } from '@shared/music/format'
import { Badge, Button, IconButton } from '../../../../components/primitives'
import { Field, Input } from '../../../../components/form'
import { Modal } from '../../../../components/overlay'
import { UPLOAD_COVER_ACCEPT, acceptableUploadCover, isQueueItemBusy, type QueueItem, type QueueStatus } from '../../store/uploads'
import { computeUploadEtaSeconds } from '../../store/cloud-uploads'
import { summarizeSkippedReasons, type UploadPreflightReason, type UploadPreflightSkip } from '../../upload-preflight'
import { musicApi } from '../../api'
import { musicText } from '../../components/labels'
import { Cover } from '../../components/Cover'
import { useMusicPlayer } from '../../store/player'
import { loadFolderScanIndex, scanFolderFiles } from '../../player/folder-scan'
import { formatDateTime, toastFailure } from './P2QueryState'
import { BlobCover } from './P2MediaCard'
import { preflightReasonText } from '../../components/CloudBatchDialogs'

export const QUEUE_TONE: Record<QueueStatus, 'neutral' | 'accent' | 'success' | 'danger'> = {
  parsing: 'neutral',
  ready: 'neutral',
  uploading: 'accent',
  paused: 'neutral',
  cover: 'accent',
  completing: 'accent',
  done: 'success',
  failed: 'danger',
  aborted: 'neutral',
}

export function formatEtaSeconds(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '—'
  const total = Math.round(seconds)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = total % 60
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`
    : `${minutes}:${String(rest).padStart(2, '0')}`
}

export interface FolderRescanPreview {
  changed: File[]
  addedCount: number
  modifiedCount: number
  unchangedCount: number
}

/** Summarizes a folder rescan diff without mutating the persistent scan index. */
export function buildFolderRescanPreview(files: readonly File[]): FolderRescanPreview {
  const previous = loadFolderScanIndex()
  const result = scanFolderFiles(files, previous)
  let addedCount = 0
  let modifiedCount = 0
  for (const file of result.changed) {
    const key = file.webkitRelativePath || file.name
    if (previous[key]) modifiedCount += 1
    else addedCount += 1
  }
  return { changed: [...result.changed, ...result.sidecars], addedCount, modifiedCount, unchangedCount: result.skipped }
}

export function UploadQueueRow({
  item,
  onEdit,
  onUpload,
  onRetry,
  onCancel,
  onRemove,
  onPause,
  onResume,
}: {
  item: QueueItem
  onEdit: () => void
  onUpload: () => void
  onRetry: () => void
  onCancel: () => void
  onRemove: () => void
  onPause: () => void
  onResume: () => void
}): ReactElement {
  const busy = isQueueItemBusy(item)
  const editable = item.status === 'ready' || item.status === 'failed' || item.status === 'aborted'
  const eta = computeUploadEtaSeconds(item.file.size, item.loadedBytes, item.speedBps)
  return (
    <li className="flex flex-col gap-[var(--sp-2)] rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-[var(--sp-3)]">
      <div className="flex items-start gap-[var(--sp-3)]">
        {item.status === 'done' && item.track ? (
          <Cover trackId={item.track.id} version={`${item.track.updatedAt}:${item.uploadId ?? ''}`} size="sm" />
        ) : (
          <BlobCover blob={item.cover} size="sm" />
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">
            {item.title}
          </p>
          <p className="truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {item.file.name} · {formatBytes(item.file.size)} · {item.format.toLocaleUpperCase()}
          </p>
          {item.artists.length > 0 && (
            <p className="truncate text-[length:var(--text-11)] text-[var(--text-quaternary)]">
              {item.artists.join(' / ')}
            </p>
          )}
          {item.targetDir && (
            <p className="truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {musicText('music.upload.target_dir_label')}: {item.targetDir}
            </p>
          )}
        </div>
        <Badge tone={QUEUE_TONE[item.status]}>
          {musicText(`music.upload.status.${item.status}`)}
        </Badge>
      </div>

      {busy && (
        <div className="flex flex-col gap-[var(--sp-1)]">
          <progress
            className="h-2 w-full accent-[var(--accent)]"
            max={100}
            value={item.progress}
            aria-label={musicText('music.upload.progress_label', { name: item.file.name })}
          />
          <span className="text-[length:var(--text-10-5)] tabular text-[var(--text-tertiary)]">
            {musicText('music.upload.progress', { percent: item.progress })}
            {item.speedBps > 0 && ` · ${formatBytes(item.speedBps)}/s · ${musicText('music.upload.eta_remaining', { time: formatEtaSeconds(item.etaSeconds ?? eta) })}`}
          </span>
        </div>
      )}

      {item.duplicate && (
        <p className="text-[length:var(--text-11)] leading-relaxed text-[var(--warning)]">
          {musicText('music.upload.duplicate')}
        </p>
      )}
      {item.note && (
        <p className="text-[length:var(--text-11)] leading-relaxed text-[var(--text-tertiary)]">
          {item.note}
        </p>
      )}
      {item.error && (
        <p role="alert" className="break-words text-[length:var(--text-11)] leading-relaxed text-[var(--danger)]">
          {item.error}
        </p>
      )}
      {(item.errorCode || item.uploadId) && (item.status === 'failed' || item.status === 'aborted') && (
        <details className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          <summary className="cursor-pointer">{musicText('music.upload.tech_details')}</summary>
          <p className="mt-1 break-all">{[item.errorCode ? `code: ${item.errorCode}` : '', item.uploadId ? `uploadId: ${item.uploadId}` : '', `bytes=${item.file.size}`].filter(Boolean).join(' · ')}</p>
        </details>
      )}

      <div className="flex flex-wrap items-center justify-end gap-[var(--sp-1)]">
        {editable && (
          <IconButton label={musicText('common.edit')} size="sm" onClick={onEdit}>
            <Pencil size={14} />
          </IconButton>
        )}
        {item.status === 'ready' && (
          <Button size="sm" variant="primary" icon={<Upload size={13} />} onClick={onUpload}>
            {musicText('music.upload.upload')}
          </Button>
        )}
        {item.status === 'done' && item.track && (
          <Button
            size="sm"
            variant="secondary"
            icon={<Play size={13} />}
            onClick={() => {
              const track = item.track
              if (!track) return
              void useMusicPlayer.getState().playTrack(track)
            }}
          >
            {musicText('music.common.play')}
          </Button>
        )}
        {item.status === 'paused' && (
          <Button size="sm" variant="primary" icon={<Play size={13} />} onClick={onResume}>
            {musicText('music.upload.resume')}
          </Button>
        )}
        {(item.status === 'failed' || item.status === 'aborted') && (
          <Button size="sm" variant="secondary" icon={<RotateCcw size={13} />} onClick={onRetry}>
            {musicText('common.retry')}
          </Button>
        )}
        {busy && item.status !== 'completing' && (
          <>
            <Button size="sm" variant="secondary" icon={<Pause size={13} />} onClick={onPause}>
              {musicText('music.upload.pause')}
            </Button>
            <Button size="sm" variant="ghost" onClick={onCancel}>
              {musicText('music.upload.cancel')}
            </Button>
          </>
        )}
        {item.status === 'paused' && (
          <Button size="sm" variant="ghost" onClick={onCancel}>
            {musicText('music.upload.cancel')}
          </Button>
        )}
        {!busy && (
          <IconButton label={musicText('music.upload.remove')} size="sm" onClick={onRemove}>
            <X size={14} />
          </IconButton>
        )}
      </div>
    </li>
  )
}

export function ServerUploadRow({
  upload,
  onAbort,
  onResumeFile,
}: {
  upload: MusicUpload
  onAbort: () => void
  onResumeFile: (file: File) => Promise<unknown> | void
}): ReactElement {
  const fileRef = useRef<HTMLInputElement>(null)
  const [resuming, setResuming] = useState(false)
  const resumable = upload.status === 'uploading' || upload.status === 'aborted'

  const onChosen = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setResuming(true)
    void Promise.resolve(onResumeFile(file)).finally(() => setResuming(false))
  }

  return (
    <li className="flex flex-wrap items-center gap-[var(--sp-2)] rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-[var(--sp-3)] py-[var(--sp-2)]">
      <Cover
        trackId={upload.trackId ?? undefined}
        version={`${upload.updatedAt}:${upload.coverKey ?? ''}`}
        size="sm"
        radius="sm"
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[length:var(--text-12-5)] font-medium text-[var(--text-primary)]">
          {upload.filename}
        </p>
        <p className="truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {formatBytes(upload.size)} · {upload.format.toLocaleUpperCase()} · {formatDateTime(upload.createdAt)}
        </p>
        {upload.error && (
          <p className="break-words text-[length:var(--text-11)] text-[var(--danger)]">{upload.error}</p>
        )}
      </div>
      <Badge tone={serverUploadTone(upload.status)}>{serverUploadLabel(upload.status)}</Badge>
      {upload.status === 'completed' && upload.trackId && (() => {
        const trackId = upload.trackId
        return (
        <Button
          size="sm"
          variant="ghost"
          icon={<Play size={13} />}
          onClick={() => {
            void musicApi.track(trackId).then(({ track }) => {
              void useMusicPlayer.getState().playTrack(track, { queue: [track] })
            }).catch((error: unknown) => toastFailure(musicText('music.upload.play_failed'), error))
          }}
        >
          {musicText('music.upload.play')}
        </Button>
        )
      })()}
      {resumable && (
        <>
          <Button size="sm" variant="secondary" loading={resuming} onClick={() => fileRef.current?.click()}>
            {musicText('music.upload.resume_server')}
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept={`*.${upload.format}`}
            onChange={onChosen}
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
          />
        </>
      )}
      {upload.status === 'uploading' && (
        <Button size="sm" variant="ghost" onClick={onAbort}>
          {musicText('music.upload.cancel')}
        </Button>
      )}
    </li>
  )
}

export function UploadPreflightSummaryPanel({ skipped, onClear }: {
  skipped: readonly UploadPreflightSkip[]
  onClear: () => void
}): ReactElement | null {
  if (skipped.length === 0) return null
  const counts = summarizeSkippedReasons(skipped)
  const reasons = Object.entries(counts) as Array<[UploadPreflightReason, number]>
  return (
    <div className="flex flex-col gap-[var(--sp-2)] rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-[var(--sp-3)]" role="status">
      <div className="flex flex-wrap items-center justify-between gap-[var(--sp-2)]">
        <p className="text-[length:var(--text-12-5)] font-medium text-[var(--text-primary)]">
          {musicText('music.upload.preflight_title')} ({skipped.length})
        </p>
        <Button size="sm" variant="ghost" onClick={onClear}>{musicText('music.cloud.upload_panel_clear')}</Button>
      </div>
      <p className="text-[length:var(--text-11-5)] text-[var(--text-secondary)]">
        {reasons.map(([reason, count]) => `${preflightReasonText(reason)}: ${count}`).join(' · ')}
      </p>
      <div className="max-h-32 overflow-y-auto">
        {skipped.slice(0, 50).map((entry, index) => (
          <p key={`${entry.name}-${index}`} className="truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {entry.name} — {preflightReasonText(entry.reason)}
          </p>
        ))}
      </div>
    </div>
  )
}

export function FolderRescanPreviewDialog({ preview, onCancel, onConfirm }: {
  preview: FolderRescanPreview | null
  onCancel: () => void
  onConfirm: () => void
}): ReactElement {
  return (
    <Modal
      open={preview !== null}
      onClose={onCancel}
      title={musicText('music.upload.rescan_preview_title')}
      footer={(
        <>
          <Button variant="ghost" onClick={onCancel}>{musicText('common.cancel')}</Button>
          <Button variant="primary" disabled={!preview || preview.changed.length === 0} onClick={onConfirm}>
            {musicText('music.upload.upload')}
          </Button>
        </>
      )}
    >
      {preview && (
        <div className="flex flex-col gap-[var(--sp-2)] text-[length:var(--text-12-5)] text-[var(--text-secondary)]">
          <p>{musicText('music.upload.rescan_new', { count: preview.addedCount })}</p>
          <p>{musicText('music.upload.rescan_modified', { count: preview.modifiedCount })}</p>
          <p>{musicText('music.upload.rescan_unchanged', { count: preview.unchangedCount })}</p>
        </div>
      )}
    </Modal>
  )
}

export function MetadataDialog({
  item,
  onClose,
  onSave,
}: {
  item: QueueItem
  onClose: () => void
  onSave: (patch: Pick<QueueItem, 'title' | 'artists' | 'album' | 'cover'>) => void
}): ReactElement {
  const [title, setTitle] = useState(item.title)
  const [artists, setArtists] = useState(item.artists.join(', '))
  const [album, setAlbum] = useState(item.album)
  const [cover, setCover] = useState<Blob | null>(item.cover)
  const [coverNote, setCoverNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const coverInputRef = useRef<HTMLInputElement>(null)
  const errorId = useId()

  const chooseCover = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const next = acceptableUploadCover(file)
    if (next.blob) setCover(next.blob)
    setCoverNote(next.note)
  }

  const save = (): void => {
    const nextTitle = title.trim()
    if (!nextTitle) {
      setError(musicText('music.upload.title_required'))
      return
    }
    setError(null)
    onSave({
      title: nextTitle,
      artists: artists.split(',').map((name) => name.trim()).filter(Boolean),
      album: album.trim(),
      cover,
    })
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={musicText('music.upload.edit_title')}
      description={item.file.name}
      width={480}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{musicText('common.cancel')}</Button>
          <Button variant="primary" onClick={save}>{musicText('common.save')}</Button>
        </>
      )}
    >
      <div className="flex flex-col gap-[var(--sp-3)]">
        <div className="flex items-center gap-[var(--sp-3)]">
          <BlobCover blob={cover} size="md" />
          <div className="flex flex-wrap items-center gap-[var(--sp-2)]">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => coverInputRef.current?.click()}
            >
              {musicText('music.upload.cover_choose')}
            </Button>
            {cover && (
              <Button size="sm" variant="ghost" onClick={() => {
                setCover(null)
                setCoverNote(null)
              }}>
                {musicText('music.upload.cover_remove')}
              </Button>
            )}
          </div>
          <input
            ref={coverInputRef}
            type="file"
            accept={UPLOAD_COVER_ACCEPT}
            onChange={chooseCover}
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
          />
        </div>
        {coverNote && <p className="text-[length:var(--text-11)] text-[var(--warning)]">{coverNote}</p>}

        <Field label={musicText('music.upload.field_title')} required>
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            invalid={Boolean(error)}
            aria-describedby={error ? errorId : undefined}
          />
        </Field>
        <Field label={musicText('music.upload.field_artists')} hint={musicText('music.upload.field_artists_hint')}>
          <Input value={artists} onChange={(event) => setArtists(event.target.value)} />
        </Field>
        <Field label={musicText('music.upload.field_album')}>
          <Input value={album} onChange={(event) => setAlbum(event.target.value)} />
        </Field>
        {error && (
          <p id={errorId} role="alert" className="text-[length:var(--text-11-5)] text-[var(--danger)]">
            {error}
          </p>
        )}
      </div>
    </Modal>
  )
}

function serverUploadTone(status: MusicUploadStatus): 'neutral' | 'accent' | 'success' | 'danger' {
  if (status === 'completed') return 'success'
  if (status === 'failed') return 'danger'
  if (status === 'uploading' || status === 'completing') return 'accent'
  return 'neutral'
}

function serverUploadLabel(status: MusicUploadStatus): string {
  if (status === 'completed') return musicText('music.upload.status.done')
  return musicText(`music.upload.status.${status}`)
}
