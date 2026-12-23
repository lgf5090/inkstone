/** Icon app shared constants, byte formatting, and grid skeleton. */
import type { IconBootstrap } from '@shared/development/icons/types'
import { DEVELOPMENT_ICONS_SCHEMA_VERSIONS } from '@shared/development/icons/limits'
import { t } from '../../../lib/i18n'
import { Skeleton } from '../../../components/feedback'
import { type BrowseState, type IconDensity } from './lib/browse'
export const GAP = 8

export const CARD_CAPTION = 64

export const DENSITY_MIN: Record<IconDensity, number> = { small: 80, medium: 96, large: 128 }

export const LIST_ROW = 52

export const TABLE_ROW = 44

export function message(error: unknown): string {
  return error instanceof Error ? error.message : t('development.icons.grid.error')
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export const EMPTY_BOOTSTRAP: IconBootstrap = {
  collections: [],
  tags: [],
  counts: { all: 0, favorites: 0, pinned: 0, recent: 0, uncategorized: 0, collections: {}, tags: {}, formats: {}, styles: {}, colorModes: {} },
  settings: { quotaBytes: 0, maxSvgBytes: 0, maxRasterBytes: 0, maxDimension: 0, batchLimit: 0, zipLimitBytes: 0, zipLimitEntries: 0 },
  limits: { hardQuotaBytes: 0, hardMaxSvgBytes: 0, hardMaxRasterBytes: 0, hardMaxDimension: 0, hardBatchLimit: 0, hardZipLimitBytes: 0, hardZipLimitEntries: 0 },
  usage: { usedBytes: 0, quotaBytes: 0, assetsBytes: 0, outputsBytes: 0, exportsBytes: 0, overQuota: false },
  isOwner: false,
  schemaVersions: [...DEVELOPMENT_ICONS_SCHEMA_VERSIONS],
}

export function GridSkeleton({ view, cols, cardHeight }: { view: BrowseState['view']; cols: number; cardHeight: number }) {
  if (view === 'table') {
    return <div className="space-y-1">{Array.from({ length: 14 }).map((_, index) => <Skeleton key={index} className="h-9 rounded-[var(--r-sm)]" />)}</div>
  }
  if (view === 'list') {
    return <div className="space-y-1">{Array.from({ length: 12 }).map((_, index) => <Skeleton key={index} className="h-11 rounded-[var(--r-sm)]" />)}</div>
  }
  return (
    <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
      {Array.from({ length: Math.max(12, cols * 3) }).map((_, index) => <Skeleton key={index} className="rounded-[var(--r-md)]" style={{ height: cardHeight }} />)}
    </div>
  )
}

export function triggerDownload(url: string, filename?: string): void {
  const anchor = document.createElement('a')
  anchor.href = url
  if (filename) anchor.download = filename
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
}
