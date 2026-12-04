import { useCallback, useEffect, useRef, useState } from 'react'
import { Copy, RotateCcw, Star, Trash2 } from 'lucide-react'
import type { AddressCountryCode, AddressHistoryEntry } from '@shared/tools/address/types'
import { ADDRESS_FIELD_DEFINITION_MAP } from '@shared/tools/address/fields'
import { addressToPlainText } from '@shared/tools/address/engine/export'
import { formatDisplayName } from '@shared/tools/address/engine/format'
import { countryFlag } from '@shared/country'
import { Button, IconButton } from '../../../../components/primitives'
import { Input } from '../../../../components/form'
import { Empty, LoadingBlock } from '../../../../components/feedback'
import { Tooltip, confirm } from '../../../../components/overlay'
import { copyText } from '../../../../lib/clipboard'
import { navigateToAddress } from '../../../../lib/app-history'
import { getLocale, t } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { useToolsStore } from '../../store'
import { addressApi } from '../api'
import { formatDateTime, formatDay } from '../lib'
import { CountryFilterSelect } from '../components/CountrySelect'
import { useAddressStore } from '../store'

const PAGE_SIZE = 30

export function HistoryView() {
  const autoSaveHistory = useAddressStore((s) => s.settings.autoSaveHistory)
  const [entries, setEntries] = useState<AddressHistoryEntry[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [query, setQuery] = useState('')
  const [country, setCountry] = useState<AddressCountryCode | ''>('')
  const [busy, setBusy] = useState(false)
  const offsetRef = useRef(0)
  const requestRef = useRef(0)

  const fetchHistory = useCallback(
    async (reset: boolean) => {
      const requestId = ++requestRef.current
      if (reset) setLoading(true)
      setError(false)
      try {
        const data = await addressApi.listHistory({
          query: query.trim() || undefined,
          country: country || undefined,
          limit: PAGE_SIZE,
          offset: reset ? 0 : offsetRef.current,
        })
        if (requestId !== requestRef.current) return
        setEntries((prev) => (reset ? data.items : [...prev, ...data.items]))
        setTotal(data.total)
        offsetRef.current = (reset ? 0 : offsetRef.current) + data.items.length
      } catch {
        if (requestId === requestRef.current) setError(true)
      } finally {
        if (requestId === requestRef.current) setLoading(false)
      }
    },
    [query, country],
  )

  useEffect(() => {
    const timer = window.setTimeout(() => {
      offsetRef.current = 0
      void fetchHistory(true)
    }, 250)
    return () => window.clearTimeout(timer)
  }, [fetchHistory])

  const labelOf = (key: keyof typeof ADDRESS_FIELD_DEFINITION_MAP): string =>
    t(ADDRESS_FIELD_DEFINITION_MAP[key].labelKey)

  const restore = (entry: AddressHistoryEntry) => {
    useAddressStore.getState().restore(entry.data, entry.displayMode)
    useToolsStore.getState().setActiveAddressView('generator')
    navigateToAddress('/tools/address', 'view=generator')
  }

  const saveEntry = async (entry: AddressHistoryEntry) => {
    setBusy(true)
    try {
      await addressApi.createRecord({
        label: formatDisplayName(entry.data),
        displayMode: entry.displayMode,
        data: entry.data,
      })
      useUi.getState().toast({ title: t('tools.address.toast.record_saved'), tone: 'success' })
    } catch {
      useUi.getState().toast({ title: t('tools.address.errors.save_failed'), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const copyEntry = async (entry: AddressHistoryEntry) => {
    const ok = await copyText(addressToPlainText(entry.data, undefined, labelOf))
    useUi.getState().toast({
      title: ok ? t('tools.address.toast.copied') : t('tools.address.toast.copy_failed'),
      tone: ok ? 'success' : 'danger',
    })
  }

  const deleteEntry = async (entry: AddressHistoryEntry) => {
    const ok = await confirm({
      title: t('tools.address.history.delete_confirm'),
      confirmLabel: t('tools.address.history.delete'),
      cancelLabel: t('tools.address.record.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await addressApi.deleteHistory(entry.id)
      setEntries((prev) => prev.filter((item) => item.id !== entry.id))
      setTotal((value) => Math.max(0, value - 1))
    } catch {
      useUi.getState().toast({ title: t('tools.address.errors.delete_failed'), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const clearHistory = async () => {
    const ok = await confirm({
      title: t('tools.address.history.clear_confirm'),
      confirmLabel: t('tools.address.history.clear'),
      cancelLabel: t('tools.address.record.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await addressApi.clearHistory()
      setEntries([])
      setTotal(0)
      useUi.getState().toast({ title: t('tools.address.toast.history_cleared'), tone: 'success' })
    } catch {
      useUi.getState().toast({ title: t('tools.address.errors.delete_failed'), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const groups = groupEntries(entries)
  const locale = getLocale()

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      <header className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] p-3 sm:p-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">
            {t('tools.address.history.title')}
          </h1>
          <p className="mt-0.5 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            {t('tools.address.history.count', { count: total })}
          </p>
        </div>
        <div className="w-full sm:w-[240px]">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('tools.address.history.search')}
            aria-label={t('tools.address.history.search')}
          />
        </div>
        <div className="w-[170px]">
          <CountryFilterSelect
            value={country}
            onChange={setCountry}
            label={t('tools.address.generator.country')}
          />
        </div>
        <Button variant="danger" onClick={() => void clearHistory()} disabled={busy || entries.length === 0}>
          {t('tools.address.history.clear')}
        </Button>
      </header>

      {!autoSaveHistory && (
        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-raised)]/50 px-4 py-2 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
          {t('tools.address.history.disabled')}
          <Button
            size="sm"
            variant="ghost"
            className="ml-2"
            onClick={() => useToolsStore.getState().setActiveAddressView('settings')}
          >
            {t('tools.address.nav.settings')}
          </Button>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
        {loading && entries.length === 0 ? (
          <LoadingBlock />
        ) : error ? (
          <div className="flex flex-col items-center gap-3 py-16 text-center">
            <p role="alert" className="text-[length:var(--text-13)] text-[var(--danger)]">
              {t('tools.address.errors.load_failed')}
            </p>
            <Button variant="secondary" onClick={() => void fetchHistory(true)}>
              {t('tools.address.generator.retry')}
            </Button>
          </div>
        ) : entries.length === 0 ? (
          <Empty
            art="trash"
            title={t('tools.address.history.empty_title')}
            description={t('tools.address.history.empty_desc')}
          />
        ) : (
          <div className="space-y-5">
            {groups.map(([key, items]) => (
              <section key={key}>
                <h2 className="mb-1.5 text-[length:var(--text-11)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]">
                  {groupLabel(key, locale)}
                </h2>
                <ul className="divide-y divide-[var(--border-subtle)] rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]/40">
                  {items.map((entry) => (
                    <li key={entry.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                      <span aria-hidden="true" className="text-[length:var(--text-14)]">
                        {countryFlag(entry.data.country)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">
                          {formatDisplayName(entry.data)}
                        </p>
                        <p className="truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                          {entry.data.city}, {entry.data.regionName} · {formatDateTime(entry.createdAt, locale)}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <Tooltip label={t('tools.address.history.restore')}>
                          <IconButton size="sm" label={t('tools.address.history.restore')} onClick={() => restore(entry)}>
                            <RotateCcw size={13} />
                          </IconButton>
                        </Tooltip>
                        <Tooltip label={t('tools.address.generator.save')}>
                          <IconButton size="sm" label={t('tools.address.generator.save')} onClick={() => void saveEntry(entry)} disabled={busy}>
                            <Star size={13} />
                          </IconButton>
                        </Tooltip>
                        <Tooltip label={t('tools.address.generator.copy_all')}>
                          <IconButton size="sm" label={t('tools.address.generator.copy_all')} onClick={() => void copyEntry(entry)}>
                            <Copy size={13} />
                          </IconButton>
                        </Tooltip>
                        <Tooltip label={t('tools.address.history.delete')}>
                          <IconButton size="sm" variant="danger" label={t('tools.address.history.delete')} onClick={() => void deleteEntry(entry)} disabled={busy}>
                            <Trash2 size={13} />
                          </IconButton>
                        </Tooltip>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {entries.length < total && (
              <div className="flex justify-center">
                <Button variant="secondary" loading={loading} onClick={() => void fetchHistory(false)}>
                  {t('tools.address.history.load_more')}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function groupEntries(entries: AddressHistoryEntry[]): Array<[string, AddressHistoryEntry[]]> {
  const map = new Map<string, AddressHistoryEntry[]>()
  for (const entry of entries) {
    const key = new Date(entry.createdAt).toDateString()
    const bucket = map.get(key)
    if (bucket) bucket.push(entry)
    else map.set(key, [entry])
  }
  return [...map.entries()]
}

function groupLabel(key: string, locale: string): string {
  const today = new Date().toDateString()
  const yesterday = new Date(Date.now() - 86_400_000).toDateString()
  if (key === today) return t('tools.address.history.today')
  if (key === yesterday) return t('tools.address.history.yesterday')
  const timestamp = new Date(key).getTime()
  return Number.isFinite(timestamp) ? formatDay(timestamp, locale) : key
}
