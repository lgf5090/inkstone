/**
 * The aligned rows for a comparison too large for the merge view.
 *
 * `@codemirror/merge` turns its scroller into the page so both sides align, which means it renders
 * the whole document. That is fine for a file a person reads and wrong for a hundred thousand
 * lines, so past the threshold the rows are drawn as a windowed list: only the rows inside the
 * viewport (and a little either side) exist in the DOM, and scrolling stays smooth. With wrapping
 * on, row heights vary and a prefix-sum offset table answers both the visible window and scrolling.
 */
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react'
import { cn } from '../../../../lib/cn'
import type { DiffRow } from '@shared/tools/compare/types'

const ROW_HEIGHT = 21
const WRAP_LINE_HEIGHT = 18
const OVERSCAN = 12

export interface VirtualDiffViewHandle {
  /** Scrolls a row into the middle of the viewport. */
  jumpToRow: (index: number) => void
  /** Marks every differing row and scrolls to the first one. */
  selectAllDiffs: () => void
}

export interface VirtualDiffViewProps {
  rows: readonly DiffRow[]
  label: string
  leftLabel: string
  rightLabel: string
  /** A row the keyboard just jumped to; the list scrolls so it sits in the middle. */
  focusIndex?: number | null
  wrap?: boolean
  narrow?: boolean
  ref?: Ref<VirtualDiffViewHandle>
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function lowerBound(offsets: readonly number[], value: number): number {
  let low = 0
  let high = offsets.length - 1
  while (low < high) {
    const mid = (low + high) >> 1
    if (offsets[mid]! < value) low = mid + 1
    else high = mid
  }
  return low
}

export function VirtualDiffView({ rows, label, leftLabel, rightLabel, focusIndex, wrap = false, narrow = false, ref }: VirtualDiffViewProps) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [viewport, setViewport] = useState({ start: 0, end: Math.min(rows.length, 80) })
  const [selectedAll, setSelectedAll] = useState(false)

  const total = rows.length
  const baseHeight = narrow ? ROW_HEIGHT * 2 : ROW_HEIGHT

  const { offsets, totalHeight } = useMemo(() => {
    if (!wrap) {
      const next = new Array<number>(total + 1)
      for (let index = 0; index <= total; index++) next[index] = index * baseHeight
      return { offsets: next, totalHeight: total * baseHeight }
    }
    const next = new Array<number>(total + 1)
    next[0] = 0
    // Rough character capacity of one line at a typical container width; good enough for layout.
    const charsPerLine = narrow ? 54 : 110
    for (let index = 0; index < total; index++) {
      const row = rows[index]!
      const leftLines = Math.max(1, Math.ceil((row.leftText.length || 1) / charsPerLine))
      const rightLines = Math.max(1, Math.ceil((row.rightText.length || 1) / charsPerLine))
      const lines = narrow ? leftLines + rightLines : Math.max(leftLines, rightLines)
      next[index + 1] = next[index]! + Math.max(baseHeight, lines * WRAP_LINE_HEIGHT + 4)
    }
    return { offsets: next, totalHeight: next[total]! }
  }, [rows, total, wrap, narrow, baseHeight])

  const rowTop = useCallback((index: number): number => offsets[index] ?? index * baseHeight, [offsets, baseHeight])
  const rowHeight = useCallback((index: number): number => (offsets[index + 1] ?? 0) - (offsets[index] ?? 0), [offsets])

