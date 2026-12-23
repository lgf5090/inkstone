/** Icon app dialogs for stats, failures, export, and format conversion. */
import { useEffect, useState } from 'react'
import { Download, Images, Loader2 } from 'lucide-react'
import type { IconCollection, IconCollectionStats, IconExportPreset, IconImportItem } from '@shared/development/icons/types'
import { ICON_ICO_PRESETS, ICON_PNG_PRESETS } from '@shared/development/icons/limits'
import { t } from '../../../lib/i18n'
import { Button } from '../../../components/primitives'
import { Checkbox, Input, Slider } from '../../../components/form'
import { SelectMenu } from '../../../components/select-menu'
import { Modal } from '../../../components/overlay'
import { createExport, createExportPreset, createShare, deleteExportPreset, deleteShare, fetchExportPresets, fetchTrash, listShares, purgeTrashAsset, restoreTrashAsset, type IconShareSummary } from './api'
import { formatBytes } from './icons-app-support'
import { copyText } from '../../../lib/clipboard'

export function IconTrashDialog({ open, onClose, onChanged }: { open: boolean; onClose: () => void; onChanged: () => void }) {
  const [items, setItems] = useState<{ id: string; name: string; format: string; bytes: number; deletedAt: number }[]>([])
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const load = async (): Promise<void> => {
    try {
      setItems(await fetchTrash())
      setError('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('development.icons.trash.load_failed'))
    }
  }
  useEffect(() => {
    if (open) void load()
  }, [open])
  const restore = async (id: string): Promise<void> => {
    setBusy(id)
    try {
      await restoreTrashAsset(id)
      await load()
      onChanged()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('development.icons.trash.action_failed'))
    } finally {
      setBusy('')
    }
  }
  const purge = async (id: string): Promise<void> => {
    setBusy(id)
    try {
      await purgeTrashAsset(id)
      await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('development.icons.trash.action_failed'))
    } finally {
      setBusy('')
    }
  }
  return (
    <Modal open={open} onClose={onClose} title={t('development.icons.trash.title')} description={t('development.icons.trash.hint')} width={520}>
      <div className="space-y-2">
        {error && <div role="alert" className="text-[length:var(--text-11)] text-[var(--danger)]">{error}</div>}
        {items.length === 0 && <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('development.icons.trash.empty')}</p>}
        <div className="max-h-80 space-y-1 overflow-y-auto">
          {items.map((item) => (
            <div key={item.id} className="flex items-center gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-2 py-1.5 text-[length:var(--text-12)]">
              <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">{item.name}</span>
              <span className="text-[length:var(--text-11)] uppercase text-[var(--text-tertiary)]">{item.format} · {formatBytes(item.bytes)}</span>
              <Button size="sm" variant="secondary" disabled={busy === item.id} onClick={() => void restore(item.id)}>{t('development.icons.trash.restore')}</Button>
              <Button size="sm" variant="ghost" disabled={busy === item.id} onClick={() => void purge(item.id)}>{t('development.icons.trash.purge')}</Button>
            </div>
          ))}
        </div>
      </div>
    </Modal>
  )
}

