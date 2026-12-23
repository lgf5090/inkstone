import { useEffect, useState } from 'react'
import type {
  AddressCountryCode,
  AddressDisplayMode,
  AddressExportFormat,
  AddressFieldKey,
} from '@shared/tools/address/types'
import {
  ADDRESS_HISTORY_RETENTION_DAYS,
  ADDRESS_SHARE_EXPIRY_DAYS,
} from '@shared/tools/address/constants'
import { DEFAULT_ADDRESS_FIELD_KEYS } from '@shared/tools/address/fields'
import { Button } from '../../../../components/primitives'
import { Segmented, SettingRow, Switch, SETTINGS_SECTION_TITLE } from '../../../../components/form'
import { SelectMenu } from '../../../../components/select-menu'
import { confirm } from '../../../../components/overlay'
import { t } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { addressApi } from '../api'
import { CountrySelect, RegionSelect } from '../components/CountrySelect'
import { ExportFormatSelect } from '../components/ExportFormatSelect'
import { FieldGroupPicker } from '../components/FieldGroupPicker'
import { useAddressStore } from '../store'

export function SettingsView() {
  const settings = useAddressStore((s) => s.settings)
  const settingsLoaded = useAddressStore((s) => s.settingsLoaded)
  const settingsLoadFailed = useAddressStore((s) => s.settingsLoadFailed)
  const applySettings = useAddressStore((s) => s.applySettings)
  const retrySettings = useAddressStore((s) => s.retrySettings)
  const [country, setCountry] = useState<AddressCountryCode>(settings.defaultCountry)
  const [region, setRegion] = useState(settings.defaultRegion)
  const [displayMode, setDisplayMode] = useState<AddressDisplayMode>(settings.displayMode)
  const [fieldKeys, setFieldKeys] = useState<AddressFieldKey[]>([...DEFAULT_ADDRESS_FIELD_KEYS])
  const [autoSaveHistory, setAutoSaveHistory] = useState(settings.autoSaveHistory)
  const [retentionDays, setRetentionDays] = useState(settings.historyRetentionDays)
  const [shareExpiryDays, setShareExpiryDays] = useState(settings.shareExpiryDays)
  const [exportFormat, setExportFormat] = useState<AddressExportFormat>(settings.defaultExportFormat)
  const [includeSensitive, setIncludeSensitive] = useState(settings.includeSensitiveInExport)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)
  const [dataBusy, setDataBusy] = useState(false)

  useEffect(() => {
    setCountry(settings.defaultCountry)
    setRegion(settings.defaultRegion)
    setDisplayMode(settings.displayMode)
    setFieldKeys(settings.fieldKeys.length > 0 ? [...settings.fieldKeys] : [...DEFAULT_ADDRESS_FIELD_KEYS])
    setAutoSaveHistory(settings.autoSaveHistory)
    setRetentionDays(settings.historyRetentionDays)
    setShareExpiryDays(settings.shareExpiryDays)
    setExportFormat(settings.defaultExportFormat)
    setIncludeSensitive(settings.includeSensitiveInExport)
  }, [settings])

  const save = async () => {
    if (settingsLoadFailed || !settingsLoaded) return
    setSaving(true)
    setError(false)
    try {
      const updated = await addressApi.saveSettings({
        defaultCountry: country,
        defaultRegion: region,
        displayMode,
        fieldKeys,
        autoSaveHistory,
        historyRetentionDays: retentionDays as (typeof ADDRESS_HISTORY_RETENTION_DAYS)[number],
        shareExpiryDays: shareExpiryDays as (typeof ADDRESS_SHARE_EXPIRY_DAYS)[number],
        defaultExportFormat: exportFormat,
        includeSensitiveInExport: includeSensitive,
      })
      applySettings(updated)
      useUi.getState().toast({ title: t('tools.address.settings.saved'), tone: 'success' })
    } catch {
      setError(true)
      useUi.getState().toast({ title: t('tools.address.settings.save_failed'), tone: 'danger' })
    } finally {
      setSaving(false)
    }
  }

  const clearHistory = async () => {
    const ok = await confirm({
      title: t('tools.address.confirm.clear_history'),
      confirmLabel: t('tools.address.settings.clear_history'),
      cancelLabel: t('tools.address.record.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setDataBusy(true)
    try {
      await addressApi.clearHistory()
      useUi.getState().toast({ title: t('tools.address.toast.history_cleared'), tone: 'success' })
    } catch {
      useUi.getState().toast({ title: t('tools.address.errors.delete_failed'), tone: 'danger' })
    } finally {
      setDataBusy(false)
    }
  }

  const deleteExports = async () => {
    const ok = await confirm({
      title: t('tools.address.confirm.delete_all_exports'),
      confirmLabel: t('tools.address.settings.delete_exports'),
      cancelLabel: t('tools.address.record.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setDataBusy(true)
    try {
      await addressApi.deleteAllExports()
      useUi.getState().toast({ title: t('tools.address.toast.export_deleted'), tone: 'success' })
    } catch {
      useUi.getState().toast({ title: t('tools.address.errors.delete_failed'), tone: 'danger' })
    } finally {
      setDataBusy(false)
    }
  }

  const deleteFavorites = async () => {
    const ok = await confirm({
      title: t('tools.address.confirm.delete_all_favorites'),
      confirmLabel: t('tools.address.settings.delete_favorites'),
      cancelLabel: t('tools.address.record.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setDataBusy(true)
    try {
      await addressApi.deleteAllRecords()
      useUi.getState().toast({ title: t('tools.address.toast.record_deleted'), tone: 'success' })
    } catch {
      useUi.getState().toast({ title: t('tools.address.errors.delete_failed'), tone: 'danger' })
    } finally {
      setDataBusy(false)
    }
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      <header className="border-b border-[var(--border-subtle)] p-3 sm:p-4">
        <h1 className="text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">
          {t('tools.address.settings.title')}
        </h1>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
        <div className="mx-auto max-w-3xl space-y-4">
          <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]/40 px-4 py-2">
            <h2 className={`${SETTINGS_SECTION_TITLE} pt-2`}>{t('tools.address.settings.defaults')}</h2>
            <SettingRow title={t('tools.address.settings.default_country')}>
              <div className="w-[220px]">
                <CountrySelect
                  value={country}
                  onChange={(value) => {
                    setCountry(value)
                    setRegion('')
                  }}
                  label={t('tools.address.settings.default_country')}
                />
              </div>
            </SettingRow>
            <SettingRow title={t('tools.address.settings.default_region')}>
              <div className="w-[220px]">
                <RegionSelect
                  country={country}
                  value={region}
                  displayMode={displayMode}
                  onChange={setRegion}
                  label={t('tools.address.settings.default_region')}
                />
              </div>
            </SettingRow>
            <SettingRow title={t('tools.address.generator.display_mode')}>
              <Segmented<'ui' | 'native'>
                label={t('tools.address.generator.display_mode')}
                value={displayMode}
                onChange={setDisplayMode}
                options={[
                  { value: 'ui', label: t('tools.address.generator.display_ui') },
                  { value: 'native', label: t('tools.address.generator.display_native') },
                ]}
              />
            </SettingRow>
            <div className="py-3">
              <FieldGroupPicker value={fieldKeys} onChange={setFieldKeys} />
            </div>
          </section>

          <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]/40 px-4 py-2">
            <h2 className={`${SETTINGS_SECTION_TITLE} pt-2`}>{t('tools.address.settings.history')}</h2>
            <SettingRow
              title={t('tools.address.settings.auto_history')}
              description={t('tools.address.settings.auto_history_hint', { days: retentionDays })}
            >
              <Switch
                checked={autoSaveHistory}
                onChange={setAutoSaveHistory}
                label={t('tools.address.settings.auto_history')}
              />
            </SettingRow>
            <SettingRow title={t('tools.address.settings.retention')}>
              <div className="w-[156px]">
                <SelectMenu<'7' | '30' | '90' | '365'>
                  label={t('tools.address.settings.retention')}
                  value={String(retentionDays) as '7' | '30' | '90' | '365'}
                  options={ADDRESS_HISTORY_RETENTION_DAYS.map((days) => ({
                    value: String(days) as '7' | '30' | '90' | '365',
                    label: t('tools.address.settings.retention_days', { days }),
                  }))}
                  onChange={(value) => setRetentionDays(Number(value))}
                />
              </div>
            </SettingRow>
          </section>

          <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]/40 px-4 py-2">
            <h2 className={`${SETTINGS_SECTION_TITLE} pt-2`}>{t('tools.address.settings.share')}</h2>
            <SettingRow title={t('tools.address.settings.share_expiry')}>
              <div className="w-[156px]">
                <SelectMenu<'1' | '7' | '30'>
                  label={t('tools.address.settings.share_expiry')}
                  value={String(shareExpiryDays) as '1' | '7' | '30'}
                  options={ADDRESS_SHARE_EXPIRY_DAYS.map((days) => ({
                    value: String(days) as '1' | '7' | '30',
                    label: t('tools.address.share.expiry_days', { days }),
                  }))}
                  onChange={(value) => setShareExpiryDays(Number(value))}
                />
              </div>
            </SettingRow>
          </section>

          <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]/40 px-4 py-2">
            <h2 className={`${SETTINGS_SECTION_TITLE} pt-2`}>{t('tools.address.settings.export')}</h2>
            <SettingRow title={t('tools.address.settings.export_format')}>
              <div className="w-[156px]">
                <ExportFormatSelect
                  value={exportFormat}
                  onChange={setExportFormat}
                  label={t('tools.address.settings.export_format')}
                />
              </div>
            </SettingRow>
            <SettingRow
              title={t('tools.address.settings.include_sensitive')}
              description={t('tools.address.settings.include_sensitive_hint')}
            >
              <Switch
                checked={includeSensitive}
                onChange={setIncludeSensitive}
                label={t('tools.address.settings.include_sensitive')}
              />
            </SettingRow>
          </section>

          <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]/40 px-4 py-2">
            <h2 className={`${SETTINGS_SECTION_TITLE} pt-2`}>{t('tools.address.settings.data')}</h2>
            <div className="flex flex-wrap gap-2 py-3">
              <Button variant="danger" onClick={() => void clearHistory()} disabled={dataBusy}>
                {t('tools.address.settings.clear_history')}
              </Button>
              <Button variant="danger" onClick={() => void deleteExports()} disabled={dataBusy}>
                {t('tools.address.settings.delete_exports')}
              </Button>
              <Button variant="danger" onClick={() => void deleteFavorites()} disabled={dataBusy}>
                {t('tools.address.settings.delete_favorites')}
              </Button>
            </div>
          </section>

          {error && (
            <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">
              {t('tools.address.settings.save_failed')}
            </p>
          )}
        </div>
      </div>

      <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] p-3 sm:px-4">
        {settingsLoadFailed && (
          <>
            <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">
              {t('tools.address.settings.load_failed')}
            </p>
            <Button variant="secondary" onClick={retrySettings}>
              {t('tools.address.generator.retry')}
            </Button>
          </>
        )}
        <Button
          variant="primary"
          onClick={() => void save()}
          loading={saving}
          disabled={settingsLoadFailed || !settingsLoaded}
        >
          {t('tools.address.settings.save')}
        </Button>
      </footer>
    </div>
  )
}
