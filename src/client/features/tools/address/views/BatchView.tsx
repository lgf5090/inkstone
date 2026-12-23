import { useEffect, useRef, useState } from 'react'
import { Copy, Download, Trash2 } from 'lucide-react'
import type {
  AddressCountryCode,
  AddressDisplayMode,
  AddressExportFormat,
  AddressExportJob,
  AddressFieldKey,
  GeneratedAddress,
} from '@shared/tools/address/types'
import { ADDRESS_EXPORT_FORMATS, ADDRESS_LIMITS } from '@shared/tools/address/constants'
import { resolveFieldKeys } from '@shared/tools/address/fields'
import { generateAddress } from '@shared/tools/address/engine/generate'
import { deriveAddressSeed } from '@shared/tools/address/engine/random'
import { Button, buttonClass, Badge } from '../../../../components/primitives'
import { Input, Segmented } from '../../../../components/form'
import { Empty, LoadingBlock } from '../../../../components/feedback'
import { confirm, Tooltip } from '../../../../components/overlay'
import { useSearch } from '../../../../lib/app-history'
import { getLocale, t } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { addressApi, addressExportDownloadUrl } from '../api'
import { copyText } from '../../../../lib/clipboard'
import { formatBytes, formatDateTime } from '../lib'
import { addressConfigPath, parseAddressConfig } from '../deep-link'
import { countryHasDistricts } from '@shared/tools/address/data'
import { CountrySelect, DistrictSelect, RegionSelect } from '../components/CountrySelect'
import {
  ADDRESS_EXPORT_FORMAT_LABELS,
  ExportFormatSelect,
} from '../components/ExportFormatSelect'
import { FieldGroupPicker } from '../components/FieldGroupPicker'
import { randomSeed, useAddressStore } from '../store'

