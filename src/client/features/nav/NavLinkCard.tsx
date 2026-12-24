import { useState } from 'react'
import { AlertTriangle, ArrowDown, ArrowUp, GripVertical, MoreHorizontal, Pencil, Pin, Trash2 } from 'lucide-react'
import { avatarTint, initialFor, isHttpUrl, type NavLink } from '@shared/nav/model'
import { t, tCount } from '../../lib/i18n'
import { cn } from '../../lib/cn'
import { Badge, IconButton } from '../../components/primitives'
import { Checkbox } from '../../components/form'

const AVATAR_TINT_MIX = 18
const AVATAR_GLYPH_RATIO = 0.38
const CARD_DETAILED_CLASS = 'gap-1 p-3 [contain-intrinsic-size:auto_var(--nav-card-detailed-contain-height)]'
const CARD_SIMPLE_CLASS = 'min-h-[var(--nav-card-simple-min-height)] justify-center p-2.5 [contain-intrinsic-size:auto_var(--nav-card-simple-contain-height)]'

interface CardProps {
  link: NavLink
  detailed: boolean
  openInNewTab?: boolean
  visitCount?: number
  hidePinnedBadge?: boolean
  sorting: boolean
  virtualized?: boolean
  selected?: boolean
  onSelect?: (link: NavLink) => void
  onOpen: (link: NavLink) => void
  onEdit: (link: NavLink) => void
  onDelete: (link: NavLink) => void
  onMenu: (link: NavLink, point: { x: number; y: number }) => void
  onMove: (link: NavLink, direction: -1 | 1, trigger: HTMLButtonElement) => void
  onDropOn: (target: NavLink) => void
  onDragStart?: (link: NavLink) => void
  onDragEnd?: () => void
}

const HEALTH_LABEL_KEYS: Record<string, 'nav.health.broken' | 'nav.health.warning' | 'nav.health.skipped'> = {
  broken: 'nav.health.broken',
  warning: 'nav.health.warning',
  skipped: 'nav.health.skipped',
}

function healthLabelKey(level: string): 'nav.health.broken' | 'nav.health.warning' | 'nav.health.skipped' {
  return HEALTH_LABEL_KEYS[level] ?? 'nav.health.warning'
}

function LinkIcon({ link, size = 40 }: { link: NavLink; size?: number }) {
  const [failedIcon, setFailedIcon] = useState<string | null>(null)
  if (link.icon && failedIcon !== link.icon) {
    return (
      <span className="flex shrink-0 items-center justify-center overflow-hidden rounded-[var(--r-md)] bg-[var(--bg-inset)]" style={{ width: size, height: size }}>
        <img src={link.icon} alt="" width={size * 0.7} height={size * 0.7} loading="lazy" decoding="async" referrerPolicy="no-referrer" className="object-contain" onError={() => setFailedIcon(link.icon)} />
      </span>
    )
  }
  return (
    <span className="flex shrink-0 items-center justify-center rounded-[var(--r-md)] font-semibold text-[var(--text-primary)]" style={{ width: size, height: size, fontSize: size * AVATAR_GLYPH_RATIO, background: `color-mix(in oklab, ${avatarTint(link.title || link.url)} ${AVATAR_TINT_MIX}%, var(--bg-surface))` }} aria-hidden>
      {initialFor(link.title, link.url)}
    </span>
  )
}

