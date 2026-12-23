/**
 * A slim map of where the changes sit in a document.
 *
 * Each hunk is a tick proportional to its first changed row, so a long file shows at a glance
 * whether the changes are clustered at the top or scattered; clicking a tick jumps there.
 */
import { hunkFirstChangedRowIndex } from '@shared/tools/compare/engine'
import type { TextDiffResult } from '@shared/tools/compare/types'
import { cn } from '../../../../lib/cn'
import { t } from '../../../../lib/i18n'

export function DiffMap({
  diff,
  hunkIndex,
  onSelect,
}: {
  diff: TextDiffResult
  hunkIndex: number
  onSelect: (index: number) => void
}) {
  if (!diff.hunks.length) return null
  const total = Math.max(1, diff.rows.length)
  return (
    <div
      role="group"
      aria-label={t('tools.compare.text.diff_map')}
      className="relative h-3 w-full overflow-hidden rounded-full bg-[var(--bg-sunken)] ring-1 ring-inset ring-[var(--border-subtle)]"
    >
      {diff.hunks.map((hunk) => {
        const row = hunkFirstChangedRowIndex(diff, hunk.index) ?? hunk.rowStart
        const left = Math.min(98, (row / total) * 100)
        const label = t('tools.compare.text.hunk_summary', { index: String(hunk.index + 1), total: String(diff.hunks.length) })
        return (
          <button
            key={hunk.index}
            type="button"
            title={label}
            aria-label={label}
            aria-current={hunk.index === hunkIndex ? 'true' : undefined}
            onClick={() => onSelect(hunk.index)}
            style={{ left: `${left}%` }}
            className={cn(
              'absolute top-0 h-full w-[3px] rounded-full transition-opacity',
              hunk.index === hunkIndex ? 'bg-[var(--accent)] opacity-100' : 'bg-[var(--warning)] opacity-70 hover:opacity-100',
            )}
          />
        )
      })}
    </div>
  )
}