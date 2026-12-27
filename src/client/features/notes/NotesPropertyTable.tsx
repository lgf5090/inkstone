import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownUp, Columns2, Copy, Pencil, Plus, Save, Settings2, Table2, Trash2, X } from 'lucide-react'
import { setFrontMatterValue, type FrontMatterListItem, type FrontMatterValue } from '@shared/markdown-utils'
import { NOTE_VIEW_FILTER_OPS, filterLeafSummary } from '@shared/note-views'
import type {
  NotePropertyKeyInfo,
  NotePropertyTableRow,
  NoteView,
  NoteViewConfig,
  NoteViewFilter,
  NoteViewFilterOp,
} from '@shared/types'
import { Button, IconButton } from '../../components/primitives'
import { Checkbox, Input, Select } from '../../components/form'
import { DatePicker } from '../../components/date-picker'
import { FilterInput } from '../../components/FilterInput'
import { Menu, Modal, confirm, prompt, type MenuItem } from '../../components/overlay'
import { notesApi } from '../../lib/api-notes'
import { noteData } from './note-data'
import { takePendingPropertyView } from '../../lib/note-view-embed'
import { PropertyKeysPanel } from './PropertyKeysPanel'
import { compileQuery } from '../../lib/query-match'
import { useDebounced } from '../../lib/hooks'
import { isEnterKey, isImeComposing } from '../../lib/ime'
import { t } from '../../lib/i18n'
import { useNotes } from '../../store/notes'
import { useUi } from '../../store/ui'

const DATE_VALUE = /^\d{4}-\d{2}-\d{2}(?:[T ][0-9:.+-]+)?$/
const PROPERTY_TABLE_PAGE_CAP = 20

interface FlatFilter {
  key: string
  op: NoteViewFilterOp
  value: string
}

function isLeafFilter(filter: NoteViewFilter): filter is Extract<NoteViewFilter, { key: string }> {
  return 'key' in filter && 'op' in filter
}

function flatFiltersOf(config: NoteViewConfig): { leaves: FlatFilter[]; complex: NoteViewFilter | null } {
  const filter = config.filters
  if (!filter) return { leaves: [], complex: null }
  if (isLeafFilter(filter)) {
    return { leaves: [{ key: filter.key, op: filter.op, value: String(filter.value ?? '') }], complex: null }
  }
  if (filter.and && filter.and.every(isLeafFilter)) {
    return {
      leaves: filter.and.map((leaf) => ({ key: leaf.key, op: leaf.op, value: String(leaf.value ?? '') })),
      complex: null,
    }
  }
  return { leaves: [], complex: filter }
}

function valueForOp(op: NoteViewFilterOp, raw: string): string | number | boolean | Array<string | number> {
  const trimmed = raw.trim()
  if (op === 'dateBetween') {
    return trimmed.split(',').map((part) => part.trim()).filter(Boolean).slice(0, 2)
  }
  if (op === 'contains' || op === 'startsWith' || op === 'tagHas') return trimmed
  if (trimmed === 'true') return true
  if (trimmed === 'false') return false
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed)
  return trimmed
}

function filtersFromDrafts(drafts: FlatFilter[]): NoteViewFilter | undefined {
  const usable = drafts.filter((draft) => draft.key.trim() && (draft.op === 'isEmpty' || draft.op === 'notEmpty' || draft.value.trim()))
  const leaves: NoteViewFilter[] = usable.map((draft) => {
    if (draft.op === 'isEmpty' || draft.op === 'notEmpty') return { key: draft.key, op: draft.op }
    return { key: draft.key, op: draft.op, value: valueForOp(draft.op, draft.value) }
  })
  if (leaves.length === 0) return undefined
  if (leaves.length === 1) return leaves[0]
  return { and: leaves }
}

function displayValue(value: unknown): string {
  if (Array.isArray(value)) return value.map((item) => String(item ?? '')).join(', ')
  return value === null || value === undefined ? '' : String(value)
}

function frontMatterValue(value: unknown): FrontMatterValue {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.map((item): FrontMatterListItem =>
    typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean'
      ? item
      : JSON.stringify(item) ?? '')
  return JSON.stringify(value) ?? ''
}