  const update = useMemo(() => () => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const top = scroller.scrollTop
    const bottom = top + scroller.clientHeight
    let start: number
    let end: number
    if (wrap) {
      start = Math.max(0, lowerBound(offsets, top) - 1 - OVERSCAN)
      end = Math.min(total, lowerBound(offsets, bottom) + OVERSCAN)
    } else {
      start = Math.max(0, Math.floor(top / baseHeight) - OVERSCAN)
      const visible = Math.ceil(scroller.clientHeight / baseHeight) + OVERSCAN * 2
      end = Math.min(total, start + visible)
    }
    setViewport((current) => (current.start === start && current.end === end ? current : { start, end }))
  }, [offsets, total, wrap, baseHeight])

  useEffect(() => {
    update()
    const scroller = scrollerRef.current
    if (!scroller) return
    const listener = () => update()
    scroller.addEventListener('scroll', listener, { passive: true })
    const observer = new ResizeObserver(listener)
    observer.observe(scroller)
    return () => {
      scroller.removeEventListener('scroll', listener)
      observer.disconnect()
    }
  }, [update])

  const scrollToRow = useCallback((index: number) => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const top = rowTop(index)
    const height = rowHeight(index)
    const target = Math.max(0, top - (scroller.clientHeight - height) / 2)
    scroller.scrollTo({ top: target, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
  }, [rowTop, rowHeight])

  useEffect(() => {
    if (focusIndex === null || focusIndex === undefined) return
    scrollToRow(focusIndex)
  }, [focusIndex, scrollToRow])

  useEffect(() => {
    setSelectedAll(false)
  }, [rows])

  useImperativeHandle(ref, () => ({
    jumpToRow: (index) => {
      if (index >= 0 && index < total) scrollToRow(index)
    },
    selectAllDiffs: () => {
      setSelectedAll(true)
      const first = rows.findIndex((row) => row.kind !== 'same')
      if (first >= 0) scrollToRow(first)
    },
  }), [rows, total, scrollToRow])

  return (
    <div
      ref={scrollerRef}
      role="region"
      aria-label={label}
      tabIndex={0}
      data-testid="compare-virtual-diff"
      className="h-full min-h-0 w-full overflow-auto rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] font-mono text-[length:var(--text-12)]"
    >
      <div className={cn('sticky top-0 z-10 grid border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] text-[length:var(--text-11)] font-semibold text-[var(--text-secondary)]', narrow ? 'grid-cols-1' : 'grid-cols-2')}>
        <span className="px-2 py-1 [overflow-wrap:anywhere] border-r border-[var(--border-subtle)]">{leftLabel}</span>
        <span className="px-2 py-1 [overflow-wrap:anywhere]">{rightLabel}</span>
      </div>
      <div className="relative" style={{ height: totalHeight }}>
        {rows.slice(viewport.start, viewport.end).map((row, offset) => {
          const index = viewport.start + offset
          const active = (selectedAll && row.kind !== 'same') || index === focusIndex
          return (
            <div
              key={index}
              className={cn(
                'absolute inset-x-0 grid',
                narrow ? 'grid-cols-1' : 'grid-cols-2',
                row.kind === 'changed' && 'bg-[var(--accent-soft)]/40',
                row.kind === 'added' && 'bg-[color-mix(in_srgb,var(--success)_12%,transparent)]',
                row.kind === 'removed' && 'bg-[color-mix(in_srgb,var(--danger)_12%,transparent)]',
                active && 'outline outline-1 -outline-offset-1 outline-[var(--accent)]',
              )}
              style={{ top: rowTop(index), height: rowHeight(index) }}
            >
              <DiffCell number={row.leftNo} text={row.leftText} tone={row.kind === 'removed' || row.kind === 'changed' ? 'left' : 'plain'} wrap={wrap} />
              <DiffCell number={row.rightNo} text={row.rightText} tone={row.kind === 'added' || row.kind === 'changed' ? 'right' : 'plain'} wrap={wrap} />
            </div>
          )
        })}
      </div>
    </div>
  )
}

function DiffCell({ number, text, tone, wrap }: { number: number | null; text: string; tone: 'left' | 'right' | 'plain'; wrap: boolean }) {
  return (
    <div className="flex min-w-0 items-start gap-2 overflow-x-auto border-r border-[var(--border-subtle)] px-2">
      <span aria-hidden="true" className="w-10 shrink-0 select-none text-right text-[var(--text-quaternary)]">
        {number ?? ''}
      </span>
      <span
        title={text}
        className={cn(
          'min-w-0 flex-1 whitespace-pre',
          wrap && 'whitespace-pre-wrap [overflow-wrap:anywhere]',
          tone === 'left' && 'text-[var(--danger)]',
          tone === 'right' && 'text-[var(--success)]',
        )}
      >
        {text}
      </span>
    </div>
  )
}