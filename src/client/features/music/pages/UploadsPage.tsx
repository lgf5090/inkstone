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
import { FileAudio, FolderOpen, Upload } from 'lucide-react'
import {
  MUSIC_ALL_FORMATS,
  MUSIC_FORMAT_EXTENSIONS,
  MUSIC_LIMITS,
} from '@shared/music/constants'
import { normalizeFolderPath } from '@shared/music/folder-path'
import { formatBytes } from '@shared/music/format'
import { Empty } from '../../../components/feedback'
import { Button } from '../../../components/primitives'
import { Field, Input, Select } from '../../../components/form'
import { useUi } from '../../../store/ui'
import { isImeComposing } from '../../../lib/ime'
import { musicApi } from '../api'
import { useMusicQuery } from '../query'
import { commitFolderScanFiles } from '../player/folder-scan'
import { SIDE_CAR_ACCEPT } from '../upload-sidecars'
import { collectDroppedFiles, DropFolderLimitError } from '../player/drop-folder'
import {
  isQueueItemBusy,
  useMusicUploads,
} from '../store/uploads'
import { useMusicCloudUploads } from '../store/cloud-uploads'
import type { UploadConflictStrategy } from '../upload-preflight'
import { musicText } from '../components/labels'
import { Pager } from '../components/Pager'
import {
  QueryError,
  toastFailure,
} from './parts/P2QueryState'
import { MusicPageBody } from './parts/PageState'
import {
  FolderRescanPreviewDialog,
  MetadataDialog,
  ServerUploadRow,
  UploadPreflightSummaryPanel,
  UploadQueueRow,
  buildFolderRescanPreview,
  type FolderRescanPreview,
} from './parts/UploadsPageParts'

const AUDIO_ACCEPT = MUSIC_ALL_FORMATS
  .flatMap((format) => MUSIC_FORMAT_EXTENSIONS[format].map((extension) => `.${extension}`))
  .join(',')
const ACCEPT = `${AUDIO_ACCEPT},${SIDE_CAR_ACCEPT}`

