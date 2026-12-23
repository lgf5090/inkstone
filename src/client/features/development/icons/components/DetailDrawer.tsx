import { useEffect, useMemo, useState } from 'react'
import { Copy, Download, Loader2, Minimize2, Pin, Save, Star, Tag as TagIcon, Trash2 } from 'lucide-react'
import type { IconAssetDetail, IconCodegenTab, IconCollection, IconOptimizeResult, IconTag } from '@shared/development/icons/types'
import { buildCodegen } from '@shared/development/icons/codegen'
import { iconQualityFlags } from '@shared/development/icons/quality'
import { ICON_PNG_PRESETS } from '@shared/development/icons/limits'
import { t } from '../../../../lib/i18n'
import { cn } from '../../../../lib/cn'
import { copyText } from '../../../../lib/clipboard'
import { Button, IconButton } from '../../../../components/primitives'
import { Input, Slider } from '../../../../components/form'
import { SelectMenu } from '../../../../components/select-menu'
import { Drawer } from '../../../../components/overlay'
import { buildPreviewSvg, downloadBlob, extractSvgParts, inferPreviewMode, pngBlobFromSvg, viewBoxAspect, type PreviewMode } from '../lib/preview'
import { formatBytes } from '../icons-app-support'
import { fetchDuplicates, fetchRevisions } from '../api'

const CODEGEN_TABS: { id: IconCodegenTab; label: string }[] = [
  { id: 'svg', label: 'development.icons.codegen.svg' },
  { id: 'data-url', label: 'development.icons.codegen.data_url' },
  { id: 'jsx', label: 'development.icons.codegen.jsx' },
  { id: 'react', label: 'development.icons.codegen.react' },
  { id: 'vue', label: 'development.icons.codegen.vue' },
  { id: 'svelte', label: 'development.icons.codegen.svelte' },
  { id: 'angular', label: 'development.icons.codegen.angular' },
  { id: 'component', label: 'development.icons.codegen.component' },
  { id: 'ts-import', label: 'development.icons.codegen.ts_import' },
]

export interface DetailDrawerProps {
  detail: IconAssetDetail | null
  source: { svg: string } | null
  collections: readonly IconCollection[]
  tags: readonly IconTag[]
  onClose: () => void
  onFavorite: (item: IconAssetDetail) => void
  onPin: (item: IconAssetDetail) => void
  onDelete: (item: IconAssetDetail) => void
  onTags: (item: IconAssetDetail, tagIds: string[]) => Promise<void>
  onOptimize: (item: IconAssetDetail, mode: 'safe' | 'aggressive') => Promise<IconOptimizeResult>
  onSaveStyled: (item: IconAssetDetail, svg: string) => Promise<void>
  onMeta: (item: IconAssetDetail, patch: { license: string; author: string; sourceUrl: string }) => Promise<void>
  onReplace: (item: IconAssetDetail, file: File) => Promise<void>
  onRestoreRevision: (item: IconAssetDetail, revisionId: string) => Promise<void>
  notify: (input: { title: string; tone?: 'default' | 'success' | 'warning' | 'danger' }) => void
}

/**
 * The drawer is a workbench: the glyph is the subject, size/stroke/colour repaint it live, and the
 * code and download controls sit under it. Copy and download stay pinned to the bottom so a long
 * metadata list never pushes the primary verbs out of reach.
 */
