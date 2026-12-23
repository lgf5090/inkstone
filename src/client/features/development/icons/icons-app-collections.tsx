/** Icon app import/upload, settings, collection and tag management, and job bar components. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Images, Loader2, Trash2, Upload } from 'lucide-react'
import type { IconBootstrap, IconCollection, IconJob, IconLimits, IconSettings, IconTag, IconUsageSummary } from '@shared/development/icons/types'
import { ICON_BUILTIN_LIBRARIES } from '@shared/development/icons/builtins'
import { t } from '../../../lib/i18n'
import { cn } from '../../../lib/cn'
import { Button, IconButton } from '../../../components/primitives'
import { Checkbox, Input } from '../../../components/form'
import { SelectMenu } from '../../../components/select-menu'
import { Modal, confirm } from '../../../components/overlay'
import { createCollection, createTag, deleteCollection, deleteTag, fetchCollectionStats, pickIconify, searchIconify, updateCollection, updateGlobalLimits, updateSettings, updateTag } from './api'
import { formatBytes, message } from './icons-app-support'

const JOB_KIND_KEYS: Record<IconJob['kind'], string> = {
  png: 'development.icons.job.kind.png',
  ico: 'development.icons.job.kind.ico',
  sprite_svg: 'development.icons.job.kind.sprite_svg',
  sprite_png: 'development.icons.job.kind.sprite_png',
}

const JOB_MODE_KEYS: Record<IconJob['mode'], string> = {
  queue: 'development.icons.job.mode.queue',
  browser: 'development.icons.job.mode.browser',
}

const JOB_STATUS_KEYS: Record<IconJob['status'], string> = {
  queued: 'development.icons.job.status.queued',
  running: 'development.icons.job.status.running',
  partial: 'development.icons.job.status.partial',
  done: 'development.icons.job.status.done',
  failed: 'development.icons.job.status.failed',
  canceled: 'development.icons.job.status.canceled',
}
export interface UploadDialogProps {
  open: boolean
  onClose: () => void
  onFiles: (files: FileList | File[], collectionId?: string, onProgress?: (done: number, total: number) => void, optimize?: boolean) => Promise<void>
  collections: IconCollection[]
  collectionId: string
  onCollection: (id: string) => void
  onUrl?: (url: string, collectionId?: string, optimize?: boolean) => Promise<void>
}

const UPLOAD_ACCEPTED = ['.svg', '.png', '.jpg', '.jpeg', '.webp']

interface DroppedEntry {
  isFile: boolean
  isDirectory: boolean
  name: string
  file?: (onOk: (file: File) => void, onError?: (error: unknown) => void) => void
  createReader?: () => { readEntries: (onOk: (entries: DroppedEntry[]) => void, onError?: (error: unknown) => void) => void }
}

async function readDirectory(entry: DroppedEntry): Promise<DroppedEntry[]> {
  const reader = entry.createReader?.()
  if (!reader) return []
  const all: DroppedEntry[] = []
  for (;;) {
    const batch = await new Promise<DroppedEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
    if (!batch.length) return all
    all.push(...batch)
  }
}

async function collectEntry(entry: DroppedEntry, output: File[]): Promise<void> {
  if (entry.isFile && entry.file) {
    const file = await new Promise<File>((resolve, reject) => entry.file?.(resolve, reject))
    output.push(file)
    return
  }
  if (!entry.isDirectory) return
  const entries = await readDirectory(entry)
  for (const child of entries) await collectEntry(child, output)
}

async function filesFromDrop(drop: DataTransfer): Promise<File[]> {
  const items = Array.from(drop.items ?? [])
  const entries: DroppedEntry[] = []
  for (const item of items) {
    const entry = (item as DataTransferItem & { webkitGetAsEntry?: () => DroppedEntry | null }).webkitGetAsEntry?.()
    if (entry) entries.push(entry)
  }
  if (!entries.length) return Array.from(drop.files)
  const files: File[] = []
  for (const entry of entries) await collectEntry(entry, files)
  return files
}

function mergeFiles(current: File[], incoming: File[]): File[] {
  const seen = new Set(current.map((file) => `${file.name}:${file.size}:${file.lastModified}`))
  const next = [...current]
  for (const file of incoming) {
    const key = `${file.name}:${file.size}:${file.lastModified}`
    if (!seen.has(key)) {
      seen.add(key)
      next.push(file)
    }
  }
  return next
}

export function UploadDialog({ open, onClose, onFiles, collections, collectionId, onCollection, onUrl }: UploadDialogProps) {
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [optimize, setOptimize] = useState(true)
  const [urlValue, setUrlValue] = useState('')
  const [urlBusy, setUrlBusy] = useState(false)
  const [urlError, setUrlError] = useState('')
  const addFiles = (incoming: File[]): void => {
    const accepted = incoming.filter((file) => UPLOAD_ACCEPTED.some((ext) => file.name.toLowerCase().endsWith(ext)))
    const skipped = incoming.length - accepted.length
    setError(skipped ? t('development.icons.upload.invalid_types', { count: skipped }) : '')
    setFiles((current) => mergeFiles(current, accepted))
  }
  return (
    <Modal open={open} onClose={onClose} title={t('development.icons.upload.title')} width={520}>
      <div className="space-y-3">
        <label
          className={cn('flex min-h-24 cursor-pointer flex-col items-center justify-center gap-1 rounded-[var(--r-md)] border border-dashed p-4 text-center text-[length:var(--text-12)] text-[var(--text-secondary)]', dragging ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border-default)] hover:border-[var(--border-strong)]')}
          onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => { event.preventDefault(); setDragging(false); const drop = event.dataTransfer; void filesFromDrop(drop).then(addFiles) }}
        >
          <Upload size={20} />
          <span>{t('development.icons.upload.drop')}</span>
          <input type="file" multiple accept=".svg,.png,.jpg,.jpeg,.webp" className="sr-only" onChange={(event) => addFiles(Array.from(event.target.files ?? []))} />
        </label>
        <SelectMenu label={t('development.icons.upload.prefix')} value={collectionId} onChange={onCollection} options={[{ value: '', label: t('development.icons.sidebar.uncategorized') }, ...collections.map((item) => ({ value: item.id, label: item.name }))]} />
        <Checkbox checked={optimize} onChange={(checked) => setOptimize(checked)} label={t('development.icons.upload.optimize')} />
        {onUrl && (
          <div className="space-y-1">
            <div className="flex items-center gap-1.5">
              <Input value={urlValue} onChange={(event) => setUrlValue(event.target.value)} placeholder={t('development.icons.upload.url_placeholder')} aria-label={t('development.icons.upload.url_placeholder')} className="min-w-0 flex-1" />
              <Button size="sm" variant="secondary" disabled={!urlValue.trim() || urlBusy} onClick={() => { setUrlBusy(true); setUrlError(''); void onUrl(urlValue.trim(), collectionId || undefined, optimize).then(() => setUrlValue('')).catch((cause) => setUrlError(cause instanceof Error ? cause.message : t('development.icons.grid.error'))).finally(() => setUrlBusy(false)) }}>
                {urlBusy ? <Loader2 size={12} className="animate-spin motion-reduce:animate-none" /> : null}{t('development.icons.upload.url_start')}
              </Button>
            </div>
            {urlError && <div role="alert" className="text-[length:var(--text-11)] text-[var(--danger)]">{urlError}</div>}
          </div>
        )}
        {error && <div role="alert" className="text-[length:var(--text-11)] text-[var(--danger)]">{error}</div>}
        {files.length > 0 && <div className="max-h-32 overflow-auto text-[length:var(--text-11)] text-[var(--text-secondary)]">{files.map((file, index) => <div key={`${file.name}-${file.size}-${index}`} className="truncate">{file.name}</div>)}</div>}
        {progress && (
          <div className="space-y-1">
            <div className="text-[length:var(--text-11)] text-[var(--text-secondary)]">{progress.done} / {progress.total}</div>
            <div role="progressbar" aria-label={t('development.icons.upload.start')} aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done} aria-valuetext={`${progress.done} / ${progress.total}`} className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-hover)]">
              <div className="h-full rounded-full bg-[var(--accent)]" style={{ width: `${Math.round((progress.done / Math.max(1, progress.total)) * 100)}%` }} />
            </div>
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>{t('development.icons.upload.cancel')}</Button>
          <Button disabled={!files.length || busy} onClick={() => { setBusy(true); setError(''); setProgress({ done: 0, total: files.length }); void onFiles(files, collectionId || undefined, (done, total) => setProgress({ done, total }), optimize).finally(() => { setBusy(false); setFiles([]); setProgress(null) }) }}>{busy ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" /> : null}{t('development.icons.upload.start')}</Button>
        </div>
      </div>
    </Modal>
  )
}

export function SettingsDialog({ open, onClose, settings, limits, usage, isOwner, onSaved, onLimitsSaved }: {
  open: boolean
  onClose: () => void
  settings: IconSettings | null
  limits: IconLimits | null
  usage: IconUsageSummary | null
  isOwner: boolean
  onSaved: (settings: IconSettings) => void
  onLimitsSaved: (limits: IconLimits) => void
}) {
  const [draft, setDraft] = useState<IconSettings | null>(settings)
  const [draftLimits, setDraftLimits] = useState<IconLimits | null>(limits)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { setDraft(settings); setError('') }, [settings])
  useEffect(() => { setDraftLimits(limits) }, [limits])
  if (!draft) return null
  const parseValue = (raw: string, unit: 'MB' | 'px' | ''): number => {
    const number = Number(raw)
    if (!Number.isFinite(number) || number <= 0) return 1
    return unit === 'MB' ? Math.max(1, Math.round(number * 1024 * 1024)) : Math.max(1, Math.trunc(number))
  }
  const displayValue = (value: number, unit: 'MB' | 'px' | ''): string => unit === 'MB' ? String(Number((value / 1024 / 1024).toFixed(2))) : String(value)
  const field = (label: string, key: keyof IconSettings, unit: 'MB' | 'px' | '') => (
    <label className="flex items-center justify-between gap-3 text-[length:var(--text-12)]">
      <span className="text-[var(--text-secondary)]">{label}{unit ? ` (${unit})` : ''}</span>
      <Input value={displayValue(draft[key], unit)} onChange={(event) => setDraft({ ...draft, [key]: parseValue(event.target.value, unit) })} type="number" min={0.01} step={unit === 'MB' ? 0.1 : 1} aria-label={`${label}${unit ? ` (${unit})` : ''}`} className="w-32" />
    </label>
  )
  const limitField = (label: string, key: keyof IconLimits, unit: 'MB' | 'px' | '') => (
    <label className="flex items-center justify-between gap-3 text-[length:var(--text-12)]">
      <span className="text-[var(--text-secondary)]">{label}{unit ? ` (${unit})` : ''}</span>
      {draftLimits && (
        <Input value={displayValue(draftLimits[key], unit)} onChange={(event) => setDraftLimits({ ...draftLimits, [key]: parseValue(event.target.value, unit) })} type="number" min={0.01} step={unit === 'MB' ? 0.1 : 1} aria-label={`${label}${unit ? ` (${unit})` : ''}`} className="w-32" />
      )}
    </label>
  )
  const saveSettings = async (): Promise<void> => {
    setSaving(true)
    setError('')
    try {
      onSaved(await updateSettings({ ...draft }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('development.icons.grid.error'))
    } finally {
      setSaving(false)
    }
  }
  const saveLimits = async (): Promise<void> => {
    if (!draftLimits) return
    setSaving(true)
    setError('')
    try {
      onLimitsSaved(await updateGlobalLimits({ ...draftLimits }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('development.icons.grid.error'))
    } finally {
      setSaving(false)
    }
  }
  const percent = usage && usage.quotaBytes ? Math.min(100, Math.round((usage.usedBytes / usage.quotaBytes) * 100)) : 0
  return (
    <Modal open={open} onClose={onClose} title={t('development.icons.settings.title')} width={520}>
      <div className="space-y-2">
        {usage && (
          <div className="space-y-1 pb-2">
            <div className="flex items-center justify-between text-[length:var(--text-11)] text-[var(--text-secondary)]">
              <span>{t('development.icons.settings.usage')}</span>
              <span className={usage.overQuota ? 'text-[var(--danger)]' : ''}>{formatBytes(usage.usedBytes)} / {formatBytes(usage.quotaBytes)} ({percent}%)</span>
            </div>
            <div role="progressbar" aria-label={t('development.icons.settings.usage')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={`${percent}%`} className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-hover)]">
              <div className={cn('h-full rounded-full', usage.overQuota ? 'bg-[var(--danger)]' : 'bg-[var(--accent)]')} style={{ width: `${percent}%` }} />
            </div>
          </div>
        )}
        {field(t('development.icons.settings.quota'), 'quotaBytes', 'MB')}
        {field(t('development.icons.settings.max_svg'), 'maxSvgBytes', 'MB')}
        {field(t('development.icons.settings.max_raster'), 'maxRasterBytes', 'MB')}
        {field(t('development.icons.settings.max_dimension'), 'maxDimension', 'px')}
        {field(t('development.icons.settings.batch_limit'), 'batchLimit', '')}
        {field(t('development.icons.settings.zip_limit'), 'zipLimitBytes', 'MB')}
        {field(t('development.icons.settings.zip_entries'), 'zipLimitEntries', '')}
        {error && <div role="alert" className="text-[length:var(--text-11)] text-[var(--danger)]">{error}</div>}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose}>{t('development.icons.common.cancel')}</Button>
          <Button disabled={saving} onClick={() => void saveSettings()}>{t('development.icons.settings.save')}</Button>
        </div>
        {isOwner && draftLimits && (
          <div className="mt-3 space-y-2 border-t border-[var(--border-subtle)] pt-3">
            <div className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">{t('development.icons.settings.owner_title')}</div>
            <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.icons.settings.owner_hint')}</p>
            {limitField(t('development.icons.settings.quota'), 'hardQuotaBytes', 'MB')}
            {limitField(t('development.icons.settings.max_svg'), 'hardMaxSvgBytes', 'MB')}
            {limitField(t('development.icons.settings.max_raster'), 'hardMaxRasterBytes', 'MB')}
            {limitField(t('development.icons.settings.max_dimension'), 'hardMaxDimension', 'px')}
            {limitField(t('development.icons.settings.batch_limit'), 'hardBatchLimit', '')}
            {limitField(t('development.icons.settings.zip_limit'), 'hardZipLimitBytes', 'MB')}
            {limitField(t('development.icons.settings.zip_entries'), 'hardZipLimitEntries', '')}
            <div className="flex justify-end">
              <Button size="sm" disabled={saving} onClick={() => void saveLimits()}>{t('development.icons.settings.save_global')}</Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}

export function CollectionManager({ open, onClose, collections, onChanged, notify, startCreating = false }: {
  open: boolean
  onClose: () => void
  collections: IconCollection[]
  onChanged: () => Promise<void>
  notify: (input: { title: string; tone?: 'default' | 'success' | 'warning' | 'danger' }) => void
  startCreating?: boolean
}) {
  const [name, setName] = useState('')
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [metaEdits, setMetaEdits] = useState<Record<string, { description: string; license: string; homepage: string; sortOrder: string }>>({})
  const nameRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (open && startCreating) nameRef.current?.focus()
  }, [open, startCreating])
  const report = (cause: unknown): void => {
    notify({ title: cause instanceof Error ? cause.message : t('development.icons.grid.error'), tone: 'danger' })
  }
  const validColor = (value: string): boolean => /^#[0-9a-fA-F]{6}$/.test(value)
  const create = async (): Promise<void> => {
    if (!name.trim()) return
    if (!validColor(color)) {
      notify({ title: t('development.icons.tag.color_hex'), tone: 'danger' })
      return
    }
    try {
      await createCollection({ name: name.trim(), description: '', source: 'upload', license: '', homepage: '', sortOrder: 0 })
      setName('')
      await onChanged()
      notify({ title: t('development.icons.collection.created'), tone: 'success' })
    } catch (cause) {
      report(cause)
    }
  }
  const metaFor = (collection: IconCollection) => metaEdits[collection.id] ?? { description: collection.description ?? '', license: collection.license ?? '', homepage: collection.homepage ?? '', sortOrder: String(collection.sortOrder ?? 0) }
  const setMeta = (collection: IconCollection, patch: Partial<{ description: string; license: string; homepage: string; sortOrder: string }>): void => {
    setMetaEdits((current) => ({ ...current, [collection.id]: { ...metaFor(collection), ...patch } }))
  }
  const save = async (collection: IconCollection): Promise<void> => {
    const next = (edits[collection.id] ?? collection.name).trim()
    const meta = metaEdits[collection.id]
    if (!next || (!meta && next === collection.name)) return
    try {
      const patch: Record<string, unknown> = { name: next }
      if (meta) {
        patch.description = meta.description.trim()
        patch.license = meta.license.trim()
        patch.homepage = meta.homepage.trim()
        patch.sortOrder = Number.isFinite(Number(meta.sortOrder)) ? Math.trunc(Number(meta.sortOrder)) : 0
      }
      await updateCollection(collection.id, patch)
      setEdits((current) => { const copy = { ...current }; delete copy[collection.id]; return copy })
      setMetaEdits((current) => { const copy = { ...current }; delete copy[collection.id]; return copy })
      await onChanged()
      notify({ title: t('development.icons.collection.updated'), tone: 'success' })
    } catch (cause) {
      report(cause)
    }
  }
  const remove = async (collection: IconCollection): Promise<void> => {
    try {
      if (!(await confirm({ title: t('development.icons.collection.delete_title'), description: t('development.icons.collection.delete_description'), tone: 'danger' }))) return
      await deleteCollection(collection.id)
      await onChanged()
      notify({ title: t('development.icons.collection.deleted'), tone: 'success' })
    } catch (cause) {
      report(cause)
    }
  }
  return (
    <Modal open={open} onClose={onClose} title={t('development.icons.collection.manage')} width={520}>
      <div className="space-y-2">
        <div className="flex gap-2">
          <Input ref={nameRef} value={name} onChange={(event) => setName(event.target.value)} placeholder={t('development.icons.collection.name')} aria-label={t('development.icons.collection.name')} />
          <Button disabled={!name.trim()} onClick={() => void create()}>{t('development.icons.common.create')}</Button>
        </div>
        <div className="max-h-80 space-y-1 overflow-auto">
          {collections.map((collection) => (
            <div key={collection.id} className="space-y-1 rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-2 py-1">
              <div className="flex items-center gap-2">
                <Input value={edits[collection.id] ?? collection.name} onChange={(event) => setEdits((current) => ({ ...current, [collection.id]: event.target.value }))} aria-label={t('development.icons.collection.name')} />
                <span className="shrink-0 text-[length:var(--text-10)] text-[var(--text-tertiary)]">{collection.count ?? 0}</span>
                <Button size="sm" variant="ghost" onClick={() => setExpanded((current) => { const next = new Set(current); if (next.has(collection.id)) next.delete(collection.id); else next.add(collection.id); return next })}>{t('development.icons.collection.edit')}</Button>
                <Button size="sm" variant="secondary" onClick={() => void save(collection)}>{t('development.icons.common.save')}</Button>
                <IconButton label={t('development.icons.common.delete')} size="sm" onClick={() => void remove(collection)}><Trash2 size={12} /></IconButton>
              </div>
              {expanded.has(collection.id) && (
                <div className="grid gap-1 pb-1 sm:grid-cols-2">
                  <Input value={metaFor(collection).description} onChange={(event) => setMeta(collection, { description: event.target.value })} placeholder={t('development.icons.collection.description')} aria-label={t('development.icons.collection.description')} />
                  <Input value={metaFor(collection).license} onChange={(event) => setMeta(collection, { license: event.target.value })} placeholder={t('development.icons.collection.license')} aria-label={t('development.icons.collection.license')} />
                  <Input value={metaFor(collection).homepage} onChange={(event) => setMeta(collection, { homepage: event.target.value })} placeholder={t('development.icons.collection.homepage')} aria-label={t('development.icons.collection.homepage')} />
                  <Input value={metaFor(collection).sortOrder} onChange={(event) => setMeta(collection, { sortOrder: event.target.value })} type="number" placeholder={t('development.icons.collection.sort_order')} aria-label={t('development.icons.collection.sort_order')} />
                </div>
              )}
            </div>
          ))}
          {collections.length === 0 && <div className="py-4 text-center text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.icons.collection.empty')}</div>}
        </div>
      </div>
    </Modal>
  )
}

export function tagDepth(tags: readonly IconTag[], tag: IconTag): number {
  let depth = 0
  let parent = tag.parentId
  const byId = new Map(tags.map((entry) => [entry.id, entry]))
  while (parent && depth < 8) {
    depth += 1
    parent = byId.get(parent)?.parentId ?? null
  }
  return depth
}

function isTagDescendant(tags: readonly IconTag[], ancestorId: string, candidateId: string): boolean {
  const byId = new Map(tags.map((entry) => [entry.id, entry]))
  let current = byId.get(candidateId)?.parentId ?? null
  let steps = 0
  while (current && steps < 16) {
    if (current === ancestorId) return true
    current = byId.get(current)?.parentId ?? null
    steps += 1
  }
  return false
}

export function TagManager({ open, onClose, tags, onChanged, notify }: {
  open: boolean
  onClose: () => void
  tags: IconTag[]
  onChanged: () => Promise<void>
  notify: (input: { title: string; tone?: 'default' | 'success' | 'warning' | 'danger' }) => void
}) {
  const [name, setName] = useState('')
  const [color, setColor] = useState('#64748b')
  const [parentId, setParentId] = useState('')
  const [edits, setEdits] = useState<Record<string, { name: string; color: string; parentId: string }>>({})
  const draftFor = (tag: IconTag) => edits[tag.id] ?? { name: tag.name, color: tag.color, parentId: tag.parentId ?? '' }
  const setDraft = (tag: IconTag, patch: Partial<{ name: string; color: string; parentId: string }>) => {
    setEdits((current) => ({ ...current, [tag.id]: { ...draftFor(tag), ...patch } }))
  }
  const report = (cause: unknown): void => {
    notify({ title: cause instanceof Error ? cause.message : t('development.icons.grid.error'), tone: 'danger' })
  }
  const create = async (): Promise<void> => {
    if (!name.trim()) return
    try {
      await createTag({ name: name.trim(), color, parentId: parentId || null, sortOrder: 0 })
      setName('')
      await onChanged()
      notify({ title: t('development.icons.tag.created'), tone: 'success' })
    } catch (cause) {
      report(cause)
    }
  }
  const save = async (tag: IconTag): Promise<void> => {
    const draft = draftFor(tag)
    if (!validColor(draft.color)) {
      notify({ title: t('development.icons.tag.color_hex'), tone: 'danger' })
      return
    }
    try {
      await updateTag(tag.id, { name: draft.name.trim(), color: draft.color, parentId: draft.parentId || null })
      setEdits((current) => { const copy = { ...current }; delete copy[tag.id]; return copy })
      await onChanged()
      notify({ title: t('development.icons.tag.updated'), tone: 'success' })
    } catch (cause) {
      report(cause)
    }
  }
  const remove = async (tag: IconTag): Promise<void> => {
    try {
      if (!(await confirm({ title: t('development.icons.tag.delete_title'), description: t('development.icons.tag.delete_description'), tone: 'danger' }))) return
      await deleteTag(tag.id)
      await onChanged()
      notify({ title: t('development.icons.tag.deleted'), tone: 'success' })
    } catch (cause) {
      report(cause)
    }
  }
  return (
    <Modal open={open} onClose={onClose} title={t('development.icons.tag.manage')} width={560}>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Input value={name} onChange={(event) => setName(event.target.value)} placeholder={t('development.icons.tag.name')} aria-label={t('development.icons.tag.name')} />
          <Input type="color" value={validColor(color) ? color : '#64748b'} onChange={(event) => setColor(event.target.value)} aria-label={t('development.icons.tag.color')} className="w-12 px-0.5" />
          <Input value={color} onChange={(event) => setColor(event.target.value)} aria-label={t('development.icons.tag.color_hex')} className="w-24 font-mono" />
          <SelectMenu label={t('development.icons.tag.parent')} value={parentId} onChange={setParentId} options={[{ value: '', label: t('development.icons.tag.no_parent') }, ...tags.map((tag) => ({ value: tag.id, label: tag.name }))]} size="sm" />
          <Button size="sm" disabled={!name.trim()} onClick={() => void create()}>{t('development.icons.common.create')}</Button>
        </div>
        <div className="max-h-80 space-y-1 overflow-auto">
          {tags.map((tag) => {
            const draft = draftFor(tag)
            return (
              <div key={tag.id} className="flex flex-wrap items-center gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-2 py-1" style={{ marginLeft: tagDepth(tags, tag) * 16 }}>
                <Input value={draft.name} onChange={(event) => setDraft(tag, { name: event.target.value })} aria-label={t('development.icons.tag.name')} />
                <Input type="color" value={validColor(draft.color) ? draft.color : '#64748b'} onChange={(event) => setDraft(tag, { color: event.target.value })} aria-label={t('development.icons.tag.color')} className="w-10 px-0.5" />
                <Input value={draft.color} onChange={(event) => setDraft(tag, { color: event.target.value })} aria-label={t('development.icons.tag.color_hex')} className="w-24 font-mono" />
                <SelectMenu label={t('development.icons.tag.parent')} value={draft.parentId} onChange={(value) => setDraft(tag, { parentId: value })} options={[{ value: '', label: t('development.icons.tag.no_parent') }, ...tags.filter((entry) => entry.id !== tag.id && !isTagDescendant(tags, tag.id, entry.id)).map((entry) => ({ value: entry.id, label: entry.name }))]} size="sm" />
                <Button size="sm" variant="secondary" onClick={() => void save(tag)}>{t('development.icons.common.save')}</Button>
                <IconButton label={t('development.icons.common.delete')} size="sm" onClick={() => void remove(tag)}><Trash2 size={12} /></IconButton>
              </div>
            )
          })}
          {tags.length === 0 && <div className="py-4 text-center text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.icons.tag.empty')}</div>}
        </div>
      </div>
    </Modal>
  )
}

export function JobStrip({ jobs, onCancel, onRetry }: {
  jobs: IconJob[]
  onCancel: (id: string) => Promise<void>
  onRetry: (id: string) => Promise<void>
}) {
  const cutoff = Date.now() - 10 * 60 * 1000
  const visible = jobs
    .filter((job) => job.status === 'queued' || job.status === 'running' || ((job.status === 'failed' || job.status === 'partial') && job.updatedAt >= cutoff))
    .slice(0, 3)
  if (!visible.length) return null
  return (
    <div data-testid="icons-jobs" className="pointer-events-none fixed bottom-3 right-3 z-30 flex w-72 flex-col gap-1">
      {visible.map((job) => {
        const active = job.status === 'queued' || job.status === 'running'
        const percent = job.totalItems ? Math.round(((job.processedItems + job.failedItems) / job.totalItems) * 100) : 0
        return (
          <div key={job.id} role="status" aria-live="polite" className="pointer-events-auto rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1.5 shadow-sm">
            <div className="flex items-center gap-2 text-[length:var(--text-11)]">
              {active && <Loader2 size={12} className="animate-spin motion-reduce:animate-none" />}
              <span className="truncate text-[var(--text-secondary)]">{t(JOB_KIND_KEYS[job.kind] as never)} · {t(JOB_MODE_KEYS[job.mode] as never)}</span>
              <span className="ml-auto text-[var(--text-tertiary)]">{t(JOB_STATUS_KEYS[job.status] as never)} {percent}%</span>
            </div>
            <div className="mt-1 flex items-center gap-2">
              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                aria-valuetext={`${percent}%`}
                aria-label={t('development.icons.job.queued')}
                className="h-1 flex-1 overflow-hidden rounded-full bg-[var(--bg-hover)]"
              >
                <div className="h-full rounded-full bg-[var(--accent)]" style={{ width: `${percent}%` }} />
              </div>
              {active && <Button size="sm" variant="ghost" onClick={() => void onCancel(job.id)}>{t('development.icons.common.cancel')}</Button>}
              {!active && (job.status === 'failed' || job.status === 'partial') && <Button size="sm" variant="ghost" onClick={() => void onRetry(job.id)}>{t('development.icons.job.retry')}</Button>}
            </div>
          </div>
        )
      })}
    </div>
  )
}

export function IconImportDialog({ open, onClose, bootstrap, onStart, onStartAll, onPicked }: {
  open: boolean
  onClose: () => void
  bootstrap: IconBootstrap | null
  onStart: (prefix: string) => void
  onStartAll: () => void
  onPicked: () => void
}) {
  const [totals, setTotals] = useState<Record<string, number>>({})
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<string[]>([])
  const [searching, setSearching] = useState(false)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [notice, setNotice] = useState('')
  const collections = useMemo(() => bootstrap?.collections ?? [], [bootstrap?.collections])
  const runSearch = async (): Promise<void> => {
    if (!query.trim()) return
    setSearching(true)
    setNotice('')
    try {
      const found = await searchIconify(query.trim())
      setResults(found.icons.slice(0, 24))
      if (!found.icons.length) setNotice(t('development.icons.import.search_empty'))
    } catch (cause) {
      setNotice(message(cause))
    } finally {
      setSearching(false)
    }
  }
  const pickOne = async (entry: string): Promise<void> => {
    const separator = entry.indexOf(':')
    if (separator <= 0) return
    const prefix = entry.slice(0, separator)
    const name = entry.slice(separator + 1)
    try {
      const outcome = await pickIconify(prefix, [name])
      if (outcome.imported.length) {
        setPicked((current) => new Set(current).add(entry))
        setNotice(t('development.icons.import.picked', { name }))
        onPicked()
      } else {
        setNotice(outcome.failed[0]?.error ?? t('development.icons.import.search_failed'))
      }
    } catch (cause) {
      setNotice(message(cause))
    }
  }
  useEffect(() => {
    if (!open) return
    let alive = true
    const load = async (): Promise<void> => {
      const next: Record<string, number> = {}
      await Promise.all(collections.map(async (collection) => {
        try {
          next[collection.slug] = (await fetchCollectionStats(collection.id)).total
        } catch {
          // The library's declared total remains the fallback.
        }
      }))
      if (alive) setTotals(next)
    }
    void load()
    return () => { alive = false }
  }, [open, collections])
  return (
    <Modal open={open} onClose={onClose} title={t('development.icons.import.title')} description={t('development.icons.import.description')} width={720}>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[length:var(--text-11)] text-[var(--text-secondary)]">{t('development.icons.import.bulk_hint')}</span>
          <Button size="sm" className="ml-auto" onClick={onStartAll}>
            <Images size={13} />{t('development.icons.import.all')}
          </Button>
        </div>
        <div className="grid max-h-[52vh] gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
          {ICON_BUILTIN_LIBRARIES.map((library) => {
            const imported = bootstrap?.collections.find((collection) => collection.slug === library.prefix)?.count ?? 0
            const total = totals[library.prefix] ?? library.totalIcons
            return (
              <article key={library.prefix} className="flex flex-col gap-1 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2.5">
                <div className="flex items-center gap-2">
                  <span className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">{library.name}</span>
                  <span className="rounded-[var(--r-full)] bg-[var(--bg-raised)] px-1.5 py-0.5 text-[length:var(--text-10)] text-[var(--text-tertiary)]">{library.license}</span>
                  <Button size="sm" variant="secondary" className="ml-auto" onClick={() => onStart(library.prefix)}>{t('development.icons.import.bulk_one')}</Button>
                </div>
                <p className="text-[length:var(--text-11)] leading-snug text-[var(--text-tertiary)]">{library.description}</p>
                <div className="flex items-center justify-between text-[length:var(--text-10)] text-[var(--text-quaternary)]">
                  <span>{total} {t('development.icons.import.icons')}</span>
                  <span className="tabular-nums">{t('development.icons.import.imported')} {imported}</span>
                </div>
              </article>
            )
          })}
        </div>
        <p className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('development.icons.import.builtin_hint')}</p>
        <div className="space-y-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2.5">
          <div className="flex items-center gap-2">
            <span className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">{t('development.icons.import.search_title')}</span>
            <span className="text-[length:var(--text-10)] text-[var(--text-tertiary)]">{t('development.icons.import.search_hint')}</span>
          </div>
          <div className="flex items-center gap-2">
            <Input value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void runSearch() }} placeholder={t('development.icons.import.search_placeholder')} aria-label={t('development.icons.import.search_title')} />
            <Button size="sm" variant="secondary" loading={searching} onClick={() => void runSearch()}>{t('development.icons.import.search_start')}</Button>
          </div>
          {notice && <p className="text-[length:var(--text-11)] text-[var(--text-secondary)]">{notice}</p>}
          {results.length > 0 && (
            <div className="grid max-h-40 gap-1 overflow-y-auto sm:grid-cols-2">
              {results.map((entry) => (
                <div key={entry} className="flex items-center gap-2 rounded-[var(--r-sm)] bg-[var(--bg-raised)] px-2 py-1 text-[length:var(--text-11)]">
                  <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">{entry}</span>
                  <Button size="sm" variant="ghost" disabled={picked.has(entry)} onClick={() => void pickOne(entry)}>{picked.has(entry) ? t('development.icons.import.picked_badge') : t('development.icons.import.pick')}</Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}
