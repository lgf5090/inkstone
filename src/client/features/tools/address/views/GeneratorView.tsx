import { useEffect, useRef, useState } from 'react'
import { Copy, RefreshCw, WandSparkles } from 'lucide-react'
import type { AddressExportFormat } from '@shared/tools/address/types'
import { ADDRESS_LIMITS } from '@shared/tools/address/constants'
import { Button, IconButton } from '../../../../components/primitives'
import { Input, Segmented } from '../../../../components/form'
import { Empty } from '../../../../components/feedback'
import { Tooltip } from '../../../../components/overlay'
import { useSearch } from '../../../../lib/app-history'
import { useMediaQuery } from '../../../../lib/hooks'
import { t } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { addressApi } from '../api'
import { randomSeed, useAddressStore } from '../store'
import { formatDisplayName } from '@shared/tools/address/engine/format'
import { downloadAddress } from '../lib'
import { copyText } from '../../../../lib/clipboard'
import { addressConfigPath, parseAddressConfig } from '../deep-link'
import { countryHasDistricts } from '@shared/tools/address/data'
import { CountrySelect, DistrictSelect, RegionSelect } from '../components/CountrySelect'
import { FieldGroupPicker } from '../components/FieldGroupPicker'
import { ResultCard } from '../components/ResultCard'
import { ShareDialog } from '../components/ShareDialog'
import { ExportFormatSelect } from '../components/ExportFormatSelect'

const WIDE_LAYOUT_QUERY = '(min-width: 1024px)'

