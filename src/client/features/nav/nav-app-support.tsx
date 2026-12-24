/** Shared constants, search matching and sidebar row components for the nav app. */
import { useEffect, useRef } from 'react'
import { AlertCircle, CheckCircle2, ChevronDown, ChevronRight, Lock } from 'lucide-react'
import { queryMatches, type Query } from '../../lib/query-match'
import { t } from '../../lib/i18n'
import { cn } from '../../lib/cn'
import { Button, Badge, IconButton } from '../../components/primitives'
import { linkMatchesQuery, type NavLink } from '@shared/nav/model'
import { NavIcon } from './nav-icons'
export const NAV_WRITE_TOOLS = new Set([
  'nav_create_link',
  'nav_update_link',
  'nav_move_links',
  'nav_rewrite_links',
  'nav_create_category',
  'nav_update_category',
  'nav_sort_links',
  'nav_delete_links',
  'nav_delete_category',
])

export interface SearchSuggestion {
  id: string
  label: string
  kind: 'category' | 'link'
  categoryId: string
  subcategoryId: string | null
  query: string
}

export function restoreMoveFocus(linkId: string, direction: -1 | 1, trigger: HTMLButtonElement): void {
  const active = document.activeElement
  // A reader who deliberately tabbed elsewhere during the write keeps their new focus.
  if (active !== document.body && active !== trigger && active?.isConnected) return
  const label = t(direction === -1 ? 'nav.move_up' : 'nav.move_down')
  const card = document.getElementById(`nav-title-${linkId}`)?.closest('article')
  const fallback = [...(card?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
    .find((button) => button.getAttribute('aria-label') === label)
  ;(trigger.isConnected ? trigger : fallback)?.focus()
}

export const SIDEBAR_HIDDEN_PREFIX = 'inkstone.nav.sidebarHidden.'

export const SIDEBAR_WIDTH_PREFIX = 'inkstone.nav.sidebarWidth.'

export const SIDEBAR_MIN_WIDTH = 180

export const SIDEBAR_MAX_WIDTH = 360

export const SIDEBAR_DEFAULT_WIDTH = 228

export const NAV_CARD_MIN_WIDTH = 220

export function cardGridClass(detailed: boolean): string {
  return cn('grid items-stretch [grid-template-columns:repeat(auto-fill,minmax(min(100%,220px),1fr))]', detailed ? 'gap-3' : 'gap-2')
}

export function sidebarHiddenKey(userId: string): string {
  return `${SIDEBAR_HIDDEN_PREFIX}${userId}`
}

export function sidebarWidthKey(userId: string): string {
  return `${SIDEBAR_WIDTH_PREFIX}${userId}`
}

export function clampSidebarWidth(value: number): number {
  return Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, value)))
}

export function readSidebarWidth(userId: string): number {
  if (typeof window === 'undefined' || !userId) return SIDEBAR_DEFAULT_WIDTH
  try {
    const stored = Number(window.localStorage.getItem(sidebarWidthKey(userId)))
    return Number.isFinite(stored) && stored > 0 ? clampSidebarWidth(stored) : SIDEBAR_DEFAULT_WIDTH
  } catch (error) {
    console.warn('[inkstone] Navigation sidebar width could not be read:', error)
    return SIDEBAR_DEFAULT_WIDTH
  }
}

export function readSidebarHidden(userId: string): boolean {
  if (typeof window === 'undefined' || !userId) return false
  try {
    return window.localStorage.getItem(sidebarHiddenKey(userId)) === '1'
  } catch (error) {
    console.warn('[inkstone] Navigation sidebar preference could not be read:', error)
    return false
  }
}

export function createMatcher(query: Query): (link: NavLink) => boolean {
  const text = query.text.trim()
  if (!text) return () => true
  if (query.error) return () => false
  if (query.pattern) {
    return (link) => {
      query.pattern!.lastIndex = 0
      return query.pattern!.test(link.title) || query.pattern!.test(link.description ?? '') || query.pattern!.test(link.url)
    }
  }
  return (link) => queryMatches(query, link.title) !== null || linkMatchesQuery(link, text)
}

export function SyncBadge({ status }: { status: 'idle' | 'saving' | 'saved' | 'error' }) {
  if (status === 'idle') return null
  return (
    <span role="status" aria-live="polite" aria-atomic="true" className={cn('inline-flex items-center gap-1 text-[length:var(--text-10-5)]', status === 'error' ? 'text-[var(--danger)]' : status === 'saved' ? 'text-[var(--success)]' : 'text-[var(--text-tertiary)]')}>
      {status === 'saved' ? <CheckCircle2 size={12} aria-hidden="true" /> : status === 'error' ? <AlertCircle size={12} aria-hidden="true" /> : <span className="size-2 animate-pulse rounded-full bg-current" aria-hidden="true" />}
      <span className="sr-only sm:not-sr-only">{status === 'saving' ? t('nav.sync.saving') : status === 'saved' ? t('nav.sync.saved') : t('nav.sync.error')}</span>
    </span>
  )
}

