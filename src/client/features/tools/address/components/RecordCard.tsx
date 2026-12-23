import { Clock, Copy, CopyPlus, Pin, Share2, Trash2 } from 'lucide-react'
import type { AddressRecord } from '@shared/tools/address/types'
import { countryFlag } from '@shared/country'
import { Badge, IconButton } from '../../../../components/primitives'
import { Tooltip } from '../../../../components/overlay'
import { Checkbox } from '../../../../components/form'
import { getLocale, t } from '../../../../lib/i18n'
import { cn } from '../../../../lib/cn'
import { formatDateTime } from '../lib'

export function RecordCard({
  record,
  selected,
  busy = false,
  onSelect,
  onOpen,
  onPin,
  onCopy,
  onDuplicate,
  onShare,
  onDelete,
  onTagClick,
}: {
  record: AddressRecord
  selected: boolean
  busy?: boolean
  onSelect: (checked: boolean) => void
  onOpen: () => void
  onPin: () => void
  onCopy: () => void
  onDuplicate: () => void
  onShare: () => void
  onDelete: () => void
  onTagClick: (tag: string) => void
}) {
  return (
    <article
      className={cn(
        'flex flex-col rounded-[var(--r-lg)] border bg-[var(--bg-sunken)]/40 transition-colors',
        selected ? 'border-[var(--accent)]' : 'border-[var(--border-subtle)] hover:border-[var(--border-strong)]',
      )}
    >
      <header className="flex items-start gap-2 p-3">
        <Checkbox
          checked={selected}
          disabled={busy}
          onChange={onSelect}
          ariaLabel={record.label}
          className="mt-0.5 shrink-0"
        />
        <button type="button" onClick={onOpen} className="min-w-0 flex-1 text-left">
          <div className="flex min-w-0 items-center gap-1.5">
            <span aria-hidden="true" className="shrink-0 text-[length:var(--text-14)]">
              {countryFlag(record.country)}
            </span>
            <span className="truncate text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
              {record.label}
            </span>
            {record.isPinned && (
              <Badge tone="accent" className="shrink-0">
                {t('tools.address.favorites.pinned')}
              </Badge>
            )}
          </div>
          <p className="mt-0.5 truncate text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            {record.data.city}, {record.data.regionName} {record.data.zip}
          </p>
        </button>
        <div className="flex shrink-0 items-center gap-0.5">
          <Tooltip label={record.isPinned ? t('tools.address.favorites.unpin') : t('tools.address.favorites.pin')}>
            <IconButton
              size="sm"
              label={record.isPinned ? t('tools.address.favorites.unpin') : t('tools.address.favorites.pin')}
              active={record.isPinned}
              disabled={busy}
              onClick={onPin}
            >
              <Pin size={13} />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('tools.address.generator.copy_all')}>
            <IconButton size="sm" label={t('tools.address.generator.copy_all')} disabled={busy} onClick={onCopy}>
              <Copy size={13} />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('tools.address.favorites.duplicate')}>
            <IconButton
              size="sm"
              label={t('tools.address.favorites.duplicate')}
              disabled={busy}
              onClick={onDuplicate}
            >
              <CopyPlus size={13} />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('tools.address.generator.share')}>
            <IconButton size="sm" label={t('tools.address.generator.share')} disabled={busy} onClick={onShare}>
              <Share2 size={13} />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('tools.address.favorites.delete')}>
            <IconButton
                size="sm"
                label={t('tools.address.favorites.delete')}
                variant="danger"
                disabled={busy}
                onClick={onDelete}
              >
              <Trash2 size={13} />
            </IconButton>
          </Tooltip>
        </div>
      </header>

      {(record.category || record.tags.length > 0) && (
        <div className="flex flex-wrap items-center gap-1 px-3 pb-2">
          {record.category && <Badge tone="neutral">{record.category}</Badge>}
          {record.tags.slice(0, 4).map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => onTagClick(tag)}
              className="inline-flex h-5 items-center rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] px-1.5 text-[length:var(--text-10-5)] text-[var(--text-tertiary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] focus-visible:shadow-[var(--shadow-ring-focus)] focus-visible:outline-none"
            >
              #{tag}
            </button>
          ))}
          {record.tags.length > 4 && (
            <span className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
              +{record.tags.length - 4}
            </span>
          )}
        </div>
      )}

      <button type="button" onClick={onOpen} className="min-w-0 px-3 pb-3 text-left">
        <dl className="space-y-0.5 text-[length:var(--text-12)]">
          <div className="flex gap-2">
            <dt className="w-14 shrink-0 text-[var(--text-quaternary)]">{t('tools.address.fields.phone')}</dt>
            <dd className="truncate text-[var(--text-secondary)]">{record.data.phone}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-14 shrink-0 text-[var(--text-quaternary)]">{t('tools.address.fields.email')}</dt>
            <dd className="truncate text-[var(--text-secondary)]">{record.data.email}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-14 shrink-0 text-[var(--text-quaternary)]">{t('tools.address.fields.street')}</dt>
            <dd className="truncate text-[var(--text-secondary)]">{record.data.street}</dd>
          </div>
        </dl>
      </button>

      <footer className="mt-auto flex items-center justify-between border-t border-[var(--border-subtle)] px-3 py-2 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
        <span className="inline-flex min-w-0 items-center gap-1">
          <Clock size={11} aria-hidden="true" />
          <span className="truncate">
            {record.lastUsedAt > 0
              ? t('tools.address.favorites.last_used', {
                  time: formatDateTime(record.lastUsedAt, getLocale()),
                })
              : t('tools.address.favorites.never_used')}
          </span>
        </span>
        {record.note && <span className="ml-2 truncate">{record.note}</span>}
      </footer>
    </article>
  )
}