const IMPORT_STATUS_KEYS: Record<IconCollectionStats['status'], string> = {
  idle: 'development.icons.import.status.idle',
  pending: 'development.icons.import.status.pending',
  running: 'development.icons.import.status.running',
  done: 'development.icons.import.status.done',
  failed: 'development.icons.import.status.failed',
  canceled: 'development.icons.import.status.canceled',
}
export function IconShareDialog({ collection, onClose }: { collection: IconCollection | null; onClose: () => void }) {
  const [shares, setShares] = useState<IconShareSummary[]>([])
  const [password, setPassword] = useState('')
  const [allowDownload, setAllowDownload] = useState(true)
  const [days, setDays] = useState('')
  const [createdUrl, setCreatedUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const load = async (): Promise<void> => {
    try {
      setShares(await listShares())
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('development.icons.share.load_failed'))
    }
  }
  useEffect(() => {
    if (collection) {
      setCreatedUrl('')
      setPassword('')
      setDays('')
      setAllowDownload(true)
      setError('')
      void load()
    }
  }, [collection?.id])
  const create = async (): Promise<void> => {
    if (!collection) return
    setBusy(true)
    setError('')
    try {
      const dayCount = Number(days)
      const expiresAt = days.trim() && Number.isFinite(dayCount) && dayCount > 0 ? Date.now() + dayCount * 24 * 60 * 60 * 1000 : null
      const result = await createShare(collection.id, { password: password.trim() || undefined, allowDownload, expiresAt })
      setCreatedUrl(result.url)
      await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('development.icons.share.create_failed'))
    } finally {
      setBusy(false)
    }
  }
  const remove = async (id: string): Promise<void> => {
    try {
      await deleteShare(id)
      await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('development.icons.share.delete_failed'))
    }
  }
  return (
    <Modal open={Boolean(collection)} onClose={onClose} title={t('development.icons.share.title')} width={520}>
      {collection && (
        <div className="space-y-3 text-[length:var(--text-12)]">
          <div className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{collection.name}</div>
          <div className="grid gap-2 sm:grid-cols-2">
            <input value={password} onChange={(event) => setPassword(event.target.value)} type="password" placeholder={t('development.icons.share.password')} aria-label={t('development.icons.share.password')} className="h-8 rounded-[var(--r-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[length:var(--text-12)]" />
            <input value={days} onChange={(event) => setDays(event.target.value)} type="number" min={1} max={365} placeholder={t('development.icons.share.expires_days')} aria-label={t('development.icons.share.expires_days')} className="h-8 rounded-[var(--r-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[length:var(--text-12)]" />
          </div>
          <Checkbox checked={allowDownload} onChange={(event) => setAllowDownload(event.target.checked)} label={t('development.icons.share.allow_download')} />
          {error && <div role="alert" className="text-[length:var(--text-11)] text-[var(--danger)]">{error}</div>}
          {createdUrl && (
            <div className="flex items-center gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] p-2">
              <span className="min-w-0 flex-1 truncate font-mono text-[length:var(--text-11)] text-[var(--text-secondary)]">{createdUrl}</span>
              <Button size="sm" variant="secondary" onClick={() => void copyText(createdUrl)}>{t('development.icons.share.copy')}</Button>
            </div>
          )}
          <Button size="sm" disabled={busy} onClick={() => void create()}>{t('development.icons.share.create')}</Button>
          <div className="max-h-48 space-y-1 overflow-y-auto">
            {shares.filter((share) => share.collectionId === collection.id).map((share) => (
              <div key={share.id} className="flex items-center gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-2 py-1.5">
                <span className="min-w-0 flex-1 truncate text-[var(--text-secondary)]">{share.views} {t('development.icons.share.views')}{share.passwordProtected ? ` · ${t('development.icons.share.password')}` : ''}</span>
                <Button size="sm" variant="ghost" onClick={() => void remove(share.id)}>{t('development.icons.common.delete')}</Button>
              </div>
            ))}
          </div>
        </div>
      )}
    </Modal>
  )
}

