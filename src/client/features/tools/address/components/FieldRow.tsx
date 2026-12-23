import { cn } from '../../../../lib/cn'
import { t } from '../../../../lib/i18n'
import { CopyButton } from '../../../../components/copy-button'
import { Badge } from '../../../../components/primitives'

export function FieldRow({
  label,
  value,
  sensitive,
  multiline,
  compact,
}: {
  label: string
  value: string
  sensitive?: boolean
  multiline?: boolean
  compact?: boolean
}) {
  if (!value) return null
  return (
    <div
      className={cn(
        'flex items-start gap-2 border-b border-[var(--border-subtle)] last:border-b-0',
        compact ? 'py-1' : 'py-1.5',
      )}
    >
      <dt className="w-24 shrink-0 text-[length:var(--text-12)] text-[var(--text-tertiary)] sm:w-32">
        {label}
      </dt>
      <dd
        className={cn(
          'flex min-w-0 flex-1 items-start gap-2 text-[length:var(--text-13)] text-[var(--text-primary)]',
          multiline ? 'whitespace-pre-line break-words' : 'break-words',
        )}
      >
        <span className="min-w-0 flex-1">
          {value}
          {sensitive && (
            <Badge tone="warning" className="ml-2 align-middle">
              {t('tools.address.notice.sensitive')}
            </Badge>
          )}
        </span>
        <CopyButton
          text={value}
          label={`${t('common.copy')}: ${label}`}
          toastMessage={t('tools.address.toast.copied')}
          className="shrink-0"
        />
      </dd>
    </div>
  )
}
