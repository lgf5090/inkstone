import { useCallback, useEffect, useRef, useState } from 'react'
import { Download, History, Pencil, Printer, RotateCcw, Search, Trash2 } from 'lucide-react'
import type { IdPhotoRecord } from '@shared/tools/id-photo/types'
import type { IdPhotoExportFormat } from '@shared/tools/id-photo/types'
import { BUILTIN_ID_PHOTO_SPECS } from '@shared/tools/id-photo/specs'
import { t } from '../../../../lib/i18n'
import { Button, IconButton } from '../../../../components/primitives'
import { Field, Input } from '../../../../components/form'
import { SelectMenu } from '../../../../components/select-menu'
import { confirm, Modal } from '../../../../components/overlay'
import { useUi } from '../../../../store/ui'
import { useToolsStore } from '../../store'
import { useIdPhotoStore } from '../store'
import { navigateToAddress } from '../../../../lib/app-history'
import { toolsPathForSubmodule } from '../../store'
import {
  deleteIdPhotoRecord,
  downloadIdPhotoFile,
  listIdPhotoRecords,
  renameIdPhotoRecord,
} from '../api'
import { RenameIdPhotoRecordSchema } from '@shared/tools/id-photo/schemas'

const RECORD_TITLE_MAX = 120

const EXPORT_FORMATS = ['jpg', 'jpeg', 'png', 'webp'] as const


const PAGE_SIZE = 12
const SEARCH_DEBOUNCE_MS = 250
const ALL_SPECS = 'all'
const DOWNLOAD_URL_TTL_MS = 1000