export function BatchView() {
  const settings = useAddressStore((s) => s.settings)
  const [country, setCountry] = useState<AddressCountryCode>(settings.defaultCountry)
  const [regionCode, setRegionCode] = useState(settings.defaultRegion)
  const [districtCode, setDistrictCode] = useState('')
  const [displayMode, setDisplayMode] = useState(settings.displayMode)
  const [count, setCount] = useState('10')
  const [format, setFormat] = useState<AddressExportFormat>(settings.defaultExportFormat)
  const [seed, setSeed] = useState('')
  const [fieldKeys, setFieldKeys] = useState<AddressFieldKey[]>(() =>
    resolveFieldKeys(settings.fieldKeys),
  )
  const [preview, setPreview] = useState<GeneratedAddress[]>([])
  const [exports, setExports] = useState<AddressExportJob[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState(false)
  const offsetRef = useRef(0)
  const settingsLoaded = useAddressStore((s) => s.settingsLoaded)
  const settingsLoadFailed = useAddressStore((s) => s.settingsLoadFailed)
  const search = useSearch()
  const deepLinkRef = useRef<string | null>(null)

  useEffect(() => {
    setFormat(settings.defaultExportFormat)
    setCountry(settings.defaultCountry)
    setRegionCode(settings.defaultRegion)
    setDistrictCode('')
    setDisplayMode(settings.displayMode)
    setFieldKeys(resolveFieldKeys(settings.fieldKeys))
  }, [settings])

  const fetchExports = async (reset: boolean) => {
    if (reset) setLoading(true)
    setError(false)
    try {
      const data = await addressApi.listExports({
        limit: 30,
        offset: reset ? 0 : offsetRef.current,
      })
      setExports((prev) => (reset ? data.items : [...prev, ...data.items]))
      setTotal(data.total)
      offsetRef.current = (reset ? 0 : offsetRef.current) + data.items.length
    } catch {
      setError(true)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void fetchExports(true)
  }, [])

  const parsedCount = Number(count)
  const countValid =
    Number.isInteger(parsedCount) && parsedCount >= 1 && parsedCount <= ADDRESS_LIMITS.maxBatchCount

  const buildPreview = (
    nextCountry: AddressCountryCode,
    nextRegion: string,
    nextDistrict: string,
    nextMode: AddressDisplayMode,
    baseSeed: string,
    size: number,
  ) =>
    Array.from({ length: Math.min(3, size) }, (_, index) =>
      generateAddress({
        country: nextCountry,
        regionCode: nextRegion || null,
        districtCode: nextDistrict || null,
        displayMode: nextMode,
        seed: deriveAddressSeed(baseSeed, index),
        locale: getLocale(),
      }),
    )

  const runPreview = () => {
    if (!countValid) {
      useUi.getState().toast({ title: t('tools.address.batch.count_invalid'), tone: 'danger' })
      return
    }
    const baseSeed = seed.trim() || randomSeed()
    if (!seed.trim()) setSeed(baseSeed)
    setPreview(buildPreview(country, regionCode, districtCode, displayMode, baseSeed, parsedCount))
  }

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
        config.count ||
        config.format ||
        config.fieldKeys,
    )
    if (!hasConfig) return
    const nextCountry = config.country ?? country
    const nextRegion = config.regionCode ?? (config.country ? '' : regionCode)
    const nextDistrict = config.districtCode ?? ''
    const nextMode = config.displayMode ?? displayMode
    const nextCount = config.count ?? (countValid ? parsedCount : 10)
    const nextFormat = config.format ?? format
    const baseSeed = config.seed ?? (seed.trim() || randomSeed())
    setCountry(nextCountry)
    setRegionCode(nextRegion)
    setDistrictCode(nextDistrict)
    setDisplayMode(nextMode)
    setCount(String(nextCount))
    setFormat(nextFormat)
    if (config.fieldKeys && config.fieldKeys.length > 0) setFieldKeys(config.fieldKeys)
    setSeed(baseSeed)
    setPreview(buildPreview(nextCountry, nextRegion, nextDistrict, nextMode, baseSeed, nextCount))
  }, [
    search,
    settingsLoaded,
    settingsLoadFailed,
    country,
    regionCode,
    districtCode,
    displayMode,
    count,
    countValid,
    parsedCount,
    format,
    seed,
  ])

  const copyConfigLink = async () => {
    const path = addressConfigPath('batch', {
      country,
      regionCode: regionCode || undefined,
      districtCode: districtCode || undefined,
      displayMode,
      seed: seed.trim() || undefined,
      fieldKeys,
      count: countValid ? parsedCount : undefined,
      format,
    })
    const ok = await copyText(`${window.location.origin}${path}`)
    useUi.getState().toast({
      title: ok ? t('tools.address.toast.copied') : t('tools.address.toast.copy_failed'),
      tone: ok ? 'success' : 'danger',
    })
  }

  const createExport = async () => {
    if (!countValid) {
      useUi.getState().toast({ title: t('tools.address.batch.count_invalid'), tone: 'danger' })
      return
    }
    if (fieldKeys.length === 0) {
      useUi.getState().toast({ title: t('tools.address.batch.select_fields'), tone: 'danger' })
      return
    }
    setCreating(true)
    setError(false)
    try {
      const job = await addressApi.createExport({
        country,
        regionCode: regionCode || null,
        districtCode: districtCode || null,
        displayMode,
        locale: getLocale(),
        count: parsedCount,
        format,
        fieldKeys,
        seed: seed.trim() || undefined,
        includeSensitive: settings.includeSensitiveInExport,
      })
      setExports((prev) => [job, ...prev])
      setTotal((value) => value + 1)
      useUi.getState().toast({ title: t('tools.address.toast.export_ready'), tone: 'success' })
    } catch {
      useUi.getState().toast({ title: t('tools.address.errors.export_failed'), tone: 'danger' })
    } finally {
      setCreating(false)
    }
  }

  const deleteExport = async (job: AddressExportJob) => {
    const ok = await confirm({
      title: t('tools.address.batch.delete_confirm'),
      confirmLabel: t('tools.address.batch.delete'),
      cancelLabel: t('tools.address.record.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    try {
      await addressApi.deleteExport(job.id)
      setExports((prev) => prev.filter((item) => item.id !== job.id))
      setTotal((value) => Math.max(0, value - 1))
      useUi.getState().toast({ title: t('tools.address.toast.export_deleted'), tone: 'success' })
    } catch {
      useUi.getState().toast({ title: t('tools.address.errors.delete_failed'), tone: 'danger' })
    }
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      <header className="border-b border-[var(--border-subtle)] p-3 sm:p-4">
        <h1 className="text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">
          {t('tools.address.batch.title')}
        </h1>
        <p className="mt-0.5 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
          {t('tools.address.batch.desc')}
        </p>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
        <div className="grid gap-4 xl:grid-cols-2">
          <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]/40 p-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <span className="mb-1 block text-[length:var(--text-12)] text-[var(--text-secondary)]">
                  {t('tools.address.generator.country')}
                </span>
                <CountrySelect
                  value={country}
                  onChange={(value) => {
                    setCountry(value)
                    setRegionCode('')
                    setDistrictCode('')
                  }}
                  label={t('tools.address.generator.country')}
                />
              </div>
              <div>
                <span className="mb-1 block text-[length:var(--text-12)] text-[var(--text-secondary)]">
                  {t('tools.address.generator.region')}
                </span>
                <RegionSelect
                  country={country}
                  value={regionCode}
                  displayMode={displayMode}
                  onChange={(value) => {
                    setRegionCode(value)
                    setDistrictCode('')
                  }}
                  label={t('tools.address.generator.region')}
                />
              </div>
              {countryHasDistricts(country) && (
                <div>
                  <span className="mb-1 block text-[length:var(--text-12)] text-[var(--text-secondary)]">
                    {t('tools.address.generator.district')}
                  </span>
                  <DistrictSelect
                    country={country}
                    regionCode={regionCode}
                    value={districtCode}
                    displayMode={displayMode}
                    onChange={setDistrictCode}
                    label={t('tools.address.generator.district')}
                  />
                </div>
              )}
              <div>
                <span className="mb-1 block text-[length:var(--text-12)] text-[var(--text-secondary)]">
                  {t('tools.address.batch.count')}
                </span>
                <Input
                  type="number"
                  min={1}
                  max={ADDRESS_LIMITS.maxBatchCount}
                  value={count}
                  onChange={(event) => setCount(event.target.value)}
                  aria-label={t('tools.address.batch.count')}
                  aria-invalid={!countValid}
                />
                <p className="mt-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                  {t('tools.address.generator.limit_hint')}
                </p>
              </div>
              <div>
                <span className="mb-1 block text-[length:var(--text-12)] text-[var(--text-secondary)]">
                  {t('tools.address.batch.format')}
                </span>
                <ExportFormatSelect
                  value={format}
                  onChange={setFormat}
                  label={t('tools.address.batch.format')}
                />
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-end gap-3">
              <div>
                <span className="mb-1 block text-[length:var(--text-12)] text-[var(--text-secondary)]">
                  {t('tools.address.generator.display_mode')}
                </span>
                <Segmented<'ui' | 'native'>
                  label={t('tools.address.generator.display_mode')}
                  value={displayMode}
                  onChange={setDisplayMode}
                  options={[
                    { value: 'ui', label: t('tools.address.generator.display_ui') },
                    { value: 'native', label: t('tools.address.generator.display_native') },
                  ]}
                />
              </div>
              <div className="min-w-[200px] flex-1">
                <span className="mb-1 block text-[length:var(--text-12)] text-[var(--text-secondary)]">
                  {t('tools.address.generator.seed')}
                </span>
                <Input
                  value={seed}
                  onChange={(event) => setSeed(event.target.value.slice(0, ADDRESS_LIMITS.maxSeedLength))}
                  placeholder={t('tools.address.generator.seed_placeholder')}
                  aria-label={t('tools.address.generator.seed')}
                />
              </div>
            </div>

            <div className="mt-3">
              <FieldGroupPicker value={fieldKeys} onChange={setFieldKeys} />
            </div>

            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="secondary" onClick={runPreview} disabled={creating}>
                {t('tools.address.batch.preview')}
              </Button>
              <Button variant="primary" onClick={() => void createExport()} loading={creating} disabled={!countValid}>
                {t('tools.address.batch.create_export')}
              </Button>
              <Button variant="ghost" onClick={() => void copyConfigLink()}>
                <Copy size={14} aria-hidden="true" />
                {t('tools.address.generator.copy_link')}
              </Button>
            </div>
            {!countValid && (
              <p role="alert" className="mt-2 text-[length:var(--text-12)] text-[var(--danger)]">
                {t('tools.address.batch.count_invalid')}
              </p>
            )}
            {error && (
              <p role="alert" className="mt-2 text-[length:var(--text-12)] text-[var(--danger)]">
                {t('tools.address.errors.load_failed')}
              </p>
            )}
          </section>

          <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]/40 p-4">
            <h2 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
              {t('tools.address.batch.preview')}
            </h2>
            {preview.length === 0 ? (
              <p className="mt-2 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                {t('tools.address.generator.empty_desc')}
              </p>
            ) : (
              <ul className="mt-2 space-y-2">
                {preview.map((address, index) => (
                  <li
                    key={`${address.seed}-${index}`}
                    className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2"
                  >
                    <p className="text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">
                      {address.firstName} {address.lastName}
                    </p>
                    <p className="mt-0.5 whitespace-pre-line text-[length:var(--text-12)] text-[var(--text-secondary)]">
                      {address.fullAddress}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <section className="mt-4 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]/40">
          <header className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-2.5">
            <h2 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
              {ADDRESS_EXPORT_FORMATS.map((item) => t(ADDRESS_EXPORT_FORMAT_LABELS[item])).join(' / ')}
            </h2>
            <Badge tone="neutral">{total}</Badge>
          </header>
          <div className="p-3">
            {loading && exports.length === 0 ? (
              <LoadingBlock />
            ) : exports.length === 0 ? (
              <Empty
                art="archive"
                title={t('tools.address.batch.empty_title')}
                description={t('tools.address.batch.empty_desc')}
                compact
              />
            ) : (
              <div className="space-y-2">
                <ul className="divide-y divide-[var(--border-subtle)] rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)]">
                  {exports.map((job) => (
                    <li key={job.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                      <Badge tone="accent">{job.format.toUpperCase()}</Badge>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[length:var(--text-12)] text-[var(--text-primary)]">
                          {t('tools.address.export.count', { count: job.count })} · {formatBytes(job.fileSize)}
                        </p>
                        <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                          {formatDateTime(job.createdAt, getLocale())}
                        </p>
                      </div>
                      <a
                        className={buttonClass({ variant: 'secondary', size: 'sm' })}
                        href={addressExportDownloadUrl(job.id)}
                        download
                      >
                        <Download size={13} />
                        {t('tools.address.batch.download')}
                      </a>
                      <Tooltip label={t('tools.address.batch.delete')}>
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={() => void deleteExport(job)}
                          aria-label={t('tools.address.batch.delete')}
                        >
                          <Trash2 size={13} />
                        </Button>
                      </Tooltip>
                    </li>
                  ))}
                </ul>
                {exports.length < total && (
                  <div className="flex justify-center">
                    <Button variant="secondary" loading={loading} onClick={() => void fetchExports(false)}>
                      {t('tools.address.batch.load_more')}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}