export function DetailDrawer({ detail, source, collections, tags, onClose, onFavorite, onPin, onDelete, onTags, onOptimize, onSaveStyled, onMeta, onReplace, onRestoreRevision, notify }: DetailDrawerProps) {
  const [size, setSize] = useState(64)
  const [stroke, setStroke] = useState(2)
  const [color, setColor] = useState('#111827')
  const [monoColor, setMonoColor] = useState(true)
  const [codegenTab, setCodegenTab] = useState<IconCodegenTab>('svg')
  const [addTagId, setAddTagId] = useState('')
  const [busy, setBusy] = useState('')
  const [previewUrl, setPreviewUrl] = useState('')
  const [optimizeMode, setOptimizeMode] = useState<'safe' | 'aggressive'>('safe')
  const [optimizeResult, setOptimizeResult] = useState<{ before: number; after: number } | null>(null)
  const [licenseDraft, setLicenseDraft] = useState('')
  const [authorDraft, setAuthorDraft] = useState('')
  const [sourceDraft, setSourceDraft] = useState('')
  const [duplicates, setDuplicates] = useState<{ sameSha: { id: string; name: string; format: string }[]; sameName: { id: string; name: string; format: string }[]; similar: { id: string; name: string; format: string }[] } | null>(null)
  const [revisions, setRevisions] = useState<{ id: string; sha256: string; bytes: number; note: string; createdAt: number }[]>([])
  useEffect(() => {
    if (!detail) return
    let alive = true
    const id = detail.id
    void fetchRevisions(id).then((result) => {
      if (alive) setRevisions(result)
    }).catch(() => {
      if (alive) setRevisions([])
    })
    return () => { alive = false }
  }, [detail?.id, detail?.sha256])
  useEffect(() => {
    setDuplicates(null)
    if (!detail) return
    let alive = true
    const id = detail.id
    void fetchDuplicates(id).then((result) => {
      if (alive) setDuplicates(result)
    }).catch(() => {
      if (alive) setDuplicates(null)
    })
    return () => { alive = false }
  }, [detail?.id])

  useEffect(() => {
    setSize(64)
    setStroke(2)
    setColor('#111827')
    setMonoColor(true)
    setCodegenTab('svg')
    setAddTagId('')
    setOptimizeResult(null)
    setLicenseDraft(detail?.license ?? '')
    setAuthorDraft(detail?.author ?? '')
    setSourceDraft(detail?.sourceUrl ?? '')
  }, [detail?.id])

  const parts = useMemo(() => source ? extractSvgParts(source.svg) : null, [source])

  const collection = collections.find((entry) => entry.id === detail?.collectionId)
  const collectionStyle = collection?.slug === 'simple-icons' || collection?.slug === 'devicon'
    ? 'brand' as const
    : collection?.slug === 'lucide' || collection?.slug === 'tabler' || collection?.slug === 'fe'
      ? 'line' as const
      : 'mixed' as const
  // Brand sets are recorded as one colour by the importer; only a body that genuinely carries several
  // painted colours keeps its palette, so a Simple Icons mark stays recolourable.
  const mode: PreviewMode = detail?.colorMode === 'multi'
    ? 'multi'
    : collectionStyle === 'brand'
      ? 'fill'
      : inferPreviewMode(parts?.body ?? '', collectionStyle)
  const viewBox = parts?.viewBox ?? detail?.viewBox ?? '0 0 24 24'
  const previewSvg = source ? buildPreviewSvg(source.svg, { size, stroke, color: monoColor ? 'currentColor' : color, mode }) : ''
  const previewHeight = Math.max(8, Math.round(size * viewBoxAspect(viewBox)))
  const qualityFlags = useMemo(() => detail ? iconQualityFlags({
    format: detail.format,
    width: detail.width,
    height: detail.height,
    viewBox: detail.viewBox ?? (source ? viewBox : null),
    bytes: detail.bytes,
    source: source?.svg,
  }) : [], [detail, source, viewBox])

  useEffect(() => {
    if (!previewSvg) {
      setPreviewUrl('')
      return
    }
    const url = URL.createObjectURL(new Blob([previewSvg], { type: 'image/svg+xml' }))
    setPreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [previewSvg])

  const saveMeta = async (): Promise<void> => {
    if (!detail) return
    setBusy('meta')
    try {
      await onMeta(detail, { license: licenseDraft.trim(), author: authorDraft.trim(), sourceUrl: sourceDraft.trim() })
      notify({ title: t('development.icons.detail.save_meta'), tone: 'success' })
    } catch (cause) {
      notify({ title: cause instanceof Error ? cause.message : t('development.icons.grid.error'), tone: 'danger' })
    } finally {
      setBusy('')
    }
  }
  const runOptimize = async (): Promise<void> => {
    if (!detail || detail.format !== 'svg') return
    setBusy('optimize')
    try {
      const result = await onOptimize(detail, optimizeMode)
      if (result.changed) {
        setOptimizeResult({ before: result.before, after: result.after })
        notify({ title: `${t('development.icons.detail.optimize_done')} · ${formatBytes(result.before)} → ${formatBytes(result.after)}`, tone: 'success' })
      } else {
        notify({ title: t('development.icons.detail.optimize_noop'), tone: 'default' })
      }
    } catch (cause) {
      notify({ title: cause instanceof Error ? cause.message : t('development.icons.grid.error'), tone: 'danger' })
    } finally {
      setBusy('')
    }
  }
  const saveStyled = async (): Promise<void> => {
    if (!detail || !previewSvg) return
    setBusy('styled')
    try {
      await onSaveStyled(detail, previewSvg)
      notify({ title: t('development.icons.detail.save_styled_done'), tone: 'success' })
    } catch (cause) {
      notify({ title: cause instanceof Error ? cause.message : t('development.icons.grid.error'), tone: 'danger' })
    } finally {
      setBusy('')
    }
  }

  const codegen = useMemo(() => parts && detail ? buildCodegen(codegenTab, {
    body: parts.body,
    viewBox,
    size,
    strokeWidth: stroke,
    color: monoColor ? 'currentColor' : color,
    slug: detail.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'icon',
  }) : '', [codegenTab, color, detail, monoColor, parts, size, stroke, viewBox])

  const downloadPng = async (target: number): Promise<void> => {
    if (!source || !detail) return
    setBusy(`png-${target}`)
    try {
      const svg = buildPreviewSvg(source.svg, { size: target, stroke, color: monoColor ? 'currentColor' : color, mode })
      downloadBlob(await pngBlobFromSvg(svg, target), `${detail.name}-${target}.png`)
    } catch (error) {
      notify({ title: error instanceof Error ? error.message : t('development.icons.detail.download_failed'), tone: 'danger' })
    } finally {
      setBusy('')
    }
  }

  const copyImage = async (): Promise<void> => {
    if (!detail) return
    try {
      const response = await fetch(detail.rawUrl)
      if (!response.ok) throw new Error(t('development.icons.detail.download_failed'))
      const blob = await response.blob()
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })])
      } else {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result))
          reader.onerror = () => reject(new Error(t('development.icons.detail.download_failed')))
          reader.readAsDataURL(blob)
        })
        await copyText(dataUrl)
      }
      notify({ title: t('development.icons.codegen.copied'), tone: 'success' })
    } catch (error) {
      notify({ title: error instanceof Error ? error.message : t('development.icons.grid.error'), tone: 'danger' })
    }
  }

  const copy = async (value: string): Promise<void> => {
    if (!value) return
    try {
      await copyText(value)
      notify({ title: t('development.icons.codegen.copied'), tone: 'success' })
    } catch (error) {
      notify({ title: error instanceof Error ? error.message : t('development.icons.grid.error'), tone: 'danger' })
    }
  }

  const availableTags = tags.filter((tag) => !detail?.tags.some((entry) => entry.id === tag.id))

  return (
    <Drawer
      open={Boolean(detail)}
      onClose={onClose}
      side="right"
      width={460}
      title={t('development.icons.detail.title')}
      ariaLabel={t('development.icons.detail.title')}
      bodyClassName="overflow-hidden"
    >
      {detail && (
        <div className="flex h-full min-h-0 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
            <div className="flex min-h-44 items-center justify-center rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] bg-[radial-gradient(circle_at_1px_1px,var(--border-subtle)_1px,transparent_0)] p-4 [background-size:12px_12px]">
              {source && previewUrl ? (
                <img src={previewUrl} alt="" width={size} height={previewHeight} className="max-h-40 max-w-full object-contain" style={{ aspectRatio: `${size} / ${previewHeight}` }} />
              ) : (
                <img src={detail.rawUrl} alt={detail.name} className="max-h-40 max-w-full object-contain" />
              )}
            </div>

            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]" title={detail.name}>{detail.name}</div>
                <div className="mt-0.5 truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {collection?.name ?? t('development.icons.sidebar.uncategorized')} · {detail.license || t('development.icons.detail.no_license')}
                </div>
              </div>
              <IconButton label={detail.favorited ? t('development.icons.card.unfavorite') : t('development.icons.card.favorite')} size="sm" onClick={() => onFavorite(detail)}><Star size={14} className={detail.favorited ? 'fill-current text-[var(--warning)]' : ''} /></IconButton>
              <IconButton label={detail.pinned ? t('development.icons.card.unpin') : t('development.icons.card.pin')} size="sm" onClick={() => onPin(detail)}><Pin size={14} className={detail.pinned ? 'text-[var(--warning)]' : ''} /></IconButton>
              <IconButton label={t('development.icons.common.delete')} size="sm" onClick={() => onDelete(detail)}><Trash2 size={14} /></IconButton>
            </div>

            {source && parts && (
              <div className="space-y-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2.5">
                <div className="text-[length:var(--text-11)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">{t('development.icons.detail.preview')}</div>
                <Slider value={size} min={16} max={160} onChange={setSize} label={t('development.icons.detail.preview_size')} suffix="px" />
                {mode === 'stroke' && <Slider value={stroke} min={0.5} max={3} step={0.5} onChange={setStroke} label={t('development.icons.detail.preview_stroke')} suffix="px" />}
                {mode !== 'multi' && (
                  <div className="flex items-center gap-2">
                    <span className="w-14 shrink-0 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.icons.detail.preview_color')}</span>
                    <Input
                      value={color}
                      onChange={(event) => { setColor(event.target.value); setMonoColor(false) }}
                      aria-label={t('development.icons.detail.preview_color')}
                      className="w-28 font-mono"
                    />
                    <span className="h-6 w-6 shrink-0 rounded-[var(--r-sm)] border border-[var(--border-default)]" style={{ backgroundColor: monoColor ? 'currentColor' : color }} aria-hidden="true" />
                    <Button size="sm" variant={monoColor ? 'primary' : 'secondary'} onClick={() => setMonoColor(true)}>{t('development.icons.detail.current_color')}</Button>
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 gap-1 text-[length:var(--text-11)] text-[var(--text-secondary)]">
              <span>{t('development.icons.detail.format')}: <b className="font-medium uppercase text-[var(--text-primary)]">{detail.format}</b></span>
              <span>{t('development.icons.detail.size')}: <b className="font-medium text-[var(--text-primary)]">{detail.width ?? '—'} × {detail.height ?? '—'}</b></span>
              <span>{t('development.icons.detail.bytes')}: <b className="font-medium text-[var(--text-primary)]">{formatBytes(detail.bytes)}</b></span>
              <span>{t('development.icons.detail.viewbox')}: <b className="font-mono font-medium text-[var(--text-primary)]">{detail.viewBox || (source ? viewBox : '—')}</b></span>
              <span className="truncate" title={detail.sha256}>{t('development.icons.detail.hash')}: <b className="font-mono font-medium text-[var(--text-primary)]">{detail.sha256.slice(0, 10)}</b></span>
              <span>{t('development.icons.detail.used')}: <b className="font-medium text-[var(--text-primary)]">{detail.useCount}</b></span>
              <span>{t('development.icons.detail.colors')}: <b className="font-medium text-[var(--text-primary)]">{detail.colorMode}</b></span>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-[length:var(--text-11)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]"><TagIcon size={11} />{t('development.icons.detail.tags')}</div>
              <div className="flex flex-wrap items-center gap-1">
                {detail.tags.map((tag) => (
                  <button
                    key={tag.id}
                    type="button"
                    onClick={() => void onTags(detail, detail.tags.filter((entry) => entry.id !== tag.id).map((entry) => entry.id))}
                    className="inline-flex items-center gap-1 rounded-[var(--r-full)] border px-2 py-0.5 text-[length:var(--text-10)] hover:opacity-80"
                    style={{ borderColor: tag.color, color: tag.color }}
                    title={t('development.icons.detail.remove_tag')}
                  >
                    {tag.name}
                    <span aria-hidden="true">×</span>
                  </button>
                ))}
                {detail.tags.length === 0 && <span className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('development.icons.detail.no_tags')}</span>}
              </div>
              {availableTags.length > 0 && (
                <SelectMenu
                  label={t('development.icons.detail.add_tag')}
                  value={addTagId}
                  onChange={(value) => {
                    setAddTagId('')
                    if (value) void onTags(detail, [...detail.tags.map((entry) => entry.id), value])
                  }}
                  options={[{ value: '', label: t('development.icons.detail.add_tag') }, ...availableTags.map((tag) => ({ value: tag.id, label: tag.name }))]}
                  size="sm"
                  width={220}
                />
              )}
            </div>

            <div className="space-y-1.5">
              <div className="text-[length:var(--text-11)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">{t('development.icons.detail.compliance')}</div>
              <div className="grid gap-1.5">
                <Input value={licenseDraft} onChange={(event) => setLicenseDraft(event.target.value)} aria-label={t('development.icons.detail.license')} placeholder={t('development.icons.detail.license')} className="w-full" />
                <Input value={authorDraft} onChange={(event) => setAuthorDraft(event.target.value)} aria-label={t('development.icons.detail.author')} placeholder={t('development.icons.detail.author')} className="w-full" />
                <Input value={sourceDraft} onChange={(event) => setSourceDraft(event.target.value)} aria-label={t('development.icons.detail.source_url')} placeholder={t('development.icons.detail.source_url')} className="w-full font-mono" />
                <Button size="sm" variant="secondary" disabled={busy === 'meta'} onClick={() => void saveMeta()}>{t('development.icons.detail.save_meta')}</Button>
              </div>
            </div>

            {qualityFlags.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {qualityFlags.map((flag) => (
                  <span key={flag} className="rounded-[var(--r-full)] border border-[var(--warning)] px-2 py-0.5 text-[length:var(--text-10)] text-[var(--warning)]">
                    {t(`development.icons.quality.${flag}`)}
                  </span>
                ))}
              </div>
            )}

            {duplicates && (duplicates.sameSha.length + duplicates.sameName.length + duplicates.similar.length > 0) && (
              <div className="space-y-1 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2.5 text-[length:var(--text-11)]">
                <div className="font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">{t('development.icons.quality.duplicates')}</div>
                {duplicates.sameSha.length > 0 && <p className="text-[var(--text-secondary)]">{t('development.icons.quality.same_sha')}: {duplicates.sameSha.map((entry) => `${entry.name} (${entry.format})`).join(', ')}</p>}
                {duplicates.sameName.length > 0 && <p className="text-[var(--text-secondary)]">{t('development.icons.quality.same_name')}: {duplicates.sameName.map((entry) => `${entry.name} (${entry.format})`).join(', ')}</p>}
                {duplicates.similar.length > 0 && <p className="text-[var(--text-secondary)]">{t('development.icons.quality.similar')}: {duplicates.similar.map((entry) => entry.name).join(', ')}</p>}
              </div>
            )}

            {revisions.length > 0 && (
              <div className="space-y-1 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2.5 text-[length:var(--text-11)]">
                <div className="font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">{t('development.icons.detail.revisions')}</div>
                {revisions.slice(0, 8).map((revision) => (
                  <div key={revision.id} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-[var(--text-secondary)]">{revision.note || revision.sha256.slice(0, 10)} · {formatBytes(revision.bytes)}</span>
                    <Button size="sm" variant="secondary" onClick={() => void onRestoreRevision(detail, revision.id)}>{t('development.icons.detail.restore_revision')}</Button>
                  </div>
                ))}
              </div>
            )}

            {source && parts && (
              <div className="space-y-1.5">
                <div className="text-[length:var(--text-11)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">{t('development.icons.codegen.title')}</div>
                <SelectMenu
                  label={t('development.icons.codegen.title')}
                  value={codegenTab}
                  onChange={(value) => setCodegenTab(value as IconCodegenTab)}
                  options={CODEGEN_TABS.map((tab) => ({ value: tab.id, label: t(tab.label as never) }))}
                  size="sm"
                  width={220}
                />
                <pre data-testid="icons-codegen" className="max-h-44 overflow-auto rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-2 text-[length:var(--text-10)] text-[var(--text-secondary)]">{codegen}</pre>
                <Button size="sm" variant="secondary" onClick={() => void copy(codegen)}><Copy size={12} />{t('development.icons.codegen.copy')}</Button>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="text-[length:var(--text-11)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">{t('development.icons.detail.downloads')}</div>
              <div className="flex flex-wrap gap-1.5">
                <label className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[var(--r-sm)] border border-[var(--border-default)] px-2 text-[length:var(--text-11)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
                  <input
                    type="file"
                    accept="image/svg+xml,image/png,image/jpeg,image/webp"
                    className="sr-only"
                    aria-label={t('development.icons.detail.replace')}
                    onChange={(event) => {
                      const file = event.target.files?.[0]
                      event.target.value = ''
                      if (file) void onReplace(detail, file)
                    }}
                  />
                  {t('development.icons.detail.replace')}
                </label>
                <a href={detail.rawUrl} download={`${detail.name}.${detail.format}`} className="inline-flex h-7 items-center gap-1 rounded-[var(--r-sm)] border border-[var(--border-default)] px-2 text-[length:var(--text-11)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
                  <Download size={12} />{t('development.icons.detail.original')}
                </a>
                {source && ICON_PNG_PRESETS.map((preset) => (
                  <Button key={preset} size="sm" variant="secondary" disabled={busy === `png-${preset}`} onClick={() => void downloadPng(preset)}>
                    {busy === `png-${preset}` ? <Loader2 size={12} className="animate-spin motion-reduce:animate-none" /> : null}{'PNG'} {preset}
                  </Button>
                ))}
              </div>
              {detail.format === 'svg' && source && (
                <div className="space-y-1.5">
                  <div className="text-[length:var(--text-11)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">{t('development.icons.detail.optimize')}</div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <SelectMenu
                      label={t('development.icons.detail.optimize')}
                      value={optimizeMode}
                      onChange={(value) => setOptimizeMode(value as 'safe' | 'aggressive')}
                      options={[
                        { value: 'safe', label: t('development.icons.detail.optimize_safe') },
                        { value: 'aggressive', label: t('development.icons.detail.optimize_aggressive') },
                      ]}
                      size="sm"
                      width={150}
                    />
                    <Button size="sm" variant="secondary" disabled={busy === 'optimize'} onClick={() => void runOptimize()}>
                      {busy === 'optimize' ? <Loader2 size={12} className="animate-spin motion-reduce:animate-none" /> : <Minimize2 size={12} />}{t('development.icons.detail.optimize')}
                    </Button>
                    <Button size="sm" variant="secondary" disabled={busy === 'styled'} onClick={() => void saveStyled()}>
                      {busy === 'styled' ? <Loader2 size={12} className="animate-spin motion-reduce:animate-none" /> : <Save size={12} />}{t('development.icons.detail.save_styled')}
                    </Button>
                  </div>
                  {optimizeResult && <div role="status" className="text-[length:var(--text-11)] text-[var(--text-secondary)]">{formatBytes(optimizeResult.before)} → {formatBytes(optimizeResult.after)}</div>}
                </div>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
            <Button block variant="secondary" onClick={() => { if (source) void copy(codegen); else void copyImage() }}><Copy size={14} />{source ? t('development.icons.detail.copy.svg') : t('development.icons.detail.copy.image')}</Button>
            <a href={detail.rawUrl} download={`${detail.name}.${detail.format}`} className={cn('inline-flex h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[var(--r-sm)] border border-[var(--border-default)] px-3 text-[length:var(--text-12)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]')}>
              <Download size={14} />{source ? t('development.icons.detail.download.svg') : t('development.icons.detail.download.image')}
            </a>
          </div>
        </div>
      )}
    </Drawer>
  )
}