export function LinkCard({ link, detailed, openInNewTab = true, visitCount, hidePinnedBadge = false, sorting, virtualized = false, selected, onSelect, onOpen, onEdit, onDelete, onMenu, onMove, onDropOn, onDragStart, onDragEnd }: CardProps) {
  const titleId = `nav-title-${link.id}`
  const anchorProps = isHttpUrl(link.url)
    ? { href: link.url, target: openInNewTab ? '_blank' : undefined, rel: openInNewTab ? 'noopener noreferrer' : undefined }
    : { href: link.url }
  return (
    <article
      draggable
      className={cn(
        'group relative flex min-w-0 flex-col rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] transition-[transform,box-shadow,border-color,background-color] duration-[var(--dur-fast)] hover:-translate-y-0.5 hover:border-[var(--border-default)] hover:bg-[var(--bg-raised)] hover:shadow-[var(--shadow-soft)]',
        !virtualized && '[content-visibility:auto]',
        detailed ? CARD_DETAILED_CLASS : CARD_SIMPLE_CLASS,
        sorting && 'cursor-grab',
      )}
      onContextMenu={(event) => { event.preventDefault(); onMenu(link, { x: event.clientX, y: event.clientY }) }}
      onDragStart={(event) => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', link.id); onDragStart?.(link) }}
      onDragEnd={() => onDragEnd?.()}
      onDragOver={(event) => { if (sorting) event.preventDefault() }}
      onDrop={(event) => { if (sorting) { event.preventDefault(); onDropOn(link) } }}
    >
      <a {...anchorProps} draggable={false} aria-labelledby={titleId} className="absolute inset-0 z-0 rounded-[var(--r-md)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]" onClick={() => onOpen(link)} onAuxClick={(event) => { if (event.button === 1) onOpen(link) }} />
      <div className="pointer-events-none relative z-10 flex min-w-0 items-center gap-2.5">
        <LinkIcon link={link} size={detailed ? 40 : 32} />
        <div className="flex min-w-0 flex-1 items-center gap-1.5 pr-24 [@media(hover:hover)]:pr-0">
          <span id={titleId} className={cn('min-w-0 truncate font-medium text-[var(--text-primary)]', detailed ? 'text-[length:var(--text-14)]' : 'text-[length:var(--text-13)]')}>{link.title}</span>
          {link.pinned && !hidePinnedBadge && <Pin size={11} className="shrink-0 text-[var(--warning)]" aria-label={t('nav.pinned')} role="img" />}
          {typeof visitCount === 'number' && visitCount > 0 && <Badge tone="neutral" className="shrink-0 whitespace-nowrap">{tCount('nav.visit_count', visitCount)}</Badge>}
        </div>
        <div className={cn('pointer-events-auto absolute right-0.5 top-0.5 z-20 flex items-center gap-0.5', !sorting && !selected && 'opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100')}>
          {onSelect && <Checkbox checked={Boolean(selected)} onChange={() => onSelect(link)} ariaLabel={`${t('nav.select')} ${link.title}`} className="bg-[var(--bg-surface)]" />}
          {/* Four stops per card made the list the longest tab ring in the app; the same two actions are
              in the menu below, which is keyboard reachable and announces itself. */}
          <span className="hidden [@media(hover:hover)]:inline-flex"><IconButton label={t('nav.edit')} tabIndex={-1} onClick={() => onEdit(link)}><Pencil size={13} /></IconButton><IconButton label={t('nav.delete')} tabIndex={-1} onClick={() => onDelete(link)}><Trash2 size={13} /></IconButton></span>
          <IconButton label={t('nav.more')} onClick={(event) => { const rect = event.currentTarget.getBoundingClientRect(); onMenu(link, { x: rect.right, y: rect.bottom }) }}><MoreHorizontal size={14} /></IconButton>
        </div>
      </div>
      {/* Reserved even when empty, and clamped to one line: with a two-line clamp and an optional row the
          same band rendered 86, 112 and 131 pixel cards side by side, which reads like a broken grid. */}
      {detailed && (
        <p className="pointer-events-none relative z-10 mt-0.5 line-clamp-1 text-[length:var(--text-12)] leading-relaxed text-[var(--text-tertiary)]">{link.description || '\u00A0'}</p>
      )}
      {detailed && (
        <p title={link.url} className="pointer-events-none relative z-10 truncate text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{link.url.replace(/^https?:\/\//i, '')}</p>
      )}
      {link.health && link.health.level !== 'ok' && (
        <Badge tone={link.health.level === 'broken' ? 'danger' : link.health.level === 'warning' ? 'warning' : 'neutral'} className="relative z-10 mt-1 w-fit">
          <AlertTriangle size={11} aria-hidden="true" /> {t(healthLabelKey(link.health.level))}
        </Badge>
      )}
      {link.tags?.length ? (
        <div className="pointer-events-none relative z-10 mt-1 flex flex-wrap gap-1">
          {link.tags.slice(0, 3).map((tag) => <Badge key={tag} tone="neutral">{tag}</Badge>)}
        </div>
      ) : null}
      {sorting && (
        <div className="pointer-events-auto relative z-10 mt-1 flex items-center justify-between gap-1 text-[length:var(--text-10)] text-[var(--text-quaternary)]">
          <span aria-hidden="true" className="inline-flex cursor-grab items-center gap-1 rounded-[var(--r-xs)] px-1 py-0.5">
            <GripVertical size={12} /> {t('nav.sort')}
          </span>
          <span className="flex items-center gap-0.5">
            <IconButton label={t('nav.move_up')} onClick={(event) => onMove(link, -1, event.currentTarget)}><ArrowUp size={13} /></IconButton>
            <IconButton label={t('nav.move_down')} onClick={(event) => onMove(link, 1, event.currentTarget)}><ArrowDown size={13} /></IconButton>
          </span>
        </div>
      )}
    </article>
  )
}
