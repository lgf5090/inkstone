import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { cn } from '../../lib/cn'
import type { NavColumns, NavLayout, NavLink } from '@shared/nav/model'
import { NAV_CARD_MIN_WIDTH } from './nav-app-support'

const VIRTUAL_THRESHOLD = 150
const MIN_CARD_WIDTH = NAV_CARD_MIN_WIDTH
const OVERSCAN_ROWS = 2
const CARD_DETAILED_ROW_HEIGHT = 86
const CARD_SIMPLE_ROW_HEIGHT = 56
const SORTING_ROW_HEIGHT = 30

export interface NavGridRange {
  start: number
  end: number
  total: number
}

export function navGridRange(offsets: readonly number[], top: number, height: number, overscan = OVERSCAN_ROWS): NavGridRange {
  const count = Math.max(0, offsets.length - 1)
  if (!count) return { start: 0, end: 0, total: 0 }
  const find = (value: number): number => {
    let low = 0
    let high = count
    while (low < high) {
      const middle = Math.floor((low + high) / 2)
      if ((offsets[middle] ?? 0) <= value) low = middle + 1
      else high = middle
    }
    return Math.max(0, low - 1)
  }
  const start = Math.max(0, find(Math.max(0, top)) - overscan)
  const end = Math.min(count, find(Math.max(0, top) + Math.max(0, height)) + overscan + 1)
  return { start, end, total: offsets[count] ?? 0 }
}

export function navGridOffsets(rowCount: number, measurements: ReadonlyMap<number, number>, estimatedRow: number, gap: number): number[] {
  const values = new Array<number>(rowCount + 1)
  values[0] = 0
  for (let row = 0; row < rowCount; row++) values[row + 1] = values[row]! + (measurements.get(row) ?? estimatedRow) + gap
  return values
}

export function navGridViewport(node: { top: number; bottom?: number }, root: { top: number; bottom?: number }): { top: number; height: number } {
  const rootBottom = Number.isFinite(root.bottom) ? root.bottom! : root.top
  const nodeBottom = Number.isFinite(node.bottom) ? node.bottom! : node.top
  const visibleTop = Math.max(root.top, node.top)
  const visibleBottom = Math.min(rootBottom, nodeBottom)
  return { top: Math.max(0, root.top - node.top), height: Math.max(0, visibleBottom - visibleTop) }
}

interface NavLinkGridProps {
  links: NavLink[]
  detailed: boolean
  sorting: boolean
  layout: NavLayout
  columns: NavColumns
  resetKey: string
  label?: string
  scrollRootRef: RefObject<HTMLElement | null>
  renderLink: (link: NavLink, virtualized: boolean) => ReactNode
}