export function CollectionStatsDialog({ collection, stats, busy, onClose, onFull, onMissing, onShare }: {
  collection: IconCollection | null
  stats: IconCollectionStats | null
  busy: boolean
  onClose: () => void
  onFull: () => void
  onMissing: () => void
  onShare: () => void
}) {
  return (
    <Modal open={Boolean(collection)} onClose={onClose} title={t('development.icons.collection.stats')} width={480}>
      {collection && (
        <div className="space-y-3 text-[length:var(--text-12)]">
          <div className="text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">{collection.name}</div>
          {busy || !stats ? (
            <div className="flex items-center gap-2 py-6 text-[var(--text-tertiary)]"><Loader2 size={16} className="animate-spin motion-reduce:animate-none" />{t('development.icons.grid.loading')}</div>
          ) : (
            <>
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2">
                  <div className="text-[length:var(--text-10)] text-[var(--text-tertiary)]">{t('development.icons.stats.total')}</div>
                  <div className="tabular-nums text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">{stats.total}</div>
                </div>
                <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2">
                  <div className="text-[length:var(--text-10)] text-[var(--text-tertiary)]">{t('development.icons.stats.imported')}</div>
                  <div className="tabular-nums text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">{stats.imported}</div>
                </div>
                <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2">
                  <div className="text-[length:var(--text-10)] text-[var(--text-tertiary)]">{t('development.icons.stats.missing')}</div>
                  <div className="tabular-nums text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">{stats.missing}</div>
                </div>
              </div>
              <div className="flex items-center justify-between text-[var(--text-secondary)]">
                <span>{t('development.icons.stats.last')}</span>
                <span className="text-[var(--text-tertiary)]">{stats.lastImportedAt ? new Date(stats.lastImportedAt).toLocaleString() : t('development.icons.stats.never')}</span>
              </div>
              <div className="flex items-center justify-between text-[var(--text-secondary)]">
                <span>{t('development.icons.stats.status')}</span>
                <span className="text-[var(--text-tertiary)]">{t(IMPORT_STATUS_KEYS[stats.status] as never)}{stats.failedItems ? ` · ${stats.failedItems} ${t('development.icons.import.failures')}` : ''}</span>
              </div>
              {stats.duplicates > 0 && (
                <div className="flex items-center justify-between text-[var(--text-secondary)]">
                  <span>{t('development.icons.stats.duplicates')}</span>
                  <span className="tabular-nums text-[var(--text-tertiary)]">{stats.duplicates}</span>
                </div>
              )}
              {stats.total > 0 && (
                <div role="progressbar" aria-label={t('development.icons.stats.imported')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round((stats.imported / stats.total) * 100))} aria-valuetext={`${stats.imported} / ${stats.total}`} className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-hover)]">
                  <div className="h-full rounded-full bg-[var(--accent)]" style={{ width: `${Math.min(100, Math.round((stats.imported / stats.total) * 100))}%` }} />
                </div>
              )}
            </>
          )}
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button size="sm" variant="secondary" onClick={onClose}>{t('development.icons.common.cancel')}</Button>
            <Button size="sm" variant="secondary" onClick={onShare}>{t('development.icons.share.title')}</Button>
            <Button size="sm" variant="secondary" onClick={onMissing} disabled={busy || (stats?.missing ?? 0) === 0}><Download size={13} />{t('development.icons.stats.fill_missing')}</Button>
            <Button size="sm" onClick={onFull} disabled={busy}><Images size={13} />{t('development.icons.stats.import_all')}</Button>
          </div>
        </div>
      )}
    </Modal>
  )
}