const PART_LABEL = `${Math.round(MUSIC_LIMITS.uploadPartBytes / (1024 * 1024))} MiB`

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
  const pause = useMusicUploads((state) => state.pause)
  const resumePaused = useMusicUploads((state) => state.resumePaused)
  const cancel = useMusicUploads((state) => state.cancel)
  const retry = useMusicUploads((state) => state.retry)
  const retryAllFailed = useMusicUploads((state) => state.retryAllFailed)
  const clearFinished = useMusicUploads((state) => state.clearFinished)
  const remove = useMusicUploads((state) => state.remove)
  const targetDir = useMusicUploads((state) => state.targetDir)
  const conflictStrategy = useMusicUploads((state) => state.conflictStrategy)
  const setTargetDir = useMusicUploads((state) => state.setTargetDir)
  const setConflictStrategy = useMusicUploads((state) => state.setConflictStrategy)
  const preflightSkipped = useMusicUploads((state) => state.preflightSkipped)
  const clearPreflightSkipped = useMusicUploads((state) => state.clearPreflightSkipped)
  const resumeServerUpload = useMusicUploads((state) => state.resumeServerUpload)
  const cloudTasks = useMusicCloudUploads((state) => state.tasks)
  const [dragging, setDragging] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [folderPreview, setFolderPreview] = useState<FolderRescanPreview | null>(null)
  const [serverPage, setServerPage] = useState(1)
  const [showAllCloudTasks, setShowAllCloudTasks] = useState(false)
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
  const failedCount = items.filter((item) => item.status === 'failed' || item.status === 'aborted').length
  const finishedCount = items.filter((item) => item.status === 'done' || item.status === 'failed' || item.status === 'aborted').length
  const targetDirInvalid = normalizeFolderPath(targetDir, true) === null
  const visibleCloudTasks = showAllCloudTasks ? cloudTasks : cloudTasks.slice(0, 8)
  const editingItem = editingId ? items.find((item) => item.id === editingId) ?? null : null
  const activeCloudTasks = cloudTasks.filter((task) => task.status === 'uploading' || task.status === 'queued')

  const onFilesChosen = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = event.target.files
    if (files) void addFiles(files, serverUploads)
    // The same file may be chosen again after it was removed from the queue.
    event.target.value = ''
  }

  const onFolderChosen = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = event.target.files
    if (files && files.length > 0) {
      setFolderPreview(buildFolderRescanPreview(Array.from(files)))
    }
    event.target.value = ''
  }

  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    setDragging(false)
    void collectDroppedFiles(event.dataTransfer.items, event.dataTransfer.files)
      .then((files) => {
        if (files.length > 0) void addFiles(files, serverUploads)
      })
      .catch((error: unknown) => {
        if (error instanceof DropFolderLimitError) {
          useUi.getState().toast({
            title: error.kind === 'depth' ? musicText('music.upload.drop_depth_limit') : musicText('music.upload.drop_count_limit'),
            tone: 'warning',
          })
          return
        }
        useUi.getState().toast({ title: musicText('music.upload.drop_read_failed'), tone: 'warning' })
      })
  }

  return (
    <MusicPageBody as="section" width="narrow" aria-labelledby={headingId}>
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
          disabled={readyCount === 0 || uploading || targetDirInvalid}
          onClick={() => {
            void uploadAll()
          }}
        >
          {musicText('music.upload.upload_all')}
        </Button>
      </header>

      <section
        aria-label={musicText('music.upload.target_dir_label')}
        className="grid gap-[var(--sp-3)] rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-[var(--sp-3)] md:grid-cols-[minmax(0,1fr)_220px]"
      >
        <Field
          label={musicText('music.upload.target_dir_label')}
          error={targetDirInvalid ? musicText('music.upload.target_dir_invalid') : undefined}
        >
          <Input
            value={targetDir}
            placeholder={musicText('music.upload.target_dir_placeholder')}
            invalid={targetDirInvalid}
            onChange={(event) => setTargetDir(event.target.value)}
          />
        </Field>
        <Field label={musicText('music.upload.conflict_label')}>
          <Select
            value={conflictStrategy}
            onChange={(event) => setConflictStrategy(event.target.value as UploadConflictStrategy)}
          >
            <option value="rename">{musicText('music.upload.conflict_rename')}</option>
            <option value="skip">{musicText('music.upload.conflict_skip')}</option>
          </Select>
        </Field>
      </section>

      <div
        role="group"
        tabIndex={0}
        aria-label={musicText('music.upload.drop')}
        aria-describedby={constraintsId}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget || isImeComposing(event)) return
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          fileInputRef.current?.click()
        }}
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
          'flex flex-col items-center justify-center gap-[var(--sp-1-5)] rounded-[var(--r-lg)] border border-dashed px-4 py-5 text-center transition-colors duration-[var(--dur-fast)]',
          'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]',
          dragging
            ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
            : 'border-[var(--border-default)] bg-[var(--bg-sunken)]',
        ].join(' ')}
      >
        <FileAudio size={22} aria-hidden="true" className="text-[var(--text-quaternary)]" />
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

      <UploadPreflightSummaryPanel skipped={preflightSkipped} onClear={clearPreflightSkipped} />

      {cloudTasks.length > 0 && (
        <section aria-label={musicText('music.upload.cloud_queue_section')} className="flex flex-col gap-[var(--sp-2)] rounded-[var(--r-md)] border border-[var(--border-subtle)] p-[var(--sp-3)]">
          <h2 className="text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">
            {musicText('music.upload.cloud_queue_section')} ({activeCloudTasks.length}/{cloudTasks.length})
          </h2>
          <ul className="flex flex-col gap-[var(--sp-1)]">
            {visibleCloudTasks.map((task) => (
              <li key={task.id} className="flex flex-wrap items-center justify-between gap-2 text-[length:var(--text-11-5)] text-[var(--text-secondary)]">
                <span className="truncate">{task.name}</span>
                <span className="tabular-nums">
                  {task.size > 0 ? `${Math.min(100, Math.round((task.loaded / task.size) * 100))}%` : task.status}
                </span>
              </li>
            ))}
          </ul>
          {cloudTasks.length > 8 && (
            <Button size="sm" variant="ghost" onClick={() => setShowAllCloudTasks((value) => !value)}>
              {showAllCloudTasks
                ? musicText('music.upload.cloud_queue_less')
                : musicText('music.upload.cloud_queue_more', { count: cloudTasks.length })}
            </Button>
          )}
        </section>
      )}

      <section aria-label={musicText('music.upload.queue')} className="flex flex-col gap-[var(--sp-3)]">
        <div className="flex flex-wrap items-center justify-between gap-[var(--sp-2)]">
          <h2 className="font-[family-name:var(--font-display)] text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">
            {musicText('music.upload.queue')}
          </h2>
          <div className="flex flex-wrap gap-[var(--sp-2)]">
            {failedCount > 0 && (
              <Button size="sm" variant="secondary" disabled={bulkRunning} onClick={() => void retryAllFailed()}>
                {musicText('music.upload.retry_failed')} ({failedCount})
              </Button>
            )}
            {finishedCount > 0 && (
              <Button size="sm" variant="ghost" onClick={clearFinished}>
                {musicText('music.upload.clear_finished')}
              </Button>
            )}
          </div>
        </div>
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
                onPause={() => pause(item.id)}
                onResume={() => resumePaused(item.id)}
              />
            ))}
          </ul>
        )}
      </section>

      <section aria-label={musicText('music.upload.existing')} className="flex flex-col gap-[var(--sp-3)]">
        <h2 className="font-[family-name:var(--font-display)] text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">
          {musicText('music.upload.existing')}
        </h2>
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
          <Empty
            art="folder"
            compact
            title={musicText('music.upload.existing_empty_hint')}
          />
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
                onResumeFile={async (file) => {
                  await resumeServerUpload(upload, file)
                  uploadsQuery.reload()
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

      <FolderRescanPreviewDialog
        preview={folderPreview}
        onCancel={() => setFolderPreview(null)}
        onConfirm={() => {
          if (!folderPreview) return
          const chosen = folderPreview
          setFolderPreview(null)
          void addFiles(chosen.changed, serverUploads)
          useUi.getState().toast({
            title: musicText('music.upload.folder_summary', { added: chosen.changed.length, skipped: chosen.unchangedCount }),
            tone: chosen.changed.length > 0 ? 'success' : 'default',
          })
        }}
      />

      {uploading && (
        <p role="status" className="sr-only">
          {musicText('music.upload.uploading_status')}
        </p>
      )}
    </MusicPageBody>
  )
}
