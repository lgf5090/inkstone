/** Shared types, constants, lazy Markdown, and status placeholder components for the cloud drive files page. */
import { lazy, type RefObject } from 'react'
import { AlertTriangle, FolderOpen, Upload } from 'lucide-react'
import { type CloudDriveEntry } from '@shared/clouddrive/model'
import { t } from '../../../lib/i18n'
import { Button } from '../../../components/primitives'
import './files.css'
/**
 * The folder note is rendered with the Markdown stack, which drags the whole note renderer in.
 * Most folders have no note at all, so the module is fetched when a note exists rather than when the
 * drive opens.
 */
export const MarkdownBody = lazy(() => import("@/features/preview/MarkdownBody").then((module) => ({ default: module.MarkdownBody })))

/** The private `dataTransfer` type that marks an in-app move, as opposed to a file dropped from the OS. */
export const DRAG_MIME = 'application/x-inkstone-clouddrive'

/** The chip a long-press drag carries: a name that fits, and how many more rows ride with it. */
export const DRAG_LABEL_MAX = 28

export interface PreviewContext {
  entries: CloudDriveEntry[]
  index: number
}

export interface SwallowedTapClick {
  timeStamp: number
  clientX: number
  clientY: number
  target: EventTarget | null
}

const TAP_CLICK_WINDOW_MS = 400
const TAP_CLICK_SLOP_PX = 8

export function isMatchingTapClick(
  tap: SwallowedTapClick,
  click: { timeStamp: number; clientX: number; clientY: number; target: EventTarget | null },
): boolean {
  const elapsed = click.timeStamp - tap.timeStamp
  const distance = Math.hypot(click.clientX - tap.clientX, click.clientY - tap.clientY)
  const sameTarget = tap.target instanceof Node && click.target instanceof Node
    && (tap.target === click.target || tap.target.contains(click.target))
  return sameTarget && elapsed >= 0 && elapsed < TAP_CLICK_WINDOW_MS && distance < TAP_CLICK_SLOP_PX
}

export interface FilesPageProps {
  mountId: string
  mountName?: string
  path: string
  onNavigate(path: string): void
  onNavigateMount?(mountId: string, path: string): void
  readOnly?: boolean
  external?: boolean
  folderSummary?: boolean
  /** Opens the preview/Quick Look surface. The shell owns the renderer. */
  onPreview?(entry: CloudDriveEntry, context?: PreviewContext): void
}

export type ViewMode = 'icon' | 'list' | 'gallery'

export type DialogState =
  | { kind: 'mkdir' }
  | { kind: 'createFile' }
  | { kind: 'rename'; entry: CloudDriveEntry }
  | { kind: 'renameBatch' }
  | { kind: 'move'; ids: string[]; initialPath: string; entries: CloudDriveEntry[] }
  | { kind: 'transfer'; mode: 'copy' | 'move'; ids: string[]; initialPath: string; entries: CloudDriveEntry[] }
  | { kind: 'delete'; ids: string[]; entries: CloudDriveEntry[] }
  | { kind: 'share'; entries: CloudDriveEntry[] }
  | { kind: 'versions'; entry: CloudDriveEntry }
  | { kind: 'remoteUpload' }
  | null

export function LoadingSkeleton() {
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-1 p-3">
      <span className="sr-only">{t('clouddrive.loading')}</span>
      {Array.from({ length: 8 }, (_, index) => (
        <div key={index} className="flex items-center gap-3 rounded-[var(--r-sm)] px-2" style={{ height: 'var(--cd-row-height)' }}>
          <span className="size-4 animate-pulse rounded-[var(--r-sm)] bg-[var(--bg-hover)]" />
          <span className="h-3 w-1/3 animate-pulse rounded-full bg-[var(--bg-hover)]" />
          <span className="ml-auto h-3 w-16 animate-pulse rounded-full bg-[var(--bg-hover)]" />
        </div>
      ))}
    </div>
  )
}

export function ErrorState({ message, onRetry }: { message: string | null; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <AlertTriangle size={24} className="text-[var(--danger)]" aria-hidden="true" />
      <p className="text-[length:var(--text-13)] text-[var(--text-secondary)]">{t('clouddrive.failed')}</p>
      {message && <p className="max-w-[420px] text-[length:var(--text-11)] text-[var(--text-tertiary)]">{message}</p>}
      <Button variant="secondary" onClick={onRetry}>{t('clouddrive.retry')}</Button>
    </div>
  )
}

export function EmptyState({
  emptyRef,
  searching,
  writable,
  onClearSearch,
  onUpload,
}: {
  emptyRef?: RefObject<HTMLDivElement | null>
  searching: boolean
  writable: boolean
  onClearSearch: () => void
  onUpload: () => void
}) {
  return (
    <div ref={emptyRef} tabIndex={-1} className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
      <FolderOpen size={26} className="text-[var(--text-tertiary)]" aria-hidden="true" />
      <p className="text-[length:var(--text-13)] text-[var(--text-secondary)]">
        {searching ? t('clouddrive.empty.search') : t('clouddrive.empty.folder')}
      </p>
      {searching
        ? <Button size="sm" variant="secondary" onClick={onClearSearch}>{t('clouddrive.search.clear')}</Button>
        : writable && (
          <>
            <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('clouddrive.empty.upload_hint')}</p>
            <Button size="sm" variant="secondary" icon={<Upload size={13} />} onClick={onUpload}>{t('clouddrive.toolbar.upload')}</Button>
          </>
        )}
    </div>
  )
}