export function GeneratorView() {
  const options = useAddressStore((s) => s.options)
  const current = useAddressStore((s) => s.current)
  const savedRecordId = useAddressStore((s) => s.savedRecordId)
  const error = useAddressStore((s) => s.error)
  const historySyncError = useAddressStore((s) => s.historySyncError)
  const settings = useAddressStore((s) => s.settings)
  const setCountry = useAddressStore((s) => s.setCountry)
  const setRegion = useAddressStore((s) => s.setRegion)
  const setDistrict = useAddressStore((s) => s.setDistrict)
  const setDisplayMode = useAddressStore((s) => s.setDisplayMode)
  const setSeed = useAddressStore((s) => s.setSeed)
  const setFieldKeys = useAddressStore((s) => s.setFieldKeys)
  const generate = useAddressStore((s) => s.generate)
  const markSaved = useAddressStore((s) => s.markSaved)
  const retryHistory = useAddressStore((s) => s.retryHistory)
  const settingsLoaded = useAddressStore((s) => s.settingsLoaded)
  const settingsLoadFailed = useAddressStore((s) => s.settingsLoadFailed)
  const search = useSearch()
  const deepLinkRef = useRef<string | null>(null)

  const [seedInput, setSeedInput] = useState(options.seed)
  const [saving, setSaving] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [shareRecordId, setShareRecordId] = useState<string | null>(null)
  const [exportFormat, setExportFormat] = useState<AddressExportFormat>(settings.defaultExportFormat)
  const resultRef = useRef<HTMLDivElement>(null)
  const scrollTimerRef = useRef<number | null>(null)
  const isWide = useMediaQuery(WIDE_LAYOUT_QUERY)

  useEffect(() => {
    setExportFormat(settings.defaultExportFormat)
  }, [settings.defaultExportFormat])

  useEffect(() => {
    setSeedInput(options.seed)
  }, [options.seed])

  useEffect(() => {
    return () => {
      if (scrollTimerRef.current !== null) window.clearTimeout(scrollTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!settingsLoaded && !settingsLoadFailed) return
    if (deepLinkRef.current === search) return
    deepLinkRef.current = search
    const config = parseAddressConfig(search)
    const hasConfig = Boolean(
      config.country ||
        config.regionCode ||
        config.districtCode ||
        config.displayMode ||
        config.seed ||
        config.fieldKeys,
    )
    if (!hasConfig) return
    if (config.country) setCountry(config.country)
    if (config.regionCode) setRegion(config.regionCode)
    if (config.districtCode) setDistrict(config.districtCode)
    if (config.displayMode) setDisplayMode(config.displayMode)
    if (config.fieldKeys && config.fieldKeys.length > 0) setFieldKeys(config.fieldKeys)
    const seed = config.seed ?? ''
    if (seed) setSeed(seed)
    generate(seed || undefined)
  }, [
    search,
    settingsLoaded,
    settingsLoadFailed,
    setCountry,
    setRegion,
    setDistrict,
    setDisplayMode,
    setFieldKeys,
    setSeed,
    generate,
  ])

  const copyConfigLink = async () => {
    const path = addressConfigPath('generator', {
      country: options.country,
      regionCode: options.regionCode || undefined,
      districtCode: options.districtCode || undefined,
      displayMode: options.displayMode,
      seed: (seedInput.trim() || options.seed).trim() || undefined,
      fieldKeys: options.fieldKeys,
    })
    const ok = await copyText(`${window.location.origin}${path}`)
    useUi.getState().toast({
      title: ok ? t('tools.address.toast.copied') : t('tools.address.toast.copy_failed'),
      tone: ok ? 'success' : 'danger',
    })
  }

  const runGenerate = () => {
    setSeed(seedInput)
    const address = generate(seedInput)
    if (address) {
      scrollTimerRef.current = window.setTimeout(() => {
        resultRef.current?.scrollIntoView({
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
          block: 'start',
        })
      }, 0)
    }
  }

  const ensureSaved = async (): Promise<string | null> => {
    if (savedRecordId) return savedRecordId
    if (!current) return null
    setSaving(true)
    try {
      const record = await addressApi.createRecord({
        label: formatDisplayName(current),
        displayMode: options.displayMode,
        data: current,
      })
      markSaved(record.id)
      useUi.getState().toast({ title: t('tools.address.toast.record_saved'), tone: 'success' })
      return record.id
    } catch {
      useUi.getState().toast({ title: t('tools.address.errors.save_failed'), tone: 'danger' })
      return null
    } finally {
      setSaving(false)
    }
  }

  const share = async () => {
    const recordId = await ensureSaved()
    if (!recordId) return
    setShareRecordId(recordId)
    setShareOpen(true)
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      <div
        className={
          isWide
            ? 'flex h-full min-h-0 w-full flex-row overflow-hidden'
            : 'flex h-full min-h-0 w-full flex-col gap-4 overflow-y-auto p-3 sm:p-4'
        }
      >
        <div
          className={
            isWide
              ? 'flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto border-r border-[var(--border-subtle)] p-6'
              : 'flex flex-col gap-4'
          }
        >
          <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]/40 p-4">
            <header className="mb-3">
              <h1 className="text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">
                {t('tools.address.generator.title')}
              </h1>
              <p className="mt-1 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                {t('tools.address.generator.desc')}
              </p>
            </header>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="address-generator-country"
                  className="mb-1 block text-[length:var(--text-12)] text-[var(--text-secondary)]"
                >
                  {t('tools.address.generator.country')}
                </label>
                <CountrySelect
                  id="address-generator-country"
                  value={options.country}
                  onChange={setCountry}
                  label={t('tools.address.generator.country')}
                />
              </div>
              <div>
                <label
                  htmlFor="address-generator-region"
                  className="mb-1 block text-[length:var(--text-12)] text-[var(--text-secondary)]"
                >
                  {t('tools.address.generator.region')}
                </label>
                <RegionSelect
                  id="address-generator-region"
                  country={options.country}
                  value={options.regionCode}
                  displayMode={options.displayMode}
                  onChange={setRegion}
                  label={t('tools.address.generator.region')}
                />
              </div>
              {countryHasDistricts(options.country) && (
                <div>
                  <label
                    htmlFor="address-generator-district"
                    className="mb-1 block text-[length:var(--text-12)] text-[var(--text-secondary)]"
                  >
                    {t('tools.address.generator.district')}
                  </label>
                  <DistrictSelect
                    id="address-generator-district"
                    country={options.country}
                    regionCode={options.regionCode}
                    value={options.districtCode}
                    displayMode={options.displayMode}
                    onChange={setDistrict}
                    label={t('tools.address.generator.district')}
                  />
                </div>
              )}
            </div>

            <div className="mt-3 flex flex-wrap items-end gap-3">
              <div>
                <span className="mb-1 block text-[length:var(--text-12)] text-[var(--text-secondary)]">
                  {t('tools.address.generator.display_mode')}
                </span>
                <Segmented<'ui' | 'native'>
                  label={t('tools.address.generator.display_mode')}
                  value={options.displayMode}
                  onChange={setDisplayMode}
                  options={[
                    { value: 'ui', label: t('tools.address.generator.display_ui') },
                    { value: 'native', label: t('tools.address.generator.display_native') },
                  ]}
                />
              </div>
              <div className="min-w-[220px] flex-1">
                <label
                  htmlFor="address-generator-seed"
                  className="mb-1 block text-[length:var(--text-12)] text-[var(--text-secondary)]"
                >
                  {t('tools.address.generator.seed')}
                </label>
                <div className="flex items-center gap-1.5">
                  <Input
                    id="address-generator-seed"
                    value={seedInput}
                    onChange={(event) =>
                      setSeedInput(event.target.value.slice(0, ADDRESS_LIMITS.maxSeedLength))
                    }
                    placeholder={t('tools.address.generator.seed_placeholder')}
                    aria-label={t('tools.address.generator.seed')}
                  />
                  <Tooltip label={t('tools.address.generator.randomize_seed')}>
                    <IconButton
                      label={t('tools.address.generator.randomize_seed')}
                      onClick={() => setSeedInput(randomSeed())}
                    >
                      <RefreshCw size={14} />
                    </IconButton>
                  </Tooltip>
                </div>
                <p className="mt-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                  {t('tools.address.generator.seed_hint')}
                </p>
              </div>
            </div>
          </section>

          <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]/40 p-4">
            <FieldGroupPicker value={options.fieldKeys} onChange={setFieldKeys} />
          </section>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              size="lg"
              icon={<WandSparkles size={15} />}
              onClick={runGenerate}
            >
              {t('tools.address.generator.generate')}
            </Button>
            <div className="w-[130px]">
              <ExportFormatSelect
                value={exportFormat}
                onChange={setExportFormat}
                label={t('tools.address.batch.format')}
              />
            </div>
            <Button variant="ghost" onClick={() => void copyConfigLink()}>
              <Copy size={14} aria-hidden="true" />
              {t('tools.address.generator.copy_link')}
            </Button>
          </div>

          {error && (
            <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">
              {t('tools.address.generator.generate_failed')} {error}
            </p>
          )}
          {historySyncError && (
            <div
              role="status"
              className="flex flex-wrap items-center gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] px-2.5 py-2 text-[length:var(--text-12)] text-[var(--text-secondary)]"
            >
              <span>{t('tools.address.generator.history_sync_failed')}</span>
              <Button size="sm" variant="ghost" onClick={() => void retryHistory()}>
                {t('tools.address.generator.retry')}
              </Button>
            </div>
          )}
        </div>

        <div
          ref={resultRef}
          className={
            isWide
              ? 'flex min-h-0 w-[420px] shrink-0 flex-col overflow-y-auto bg-[var(--bg-sunken)]/30 p-4 xl:w-[480px] xl:p-6'
              : 'flex min-h-[360px] flex-col'
          }
        >
          {current ? (
            <ResultCard
              address={current}
              fieldKeys={options.fieldKeys}
              saved={Boolean(savedRecordId)}
              busy={saving}
              exportFormat={exportFormat}
              onRegenerate={runGenerate}
              onSave={() => void ensureSaved()}
              onShare={() => void share()}
              onExport={() =>
                downloadAddress(current, options.fieldKeys, exportFormat, {
                  includeSensitive: settings.includeSensitiveInExport,
                })
              }
            />
          ) : (
            <div className="flex h-full min-h-[280px] items-center justify-center rounded-[var(--r-lg)] border border-dashed border-[var(--border-subtle)]">
              <Empty
                art="select"
                title={t('tools.address.generator.empty_title')}
                description={t('tools.address.generator.empty_desc')}
                compact
              />
            </div>
          )}
          <p className="sr-only" aria-live="polite">
            {current ? formatDisplayName(current) : ''}
          </p>
        </div>
      </div>

      <ShareDialog
        open={shareOpen}
        recordId={shareRecordId}
        defaultExpiryDays={settings.shareExpiryDays}
        onClose={() => setShareOpen(false)}
      />
    </div>
  )
}
