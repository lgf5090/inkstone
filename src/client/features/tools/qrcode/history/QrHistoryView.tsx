import { useCallback, useEffect, useRef, useState } from 'react'
import { Download, ImageOff, RefreshCw, Trash2, Undo2 } from 'lucide-react'
import type { QrCodeRecord, QrContentType } from '../../../../../shared/tools/qrcode/types'
import { deleteQrRecord, fetchQrRecords } from '../api'
import { saveUrlAsFile } from '../engine/export-pipeline'
import { useQrCodeStore } from '../store'
import { useToolsStore } from '../../store'
import { Button, IconButton } from '../../../../components/primitives'
import { Input, Select } from '../../../../components/form'
import { confirm } from '../../../../components/overlay'
import { parseQrStylingOptions } from '../../../../../shared/tools/qrcode/schemas'
import { useUi } from '../../../../store/ui'
import { summarizeQrPayload } from './payload-summary'
import { localeTag, t, type MessageKey } from '../../../../lib/i18n'

const PAGE_SIZE = 24
const SEARCH_DEBOUNCE_MS = 300

const CONTENT_TYPE_OPTIONS: ReadonlyArray<{ value: 'all' | QrContentType; labelKey: MessageKey }> = [
  { value: 'all', labelKey: 'tools.qrcode.history.filter_all' },
  { value: 'text', labelKey: 'tools.qrcode.content.tab_text' },
  { value: 'url', labelKey: 'tools.qrcode.content.tab_url' },
  { value: 'wifi', labelKey: 'tools.qrcode.content.tab_wifi' },
  { value: 'vcard', labelKey: 'tools.qrcode.content.tab_vcard' },
  { value: 'email', labelKey: 'tools.qrcode.content.tab_email' },
  { value: 'phone', labelKey: 'tools.qrcode.content.tab_phone' },
  { value: 'geo', labelKey: 'tools.qrcode.content.tab_geo' },
  { value: 'vevent', labelKey: 'tools.qrcode.content.tab_vevent' },
  { value: 'mecard', labelKey: 'tools.qrcode.content.tab_mecard' },
]

function formatRecordDate(value: string | number): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return new Intl.DateTimeFormat(localeTag(), { year: 'numeric', month: 'short', day: 'numeric' }).format(date)
}

