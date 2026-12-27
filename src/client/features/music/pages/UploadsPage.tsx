/**
 * Local music uploads.
 *
 * A file is read in the browser for its tags, then sent whole when small (or as 8 MiB parts) into the Worker's multipart
 * upload. Nothing is trusted from the browser: the server sniffs the container and trims the tags.
 * The queue is this tab's own state; completed tasks come back from `/api/music/uploads` so a
 * reload still shows what reached the library. The module store owns active transfers and bulk
 * progress, so leaving the page neither cancels them nor forgets which ready file runs next.
 */
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type ReactElement,
} from 'react'
import { FileAudio, FolderOpen, Pencil, Play, RotateCcw, Upload, X } from 'lucide-react'
import {
  MUSIC_ALL_FORMATS,
  MUSIC_FORMAT_EXTENSIONS,
  MUSIC_LIMITS,
} from '@shared/music/constants'
import { formatBytes } from '@shared/music/format'
import type { MusicUpload, MusicUploadStatus } from '@shared/music/model'
import { Empty } from '../../../components/feedback'
import { Badge, Button, IconButton } from '../../../components/primitives'
import { Field, Input } from '../../../components/form'
import { Modal } from '../../../components/overlay'
import { useUi } from '../../../store/ui'
import { musicApi } from '../api'
import { useMusicQuery } from '../query'
import { commitFolderScanFiles, loadFolderScanIndex, scanFolderFiles } from '../player/folder-scan'
import { useMusicPlayer } from '../store/player'
import {
  UPLOAD_COVER_ACCEPT,
  acceptableUploadCover,
  isQueueItemBusy,
  useMusicUploads,
  type QueueItem,
  type QueueStatus,
} from '../store/uploads'
import { musicText } from '../components/labels'
import { Pager } from '../components/Pager'
import { BlobCover } from './parts/P2MediaCard'
import { Cover } from '../components/Cover'
import {
  PAGE_STACK,
  QueryError,
  formatDateTime,
  toastFailure,
} from './parts/P2QueryState'

const ACCEPT = MUSIC_ALL_FORMATS
  .flatMap((format) => MUSIC_FORMAT_EXTENSIONS[format].map((extension) => `.${extension}`))
  .join(',')

const PART_LABEL = `${Math.round(MUSIC_LIMITS.uploadPartBytes / (1024 * 1024))} MiB`

const QUEUE_TONE: Record<QueueStatus, 'neutral' | 'accent' | 'success' | 'danger'> = {
  parsing: 'neutral',
  ready: 'neutral',
  uploading: 'accent',
  cover: 'accent',
  completing: 'accent',
  done: 'success',
  failed: 'danger',
  aborted: 'neutral',
}

