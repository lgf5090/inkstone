import { useMemo } from 'react'
import {
  Download,
  RefreshCw,
  Share2,
  Star,
} from 'lucide-react'
import type { AddressExportFormat, AddressFieldKey, GeneratedAddress } from '@shared/tools/address/types'
import {
  ADDRESS_FIELD_DEFINITION_MAP,
  ADDRESS_FIELD_DEFINITIONS,
  ADDRESS_FIELD_GROUP_LABELS,
  resolveFieldKeys,
} from '@shared/tools/address/fields'
import { ADDRESS_FIELD_GROUPS } from '@shared/tools/address/constants'
import { addressToPlainText } from '@shared/tools/address/engine/export'
import { formatDisplayName } from '@shared/tools/address/engine/format'
import { Button } from '../../../../components/primitives'
import { copyText } from '../../../../lib/clipboard'
import { t } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { FieldRow } from './FieldRow'

export function ResultCard({
  address,
  fieldKeys,
  saved,
  busy,
  exportFormat,
  onRegenerate,
  onSave,
  onShare,
  onExport,
}: {
  address: GeneratedAddress
  fieldKeys: readonly AddressFieldKey[]
  saved: boolean
  busy?: boolean
  exportFormat: AddressExportFormat
  onRegenerate: () => void
  onSave: () => void
  onShare: () => void
  onExport: () => void
}) {
  const visibleKeys = useMemo(() => new Set(resolveFieldKeys(fieldKeys)), [fieldKeys])
  const groups = useMemo(
    () =>
      ADDRESS_FIELD_GROUPS.map((group) => ({
        group,
        fields: ADDRESS_FIELD_DEFINITIONS.filter(
          (field) => field.group === group && visibleKeys.has(field.key),
        ),
      })).filter((entry) => entry.fields.length > 0),
    [visibleKeys],
  )

  const copyAll = async () => {
    const text = addressToPlainText(address, fieldKeys, (key) => {
      const definition = ADDRESS_FIELD_DEFINITION_MAP[key]
      return definition ? t(definition.labelKey) : key
    })
    const ok = await copyText(text)
    useUi.getState().toast({
      title: ok ? t('tools.address.toast.copied') : t('tools.address.toast.copy_failed'),
      tone: ok ? 'success' : 'danger',
    })
  }

  return (
    <section className="flex min-h-0 flex-col rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]/40">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] p-4">
        <div className="min-w-0">
          <h2 className="truncate text-[length:var(--text-15)] font-semibold text-[var(--text-primary)]">
            {formatDisplayName(address)}
          </h2>
          <p className="mt-0.5 truncate text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            {address.countryName} · {address.regionName} · {address.city}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" variant="secondary" icon={<RefreshCw size={13} />} onClick={onRegenerate} disabled={busy}>
            {t('tools.address.generator.regenerate')}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void copyAll()} disabled={busy}>
            {t('tools.address.generator.copy_all')}
          </Button>
          <Button
            size="sm"
            variant={saved ? 'subtle' : 'secondary'}
            icon={<Star size={13} />}
            onClick={onSave}
            disabled={busy || saved}
          >
            {saved ? t('tools.address.generator.saved') : t('tools.address.generator.save')}
          </Button>
          <Button size="sm" variant="secondary" icon={<Share2 size={13} />} onClick={onShare} disabled={busy}>
            {t('tools.address.generator.share')}
          </Button>
          <Button size="sm" variant="secondary" icon={<Download size={13} />} onClick={onExport} disabled={busy}>
            {t('tools.address.generator.export')} {exportFormat.toUpperCase()}
          </Button>
        </div>
      </header>

      <div className="flex items-start gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-raised)]/50 px-4 py-2 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
        <span className="font-medium text-[var(--text-secondary)]">{t('tools.address.notice.test_data')}</span>
        <span>{t('tools.address.generator.sensitive_notice')}</span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {groups.length === 0 ? (
          <p className="py-8 text-center text-[length:var(--text-13)] text-[var(--text-tertiary)]">
            {t('tools.address.record.no_fields')}
          </p>
        ) : (
          <div className="space-y-4">
            {groups.map(({ group, fields }) => (
              <section key={group}>
                <h3 className="mb-1 text-[length:var(--text-11)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]">
                  {t(ADDRESS_FIELD_GROUP_LABELS[group])}
                </h3>
                <dl className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3">
                  {fields.map((field) => {
                    const raw = String(address[field.key] ?? '')
                    const value =
                      field.key === 'gender'
                        ? raw === 'male'
                          ? t('tools.address.gender.male')
                          : t('tools.address.gender.female')
                        : raw
                    return (
                      <FieldRow
                        key={field.key}
                        label={t(field.labelKey)}
                        value={value}
                        sensitive={field.sensitive}
                        multiline={field.key === 'fullAddress'}
                      />
                    )
                  })}
                </dl>
              </section>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}