export function FailuresDialog({ open, onClose, failures }: {
  open: boolean
  onClose: () => void
  failures: IconImportItem[]
}) {
  return (
    <Modal open={open} onClose={onClose} title={t('development.icons.import.failures_title')} width={560}>
      <div className="max-h-[55vh] space-y-1 overflow-y-auto">
        {failures.length === 0 && <p className="py-4 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('development.icons.import.no_failures')}</p>}
        {failures.map((item) => (
          <div key={item.itemKey} className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-2 py-1">
            <div className="font-mono text-[length:var(--text-11)] text-[var(--text-primary)]">{item.itemKey}</div>
            <div className="text-[length:var(--text-10)] text-[var(--danger)]">{item.error}</div>
          </div>
        ))}
      </div>
    </Modal>
  )
}

export function IconExportDialog({ open, onClose, onDone, assetIds, usingSelection }: {
  open: boolean
  onClose: () => void
  onDone: (exported: { downloadUrl: string }) => Promise<void>
  assetIds: string[]
  usingSelection: boolean
}) {
  const [format, setFormat] = useState<'svg' | 'png' | 'ico' | 'zip' | 'sprite_svg' | 'sprite_png' | 'framework' | 'licenses' | 'css_mask' | 'data_urls' | 'android_vector' | 'xcode_image_set' | 'pdf' | 'webp' | 'avif' | 'icns'>('zip')
  const [framework, setFramework] = useState<'react' | 'vue' | 'svelte' | 'angular'>('react')
  const [sizes, setSizes] = useState<number[]>([...ICON_PNG_PRESETS])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [presets, setPresets] = useState<IconExportPreset[]>([])
  const [presetId, setPresetId] = useState('')
  const [presetName, setPresetName] = useState('')
  const toggle = (size: number) => setSizes((current) => current.includes(size) ? current.filter((value) => value !== size) : [...current, size].sort((a, b) => a - b))
  const currentOptions = (): Record<string, unknown> | undefined => format === 'png'
    ? { kind: 'png', sizes }
    : format === 'ico'
      ? { kind: 'ico', sizes: ICON_ICO_PRESETS.filter((size) => sizes.includes(size)) }
      : format === 'sprite_png'
        ? { kind: 'sprite_png', padding: 2, scales: [1], scss: false }
        : format === 'sprite_svg'
          ? { kind: 'sprite_svg', padding: 2 }
          : undefined
  const loadPresets = async (): Promise<void> => {
    try {
      setPresets(await fetchExportPresets())
    } catch (cause) {
      setPresets([])
      setError(cause instanceof Error ? cause.message : t('development.icons.grid.error'))
    }
  }
  useEffect(() => {
    if (open) {
      setPresetId('')
      setPresetName('')
      void loadPresets()
    }
  }, [open])
  const applyPreset = (id: string): void => {
    setPresetId(id)
    const preset = presets.find((entry) => entry.id === id)
    if (!preset) return
    setFormat(preset.format)
    if (preset.framework === 'react' || preset.framework === 'vue' || preset.framework === 'svelte' || preset.framework === 'angular') setFramework(preset.framework)
    const options = preset.options as { sizes?: number[] } | null
    if (options?.sizes?.length) setSizes(options.sizes)
  }
  const savePreset = async (): Promise<void> => {
    if (!presetName.trim()) return
    try {
      const created = await createExportPreset({ name: presetName.trim(), format, options: currentOptions(), framework: format === 'framework' ? framework : undefined })
      setPresets((current) => [created, ...current])
      setPresetId(created.id)
      setPresetName('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('development.icons.grid.error'))
    }
  }
  const removePreset = async (): Promise<void> => {
    if (!presetId) return
    try {
      await deleteExportPreset(presetId)
      setPresets((current) => current.filter((entry) => entry.id !== presetId))
      setPresetId('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('development.icons.grid.error'))
    }
  }
  const start = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const exported = await createExport(format, assetIds, currentOptions(), format === 'framework' ? framework : undefined)
      await onDone(exported)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('development.icons.grid.error'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal open={open} onClose={onClose} title={t('development.icons.export.title')} width={460}>
      <div className="space-y-3">
        <p className="text-[length:var(--text-11)] text-[var(--text-secondary)]">{usingSelection ? t('development.icons.export.scope_selected', { count: assetIds.length }) : t('development.icons.export.scope_default', { count: assetIds.length })}</p>
        <SelectMenu label={t('development.icons.export.format')} value={format} onChange={(value) => { setFormat(value as typeof format); setSizes(value === 'ico' ? [...ICON_ICO_PRESETS] : [...ICON_PNG_PRESETS]) }} options={[
          { value: 'zip', label: 'ZIP' },
          { value: 'svg', label: 'SVG' },
          { value: 'png', label: 'PNG' },
          { value: 'ico', label: 'ICO' },
          { value: 'sprite_svg', label: 'SVG sprite' },
          { value: 'sprite_png', label: 'PNG sprite' },
          { value: 'framework', label: t('development.icons.export.framework') },
          { value: 'licenses', label: t('development.icons.export.licenses') },
          { value: 'css_mask', label: t('development.icons.export.css_mask') },
          { value: 'data_urls', label: t('development.icons.export.data_urls') },
          { value: 'android_vector', label: t('development.icons.export.android_vector') },
          { value: 'xcode_image_set', label: t('development.icons.export.xcode_image_set') },
          { value: 'pdf', label: t('development.icons.export.pdf') },
          { value: 'webp', label: t('development.icons.export.webp') },
          { value: 'avif', label: t('development.icons.export.avif') },
          { value: 'icns', label: t('development.icons.export.icns') },
        ]} />
        {format === 'framework' && (
          <SelectMenu label={t('development.icons.export.framework')} value={framework} onChange={(value) => setFramework(value as typeof framework)} options={[
            { value: 'react', label: 'React / TSX' },
            { value: 'vue', label: 'Vue' },
            { value: 'svelte', label: 'Svelte' },
            { value: 'angular', label: 'Angular' },
          ]} />
        )}
        {format === 'png' && (
          <div className="flex flex-wrap gap-2">
            {ICON_PNG_PRESETS.map((size) => <Checkbox key={size} checked={sizes.includes(size)} onChange={() => toggle(size)} label={t('development.icons.convert.size_option', { size })} />)}
          </div>
        )}
        {format === 'ico' && (
          <div className="flex flex-wrap gap-2">
            {ICON_ICO_PRESETS.map((size) => <Checkbox key={size} checked={sizes.includes(size)} onChange={() => toggle(size)} label={t('development.icons.convert.size_option', { size })} />)}
          </div>
        )}
        <div className="space-y-1.5 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2">
          <div className="flex items-center gap-1.5">
            <SelectMenu label={t('development.icons.export.preset')} value={presetId} onChange={applyPreset} options={[{ value: '', label: t('development.icons.export.preset_none') }, ...presets.map((preset) => ({ value: preset.id, label: `${preset.name} · ${preset.format}` }))]} size="sm" className="min-w-0 flex-1" />
            {presetId && <Button size="sm" variant="ghost" onClick={() => void removePreset()}>{t('development.icons.export.preset_delete')}</Button>}
          </div>
          <div className="flex items-center gap-1.5">
            <Input value={presetName} onChange={(event) => setPresetName(event.target.value)} aria-label={t('development.icons.export.preset_name')} placeholder={t('development.icons.export.preset_name')} className="min-w-0 flex-1" />
            <Button size="sm" variant="secondary" disabled={!presetName.trim()} onClick={() => void savePreset()}>{t('development.icons.export.preset_save')}</Button>
          </div>
        </div>
        {error && <div role="alert" className="text-[length:var(--text-11)] text-[var(--danger)]">{error}</div>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>{t('development.icons.common.cancel')}</Button>
          <Button disabled={busy || !assetIds.length} onClick={() => void start()}>{busy ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" /> : null}{t('development.icons.export.start')}</Button>
        </div>
      </div>
    </Modal>
  )
}

export function ConvertDialog({ open, onClose, onStart }: {
  open: boolean
  onClose: () => void
  onStart: (kind: 'png' | 'ico' | 'sprite_svg' | 'sprite_png', sizes: number[], padding?: number, scales?: number[], scss?: boolean) => Promise<void>
}) {
  const [kind, setKind] = useState<'png' | 'ico' | 'sprite_svg' | 'sprite_png'>('png')
  const [sizes, setSizes] = useState<number[]>([...ICON_PNG_PRESETS])
  const [padding, setPadding] = useState(2)
  const [scales, setScales] = useState<number[]>([1])
  const [scss, setScss] = useState(false)
  const toggle = (size: number) => setSizes((current) => current.includes(size) ? current.filter((value) => value !== size) : [...current, size].sort((a, b) => a - b))
  const toggleScale = (scale: number) => setScales((current) => current.includes(scale) ? current.filter((value) => value !== scale) : [...current, scale].sort((a, b) => a - b))
  return (
    <Modal open={open} onClose={onClose} title={t('development.icons.convert.title')} width={440}>
      <div className="space-y-3">
        <SelectMenu label={t('development.icons.convert.kind')} value={kind} onChange={(value) => { setKind(value as typeof kind); setSizes(value === 'ico' ? [...ICON_ICO_PRESETS] : [...ICON_PNG_PRESETS]) }} options={[
          { value: 'png', label: t('development.icons.convert.png') },
          { value: 'ico', label: t('development.icons.convert.ico') },
          { value: 'sprite_svg', label: t('development.icons.convert.sprite_svg') },
          { value: 'sprite_png', label: t('development.icons.convert.sprite_png') },
        ]} />
        {(kind === 'png' || kind === 'ico') && (
          <div className="flex flex-wrap gap-2">
            {(kind === 'png' ? ICON_PNG_PRESETS : ICON_ICO_PRESETS).map((size) => (
              <Checkbox key={size} checked={sizes.includes(size)} onChange={() => toggle(size)} label={t('development.icons.convert.size_option', { size })} />
            ))}
          </div>
        )}
        {(kind === 'sprite_svg' || kind === 'sprite_png') && <Slider value={padding} min={0} max={32} onChange={setPadding} label={t('development.icons.convert.padding')} suffix="px" />}
        {kind === 'sprite_png' && (
          <>
            <div className="flex items-center gap-2 text-[length:var(--text-12)] text-[var(--text-secondary)]">
              <span>{t('development.icons.convert.scale')}</span>
              {[1, 2].map((scale) => <Checkbox key={scale} checked={scales.includes(scale)} onChange={() => toggleScale(scale)} label={`${scale}x`} />)}
            </div>
            <Checkbox checked={scss} onChange={setScss} label={t('development.icons.convert.scss')} />
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>{t('development.icons.common.cancel')}</Button>
          <Button disabled={!sizes.length || (kind === 'sprite_png' && !scales.length)} onClick={() => void onStart(kind, sizes, padding, scales, scss)}>{t('development.icons.convert.start')}</Button>
        </div>
      </div>
    </Modal>
  )
}
