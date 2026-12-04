import { useCallback, useEffect, useRef, useState } from 'react'
import type { AddressCountryCode, AddressRecord } from '@shared/tools/address/types'
import { ADDRESS_FIELD_DEFINITION_MAP } from '@shared/tools/address/fields'
import { addressToPlainText, serializeAddresses } from '@shared/tools/address/engine/export'
import { Button, Badge } from '../../../../components/primitives'
import { Input } from '../../../../components/form'
import { Empty, LoadingBlock } from '../../../../components/feedback'
import { SelectMenu } from '../../../../components/select-menu'
import { confirm } from '../../../../components/overlay'
import { copyText } from '../../../../lib/clipboard'
import { t } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { addressApi } from '../api'
import { downloadBytes } from '../lib'
import { CountryFilterSelect } from '../components/CountrySelect'
import { RecordCard } from '../components/RecordCard'
import { AddressDetailModal } from '../components/AddressDetailModal'
import { ShareDialog } from '../components/ShareDialog'
import { useAddressStore } from '../store'

const PAGE_SIZE = 30
type SortMode = 'pinned' | 'recent' | 'oldest'

export function FavoritesView() {
  const defaultShareExpiryDays = useAddressStore((s) => s.settings.shareExpiryDays)
  const [records, setRecords] = useState<AddressRecord[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [query, setQuery] = useState('')
  const [country, setCountry] = useState<AddressCountryCode | ''>('')
  const [sort, setSort] = useState<SortMode>('pinned')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [detail, setDetail] = useState<AddressRecord | null>(null)
  const [shareRecord, setShareRecord] = useState<AddressRecord | null>(null)
  const [busy, setBusy] = useState(false)
  const offsetRef = useRef(0)
  const requestRef = useRef(0)

  const fetchRecords = useCallback(
    async (reset: boolean) => {
      const requestId = ++requestRef.current
      if (reset) setLoading(true)
      setError(false)
      try {
        const data = await addressApi.listRecords({
          query: query.trim() || undefined,
          country: country || undefined,
          sort,
          limit: PAGE_SIZE,
          offset: reset ? 0 : offsetRef.current,
        })
        if (requestId !== requestRef.current) return
        setRecords((prev) => (reset ? data.items : [...prev, ...data.items]))
        setTotal(data.total)
        offsetRef.current = (reset ? 0 : offsetRef.current) + data.items.length
      } catch {
        if (requestId === requestRef.current) setError(true)
      } finally {
        if (requestId === requestRef.current) setLoading(false)
      }
    },
    [query, country, sort],
  )

  useEffect(() => {
    const timer = window.setTimeout(() => {
      offsetRef.current = 0
      void fetchRecords(true)
    }, 250)
    return () => window.clearTimeout(timer)
  }, [fetchRecords])

  const labelOf = (key: keyof typeof ADDRESS_FIELD_DEFINITION_MAP): string =>
    t(ADDRESS_FIELD_DEFINITION_MAP[key].labelKey)

  const copyRecord = async (record: AddressRecord) => {
    const ok = await copyText(addressToPlainText(record.data, undefined, labelOf))
    useUi.getState().toast({
      title: ok ? t('tools.address.toast.copied') : t('tools.address.toast.copy_failed'),
      tone: ok ? 'success' : 'danger',
    })
  }

  const togglePin = async (record: AddressRecord) => {
    setBusy(true)
    const next = !record.isPinned
    setRecords((prev) =>
      prev.map((item) => (item.id === record.id ? { ...item, isPinned: next } : item)),
    )
    try {
      await addressApi.updateRecord(record.id, { isPinned: next })
      useUi.getState().toast({
        title: next ? t('tools.address.toast.pinned') : t('tools.address.toast.unpinned'),
        tone: 'success',
      })
      void fetchRecords(true)
    } catch {
      setRecords((prev) =>
        prev.map((item) => (item.id === record.id ? { ...item, isPinned: !next } : item)),
      )
      useUi.getState().toast({ title: t('tools.address.errors.save_failed'), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const deleteRecord = async (record: AddressRecord) => {
    const ok = await confirm({
      title: t('tools.address.confirm.delete_record'),
      description: record.label,
      confirmLabel: t('tools.address.favorites.delete'),
      cancelLabel: t('tools.address.record.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await addressApi.deleteRecord(record.id)
      setRecords((prev) => prev.filter((item) => item.id !== record.id))
      setSelected((prev) => {
        const next = new Set(prev)
        next.delete(record.id)
        return next
      })
      setTotal((value) => Math.max(0, value - 1))
      useUi.getState().toast({ title: t('tools.address.toast.record_deleted'), tone: 'success' })
    } catch {
      useUi.getState().toast({ title: t('tools.address.errors.delete_failed'), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const exportSelected = () => {
    const items = records.filter((record) => selected.has(record.id))
    if (items.length === 0) {
      useUi.getState().toast({ title: t('tools.address.favorites.select_hint'), tone: 'danger' })
      return
    }
    const serialized = serializeAddresses('csv', items.map((record) => record.data), undefined)
    downloadBytes(`favorite-addresses-${new Date().toISOString().slice(0, 10)}.csv`, serialized.bytes, serialized.contentType)
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      <header className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] p-3 sm:p-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">
            {t('tools.address.favorites.title')}
          </h1>
          <p className="mt-0.5 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            {t('tools.address.favorites.count', { count: total })}
          </p>
        </div>
        <div className="w-full sm:w-[240px]">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('tools.address.favorites.search')}
            aria-label={t('tools.address.favorites.search')}
          />
        </div>
        <div className="w-[170px]">
          <CountryFilterSelect
            value={country}
            onChange={setCountry}
            label={t('tools.address.generator.country')}
          />
        </div>
        <div className="w-[150px]">
          <SelectMenu<SortMode>
            label={t('tools.address.favorites.sort')}
            value={sort}
            options={[
              { value: 'pinned', label: t('tools.address.favorites.sort_pinned') },
              { value: 'recent', label: t('tools.address.favorites.sort_recent') },
              { value: 'oldest', label: t('tools.address.favorites.sort_oldest') },
            ]}
            onChange={setSort}
          />
        </div>
        <Button variant="secondary" onClick={exportSelected} disabled={selected.size === 0 || busy}>
          {t('tools.address.favorites.export_selected')}
          {selected.size > 0 && <Badge tone="accent">{selected.size}</Badge>}
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
        {loading && records.length === 0 ? (
          <LoadingBlock />
        ) : error ? (
          <div className="flex flex-col items-center gap-3 py-16 text-center">
            <p role="alert" className="text-[length:var(--text-13)] text-[var(--danger)]">
              {t('tools.address.errors.load_failed')}
            </p>
            <Button variant="secondary" onClick={() => void fetchRecords(true)}>
              {t('tools.address.generator.retry')}
            </Button>
          </div>
        ) : records.length === 0 ? (
          <Empty
            art="starred"
            title={t('tools.address.favorites.empty_title')}
            description={t('tools.address.favorites.empty_desc')}
          />
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {records.map((record) => (
                <RecordCard
                  key={record.id}
                  record={record}
                  selected={selected.has(record.id)}
                  onSelect={(checked) =>
                    setSelected((prev) => {
                      const next = new Set(prev)
                      if (checked) next.add(record.id)
                      else next.delete(record.id)
                      return next
                    })
                  }
                  onOpen={() => setDetail(record)}
                  onPin={() => void togglePin(record)}
                  onCopy={() => void copyRecord(record)}
                  onShare={() => setShareRecord(record)}
                  onDelete={() => void deleteRecord(record)}
                />
              ))}
            </div>
            {records.length < total && (
              <div className="flex justify-center">
                <Button variant="secondary" loading={loading} onClick={() => void fetchRecords(false)}>
                  {t('tools.address.favorites.load_more')}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      <AddressDetailModal
        open={Boolean(detail)}
        record={detail}
        onClose={() => setDetail(null)}
        onUpdated={(updated) => {
          setRecords((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))
          setDetail(updated)
        }}
        onShare={(record) => {
          setDetail(null)
          setShareRecord(record)
        }}
      />

      <ShareDialog
        open={Boolean(shareRecord)}
        recordId={shareRecord?.id ?? null}
        defaultExpiryDays={defaultShareExpiryDays}
        onClose={() => setShareRecord(null)}
      />
    </div>
  )
}