function PropertyEditor({ label, value, disabled, onCommit }: {
  label: string
  value: unknown
  disabled: boolean
  onCommit: (value: unknown) => void
}) {
  const text = displayValue(value)
  const [draft, setDraft] = useState(text)
  const [committed, setCommitted] = useState(text)
  if (text !== committed) {
    setCommitted(text)
    setDraft(text)
  }
  const commit = () => {
    if (draft === committed) return
    setCommitted(draft)
    if (Array.isArray(value)) onCommit(draft.split(',').map((item) => item.trim()).filter(Boolean))
    else if (typeof value === 'number') onCommit(draft.trim() === '' ? '' : Number(draft))
    else onCommit(draft)
  }
  if (typeof value === 'boolean') {
    return <Checkbox checked={value} disabled={disabled} ariaLabel={label} onChange={onCommit}/>
  }
  if (typeof value === 'string' && DATE_VALUE.test(value)) {
    return <DatePicker label={label} value={value.slice(0, 10)} withTime={value.includes('T')} onChange={onCommit}/>
  }
  return (
    <Input
      type={typeof value === 'number' ? 'number' : 'text'}
      value={draft}
      disabled={disabled}
      aria-label={label}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (isImeComposing(event)) return
        if (isEnterKey(event)) {
          event.preventDefault()
          commit()
          event.currentTarget.blur()
        }
        if (event.key === 'Escape') {
          setDraft(committed)
          event.currentTarget.blur()
        }
      }}
      className="h-8 min-w-40 border-transparent bg-transparent px-1.5 hover:border-[var(--border-subtle)]"
    />
  )
}

