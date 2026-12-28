import { useState, type ReactElement } from 'react'
import { ChevronDown, ChevronUp, Pause, Play, Trash2, Upload, X } from 'lucide-react'
import { formatBytes } from '@shared/music/format'
import { Button } from '../../../components/primitives'
import { navigateToAddress } from '../../../lib/app-history'
import { musicText } from './labels'
import { cloudUploadSummary, computeUploadEtaSeconds, useMusicCloudUploads } from '../store/cloud-uploads'
import { isQueueItemBusy, useMusicUploads } from '../store/uploads'

/**
 * Floating cloud upload queue shown on every music screen. It renders the app-wide upload store, so
 * browsing folders or opening the upload manager never interrupts a running transfer.
 */
export function CloudUploadPanel(): ReactElement | null {
  const tasks = useMusicCloudUploads((state) => state.tasks)
  const cancel = useMusicCloudUploads((state) => state.cancel)
  const cancelAll = useMusicCloudUploads((state) => state.cancelAll)
  const retry = useMusicCloudUploads((state) => state.retry)
  const remove = useMusicCloudUploads((state) => state.remove)
  const clearFinished = useMusicCloudUploads((state) => state.clearFinished)
  const paused = useMusicCloudUploads((state) => state.paused)
  const pauseAll = useMusicCloudUploads((state) => state.pauseAll)
  const resumeAll = useMusicCloudUploads((state) => state.resumeAll)
  const localItems = useMusicUploads((state) => state.items)
  const localActive = localItems.filter((item) => isQueueItemBusy(item) || item.status === 'ready').length
  const [collapsed, setCollapsed] = useState(false)
  if (tasks.length === 0 && localActive === 0) return null

  const summary = cloudUploadSummary(tasks)
  const percent = summary.size > 0 ? Math.min(100, Math.round((summary.loaded / summary.size) * 100)) : 0
  const finished = summary.total - tasks.filter((task) => task.status === 'queued' || task.status === 'uploading').length

  return (
    <section
      aria-label={musicText('music.cloud.upload_panel_title')}
      className="fixed bottom-24 right-4 z-[var(--z-toast)] flex max-h-[420px] w-[min(360px,calc(100vw-2rem))] flex-col rounded-[var(--r-lg)] border border-[var(--border-default)] bg-[var(--bg-overlay)] shadow-[var(--shadow-modal)]"
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
        <Upload size={14} aria-hidden="true" className="shrink-0 text-[var(--accent)]" />
        <p className="min-w-0 flex-1 truncate text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">
          {musicText('music.cloud.upload_panel_summary', { done: finished, total: summary.total })}
          {localActive > 0 ? ` · ${musicText('music.upload.local_queue_active', { count: localActive })}` : ''}
        </p>
        {(summary.total - finished > 0) && (
          <button
            type="button"
            aria-label={musicText(paused ? 'music.cloud.upload_panel_resume' : 'music.cloud.upload_panel_pause')}
            className="grid h-8 w-8 place-items-center rounded-[var(--r-sm)] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            onClick={() => (paused ? resumeAll() : pauseAll())}
          >
            {paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
          </button>
        )}
        <button
          type="button"
          aria-label={musicText(collapsed ? 'music.cloud.upload_panel_expand' : 'music.cloud.upload_panel_collapse')}
          aria-expanded={!collapsed}
          className="grid h-8 w-8 place-items-center rounded-[var(--r-sm)] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          onClick={() => setCollapsed((value) => !value)}
        >
          {collapsed ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
        </button>
        <button
          type="button"
          aria-label={musicText('music.cloud.upload_panel_close')}
          className="grid h-8 w-8 place-items-center rounded-[var(--r-sm)] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          onClick={clearFinished}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </header>

      <div className="shrink-0 px-3 py-2">
        <progress
          aria-label={musicText('music.cloud.upload_panel_progress')}
          value={summary.loaded}
          max={Math.max(1, summary.size)}
          className="h-1.5 w-full overflow-hidden rounded-full accent-[var(--accent)]"
        />
        <p className="mt-1 flex items-center justify-between text-[length:var(--text-11)] tabular-nums text-[var(--text-tertiary)]">
          <span>{musicText('music.cloud.upload_panel_bytes', { loaded: formatBytes(summary.loaded), size: formatBytes(summary.size) })}</span>
          <span>
            {summary.speedBps > 0 ? `${formatBytes(summary.speedBps)}/s · ` : ''}
            {percent}%
          </span>
        </p>
      </div>

      {!collapsed && (
        <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {tasks.map((task) => {
            const itemPercent = task.size > 0 ? Math.min(100, Math.round((task.loaded / task.size) * 100)) : 0
            const active = task.status === 'queued' || task.status === 'uploading'
            return (
              <li key={task.id} className="flex items-start gap-2 rounded-[var(--r-sm)] px-1.5 py-2 hover:bg-[var(--bg-hover)]">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[length:var(--text-12)] text-[var(--text-primary)]" title={task.name}>{task.name}</p>
                  <p className="truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                    {task.targetLabel} · {task.status === 'uploading'
                      ? `${itemPercent}% · ${formatBytes(task.size)}${task.speedBps > 0 ? ` · ${formatBytes(task.speedBps)}/s` : ''}${computeUploadEtaSeconds(task.size, task.loaded, task.speedBps) !== null ? ` · ${musicText('music.upload.eta_short', { seconds: computeUploadEtaSeconds(task.size, task.loaded, task.speedBps) ?? 0 })}` : ''}`
                      : task.status === 'done'
                        ? musicText('music.upload.status.done')
                        : task.status === 'failed'
                          ? musicText('music.cloud.upload_panel_failed')
                          : task.status === 'cancelled'
                            ? musicText('music.cloud.upload_panel_cancelled')
                            : musicText('music.cloud.upload_panel_queued')}
                  </p>
                  {task.status === 'failed' && task.error && (
                    <p className="mt-0.5 break-words text-[length:var(--text-11)] text-[var(--text-danger)]">
                      {task.error}{task.errorCode ? ` [${task.errorCode}]` : ''}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 items-center">
                  {active ? (
                    <button
                      type="button"
                      aria-label={musicText('music.cloud.upload_panel_cancel_item', { name: task.name })}
                      className="grid h-8 w-8 place-items-center rounded-[var(--r-sm)] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                      onClick={() => cancel(task.id)}
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  ) : (
                    <>
                      {(task.status === 'failed' || task.status === 'cancelled') && (
                        <button
                          type="button"
                          aria-label={musicText('music.cloud.upload_panel_retry_item', { name: task.name })}
                          className="grid h-8 w-8 place-items-center rounded-[var(--r-sm)] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                          onClick={() => retry(task.id)}
                        >
                          <Upload size={13} aria-hidden="true" />
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={musicText('music.cloud.upload_panel_remove_item', { name: task.name })}
                        className="grid h-8 w-8 place-items-center rounded-[var(--r-sm)] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                        onClick={() => remove(task.id)}
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}

      <footer className="flex shrink-0 flex-wrap items-center gap-1 border-t border-[var(--border-subtle)] px-3 py-2">
        {summary.active && (
          <Button size="sm" variant="ghost" onClick={cancelAll}>{musicText('music.cloud.upload_panel_cancel_all')}</Button>
        )}
        {finished > 0 && (
          <Button size="sm" variant="ghost" onClick={clearFinished}>{musicText('music.cloud.upload_panel_clear')}</Button>
        )}
        <span className="flex-1" />
        <Button size="sm" variant="secondary" onClick={() => navigateToAddress('/music/uploads')}>
          {musicText('music.cloud.manage_uploads')}
        </Button>
      </footer>
    </section>
  )
}