export function SectionTitle({ icon, title, count, action }: { icon: React.ReactNode; title: string; count: number; action?: React.ReactNode }) {
  return (
    <div className="mb-2 flex items-center justify-between gap-2">
      <div className="flex items-center gap-1.5">
        <span className="text-[var(--text-tertiary)]">{icon}</span>
        <h3 className="text-[length:var(--text-12-5)] font-semibold text-[var(--text-primary)]">{title}</h3>
        <Badge tone="neutral">{count}</Badge>
      </div>
      {action}
    </div>
  )
}

export interface CategoryRowProps {
  label: string
  icon: string
  count: number | null
  active: boolean
  locked: boolean
  small?: boolean
  expanded?: boolean
  hasChildren?: boolean
  onSelect: () => void
  onToggle?: () => void
  onContextMenu?: (event: React.MouseEvent) => void
  onMenuAt?: (point: { x: number; y: number }) => void
  onDragOver?: (event: React.DragEvent) => void
  onDropLink?: (event: React.DragEvent) => void
}

export const LONG_PRESS_MS = 480

export function CategoryRow({ label, icon, count, active, locked, small, expanded, hasChildren, onSelect, onToggle, onContextMenu, onMenuAt, onDragOver, onDropLink }: CategoryRowProps) {
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null)
  const suppressed = useRef(false)

  function endPress(): void {
    if (!press.current) return
    clearTimeout(press.current.timer)
    press.current = null
  }

  function beginPress(event: React.PointerEvent): void {
    if (event.pointerType === 'mouse' || !onMenuAt) return
    const { clientX: x, clientY: y } = event
    suppressed.current = false
    press.current = {
      x,
      y,
      timer: setTimeout(() => {
        press.current = null
        suppressed.current = true
        onMenuAt({ x, y })
      }, LONG_PRESS_MS),
    }
  }

  function movePress(event: React.PointerEvent): void {
    if (!press.current) return
    if (Math.abs(event.clientX - press.current.x) > 8 || Math.abs(event.clientY - press.current.y) > 8) endPress()
  }

  useEffect(() => () => {
    if (press.current) clearTimeout(press.current.timer)
  }, [])

  return (
    <div
      onContextMenu={onContextMenu}
      onDragOver={onDragOver}
      onDrop={onDropLink}
      className={cn('flex items-center gap-0.5 rounded-[var(--r-sm)]', active ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]')}
    >
      {!small && (
        <span className="flex size-[var(--nav-category-arrow-slot)] shrink-0 items-center justify-center">
          {hasChildren ? (
            <IconButton size="xs" label={t(expanded ? 'nav.category.collapse_named' : 'nav.category.expand_named', { name: label })} onClick={onToggle} aria-expanded={expanded}>
              {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </IconButton>
          ) : null}
        </span>
      )}
      <Button
        variant="ghost"
        size="sm"
        onClick={() => { if (suppressed.current) { suppressed.current = false; return } onSelect() }}
        onKeyDown={(event) => {
          if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
          event.preventDefault()
          const rect = event.currentTarget.getBoundingClientRect()
          onMenuAt?.({ x: rect.left + 12, y: rect.bottom - 2 })
        }}
        onPointerDown={beginPress}
        onPointerMove={movePress}
        onPointerUp={endPress}
        onPointerCancel={endPress}
        onPointerLeave={endPress}
        aria-current={active ? 'page' : undefined}
        className={cn('flex min-h-11 min-w-0 flex-1 items-center justify-start gap-1.5 px-0 py-2 pr-1 text-left [&>span]:w-full md:min-h-0 md:px-0 md:py-1.5', small ? 'pl-2 text-[length:var(--text-11-5)]' : 'text-[length:var(--text-12)]')}
      >
        <NavIcon name={icon} size={small ? 13 : 15} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {locked && <Lock size={11} className="shrink-0 text-[var(--warning)]" aria-label={t('nav.locked')} role="img" />}
        <span className={cn('shrink-0 text-[length:var(--text-10)]', active ? 'text-[var(--accent-on-soft)]' : 'text-[var(--text-quaternary)]')}>{count === null ? <span aria-hidden="true">—</span> : count}</span>
      </Button>
    </div>
  )
}