export function UploadsPage(): ReactElement {
  const headingId = useId()
  const constraintsId = useId()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const folderInputRef = useRef<HTMLInputElement>(null)
  const items = useMusicUploads((state) => state.items)
  const bulkRunning = useMusicUploads((state) => state.bulkRunning)
  const completedRevision = useMusicUploads((state) => state.completedRevision)
  const addFiles = useMusicUploads((state) => state.addFiles)
  const patchItem = useMusicUploads((state) => state.patchItem)
  const uploadItem = useMusicUploads((state) => state.uploadItem)
  const uploadAll = useMusicUploads((state) => state.uploadAll)
  const cancel = useMusicUploads((state) => state.cancel)
  const retry = useMusicUploads((state) => state.retry)
  const remove = useMusicUploads((state) => state.remove)
  const [dragging, setDragging] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [serverPage, setServerPage] = useState(1)
  const uploadsQuery = useMusicQuery(
    () => musicApi.uploads(serverPage, MUSIC_LIMITS.taskListMax),
    [serverPage],
  )
  const serverUploads = uploadsQuery.data?.items ?? []
  const serverPageCount = Math.max(
    1,
    Math.ceil((uploadsQuery.data?.total ?? serverUploads.length) / MUSIC_LIMITS.taskListMax),
  )
  const reloadedCompletion = useRef(completedRevision)
  const committedDone = useRef(new Set<string>())

  useEffect(() => {
    if (reloadedCompletion.current === completedRevision) return
    reloadedCompletion.current = completedRevision
    uploadsQuery.reload()
  }, [completedRevision, uploadsQuery.reload])

  // Folder-scan fingerprints are committed only when the server confirmed the upload. Failed,
  // cancelled and removed items therefore remain candidates for the next incremental scan.
  useEffect(() => {
    const files: File[] = []
    for (const item of items) {
      if (item.status !== 'done' || committedDone.current.has(item.id)) continue
      committedDone.current.add(item.id)
      files.push(item.file)
    }
    if (files.length === 0) return
    if (!commitFolderScanFiles(files)) {
      useUi.getState().toast({ title: musicText('music.upload.folder_index_save_failed'), tone: 'warning' })
    }
  }, [items])

  const uploading = items.some(isQueueItemBusy)
  const readyCount = items.filter((item) => item.status === 'ready' || item.status === 'parsing').length
  const editingItem = editingId ? items.find((item) => item.id === editingId) ?? null : null

  const onFilesChosen = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = event.target.files
    if (files) void addFiles(files, serverUploads)
    // The same file may be chosen again after it was removed from the queue.
    event.target.value = ''
  }

  const onFolderChosen = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = event.target.files
    if (files && files.length > 0) {
      const result = scanFolderFiles(Array.from(files), loadFolderScanIndex())
      // The index is only committed once a file finishes uploading (see the done-items effect below).
      if (result.changed.length > 0) void addFiles(result.changed, serverUploads)
      useUi.getState().toast({
        title: musicText('music.upload.folder_summary', { added: result.changed.length, skipped: result.skipped }),
        tone: result.changed.length > 0 ? 'success' : 'default',
      })
    }
    event.target.value = ''
  }

  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    setDragging(false)
    if (event.dataTransfer.files.length > 0) void addFiles(event.dataTransfer.files, serverUploads)
  }

  return (
    <section aria-labelledby={headingId} className={PAGE_STACK}>
      <header className="music-section-header">
        <div className="music-section-header__text">
          <h1 id={headingId} className="music-section-header__title">
            {musicText('music.page.uploads')}
          </h1>
          <p className="music-section-header__description">
            {musicText('music.upload.description')}
          </p>
        </div>
        <Button
          variant="primary"
          icon={<Upload size={14} />}
          loading={bulkRunning}
          disabled={readyCount === 0 || uploading}
          onClick={() => {
            void uploadAll()
          }}
        >
          {musicText('music.upload.upload_all')}
        </Button>
      </header>

      <div
        role="group"
        aria-label={musicText('music.upload.drop')}
        aria-describedby={constraintsId}
        onDragEnter={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragOver={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
          setDragging(false)
        }}
        onDrop={onDrop}
        className={[
          'flex flex-col items-center justify-center gap-[var(--sp-2)] rounded-[var(--r-lg)] border border-dashed p-[var(--sp-6)] text-center transition-colors duration-[var(--dur-fast)]',
          dragging
            ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
            : 'border-[var(--border-default)] bg-[var(--bg-sunken)]',
        ].join(' ')}
      >
        <FileAudio size={28} aria-hidden="true" className="text-[var(--text-quaternary)]" />
        <p className="text-[length:var(--text-13-5)] font-medium text-[var(--text-secondary)]">
          {musicText('music.upload.drop')}
        </p>
        <p id={constraintsId} className="max-w-[560px] text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-quaternary)]">
          {musicText('music.upload.hint', {
            formats: MUSIC_ALL_FORMATS.map((format) => format.toLocaleUpperCase()).join(', '),
          })}
          {' '}
          {musicText('music.upload.limits', {
            part: PART_LABEL,
            max: formatBytes(MUSIC_LIMITS.uploadMaxBytes),
            quota: formatBytes(MUSIC_LIMITS.quotaBytes),
          })}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-[var(--sp-2)]">
          <Button
            variant="secondary"
            onClick={() => fileInputRef.current?.click()}
          >
            {musicText('music.upload.choose')}
          </Button>
          <Button
            variant="secondary"
            icon={<FolderOpen size={14} />}
            onClick={() => folderInputRef.current?.click()}
          >
            {musicText('music.upload.choose_folder')}
          </Button>
        </div>
        <input
          ref={folderInputRef}
          type="file"
          multiple
          accept={ACCEPT}
          onChange={onFolderChosen}
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
        />
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={ACCEPT}
          onChange={onFilesChosen}
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
        />
      </div>

      <section aria-label={musicText('music.upload.queue')} className="flex flex-col gap-[var(--sp-3)]">
        <h3 className="font-[family-name:var(--font-display)] text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">
          {musicText('music.upload.queue')}
        </h3>
        {items.length === 0 ? (
          <Empty
            art="folder"
            compact
            title={musicText('music.upload.empty')}
            description={musicText('music.upload.empty_hint')}
          />
        ) : (
          <ul className="flex flex-col gap-[var(--sp-2)]">
            {items.map((item) => (
              <UploadQueueRow
                key={item.id}
                item={item}
                onEdit={() => setEditingId(item.id)}
                onUpload={() => {
                  void uploadItem(item.id)
                }}
                onRetry={() => retry(item.id)}
                onCancel={() => cancel(item.id)}
                onRemove={() => remove(item.id)}
              />
            ))}
          </ul>
        )}
      </section>

      <section aria-label={musicText('music.upload.existing')} className="flex flex-col gap-[var(--sp-3)]">
        <h3 className="font-[family-name:var(--font-display)] text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">
          {musicText('music.upload.existing')}
        </h3>
        {uploadsQuery.status === 'error' && !uploadsQuery.data ? (
          <QueryError
            title={musicText('music.upload.existing_error')}
            detail={uploadsQuery.error}
            onRetry={uploadsQuery.reload}
          />
        ) : uploadsQuery.status === 'loading' && !uploadsQuery.data ? (
          <div className="flex flex-col gap-[var(--sp-1)]" role="status" aria-busy="true" aria-label={musicText('common.loading')}>
            {Array.from({ length: 3 }, (_, index) => (
              <div key={index} className="h-[52px] rounded-[var(--r-sm)] bg-[var(--bg-sunken)]" />
            ))}
          </div>
        ) : serverUploads.length === 0 ? (
          <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            {musicText('music.upload.existing_empty_hint')}
          </p>
        ) : (
          <ul className="flex flex-col gap-[var(--sp-1)]">
            {serverUploads.map((upload) => (
              <ServerUploadRow
                key={upload.id}
                upload={upload}
                onAbort={() => {
                  void (async () => {
                    try {
                      await musicApi.abortUpload(upload.id)
                      useUi.getState().toast({ title: musicText('music.upload.aborted_toast'), tone: 'success' })
                      uploadsQuery.reload()
                    } catch (error) {
                      toastFailure(musicText('music.upload.cancel_failed'), error)
                    }
                  })()
                }}
              />
            ))}
          </ul>
        )}
        {serverPageCount > 1 && (
          <Pager page={serverPage} pageCount={serverPageCount} onChange={setServerPage} />
        )}
      </section>

      {editingItem && (
        <MetadataDialog
          key={editingItem.id}
          item={editingItem}
          onClose={() => setEditingId(null)}
          onSave={(patch) => {
            patchItem(editingItem.id, patch)
            setEditingId(null)
          }}
        />
      )}

      {uploading && (
        <p role="status" className="sr-only">
          {musicText('music.upload.uploading_status')}
        </p>
      )}
    </section>
  )
}