export function IdPhotoHistoryView() {
  const [records, setRecords] = useState<IdPhotoRecord[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [failed, setFailed] = useState(false)
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [specFilter, setSpecFilter] = useState(ALL_SPECS)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<IdPhotoRecord | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [renameError, setRenameError] = useState<string | null>(null)
  const [renameBusy, setRenameBusy] = useState(false)
  const requestId = useRef(0)
  const reloadAbort = useRef<AbortController | null>(null)

  const customSpecs = useIdPhotoStore((s) => s.customSpecs)
  const loadArchivedRecord = useIdPhotoStore((s) => s.loadArchivedRecord)
  const setExportFormat = useIdPhotoStore((s) => s.setExportFormat)
  const setActiveIdPhotoView = useToolsStore((s) => s.setActiveIdPhotoView)

  const specOptions = [
    { value: ALL_SPECS, label: t('tools.id_photo.history.all_specs') },
    ...[...BUILTIN_ID_PHOTO_SPECS, ...customSpecs].map((spec) => ({ value: spec.id, label: spec.name })),
  ]

  const queryParams = useCallback(
    (extra: { offset?: number; cursor?: string } = {}) => ({
      limit: PAGE_SIZE,
      ...extra,
      ...(query ? { search: query } : {}),
      ...(specFilter !== ALL_SPECS ? { specId: specFilter } : {}),
    }),
    [query, specFilter],
  )

  const reload = useCallback(async () => {
    const id = ++requestId.current
    reloadAbort.current?.abort()
    const controller = new AbortController()
    reloadAbort.current = controller
    setLoading(true)
    setFailed(false)
    setLoadingMore(false)
    try {
      const result = await listIdPhotoRecords(queryParams(), controller.signal)
      if (id !== requestId.current) return
      setRecords(result.records)
      setTotal(result.total)
      setNextCursor(result.nextCursor ?? null)
    } catch {
      if (id !== requestId.current || controller.signal.aborted) return
      setFailed(true)
    } finally {
      if (id === requestId.current) setLoading(false)
    }
  }, [queryParams])

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [search])

  useEffect(() => {
    void reload()
    return () => {
      reloadAbort.current?.abort()
    }
  }, [reload])

  const handleLoadMore = async () => {
    if (!nextCursor || loadingMore) return
    const id = requestId.current
    setLoadingMore(true)
    try {
      const result = await listIdPhotoRecords(queryParams({ cursor: nextCursor }))
      if (id !== requestId.current) return
      setRecords((prev) => {
        const seen = new Set(prev.map((item) => item.id))
        return [...prev, ...result.records.filter((item) => !seen.has(item.id))]
      })
      setTotal(result.total)
      setNextCursor(result.nextCursor ?? null)
    } catch {
      if (id !== requestId.current) return
      useUi.getState().toast({ title: t('tools.id_photo.history.load_failed'), tone: 'danger' })
    } finally {
      if (id === requestId.current) setLoadingMore(false)
    }
  }

  const handleDownload = async (record: IdPhotoRecord, kind: 'photo' | 'print') => {
    try {
      const blob = await downloadIdPhotoFile(record.id, kind)
      const href = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = href
      anchor.download = `${record.title || 'id-photo'}-${kind === 'print' ? 'print' : 'photo'}.${record.fileType}`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      setTimeout(() => URL.revokeObjectURL(href), DOWNLOAD_URL_TTL_MS)
    } catch {
      useUi.getState().toast({ title: t('tools.id_photo.history.download_failed'), tone: 'danger' })
    }
  }

  const handleDelete = async (record: IdPhotoRecord) => {
    const confirmed = await confirm({
      title: t('tools.id_photo.history.delete_title'),
      description: t('tools.id_photo.history.delete_desc'),
      confirmLabel: t('tools.id_photo.common.delete'),
      cancelLabel: t('tools.id_photo.common.cancel'),
      tone: 'danger',
    })
    if (!confirmed) return

    try {
      const outcome = await deleteIdPhotoRecord(record.id)
      setRecords((prev) => prev.filter((item) => item.id !== record.id))
      setTotal((prev) => Math.max(0, prev - 1))
      useUi.getState().toast({
        title: outcome?.storageCleaned === false
          ? t('tools.id_photo.history.storage_pending')
          : t('tools.id_photo.history.delete_success'),
        tone: outcome?.storageCleaned === false ? 'warning' : 'default',
      })
    } catch {
      useUi.getState().toast({ title: t('tools.id_photo.history.delete_failed'), tone: 'danger' })
    }
  }

  const handleRename = async () => {
    if (!renaming) return
    const parsed = RenameIdPhotoRecordSchema.safeParse({ title: renameValue })
    if (!parsed.success) {
      setRenameError(t('tools.id_photo.history.rename_invalid'))
      return
    }
    setRenameBusy(true)
    try {
      const updated = await renameIdPhotoRecord(renaming.id, parsed.data.title)
      setRecords((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))
      setRenaming(null)
      setRenameError(null)
      useUi.getState().toast({ title: t('tools.id_photo.history.renamed', { title: updated.title }), tone: 'default' })
    } catch {
      setRenameError(t('tools.id_photo.history.rename_failed'))
    } finally {
      setRenameBusy(false)
    }
  }

  const handleLoadEdit = async (record: IdPhotoRecord) => {
    const outcome = await loadArchivedRecord({
      src: `/api/tools/id-photo/records/${record.id}/file`,
      specId: record.specId,
      optionsJson: record.optionsJson,
      bgColor: record.bgColor,
    })
    if (outcome === 'invalid_options') {
      useUi.getState().toast({ title: t('tools.id_photo.history.load_failed'), tone: 'danger' })
      return
    }
    if (outcome === 'decode_failed') {
      useUi.getState().toast({ title: t('tools.id_photo.content.decode_failed'), tone: 'danger' })
      return
    }
    if (outcome === 'spec_missing') {
      useUi.getState().toast({ title: t('tools.id_photo.history.spec_missing'), tone: 'warning' })
    }
    if ((EXPORT_FORMATS as readonly string[]).includes(record.fileType)) {
      setExportFormat(record.fileType as IdPhotoExportFormat)
    }
    setActiveIdPhotoView('studio')
    navigateToAddress(toolsPathForSubmodule('id_photo'), 'view=studio')
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-y-auto p-4 sm:p-6 max-w-5xl mx-auto gap-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
        <div className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-[var(--r-md)] bg-[var(--accent-soft)] text-[var(--accent-on-soft)]">
            <History size={22} aria-hidden />
          </div>
          <div>
            <h2 className="text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">
              {t('tools.id_photo.history.title')}
            </h2>
            <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
              {t('tools.id_photo.history.showing', { shown: records.length, total })}
            </p>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full sm:w-auto">
          <SelectMenu
            label={t('tools.id_photo.history.filter_spec')}
            value={specFilter}
            options={specOptions}
            onChange={setSpecFilter}
            width={240}
            className="w-full sm:w-52"
          />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t('tools.id_photo.history.search_placeholder')}
            aria-label={t('tools.id_photo.history.search_placeholder')}
            leading={<Search size={14} aria-hidden="true" />}
            className="w-full sm:w-64"
          />
        </div>
      </div>

      {loading && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3" aria-busy="true">
          {Array.from({ length: 3 }).map((_, index) => (
            <div
              key={index}
              className="h-32 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]"
            />
          ))}
        </div>
      )}

      {!loading && failed && (
        <div className="flex flex-col items-start gap-2">
          <p className="text-[length:var(--text-13)] font-medium text-[var(--danger)]">
            {t('tools.id_photo.history.load_failed')}
          </p>
          <Button variant="secondary" onClick={() => {
            void reload()
          }}>
            <RotateCcw size={14} className="mr-1.5" aria-hidden />
            <span>{t('tools.id_photo.history.retry')}</span>
          </Button>
        </div>
      )}

      {!loading && !failed && records.length === 0 && (
        <div className="flex flex-col items-center justify-center gap-2 py-16 text-center text-[var(--text-tertiary)]">
          <History size={36} aria-hidden />
          <p className="text-[length:var(--text-13)]">{t('tools.id_photo.history.empty')}</p>
        </div>
      )}

      {!loading && !failed && records.length > 0 && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {records.map((record) => (
              <div
                key={record.id}
                className="flex min-w-0 flex-col justify-between rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3.5 shadow-xs"
              >
                <div className="flex items-start gap-3">
                  <div className="h-20 w-16 shrink-0 overflow-hidden rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)]">
                    <img
                      src={`/api/tools/id-photo/records/${record.id}/file`}
                      alt={record.title}
                      width={record.widthPx}
                      height={record.heightPx}
                      loading="lazy"
                      decoding="async"
                      className="h-full w-full object-cover"
                    />
                  </div>

                  <div className="flex flex-col min-w-0 flex-1 gap-1">
                    <h4 className="break-words text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
                      {record.title}
                    </h4>
                    <p className="break-words text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                      {record.specName} ({record.widthPx}×{record.heightPx} {t('tools.id_photo.unit.px')})
                    </p>
                    <p className="text-[length:var(--text-10)] text-[var(--text-tertiary)] font-mono">
                      {new Date(record.createdAt).toISOString().slice(0, 10)}
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-2.5 mt-3">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      void handleLoadEdit(record)
                    }}
                  >
                    <RotateCcw size={12} className="mr-1" aria-hidden />
                    <span>{t('tools.id_photo.history.load_edit')}</span>
                  </Button>

                  <div className="flex items-center gap-1">
                    <IconButton
                      size="sm"
                      label={t('tools.id_photo.export.download_photo')}
                      onClick={() => {
                        void handleDownload(record, 'photo')
                      }}
                    >
                      <Download size={14} aria-hidden="true" />
                    </IconButton>
                    {record.hasPrintSheet && (
                      <IconButton
                        size="sm"
                        label={t('tools.id_photo.export.download_print')}
                        onClick={() => {
                          void handleDownload(record, 'print')
                        }}
                      >
                        <Printer size={14} aria-hidden="true" />
                      </IconButton>
                    )}
                    <IconButton
                      size="sm"
                      label={t('tools.id_photo.history.rename')}
                      onClick={() => {
                        setRenaming(record)
                        setRenameValue(record.title)
                        setRenameError(null)
                      }}
                    >
                      <Pencil size={13} aria-hidden />
                    </IconButton>
                    <IconButton
                      size="sm"
                      variant="danger"
                      label={t('tools.id_photo.common.delete')}
                      onClick={() => {
                        void handleDelete(record)
                      }}
                    >
                      <Trash2 size={13} aria-hidden />
                    </IconButton>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {nextCursor && (
            <div className="flex justify-center pt-1">
              <Button
                variant="secondary"
                disabled={loadingMore}
                onClick={() => {
                  void handleLoadMore()
                }}
              >
                <span>{t('tools.id_photo.common.load_more')}</span>
              </Button>
            </div>
          )}
        </>
      )}

      <Modal
        open={renaming !== null}
        onClose={() => {
          setRenaming(null)
          setRenameError(null)
        }}
        title={t('tools.id_photo.history.rename_title')}
        width={420}
      >
        <form
          className="flex flex-col gap-4 p-4"
          onSubmit={(event) => {
            event.preventDefault()
            void handleRename()
          }}
        >
          <Field
            label={t('tools.id_photo.history.rename')}
            hint={renameError ?? t('tools.id_photo.history.rename_hint')}
          >
            <Input
              value={renameValue}
              onChange={(event) => setRenameValue(event.target.value)}
              maxLength={RECORD_TITLE_MAX}
              invalid={renameError !== null || undefined}
              aria-invalid={renameError !== null || undefined}
              data-testid="id-photo-rename-input"
            />
          </Field>

          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setRenaming(null)
                setRenameError(null)
              }}
            >
              {t('tools.id_photo.common.cancel')}
            </Button>
            <Button type="submit" variant="primary" disabled={renameBusy || !renameValue.trim()}>
              {t('tools.id_photo.common.save')}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
