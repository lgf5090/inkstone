/**
 * The rail: which slice of the list is showing, and what is in each slice.
 *
 * Counts come from the same rows the list draws, so a heading that says three and a list that shows two
 * cannot happen. The channel summary at the bottom is there because a reader whose reminders stopped
 * arriving looks first at the list and second at "did anything send at all" — this answers the second
 * before they have to open the settings.
 */
import type { ReactElement } from 'react'
import { AlertTriangle, CalendarClock, CalendarDays, CircleSlash, LayoutDashboard, List, Tag, Trash2 } from 'lucide-react'
import { cn } from '../../lib/cn'
import { t } from '../../lib/i18n'
import { SectionLabel } from '../../components/primitives'
import { Tooltip } from '../../components/overlay'
import type { ChannelState, SubscriptionMode } from '@shared/subscriptions/model'
import { categoryCounts, type ListCounts } from './list-view'
import { iconComponentOf } from './label-icons'
import { useLabelIdentity } from './label-identity'
import type { StatusFilter, SubscriptionsView } from './store'
import type { SubscriptionItem } from '@shared/subscriptions/model'

export function FilterRail({
  view,
  status,
  mode,
  category,
  items,
  counts,
  channels,
  trashCount,
  onView,
  onStatus,
  onMode,
  onCategory,
  onSettings,
}: {
  view: SubscriptionsView
  status: StatusFilter
  mode: SubscriptionMode | 'all'
  category: string | null
  items: readonly SubscriptionItem[]
  counts: ListCounts
  channels: readonly ChannelState[]
  trashCount: number
  onView: (view: SubscriptionsView) => void
  onStatus: (status: StatusFilter) => void
  onMode: (mode: SubscriptionMode | 'all') => void
  onCategory: (category: string | null) => void
  onSettings: () => void
}): ReactElement {
  const enabled = channels.filter((channel) => channel.enabled && channel.configured)
  const failing = enabled.filter((channel) => channel.lastTestStatus === 'failed')
  const categories = categoryCounts(items)

  return (
    <nav aria-label={t('subscriptions.rail.all')} className="flex h-full min-h-0 flex-col gap-1 overflow-y-auto p-2">
      <RailRow
        icon={<LayoutDashboard size={15} />}
        label={t('subscriptions.rail.overview')}
        active={view === 'overview'}
        onClick={() => onView('overview')}
      />
      <RailRow
        icon={<CalendarDays size={15} />}
        label={t('subscriptions.rail.calendar')}
        active={view === 'calendar'}
        onClick={() => onView('calendar')}
      />
      <RailRow
        icon={<List size={15} />}
        label={t('subscriptions.rail.all')}
        count={counts.all}
        active={view === 'list' && status === 'all' && mode === 'all' && category === null}
        onClick={() => { onView('list'); onStatus('all'); onMode('all'); onCategory(null) }}
      />
      <RailRow
        icon={<CalendarClock size={15} />}
        label={t('subscriptions.rail.soon')}
        count={counts.soon}
        tone={counts.soon > 0 ? 'warning' : undefined}
        active={view === 'list' && status === 'soon' && mode === 'all'}
        onClick={() => { onView('list'); onStatus('soon'); onMode('all'); onCategory(null) }}
      />
      <RailRow
        icon={<AlertTriangle size={15} />}
        label={t('subscriptions.rail.expired')}
        count={counts.expired}
        tone={counts.expired > 0 ? 'danger' : undefined}
        active={view === 'list' && status === 'expired' && mode === 'all'}
        onClick={() => { onView('list'); onStatus('expired'); onMode('all'); onCategory(null) }}
      />
      <RailRow
        icon={<CircleSlash size={15} />}
        label={t('subscriptions.rail.disabled')}
        count={counts.disabled}
        active={view === 'list' && status === 'disabled' && mode === 'all'}
        onClick={() => { onView('list'); onStatus('disabled'); onMode('all'); onCategory(null) }}
      />
      {/* Offered only once there is something in it: a permanent "trash, 0" row would be a dead end that
          also implies the app might lose a subscription at any moment. */}
      {trashCount > 0 && (
        <RailRow
          icon={<Trash2 size={15} />}
          label={t('subscriptions.rail.trash')}
          count={trashCount}
          active={view === 'trash'}
          onClick={() => onView('trash')}
        />
      )}

      {categories.length > 0 && (
        <div className="mt-3">
          <SectionLabel className="px-2 pb-1">{t('subscriptions.rail.categories')}</SectionLabel>
          {categories.map((entry) => (
            <RailRow
              key={entry.name}
              icon={<CategoryGlyph name={entry.name} />}
              label={entry.name}
              count={entry.count}
              active={view === 'list' && category === entry.name && mode === 'all'}
              onClick={() => { onView('list'); onStatus('all'); onMode('all'); onCategory(entry.name) }}
            />
          ))}
        </div>
      )}

      <div className="mt-auto pt-3">
        <SectionLabel className="px-2 pb-1">{t('subscriptions.rail.channels')}</SectionLabel>
        <button
          type="button"
          onClick={onSettings}
          className={cn(
            'flex w-full items-center gap-2 rounded-[var(--r-md)] px-2 py-1.5 text-left',
            'text-[length:var(--text-12)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
            'focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]',
          )}
        >
          <span aria-hidden="true" className="flex items-center gap-0.5">
            {channels.map((channel) => (
              <span
                key={channel.kind}
                className={cn(
                  'size-1.5 rounded-full',
                  channel.enabled && channel.configured
                    ? channel.lastTestStatus === 'failed' ? 'bg-[var(--danger)]' : 'bg-[var(--success)]'
                    : 'bg-[var(--border-strong)]',
                )}
              />
            ))}
          </span>
          <span className="min-w-0 flex-1 truncate">
            {enabled.length === 0 ? t('subscriptions.channel.none_enabled') : t('subscriptions.channel.enabled_count', { count: enabled.length })}
          </span>
          {failing.length > 0 && (
            <Tooltip label={t('subscriptions.channel.test_failed_count', { count: failing.length })} side="right">
              <span className="size-1.5 rounded-full bg-[var(--danger)]" />
            </Tooltip>
          )}
        </button>
      </div>
    </nav>
  )
}

