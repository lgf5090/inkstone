import { ArrowLeft, Copy, ExternalLink, Lock, Pencil, QrCode, Trash2, Users } from 'lucide-react'
import { Button } from '../../../../components/primitives'
import { Segmented } from '../../../../components/form'
import { DatePicker } from '../../../../components/date-picker'
import { t, type MessageKey } from '../../../../lib/i18n'
import type { AnalyticsBounds, ClickStats, ShortLink, TimelineRange } from '@shared/tools/shortlinks/types'
import { TIMELINE_RANGE_OPTIONS } from '@shared/tools/shortlinks/types'

interface LinkDetailHeaderProps {
  link: ShortLink
  stats: ClickStats | null
  primarySlug: string
  shortUrl: string
  range: TimelineRange
  customRange: AnalyticsBounds | null
  customFrom: string
  customTo: string
  onCustomFromChange: (value: string) => void
  onCustomToChange: (value: string) => void
  onApplyCustomRange: () => void
  onRangeChange: (range: TimelineRange) => void
  onBack: () => void
  onCopy: () => void
  onQr: () => void
  onEdit: () => void
  onDelete: () => void
}

export function LinkDetailHeader({
  link,
  stats,
  primarySlug,
  shortUrl,
  range,
  customRange,
  customFrom,
  customTo,
  onCustomFromChange,
  onCustomToChange,
  onApplyCustomRange,
  onRangeChange,
  onBack,
  onCopy,
  onQr,
  onEdit,
  onDelete,
}: LinkDetailHeaderProps) {
  return (
    <>
      <div>
        <Button
          variant="ghost"
          size="sm"
          onClick={onBack}
          className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] -ml-2"
        >
          <ArrowLeft size={16} className="mr-1.5" />
          {t('tools.shortlinks.detail.back')}
        </Button>
      </div>

      <div className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-6 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2">
              <span className="font-mono text-xl md:text-2xl font-bold text-[var(--accent)]">
                /{primarySlug}
              </span>
              {link.password_protected ? (
                <span
                  title={t('tools.shortlinks.links.password_protected')}
                  className="rounded-full bg-[var(--warning-soft)] p-1 text-[var(--warning)]"
                >
                  <Lock size={14} />
                </span>
              ) : null}
            </div>
            {link.label && (
              <h2 className="text-[length:var(--text-15)] font-medium text-[var(--text-primary)]">
                {link.label}
              </h2>
            )}
            <div className="flex items-center gap-2 text-[length:var(--text-12)] text-[var(--text-tertiary)] font-mono">
              <span className="truncate max-w-md">{link.url}</span>
              <a
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-[var(--accent)] focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] rounded-[var(--r-sm)]"
                title={link.url}
                aria-label={link.url}
              >
                <ExternalLink size={13} />
              </a>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button variant="secondary" size="sm" onClick={onCopy} className="h-8.5">
              <Copy size={14} className="mr-1.5" />
              {t('tools.shortlinks.links.copy_shortlink')}
            </Button>
            <Button variant="secondary" size="sm" onClick={onQr} className="h-8.5">
              <QrCode size={14} className="mr-1.5" />
              {t('tools.shortlinks.links.qr_code')}
            </Button>
            <Button variant="secondary" size="sm" onClick={onEdit} className="h-8.5">
              <Pencil size={14} className="mr-1.5" />
              {t('tools.shortlinks.links.edit')}
            </Button>
            <Button variant="danger" size="sm" onClick={onDelete} className="h-8.5">
              <Trash2 size={14} className="mr-1.5" />
              {link.total_clicks > 0 ? t('tools.shortlinks.links.archive') : t('tools.shortlinks.links.delete')}
            </Button>
          </div>
        </div>

        <div className="flex flex-col gap-3 border-t border-[var(--border-subtle)] pt-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <span className="text-[length:var(--text-12)] font-semibold text-[var(--text-secondary)]">
              {t('tools.shortlinks.detail.title')}
            </span>
            {customRange ? (
              <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[length:var(--text-10)] font-medium text-[var(--accent-on-soft)]">
                {t('tools.shortlinks.detail.custom_range')}
              </span>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Segmented
              size="sm"
              value={customRange ? '' : range}
              className="w-full sm:w-auto"
              label={t('tools.shortlinks.detail.title')}
              onChange={(next) => {
                if (next && !next.startsWith('custom')) onRangeChange(next as TimelineRange)
              }}
              options={TIMELINE_RANGE_OPTIONS.map((option) => ({
                value: option.value,
                label: t(option.labelKey as MessageKey),
              }))}
            />
            <DatePicker
              label={t('tools.shortlinks.detail.custom_from')}
              value={customFrom}
              onChange={onCustomFromChange}
              className="h-8 w-36"
            />
            <DatePicker
              label={t('tools.shortlinks.detail.custom_to')}
              value={customTo}
              onChange={onCustomToChange}
              className="h-8 w-36"
            />
            <Button variant="secondary" size="sm" onClick={onApplyCustomRange}>
              {t('tools.shortlinks.detail.custom_apply')}
            </Button>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
        <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4">
          <div className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {t('tools.shortlinks.links.clicks')}
          </div>
          <div className="mt-2 text-2xl font-bold font-mono text-[var(--text-primary)]">
            {(stats?.total_clicks ?? 0).toLocaleString()}
          </div>
          {stats && stats.bot_clicks > 0 ? (
            <div className="mt-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('tools.shortlinks.dashboard.bot_clicks', {
                count: stats.bot_clicks,
                percent: Math.round(stats.bot_ratio * 100),
              })}
            </div>
          ) : null}
        </div>

        <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4">
          <div className="flex items-center justify-between text-[length:var(--text-12)] text-[var(--text-secondary)]">
            <span>{t('tools.shortlinks.detail.unique_visitors')}</span>
            <Users size={14} className="text-[var(--accent)]" aria-hidden="true" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono text-[var(--text-primary)]">
            {(stats?.unique_visitors ?? 0).toLocaleString()}
          </div>
        </div>

        <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4">
          <div className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {t('tools.shortlinks.dashboard.avg_per_day')}
          </div>
          <div className="mt-2 text-2xl font-bold font-mono text-[var(--text-primary)]">
            {stats?.avg_clicks_per_day ?? '0.0'}
          </div>
        </div>

        <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4">
          <div className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {t('tools.shortlinks.links.expires_at')}
          </div>
          <div className="mt-2 text-[length:var(--text-14)] font-mono font-medium text-[var(--text-primary)]">
            {link.expires_at
              ? new Date(link.expires_at * 1000).toLocaleDateString()
              : t('tools.shortlinks.links.never_expires')}
          </div>
        </div>

        <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4">
          <div className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {t('tools.shortlinks.links.created_at')}
          </div>
          <div className="mt-2 text-[length:var(--text-14)] font-mono font-medium text-[var(--text-primary)]">
            {new Date(link.created_at * 1000).toLocaleDateString()}
          </div>
        </div>
      </div>

      <p className="sr-only">{shortUrl}</p>
    </>
  )
}