export function NavLinkGrid({ links, detailed, sorting, layout, columns: preferredColumns, resetKey, label, scrollRootRef, renderLink }: NavLinkGridProps) {
  const gridRef = useRef<HTMLDivElement>(null)
  const [columns, setColumns] = useState(layout === 'list' ? 1 : preferredColumns === 'auto' ? 1 : preferredColumns)
  const [viewport, setViewport] = useState({ top: 0, height: 0 })
  const [measurements, setMeasurements] = useState<Map<number, number>>(() => new Map())
  const advancedFocusRow = useRef<number | null>(null)
  const rowObserverRef = useRef<ResizeObserver | null>(null)
  const observedRowsRef = useRef<Set<HTMLElement>>(new Set())
  const virtualized = links.length > VIRTUAL_THRESHOLD
  const gap = detailed ? 12 : 8
  const estimatedRow = (detailed ? CARD_DETAILED_ROW_HEIGHT : CARD_SIMPLE_ROW_HEIGHT) + (sorting ? SORTING_ROW_HEIGHT : 0)

  useEffect(() => {
    const node = gridRef.current
    const root = scrollRootRef.current
    if (!node || !root) return
    const measureColumns = (): void => {
      const width = node.clientWidth
      const fitted = Math.max(1, Math.floor((width + gap) / (MIN_CARD_WIDTH + gap)))
      setColumns(layout === 'list' ? 1 : preferredColumns === 'auto' ? fitted : Math.min(preferredColumns, fitted))
    }
    const measureViewport = (): void => {
      const measured = navGridViewport(node.getBoundingClientRect(), root.getBoundingClientRect())
      const height = measured.height > 0 ? measured.height : root.clientHeight
      setViewport((current) => current.top === measured.top && current.height === height ? current : { top: measured.top, height })
    }
    const update = (): void => {
      measureColumns()
      if (virtualized) measureViewport()
    }
    let frame: number | null = null
    const scheduleViewport = (): void => {
      if (frame !== null) return
      frame = window.requestAnimationFrame(() => {
        frame = null
        measureViewport()
      })
    }
    update()
    if (virtualized) root.addEventListener('scroll', scheduleViewport, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(node)
    observer?.observe(root)
    window.addEventListener('resize', update)
    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame)
      if (virtualized) root.removeEventListener('scroll', scheduleViewport)
      observer?.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [scrollRootRef, gap, links.length, resetKey, layout, preferredColumns, virtualized])

  useLayoutEffect(() => { setMeasurements(new Map()) }, [resetKey, detailed, sorting, columns])

  const rowCount = Math.ceil(links.length / columns)
  const offsets = useMemo(() => navGridOffsets(rowCount, measurements, estimatedRow, gap), [rowCount, measurements, estimatedRow, gap])
  const range = useMemo(() => viewport.height > 0
    ? navGridRange(offsets, viewport.top, viewport.height)
    : { start: 0, end: Math.min(rowCount, 12), total: offsets[rowCount] ?? 0 }, [offsets, viewport, rowCount])

  useLayoutEffect(() => { advancedFocusRow.current = null }, [range.start, range.end])

  useLayoutEffect(() => {
    const node = gridRef.current
    if (!virtualized || !node || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const changes = new Map<number, number>()
      for (const entry of entries) {
        const target = entry.target as HTMLElement
        const row = Number(target.dataset.navGridRow)
        const height = Math.ceil(entry.borderBoxSize?.[0]?.blockSize ?? target.getBoundingClientRect().height)
        if (Number.isInteger(row) && height > 0) changes.set(row, height)
      }
      if (!changes.size) return
      setMeasurements((current) => {
        let changed = false
        const next = new Map(current)
        for (const [row, height] of changes) {
          if (next.get(row) === height) continue
          next.set(row, height)
          changed = true
        }
        return changed ? next : current
      })
    })
    rowObserverRef.current = observer
    return () => {
      observer.disconnect()
      rowObserverRef.current = null
      observedRowsRef.current.clear()
    }
  }, [virtualized, columns])

  useLayoutEffect(() => {
    const observer = rowObserverRef.current
    const node = gridRef.current
    if (!observer || !node) return
    const rendered = new Set(node.querySelectorAll<HTMLElement>('[data-nav-grid-row]'))
    for (const element of observedRowsRef.current) {
      if (rendered.has(element)) continue
      observer.unobserve(element)
      observedRowsRef.current.delete(element)
    }
    for (const element of rendered) {
      if (observedRowsRef.current.has(element)) continue
      observer.observe(element)
      observedRowsRef.current.add(element)
    }
  }, [virtualized, columns, resetKey, links, range.start, range.end])

  function keepFocusVisible(row: number): void {
    const root = scrollRootRef.current
    if (!root || advancedFocusRow.current === row) return
    const forward = row === range.end - 1
    const backward = row === range.start && viewport.top > 0
    if (!forward && !backward) return
    advancedFocusRow.current = row
    // Step relative to the current scroll offset so the grid's position inside the scroll container never shifts the jump.
    const pitch = estimatedRow + gap
    const step = forward ? pitch : -pitch
    root.scrollTop = Math.max(0, root.scrollTop + step)
    setViewport((current) => ({ ...current, top: Math.max(0, current.top + step) }))
  }

  if (!virtualized) {
    const fixedColumns = layout === 'list' || preferredColumns !== 'auto'
    return (
      <div
        ref={gridRef}
        className={cn('grid items-stretch', !fixedColumns && '[grid-template-columns:repeat(auto-fill,minmax(min(100%,220px),1fr))]', detailed ? 'gap-3' : 'gap-2')}
        style={fixedColumns ? { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } : undefined}
      >
        {links.map((link) => renderLink(link, false))}
      </div>
    )
  }

  const rows = []
  for (let row = range.start; row < range.end; row++) {
    const start = row * columns
    const items = links.slice(start, start + columns)
    rows.push(
      <div
        key={items[0]?.id ?? row}
        data-nav-grid-row={row}
        role="row"
        aria-rowindex={row + 1}
        onFocusCapture={() => keepFocusVisible(row)}
        className="absolute inset-x-0 grid items-stretch"
        style={{ top: offsets[row], gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap }}
      >
        {items.map((link) => <div key={link.id} role="gridcell" className="min-w-0">{renderLink(link, true)}</div>)}
      </div>,
    )
  }
  return <div ref={gridRef} role="grid" aria-label={label} aria-rowcount={rowCount} className="relative w-full" style={{ height: Math.max(0, range.total - (rowCount > 0 ? gap : 0)) }}>{rows}</div>
}