function RailRow({
  icon,
  label,
  count,
  active,
  tone,
  onClick,
}: {
  icon: ReactElement
  label: string
  count?: number
  active?: boolean
  tone?: 'warning' | 'danger'
  onClick: () => void
}): ReactElement {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex w-full items-center gap-2 rounded-[var(--r-md)] px-2 py-1.5 text-left',
        'transition-colors duration-[var(--dur-fast)] ease-[var(--ease-out)]',
        'focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]',
        active
          ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]'
          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
      )}
    >
      <span aria-hidden="true" className="shrink-0">{icon}</span>
      <span className="min-w-0 flex-1 truncate text-[length:var(--text-12-5)]">{label}</span>
      {count !== undefined && count > 0 && (
        <span
          className={cn(
            'shrink-0 text-[length:var(--text-11)] tabular-nums',
            tone === 'danger' ? 'text-[var(--danger)]' : tone === 'warning' ? 'text-[var(--warning)]' : 'text-[var(--text-quaternary)]',
          )}
        >
          {count}
        </span>
      )}
    </button>
  )
}

/**
 * A category's mark in the rail.
 *
 * Tinted whether or not it has an icon: the colour is the part that works at a glance down a list of
 * eight, and falling back to the generic tag glyph keeps the row the same width as its neighbours. The
 * glyph is decorative — the label beside it is the name — so it stays out of the accessible tree.
 */
function CategoryGlyph({ name }: { name: string }): ReactElement {
  const identityOf = useLabelIdentity()
  const identity = identityOf('category', name)
  const Icon = iconComponentOf(identity.icon)
  return (
    <span style={{ color: identity.color }}>
      {Icon ? <Icon size={13} /> : <Tag size={13} />}
    </span>
  )
}