function UploadQueueRow({
  item,
  onEdit,
  onUpload,
  onRetry,
  onCancel,
  onRemove,
}: {
  item: QueueItem
  onEdit: () => void
  onUpload: () => void
  onRetry: () => void
  onCancel: () => void
  onRemove: () => void
}): ReactElement {
  const busy = isQueueItemBusy(item)
  const editable = item.status === 'ready' || item.status === 'failed' || item.status === 'aborted'
  return (
    <li className="flex flex-col gap-[var(--sp-2)] rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-[var(--sp-3)]">
      <div className="flex items-start gap-[var(--sp-3)]">
        <BlobCover blob={item.cover} size="sm" />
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
        {(item.status === 'failed' || item.status === 'aborted') && (
          <Button size="sm" variant="secondary" icon={<RotateCcw size={13} />} onClick={onRetry}>
            {musicText('common.retry')}
          </Button>
        )}
        {busy && item.status !== 'completing' && (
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

function ServerUploadRow({
  upload,
  onAbort,
}: {
  upload: MusicUpload
  onAbort: () => void
}): ReactElement {
  return (
    <li className="flex flex-wrap items-center gap-[var(--sp-2)] rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-[var(--sp-3)] py-[var(--sp-2)]">
      <Cover trackId={upload.trackId ?? undefined} size="sm" radius="sm" />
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
      {upload.status === 'completed' && upload.trackId && (
        <Button
          size="sm"
          variant="ghost"
          icon={<Play size={13} />}
          onClick={() => {
            void musicApi.track(upload.trackId!).then(({ track }) => {
              void useMusicPlayer.getState().playTrack(track, { queue: [track] })
            }).catch((error: unknown) => toastFailure(musicText('music.upload.play_failed'), error))
          }}
        >
          {musicText('music.upload.play')}
        </Button>
      )}
      {upload.status === 'uploading' && (
        <Button size="sm" variant="ghost" onClick={onAbort}>
          {musicText('music.upload.cancel')}
        </Button>
      )}
    </li>
  )
}

function MetadataDialog({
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
  if (status === 'uploading') return 'accent'
  return 'neutral'
}

function serverUploadLabel(status: MusicUploadStatus): string {
  if (status === 'completed') return musicText('music.upload.status.done')
  return musicText(`music.upload.status.${status}`)
}