export function QrHistoryView() {
  const [records, setRecords] = useState<QrCodeRecord[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [contentType, setContentType] = useState<'all' | QrContentType>('all')
  const [brokenThumbs, setBrokenThumbs] = useState<Set<string>>(() => new Set())
  const requestSeq = useRef(0)

  const setActiveQrCodeView = useToolsStore((s) => s.setActiveQrCodeView)
  const restoreContent = useQrCodeStore((s) => s.restoreContent)
  const setOptions = useQrCodeStore((s) => s.setOptions)

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [search])

  const loadFirstPage = useCallback(async () => {
    const seq = ++requestSeq.current
    setLoading(true)
    try {
      const data = await fetchQrRecords({
        limit: PAGE_SIZE,
        offset: 0,
        query: debouncedSearch || undefined,
        contentType: contentType === 'all' ? undefined : contentType,
      })
      if (seq !== requestSeq.current) return
      setRecords(data.items)
      setTotal(data.total)
      setBrokenThumbs(new Set())
    } catch {
      if (seq !== requestSeq.current) return
      useUi.getState().toast({ title: t('tools.qrcode.history.load_error'), tone: 'danger' })
    } finally {
      if (seq === requestSeq.current) setLoading(false)
    }
  }, [debouncedSearch, contentType])

  useEffect(() => {
    void loadFirstPage()
  }, [loadFirstPage])

  const handleLoadMore = async () => {
    const seq = requestSeq.current
    setLoadingMore(true)
    try {
      const data = await fetchQrRecords({
        limit: PAGE_SIZE,
        offset: records.length,
        query: debouncedSearch || undefined,
        contentType: contentType === 'all' ? undefined : contentType,
      })
      if (seq !== requestSeq.current) return
      setRecords((prev) => {
        const seen = new Set(prev.map((r) => r.id))
        return [...prev, ...data.items.filter((item) => !seen.has(item.id))]
      })
      setTotal(data.total)
    } catch {
      useUi.getState().toast({ title: t('tools.qrcode.history.load_error'), tone: 'danger' })
    } finally {
      setLoadingMore(false)
    }
  }

  const handleRestore = (record: QrCodeRecord) => {
    // Structured forms (WiFi, vCard, mailto, tel) are restored from their raw payload so the fields are
    // editable again instead of being dumped into the plain-text form.
    restoreContent({ contentType: record.contentType, contentRaw: record.contentRaw })
    try {
      const validated = parseQrStylingOptions(JSON.parse(record.optionsJson))
      if (validated) setOptions(validated)
      else useUi.getState().toast({ title: t('tools.qrcode.history.options_invalid'), tone: 'danger' })
    } catch {
      useUi.getState().toast({ title: t('tools.qrcode.history.options_invalid'), tone: 'danger' })
    }
    setActiveQrCodeView('generator')
    useUi.getState().toast({ title: t('tools.qrcode.history.restored'), tone: 'success' })
  }

  const handleDelete = async (record: QrCodeRecord) => {
    const confirmed = await confirm({
      title: t('tools.qrcode.history.delete_confirm_title'),
      description: t('tools.qrcode.history.delete_confirm_desc'),
      confirmLabel: t('tools.qrcode.history.delete_confirm_button'),
      tone: 'danger',
    })
    if (!confirmed) return

    try {
      await deleteQrRecord(record.id)
      setRecords((prev) => prev.filter((r) => r.id !== record.id))
      setTotal((prev) => Math.max(0, prev - 1))
      useUi.getState().toast({ title: t('tools.qrcode.history.delete_success'), tone: 'success' })
    } catch {
      useUi.getState().toast({ title: t('tools.qrcode.history.delete_error'), tone: 'danger' })
    }
  }

  return (
    <div className="flex h-full flex-col p-4 overflow-y-auto">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h2 className="text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">
            {t('tools.qrcode.history.title')}
          </h2>
          <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {t('tools.qrcode.history.subtitle')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('tools.qrcode.history.search_placeholder')}
            aria-label={t('tools.qrcode.history.search_placeholder')}
            className="w-44 sm:w-56"
          />
          <Select
            value={contentType}
            aria-label={t('tools.qrcode.history.filter_label')}
            onChange={(e) => setContentType(e.target.value as 'all' | QrContentType)}
            className="w-32"
          >
            {CONTENT_TYPE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {t(option.labelKey)}
              </option>
            ))}
          </Select>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadFirstPage()}
            loading={loading}
            icon={<RefreshCw size={14} />}
          >
            {t('tools.qrcode.history.refresh')}
          </Button>
        </div>
      </div>

      {records.length === 0 && !loading ? (
        <div className="flex flex-1 flex-col items-center justify-center text-center p-8 text-[var(--text-tertiary)]">
          <p className="text-[length:var(--text-14)]">
            {debouncedSearch || contentType !== 'all'
              ? t('tools.qrcode.history.no_match')
              : t('tools.qrcode.history.empty')}
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {records.map((record) => {
              // A stored title is a legacy of the old form; the payload is what identifies the code.
              const summary = record.title || summarizeQrPayload(record.contentType, record.contentRaw)
              const thumbBroken = brokenThumbs.has(record.id)
              return (
                <div
                  key={record.id}
                  className="flex flex-col rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3 shadow-xs"
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[length:var(--text-11)] font-semibold uppercase text-[var(--accent)]">
                      {record.contentType}
                    </span>
                    <span className="text-[length:var(--text-10)] text-[var(--text-tertiary)]">
                      {formatRecordDate(record.createdAt)}
                    </span>
                  </div>

                  <div className="flex items-center justify-center bg-white rounded p-2 mb-2 h-36 overflow-hidden">
                    {thumbBroken ? (
                      <span
                        role="img"
                        aria-label={t('tools.qrcode.history.thumb_unavailable')}
                        className="flex flex-col items-center gap-1 text-[var(--text-tertiary)]"
                      >
                        <ImageOff size={22} />
                        <span className="text-[length:var(--text-10)]">
                          {t('tools.qrcode.history.thumb_unavailable')}
                        </span>
                      </span>
                    ) : (
                      <img
                        src={`/api/tools/qrcode/records/${record.id}/file`}
                        alt={summary}
                        loading="lazy"
                        decoding="async"
                        onError={() =>
                          setBrokenThumbs((prev) => {
                            const next = new Set(prev)
                            next.add(record.id)
                            return next
                          })
                        }
                        className="h-full object-contain"
                      />
                    )}
                  </div>

                  <div className="truncate text-[length:var(--text-12)] font-medium text-[var(--text-primary)] mb-1">
                    {summary}
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t border-[var(--border-subtle)] mt-auto">
                    <Button
                      variant="subtle"
                      size="sm"
                      onClick={() => handleRestore(record)}
                      icon={<Undo2 size={13} />}
                    >
                      {t('tools.qrcode.history.edit_again')}
                    </Button>

                    <div className="flex items-center gap-1">
                      <IconButton
                        size="sm"
                        label={t('tools.qrcode.history.download')}
                        onClick={() =>
                          saveUrlAsFile(
                            `/api/tools/qrcode/records/${record.id}/file`,
                            `qrcode-${record.id}.${record.fileType}`
                          )
                        }
                      >
                        <Download size={14} />
                      </IconButton>
                      <IconButton
                        size="sm"
                        label={t('tools.qrcode.history.delete')}
                        onClick={() => handleDelete(record)}
                      >
                        <Trash2 size={14} className="text-[var(--danger)]" />
                      </IconButton>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>

          <div className="mt-4 flex flex-col items-center gap-2">
            <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('tools.qrcode.history.loaded_count', { count: records.length, total })}
            </span>
            {records.length < total && (
              <Button variant="secondary" size="sm" loading={loadingMore} onClick={() => void handleLoadMore()}>
                {t('tools.qrcode.history.load_more')}
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  )
}