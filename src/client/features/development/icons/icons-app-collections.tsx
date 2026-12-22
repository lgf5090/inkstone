/** Icon app import upload, settings, collection and tag management plus task bar components. */
import { useEffect, useState } from 'react'
import { Images, Loader2, Trash2, Upload } from 'lucide-react'
import type { IconBootstrap, IconCollection, IconJob, IconLimits, IconSettings, IconTag, IconUsageSummary } from '@shared/development/icons/types'
import { ICON_BUILTIN_LIBRARIES } from '@shared/development/icons/builtins'
import { t } from '../../../lib/i18n'
import { cn } from '../../../lib/cn'
import { Button, IconButton } from '../../../components/primitives'
import { Input } from '../../../components/form'
import { SelectMenu } from '../../../components/select-menu'
import { Modal, confirm } from '../../../components/overlay'
import { createCollection, createTag, deleteCollection, deleteTag, fetchCollectionStats, updateCollection, updateGlobalLimits, updateSettings, updateTag } from './api'
import { formatBytes } from './icons-app-support'
export interface UploadDialogProps {
  open: boolean
  onClose: () => void
  onFiles: (files: FileList | File[]) => Promise<void>
  collections: IconCollection[]
  collectionId: string
  onCollection: (id: string) => void
}

export function UploadDialog({ open, onClose, onFiles, collections, collectionId, onCollection }: UploadDialogProps) {
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  return (
    <Modal open={open} onClose={onClose} title={t('development.icons.upload.title')} width={520}>
      <div className="space-y-3">
        <label className="flex min-h-24 cursor-pointer flex-col items-center justify-center gap-1 rounded-[var(--r-md)] border border-dashed border-[var(--border-default)] p-4 text-center text-[length:var(--text-12)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]">
          <Upload size={20} />
          <span>{t('development.icons.upload.drop')}</span>
          <input type="file" multiple accept=".svg,.png,.jpg,.jpeg,.webp" className="sr-only" onChange={(event) => setFiles(Array.from(event.target.files ?? []))} />
        </label>
        <SelectMenu label={t('development.icons.upload.prefix')} value={collectionId} onChange={onCollection} options={[{ value: '', label: t('development.icons.sidebar.uncategorized') }, ...collections.map((item) => ({ value: item.id, label: item.name }))]} />
        {files.length > 0 && <div className="max-h-32 overflow-auto text-[length:var(--text-11)] text-[var(--text-secondary)]">{files.map((file) => <div key={`${file.name}-${file.size}`} className="truncate">{file.name}</div>)}</div>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>{t('development.icons.upload.cancel')}</Button>
          <Button disabled={!files.length || busy} onClick={() => { setBusy(true); void onFiles(files).finally(() => setBusy(false)) }}>{busy ? <Loader2 size={14} className="animate-spin" /> : null}{t('development.icons.upload.start')}</Button>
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
  useEffect(() => { setDraft(settings) }, [settings])
  useEffect(() => { setDraftLimits(limits) }, [limits])
  if (!draft) return null
  const field = (label: string, key: keyof IconSettings) => (
    <label className="flex items-center justify-between gap-3 text-[length:var(--text-12)]">
      <span className="text-[var(--text-secondary)]">{label}</span>
      <Input value={String(draft[key])} onChange={(event) => setDraft({ ...draft, [key]: Number(event.target.value) || 0 })} type="number" aria-label={label} className="w-32" />
    </label>
  )
  const limitField = (label: string, key: keyof IconLimits) => (
    <label className="flex items-center justify-between gap-3 text-[length:var(--text-12)]">
      <span className="text-[var(--text-secondary)]">{label}</span>
      {draftLimits && (
        <Input value={String(draftLimits[key])} onChange={(event) => setDraftLimits({ ...draftLimits, [key]: Number(event.target.value) || 0 })} type="number" aria-label={label} className="w-32" />
      )}
    </label>
  )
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
            <div className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-hover)]">
              <div className={cn('h-full rounded-full', usage.overQuota ? 'bg-[var(--danger)]' : 'bg-[var(--accent)]')} style={{ width: `${percent}%` }} />
            </div>
          </div>
        )}
        {field(t('development.icons.settings.quota'), 'quotaBytes')}
        {field(t('development.icons.settings.max_svg'), 'maxSvgBytes')}
        {field(t('development.icons.settings.max_raster'), 'maxRasterBytes')}
        {field(t('development.icons.settings.max_dimension'), 'maxDimension')}
        {field(t('development.icons.settings.batch_limit'), 'batchLimit')}
        {field(t('development.icons.settings.zip_limit'), 'zipLimitBytes')}
        {field(t('development.icons.settings.zip_entries'), 'zipLimitEntries')}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose}>{t('development.icons.common.cancel')}</Button>
          <Button onClick={() => void updateSettings({ ...draft }).then(onSaved)}>{t('development.icons.settings.save')}</Button>
        </div>
        {isOwner && draftLimits && (
          <div className="mt-3 space-y-2 border-t border-[var(--border-subtle)] pt-3">
            <div className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">{t('development.icons.settings.owner_title')}</div>
            <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.icons.settings.owner_hint')}</p>
            {limitField(t('development.icons.settings.quota'), 'hardQuotaBytes')}
            {limitField(t('development.icons.settings.max_svg'), 'hardMaxSvgBytes')}
            {limitField(t('development.icons.settings.max_raster'), 'hardMaxRasterBytes')}
            {limitField(t('development.icons.settings.max_dimension'), 'hardMaxDimension')}
            {limitField(t('development.icons.settings.batch_limit'), 'hardBatchLimit')}
            {limitField(t('development.icons.settings.zip_limit'), 'hardZipLimitBytes')}
            {limitField(t('development.icons.settings.zip_entries'), 'hardZipLimitEntries')}
            <div className="flex justify-end">
              <Button size="sm" onClick={() => void updateGlobalLimits({ ...draftLimits }).then(onLimitsSaved)}>{t('development.icons.settings.save_global')}</Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}

export function CollectionManager({ open, onClose, collections, onChanged, notify }: {
  open: boolean
  onClose: () => void
  collections: IconCollection[]
  onChanged: () => Promise<void>
  notify: (input: { title: string; tone?: 'default' | 'success' | 'warning' | 'danger' }) => void
}) {
  const [name, setName] = useState('')
  const [edits, setEdits] = useState<Record<string, string>>({})
  const create = async (): Promise<void> => {
    if (!name.trim()) return
    await createCollection({ name: name.trim(), description: '', source: 'upload', license: '', homepage: '', sortOrder: 0 })
    setName('')
    await onChanged()
    notify({ title: t('development.icons.collection.created'), tone: 'success' })
  }
  const save = async (collection: IconCollection): Promise<void> => {
    const next = (edits[collection.id] ?? collection.name).trim()
    if (!next || next === collection.name) return
    await updateCollection(collection.id, { name: next })
    setEdits((current) => { const copy = { ...current }; delete copy[collection.id]; return copy })
    await onChanged()
    notify({ title: t('development.icons.collection.updated'), tone: 'success' })
  }
  const remove = async (collection: IconCollection): Promise<void> => {
    if (!(await confirm({ title: t('development.icons.collection.delete_title'), description: t('development.icons.collection.delete_description'), tone: 'danger' }))) return
    await deleteCollection(collection.id)
    await onChanged()
    notify({ title: t('development.icons.collection.deleted'), tone: 'success' })
  }
  return (
    <Modal open={open} onClose={onClose} title={t('development.icons.collection.manage')} width={520}>
      <div className="space-y-2">
        <div className="flex gap-2">
          <Input value={name} onChange={(event) => setName(event.target.value)} placeholder={t('development.icons.collection.name')} aria-label={t('development.icons.collection.name')} />
          <Button disabled={!name.trim()} onClick={() => void create()}>{t('development.icons.common.create')}</Button>
        </div>
        <div className="max-h-80 space-y-1 overflow-auto">
          {collections.map((collection) => (
            <div key={collection.id} className="flex items-center gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-2 py-1">
              <Input value={edits[collection.id] ?? collection.name} onChange={(event) => setEdits((current) => ({ ...current, [collection.id]: event.target.value }))} aria-label={t('development.icons.collection.name')} />
              <span className="shrink-0 text-[length:var(--text-10)] text-[var(--text-tertiary)]">{collection.count ?? 0}</span>
              <Button size="sm" variant="secondary" onClick={() => void save(collection)}>{t('development.icons.common.save')}</Button>
              <IconButton label={t('development.icons.common.delete')} size="sm" onClick={() => void remove(collection)}><Trash2 size={12} /></IconButton>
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
  const create = async (): Promise<void> => {
    if (!name.trim()) return
    await createTag({ name: name.trim(), color, parentId: parentId || null, sortOrder: 0 })
    setName('')
    await onChanged()
    notify({ title: t('development.icons.tag.created'), tone: 'success' })
  }
  const save = async (tag: IconTag): Promise<void> => {
    const draft = draftFor(tag)
    await updateTag(tag.id, { name: draft.name.trim(), color: draft.color, parentId: draft.parentId || null })
    setEdits((current) => { const copy = { ...current }; delete copy[tag.id]; return copy })
    await onChanged()
    notify({ title: t('development.icons.tag.updated'), tone: 'success' })
  }
  const remove = async (tag: IconTag): Promise<void> => {
    if (!(await confirm({ title: t('development.icons.tag.delete_title'), description: t('development.icons.tag.delete_description'), tone: 'danger' }))) return
    await deleteTag(tag.id)
    await onChanged()
    notify({ title: t('development.icons.tag.deleted'), tone: 'success' })
  }
  return (
    <Modal open={open} onClose={onClose} title={t('development.icons.tag.manage')} width={560}>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Input value={name} onChange={(event) => setName(event.target.value)} placeholder={t('development.icons.tag.name')} aria-label={t('development.icons.tag.name')} />
          <Input value={color} onChange={(event) => setColor(event.target.value)} aria-label={t('development.icons.tag.color')} className="w-28" />
          <SelectMenu label={t('development.icons.tag.parent')} value={parentId} onChange={setParentId} options={[{ value: '', label: t('development.icons.tag.no_parent') }, ...tags.map((tag) => ({ value: tag.id, label: tag.name }))]} size="sm" />
          <Button size="sm" disabled={!name.trim()} onClick={() => void create()}>{t('development.icons.common.create')}</Button>
        </div>
        <div className="max-h-80 space-y-1 overflow-auto">
          {tags.map((tag) => {
            const draft = draftFor(tag)
            return (
              <div key={tag.id} className="flex flex-wrap items-center gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-2 py-1" style={{ marginLeft: tagDepth(tags, tag) * 16 }}>
                <Input value={draft.name} onChange={(event) => setDraft(tag, { name: event.target.value })} aria-label={t('development.icons.tag.name')} />
                <Input value={draft.color} onChange={(event) => setDraft(tag, { color: event.target.value })} aria-label={t('development.icons.tag.color')} className="w-24" />
                <SelectMenu label={t('development.icons.tag.parent')} value={draft.parentId} onChange={(value) => setDraft(tag, { parentId: value })} options={[{ value: '', label: t('development.icons.tag.no_parent') }, ...tags.filter((entry) => entry.id !== tag.id).map((entry) => ({ value: entry.id, label: entry.name }))]} size="sm" />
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
          <div key={job.id} className="pointer-events-auto rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1.5 shadow-sm">
            <div className="flex items-center gap-2 text-[length:var(--text-11)]">
              {active && <Loader2 size={12} className="animate-spin" />}
              <span className="truncate text-[var(--text-secondary)]">{job.kind} · {job.mode}</span>
              <span className="ml-auto text-[var(--text-tertiary)]">{job.status} {percent}%</span>
            </div>
            <div className="mt-1 flex items-center gap-2">
              <div className="h-1 flex-1 overflow-hidden rounded-full bg-[var(--bg-hover)]">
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

export function IconImportDialog({ open, onClose, bootstrap, onStart, onStartAll }: {
  open: boolean
  onClose: () => void
  bootstrap: IconBootstrap | null
  onStart: (prefix: string) => void
  onStartAll: () => void
}) {
  const [totals, setTotals] = useState<Record<string, number>>({})
  useEffect(() => {
    if (!open) return
    let alive = true
    const load = async (): Promise<void> => {
      const next: Record<string, number> = {}
      await Promise.all((bootstrap?.collections ?? []).map(async (collection) => {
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
  }, [open, bootstrap])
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
      </div>
    </Modal>
  )
}