export function NotesPropertyTable({ onClose }: { onClose: () => void }) {
  const [rows, setRows] = useState<NotePropertyTableRow[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const debouncedQuery = useDebounced(query.trim(), 250)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState<string | null>(null)
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(null)
  const [views, setViews] = useState<NoteView[]>([])
  const [selectedViewId, setSelectedViewId] = useState('')
  const pendingViewRef = useRef(takePendingPropertyView())
  const [propertyKeys, setPropertyKeys] = useState<NotePropertyKeyInfo[]>([])
  const [config, setConfig] = useState<NoteViewConfig>({ columns: [] })
  const [draftFilters, setDraftFilters] = useState<FlatFilter[]>([])
  const [complexFilter, setComplexFilter] = useState<NoteViewFilter | null>(null)
  const [reloadTick, setReloadTick] = useState(0)
  const [keysOpen, setKeysOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const columnsButtonRef = useRef<HTMLSpanElement>(null)
  const [columnsMenuOpen, setColumnsMenuOpen] = useState(false)
  const editRemoteContent = useNotes((state) => state.editRemoteContent)
  const openNote = useNotes((state) => state.openNote)
  const toast = useUi((state) => state.toast)
  const activeView = views.find((view) => view.id === selectedViewId) ?? null

  const loadPropertyKeys = useCallback(async () => {
    try {
      const result = await notesApi.notes.propertyKeys.list()
      setPropertyKeys(result.keys)
    } catch (cause) {
      toast({ title: t('notes.property_keys_load_failed'), description: cause instanceof Error ? cause.message : String(cause), tone: 'warning' })
    }
  }, [toast])

  const loadViews = useCallback(async () => {
    try {
      const result = await notesApi.notes.views.list()
      setViews(result.views)
      const pending = pendingViewRef.current ? result.views.find((view) => view.id === pendingViewRef.current) : undefined
      if (pending) {
        pendingViewRef.current = ''
        setSelectedViewId(pending.id)
        setConfig(pending.config)
        const parsed = flatFiltersOf(pending.config)
        setDraftFilters(parsed.leaves)
        setComplexFilter(parsed.complex)
      }
    } catch (cause) {
      toast({ title: t('notes.view_load_failed'), description: cause instanceof Error ? cause.message : String(cause), tone: 'warning' })
    }
  }, [toast])

  useEffect(() => {
    void loadViews()
    void loadPropertyKeys()
  }, [loadViews, loadPropertyKeys])

  const load = useCallback(async (afterId?: string) => {
    if (afterId) setLoadingMore(true)
    else setLoading(true)
    setError(null)
    try {
      const page = selectedViewId
        ? await notesApi.notes.views.rows(selectedViewId, { cursor: afterId, limit: 50 })
        : await noteData.propertyTable({ cursor: afterId, q: debouncedQuery })
      setRows((current) => afterId ? [...current, ...page.rows] : page.rows)
      setCursor(page.nextCursor)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
      setLoadingMore(false)
    }
  }, [debouncedQuery, selectedViewId])

  useEffect(() => {
    setRows([])
    setCursor(null)
    void load()
  }, [load, reloadTick])

  const loadAll = useCallback(async (): Promise<boolean> => {
    let next = cursor
    let merged = rows
    let pages = 0
    try {
      while (next && pages < PROPERTY_TABLE_PAGE_CAP) {
        const page = selectedViewId
          ? await notesApi.notes.views.rows(selectedViewId, { cursor: next, limit: 50 })
          : await noteData.propertyTable({ cursor: next, q: debouncedQuery })
        merged = [...merged, ...page.rows]
        next = page.nextCursor
        pages++
      }
      setRows(merged)
      setCursor(next)
      return true
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      return false
    }
  }, [cursor, rows, debouncedQuery, selectedViewId])

  const derivedColumns = useMemo(() => {
    const counts = new Map<string, number>()
    for (const row of rows) {
      for (const key of Object.keys(row.properties)) counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return [...counts.entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0])).map(([key]) => key)
  }, [rows])

  const columns = useMemo(() => {
    if (config.columns.length > 0) return config.columns
    return derivedColumns
  }, [config.columns, derivedColumns])

  const allKnownKeys = useMemo(() => {
    const seen = new Map<string, string>()
    for (const each of [...config.columns, ...derivedColumns, ...propertyKeys.filter((key) => !key.hidden).map((key) => key.key), 'tags']) {
      const lower = each.toLocaleLowerCase()
      if (each.trim() && !seen.has(lower)) seen.set(lower, each)
    }
    return [...seen.values()]
  }, [config.columns, derivedColumns, propertyKeys])

  const columnLabel = useCallback((key: string) => {
    const info = propertyKeys.find((entry) => entry.keyKey === key.toLocaleLowerCase())
    return info?.alias?.trim() || key
  }, [propertyKeys])

  const propertyValue = useCallback((row: NotePropertyTableRow, key: string): unknown => {
    if (key in row.properties) return row.properties[key]
    const lower = key.toLocaleLowerCase()
    const match = Object.keys(row.properties).find((entry) => entry.toLocaleLowerCase() === lower)
    return match ? row.properties[match] : undefined
  }, [])

  const visibleRows = useMemo(() => {
    if (selectedViewId) return rows
    if (!sort) return rows
    const direction = sort.dir === 'asc' ? 1 : -1
    return [...rows].sort((left, right) => {
      const a = sort.key === 'title' ? left.note.title : propertyValue(left, sort.key)
      const b = sort.key === 'title' ? right.note.title : propertyValue(right, sort.key)
      if (typeof a === 'number' && typeof b === 'number') return (a - b) * direction
      return displayValue(a).localeCompare(displayValue(b), undefined, { numeric: true }) * direction
    })
  }, [rows, sort, selectedViewId, propertyValue])

  const updateProperty = async (row: NotePropertyTableRow, key: string, value: unknown) => {
    const requestKey = `${row.note.id}:${key}`
    setSaving(requestKey)
    try {
      const outcome = await editRemoteContent(row.note.id, (content) => setFrontMatterValue(content, key, frontMatterValue(value)))
      if (outcome.status !== 'written') {
        const title = outcome.status === 'conflict'
          ? t('notes.table_conflict')
          : outcome.status === 'offline'
            ? t('notes.remote_edit_offline')
            : outcome.status === 'error'
              ? outcome.message
              : t('notes.table_failed')
        toast({ title, tone: 'warning' })
        return
      }
      setRows((current) => current.map((entry) => entry.note.id === row.note.id
        ? { ...entry, properties: { ...entry.properties, [key]: value } }
        : entry))
    } catch (cause) {
      toast({ title: t('notes.table_failed'), description: cause instanceof Error ? cause.message : String(cause), tone: 'danger' })
    } finally {
      setSaving(null)
    }
  }

  const applyDraft = (nextConfig: NoteViewConfig) => {
    setConfig(nextConfig)
  }

  const persistConfig = useCallback(async (nextConfig: NoteViewConfig, silent = false) => {
    setConfig(nextConfig)
    if (!selectedViewId) return
    setBusy(true)
    try {
      const result = await notesApi.notes.views.update(selectedViewId, { config: nextConfig })
      setViews((current) => current.map((view) => view.id === result.view.id ? result.view : view))
      setReloadTick((value) => value + 1)
      if (!silent) toast({ title: t('notes.view_saved'), tone: 'success' })
    } catch (cause) {
      toast({ title: t('notes.view_save_failed'), description: cause instanceof Error ? cause.message : String(cause), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }, [selectedViewId, toast])

  const configWithDrafts = (overrides: Partial<NoteViewConfig> = {}): NoteViewConfig => {
    const next: NoteViewConfig = { ...config, ...overrides }
    if (!('filters' in overrides)) {
      if (complexFilter) next.filters = complexFilter
      else {
        const filters = filtersFromDrafts(draftFilters)
        if (filters) next.filters = filters
        else delete next.filters
      }
    }
    if (next.sort && next.sort.length === 0) delete next.sort
    if ('filters' in next && next.filters === undefined) delete next.filters
    if (next.groupBy === undefined) delete next.groupBy
    return next
  }

  const selectView = (id: string, list = views) => {
    setSelectedViewId(id)
    setSort(null)
    setColumnsMenuOpen(false)
    if (!id) {
      setConfig({ columns: [] })
      setDraftFilters([])
      setComplexFilter(null)
      return
    }
    const view = list.find((entry) => entry.id === id)
    const next = view?.config ?? { columns: [] }
    setConfig(next)
    const parsed = flatFiltersOf(next)
    setDraftFilters(parsed.leaves)
    setComplexFilter(parsed.complex)
  }

  const saveCurrentView = async () => {
    const nextConfig = configWithDrafts({ columns: columns.length ? columns : derivedColumns })
    if (activeView) {
      await persistConfig(nextConfig)
      return
    }
    const name = await prompt({ title: t('notes.view_create_title'), placeholder: t('notes.view_name_placeholder') })
    if (!name?.trim()) return
    try {
      const result = await notesApi.notes.views.create({ name: name.trim(), config: nextConfig })
      const nextViews = [...views, result.view]
      setViews(nextViews)
      toast({ title: t('notes.view_created'), tone: 'success' })
      setSelectedViewId(result.view.id)
      setConfig(result.view.config)
      const parsed = flatFiltersOf(result.view.config)
      setDraftFilters(parsed.leaves)
      setComplexFilter(parsed.complex)
      setReloadTick((value) => value + 1)
    } catch (cause) {
      toast({ title: t('notes.view_create_failed'), description: cause instanceof Error ? cause.message : String(cause), tone: 'danger' })
    }
  }

  const renameView = async () => {
    if (!activeView) return
    const name = await prompt({ title: t('notes.view_rename_title'), description: activeView.name, placeholder: t('notes.view_name_placeholder') })
    if (!name?.trim()) return
    try {
      const result = await notesApi.notes.views.update(activeView.id, { name: name.trim() })
      setViews((current) => current.map((view) => view.id === result.view.id ? result.view : view))
      toast({ title: t('notes.view_saved'), tone: 'success' })
    } catch (cause) {
      toast({ title: t('notes.view_save_failed'), description: cause instanceof Error ? cause.message : String(cause), tone: 'danger' })
    }
  }

  const deleteView = async () => {
    if (!activeView) return
    const accepted = await confirm({ title: t('notes.view_delete_confirm', { value0: activeView.name }), confirmLabel: t('common.delete'), tone: 'danger' })
    if (!accepted) return
    try {
      await notesApi.notes.views.remove(activeView.id)
      const remaining = views.filter((view) => view.id !== activeView.id)
      setViews(remaining)
      selectView('', remaining)
      toast({ title: t('notes.view_deleted'), tone: 'success' })
    } catch (cause) {
      toast({ title: t('notes.view_delete_failed'), description: cause instanceof Error ? cause.message : String(cause), tone: 'danger' })
    }
  }

  const copyEmbed = async () => {
    if (!activeView) return
    try {
      await navigator.clipboard.writeText(`\`\`\`view ${activeView.id}\`\`\``)
      toast({ title: t('notes.view_embed_copied'), tone: 'success' })
    } catch (cause) {
      toast({ title: t('notes.table_failed'), description: cause instanceof Error ? cause.message : String(cause), tone: 'danger' })
    }
  }

  const toggleSort = async (key: string) => {
    const current = selectedViewId ? config.sort?.[0] : sort
    const next = current?.key === key
      ? { key, dir: current.dir === 'asc' ? 'desc' as const : 'asc' as const }
      : { key, dir: 'asc' as const }
    if (selectedViewId) {
      void persistConfig(configWithDrafts({ sort: [next] }))
      return
    }
    if (cursor) {
      const loadedAll = await loadAll()
      if (!loadedAll) return
    }
    setSort(next)
    setConfig((previous) => ({ ...previous, sort: [next] }))
  }

  const toggleColumn = (key: string) => {
    const nextColumns = columns.includes(key) ? columns.filter((entry) => entry !== key) : [...columns, key]
    if (selectedViewId) void persistConfig(configWithDrafts({ columns: nextColumns }))
    else applyDraft({ ...config, columns: nextColumns })
  }

  const reorderColumn = (from: string, to: string) => {
    if (from === to) return
    const nextColumns = [...columns]
    const fromIndex = nextColumns.indexOf(from)
    const toIndex = nextColumns.indexOf(to)
    if (fromIndex < 0 || toIndex < 0) return
    nextColumns.splice(fromIndex, 1)
    nextColumns.splice(toIndex, 0, from)
    if (selectedViewId) void persistConfig(configWithDrafts({ columns: nextColumns }))
    else applyDraft({ ...config, columns: nextColumns })
  }

  const updateFilterDraft = (index: number, patch: Partial<FlatFilter>) => {
    setDraftFilters((current) => current.map((entry, at) => at === index ? { ...entry, ...patch } : entry))
  }

  const applyFilters = () => {
    const next = configWithDrafts()
    if (selectedViewId) {
      void persistConfig(next)
      return
    }
    setConfig(next)
    toast({ title: t('notes.view_filter_staged') })
  }

  const clearFilters = () => {
    setDraftFilters([])
    setComplexFilter(null)
    const next = { ...config }
    delete next.filters
    setConfig(next)
    if (selectedViewId) void persistConfig(next)
  }

  const editGroupBy = (value: string) => {
    const next = { ...configWithDrafts() }
    if (!value) delete next.groupBy
    else next.groupBy = { key: value, dir: next.groupBy?.key === value ? next.groupBy.dir : 'asc' }
    setConfig(next)
    if (selectedViewId) void persistConfig(next)
  }

  const columnMenuItems: MenuItem[] = allKnownKeys.map((key) => ({
    id: key,
    label: `${columns.includes(key) ? '✓ ' : ''}${columnLabel(key)}`,
    onSelect: () => toggleColumn(key),
  }))

  const filterOpsLabel = (op: NoteViewFilterOp) => {
    const suffix: Record<NoteViewFilterOp, string> = {
      eq: 'eq', neq: 'neq', contains: 'contains', startsWith: 'starts_with',
      gt: 'gt', gte: 'gte', lt: 'lt', lte: 'lte',
      isEmpty: 'is_empty', notEmpty: 'not_empty', dateBetween: 'date_between', tagHas: 'tag_has',
    }
    return t(`notes.view_filter_op_${suffix[op]}` as Parameters<typeof t>[0])
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t('notes.table_title')}
      description={t('notes.table_desc')}
      variant="fullscreen"
      bodyClassName="min-h-0 flex-1 overflow-hidden p-0"
      footer={<div className="flex items-center justify-between gap-3">
        <span role="status" className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
          {loading ? t('notes.table_loading') : t('notes.table_count', { value0: rows.length })}
          {!loading && !selectedViewId && sort && cursor ? ` · ${t('notes.table_sort_partial', { value0: rows.length })}` : ''}
        </span>
        {cursor && <Button size="sm" variant="secondary" disabled={loadingMore} onClick={() => void load(cursor)}>
          {loadingMore ? t('notes.table_loading') : t('notes.table_load_more')}
        </Button>}
      </div>}
    >
      {keysOpen ? (
        <PropertyKeysPanel
          onBack={() => setKeysOpen(false)}
          onChanged={() => { void loadPropertyKeys() }}
        />
      ) : (
        <div className="flex h-full min-h-0 flex-col">
          <div className="shrink-0 space-y-2 border-b border-[var(--border-subtle)] p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Select
                aria-label={t('notes.view_select')}
                value={selectedViewId}
                onChange={(event) => selectView(event.target.value)}
                className="h-8 min-w-40 max-w-56"
              >
                <option value="">{t('notes.view_all_notes')}</option>
                {views.map((view) => <option key={view.id} value={view.id}>{view.name}</option>)}
              </Select>
              <Button size="sm" variant="secondary" icon={<Save size={13}/>} disabled={busy} onClick={() => void saveCurrentView()}>
                {activeView ? t('notes.view_save') : t('notes.view_create')}
              </Button>
              {activeView && <Button size="sm" variant="ghost" icon={<Pencil size={13}/>} onClick={() => void renameView()}>{t('notes.view_rename')}</Button>}
              {activeView && <Button size="sm" variant="ghost" icon={<Copy size={13}/>} onClick={() => void copyEmbed()}>{t('notes.view_copy_embed')}</Button>}
              {activeView && <Button size="sm" variant="ghost" icon={<Trash2 size={13}/>} onClick={() => void deleteView()}>{t('notes.view_delete')}</Button>}
              <Button size="sm" variant="ghost" icon={<Settings2 size={13}/>} onClick={() => setKeysOpen(true)}>{t('notes.property_manage')}</Button>
              <span ref={columnsButtonRef} className="inline-flex">
                <Button size="sm" variant="ghost" icon={<Columns2 size={13}/>} onClick={() => setColumnsMenuOpen(true)}>{t('notes.view_columns')}</Button>
              </span>
              <Menu anchor={columnsButtonRef} open={columnsMenuOpen} onClose={() => setColumnsMenuOpen(false)} items={columnMenuItems} align="end" width={240}/>
              <Select
                aria-label={t('notes.view_group_by')}
                value={config.groupBy?.key ?? ''}
                onChange={(event) => editGroupBy(event.target.value)}
                className="h-8 min-w-32"
              >
                <option value="">{t('notes.view_no_group')}</option>
                {allKnownKeys.map((key) => <option key={key} value={key}>{columnLabel(key)}</option>)}
              </Select>
            </div>
            <div className="flex flex-wrap items-start gap-2">
              {!selectedViewId && <div className="min-w-48 flex-1">
                <FilterInput value={query} onChange={setQuery} query={compileQuery(query)} label={t('notes.table_filter')} placeholder={t('notes.table_filter')} size="sidebar"/>
              </div>}
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                {complexFilter && (
                  <div className="flex items-center gap-2 rounded-[var(--r-sm)] bg-[var(--bg-inset)] px-2 py-1 text-[length:var(--text-12)] text-[var(--text-secondary)]">
                    <span className="min-w-0 flex-1 truncate">{filterLeafSummary(complexFilter)}</span>
                    <IconButton label={t('notes.view_filter_clear')} size="sm" onClick={clearFilters}><X size={12}/></IconButton>
                  </div>
                )}
                {draftFilters.map((filter, index) => (
                  <div key={index} className="flex flex-wrap items-center gap-1.5" data-view-filter-row>
                    <Select
                      aria-label={t('notes.view_filter_key')}
                      value={filter.key}
                      onChange={(event) => updateFilterDraft(index, { key: event.target.value })}
                      className="h-7 w-32"
                    >
                      {allKnownKeys.map((key) => <option key={key} value={key}>{columnLabel(key)}</option>)}
                      {!allKnownKeys.includes(filter.key) && <option value={filter.key}>{filter.key}</option>}
                    </Select>
                    <Select
                      aria-label={t('notes.view_filter_op')}
                      value={filter.op}
                      onChange={(event) => updateFilterDraft(index, { op: event.target.value as NoteViewFilterOp })}
                      className="h-7 w-32"
                    >
                      {NOTE_VIEW_FILTER_OPS.map((op) => <option key={op} value={op}>{filterOpsLabel(op)}</option>)}
                    </Select>
                    {filter.op !== 'isEmpty' && filter.op !== 'notEmpty' && (
                      <Input
                        aria-label={t('notes.view_filter_value')}
                        value={filter.value}
                        placeholder={filter.op === 'dateBetween' ? '2026-01-01,2026-12-31' : t('notes.view_filter_value')}
                        onChange={(event) => updateFilterDraft(index, { value: event.target.value })}
                        className="h-7 w-40"
                      />
                    )}
                    <IconButton label={t('notes.view_filter_remove')} size="sm" onClick={() => setDraftFilters((current) => current.filter((_, at) => at !== index))}><X size={12}/></IconButton>
                  </div>
                ))}
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button size="sm" variant="ghost" icon={<Plus size={12}/>} onClick={() => setDraftFilters((current) => [...current, { key: allKnownKeys[0] ?? 'tags', op: 'eq', value: '' }])}>
                    {t('notes.view_filter_add')}
                  </Button>
                  {(draftFilters.length > 0 || complexFilter) && <>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={applyFilters}>{t('notes.view_filter_apply')}</Button>
                    <Button size="sm" variant="ghost" onClick={clearFilters}>{t('notes.view_filter_clear')}</Button>
                  </>}
                </div>
              </div>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            {error ? <div role="alert" className="m-3 rounded-[var(--r-md)] border border-[var(--danger)] p-3 text-[var(--text-secondary)]">
              <p>{error}</p>
              <Button size="sm" variant="ghost" className="mt-2" onClick={() => { setReloadTick((value) => value + 1) }}>{t('common.retry')}</Button>
            </div> : !loading && !visibleRows.length ? <div className="flex h-full items-center justify-center gap-2 text-[var(--text-tertiary)]">
              <Table2 size={18}/>{t('notes.table_empty')}
            </div> : <table className="w-full border-collapse text-left">
              <thead className="sticky top-0 z-[var(--z-sticky)] bg-[var(--bg-overlay)]">
                <tr>
                  <th scope="col" aria-sort={sort?.key === 'title' || config.sort?.[0]?.key === 'title' ? (sort?.dir ?? config.sort?.[0]?.dir) === 'asc' ? 'ascending' : 'descending' : 'none'} className="min-w-56 border-b border-[var(--border-default)] p-2">
                    <button type="button" onClick={() => toggleSort('title')} className="inline-flex items-center gap-1 font-semibold text-[var(--text-secondary)]">
                      {t('notes.table_title_column')}<ArrowDownUp size={12}/>
                    </button>
                  </th>
                  {columns.map((key) => {
                    const activeSort = selectedViewId ? config.sort?.[0] : sort
                    return (
                      <th
                        key={key}
                        scope="col"
                        draggable
                        onDragStart={(event) => { event.dataTransfer?.setData('text/plain', `column:${key}`) }}
                        onDragOver={(event) => { if (event.dataTransfer?.types.includes('text/plain')) event.preventDefault() }}
                        onDrop={(event) => {
                          const raw = event.dataTransfer?.getData('text/plain') ?? ''
                          if (!raw.startsWith('column:')) return
                          event.preventDefault()
                          reorderColumn(raw.slice(7), key)
                        }}
                        aria-sort={activeSort?.key === key ? activeSort.dir === 'asc' ? 'ascending' : 'descending' : 'none'}
                        className="min-w-48 border-b border-[var(--border-default)] p-2"
                      >
                        <button type="button" onClick={() => toggleSort(key)} className="inline-flex items-center gap-1 font-semibold text-[var(--text-secondary)]">
                          {columnLabel(key)}<ArrowDownUp size={12}/>
                        </button>
                      </th>
                    )
                  })}
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((row) => <tr key={row.note.id} className="border-b border-[var(--border-subtle)]">
                  <td className="p-2 align-top">
                    <button type="button" onClick={() => { onClose(); void openNote(row.note.id) }} className="max-w-56 truncate text-left font-medium text-[var(--accent)] hover:underline">
                      {row.note.title || t('common.untitled_note')}
                    </button>
                  </td>
                  {columns.map((key) => <td key={key} className="p-2 align-top">
                    <PropertyEditor
                      label={`${row.note.title}: ${columnLabel(key)}`}
                      value={propertyValue(row, key)}
                      disabled={saving === `${row.note.id}:${key}`}
                      onCommit={(value) => void updateProperty(row, key, value)}
                    />
                  </td>)}
                </tr>)}
              </tbody>
            </table>}
          </div>
        </div>
      )}
    </Modal>
  )
}