/**
 * The comparisons the reader kept.
 *
 * A project is a name, the options it was compared with, and the two sides in R2. Opening one puts
 * the sides back where the comparison lives: text goes straight to the text screen, while an image,
 * a binary or a folder opens as a read-only summary — reopening those is reading what was saved,
 * not re-running a comparison whose files are no longer on this machine.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { ExternalLink, FolderOpen, Image as ImageIcon, Link2, Pencil, RefreshCw, Search, Share2, Trash2, Unlink } from 'lucide-react'
import {
  COMPARE_KINDS,
  COMPARE_KIND_LABEL_KEY,
  DEFAULT_TEXT_OPTIONS,
  PROJECT_LIMITS,
  normalizeTextOptions,
  type CompareKind,
  type CompareProject,
  type CompareProjectListItem,
  type TextCompareOptions,
} from '@shared/tools/compare/types'
import { formatBytes } from '@shared/byte-format'
import { Button, IconButton } from '../../../../components/primitives'
import { Input } from '../../../../components/form'
import { Modal, Tooltip, confirm, prompt } from '../../../../components/overlay'
import { SelectMenu } from '../../../../components/select-menu'
import { Empty, LoadingBlock } from '../../../../components/feedback'
import { t } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { compareApi, sharePageUrl } from '../api'
import { useCompareStore } from '../store'
import { OptionsPanel } from '../text/OptionsPanel'
import { useDebouncedValue } from '../lib/use-debounced'

function isShareActive(item: { share_slug: string | null, share_expires_at: number | null }): boolean {
  return Boolean(item.share_slug && (item.share_expires_at === null || item.share_expires_at * 1000 > Date.now()))
}

function formatDay(seconds: number): string {
  return new Date(seconds * 1000).toISOString().slice(0, 10)
}

export function ProjectsView({ onOpenText }: { onOpenText: () => void }) {
  const [items, setItems] = useState<CompareProjectListItem[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState(false)
  const [kind, setKind] = useState<CompareKind | 'all'>('all')
  const [search, setSearch] = useState('')
  const debouncedSearch = useDebouncedValue(search, 300)
  const [detail, setDetail] = useState<CompareProject | null>(null)
  const [detailImages, setDetailImages] = useState<{ left: string | null, right: string | null }>({ left: null, right: null })
  const [detailOptions, setDetailOptions] = useState<TextCompareOptions>(DEFAULT_TEXT_OPTIONS)
  const [savingOptions, setSavingOptions] = useState(false)
  const loadSides = useCompareStore((s) => s.loadSides)
  const requestSeq = useRef(0)
  const detailSeq = useRef(0)

  const loadPage = useCallback(async (nextOffset: number, append: boolean) => {
    const seq = ++requestSeq.current
    if (append) setLoadingMore(true)
    else setLoading(true)
    if (!append) setError(false)
    try {
      const data = await compareApi.listProjects({
        limit: PROJECT_LIMITS.listPage,
        offset: nextOffset,
        ...(kind === 'all' ? {} : { kind }),
        ...(debouncedSearch.trim() ? { search: debouncedSearch.trim() } : {}),
      })
      if (seq !== requestSeq.current) return
      setItems((current) => (append ? [...current, ...data.items] : data.items))
      setTotal(data.total)
    } catch {
      if (seq !== requestSeq.current) return
      if (!append) setError(true)
    } finally {
      if (seq === requestSeq.current) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [kind, debouncedSearch])

  useEffect(() => {
    void loadPage(0, false)
  }, [loadPage])

  // Blob URLs handed to the detail modal are released when the modal closes or its picture changes.
  useEffect(() => () => {
    if (detailImages.left) URL.revokeObjectURL(detailImages.left)
    if (detailImages.right) URL.revokeObjectURL(detailImages.right)
  }, [detailImages])

  const refresh = () => { void loadPage(0, false) }

  const closeDetail = () => {
    detailSeq.current += 1
    setDetail(null)
    setDetailImages({ left: null, right: null })
  }

  const open = async (item: CompareProjectListItem) => {
    const seq = ++detailSeq.current
    try {
      const project = await compareApi.getProject(item.id)
      if (seq !== detailSeq.current) return
      if (project.kind === 'text' && project.left_asset && project.right_asset) {
        const [leftText, rightText] = await Promise.all([
          compareApi.fetchAssetText(project.left_asset.id),
          compareApi.fetchAssetText(project.right_asset.id),
        ])
        if (seq !== detailSeq.current) return
        loadSides(
          { text: leftText, name: project.left_asset.filename, bytes: project.left_asset.size, encoding: project.left_asset.encoding, loaded: true },
          { text: rightText, name: project.right_asset.filename, bytes: project.right_asset.size, encoding: project.right_asset.encoding, loaded: true },
          project.options,
          'text',
        )
        onOpenText()
        return
      }
      setDetail(project)
      setDetailOptions(normalizeTextOptions(project.options))
      setDetailImages({ left: null, right: null })
      if (project.kind === 'image') {
        const urls = await Promise.all([
          project.left_asset ? fetchBlobUrl(project.left_asset.id) : null,
          project.right_asset ? fetchBlobUrl(project.right_asset.id) : null,
        ])
        if (seq !== detailSeq.current) {
          if (urls[0]) URL.revokeObjectURL(urls[0])
          if (urls[1]) URL.revokeObjectURL(urls[1])
          return
        }
        setDetailImages({ left: urls[0], right: urls[1] })
      }
    } catch {
      if (seq === detailSeq.current) useUi.getState().toast({ title: t('tools.compare.projects.open_failed'), tone: 'danger' })
    }
  }

  const saveDetailOptions = async () => {
    if (!detail) return
    setSavingOptions(true)
    try {
      const updated = await compareApi.updateProject(detail.id, { options: detailOptions })
      setDetail(updated)
      setDetailOptions(normalizeTextOptions(updated.options))
      useUi.getState().toast({ title: t('tools.compare.projects.options_saved'), tone: 'success' })
      refresh()
    } catch {
      useUi.getState().toast({ title: t('tools.compare.save.failed'), tone: 'danger' })
    } finally {
      setSavingOptions(false)
    }
  }

  const share = async (item: CompareProjectListItem) => {
    try {
      const { slug } = await compareApi.shareProject(item.id, PROJECT_LIMITS.shareDays)
      const url = sharePageUrl(slug)
      let copied = false
      try {
        await navigator.clipboard.writeText(url)
        copied = true
      } catch {
        // A browser may refuse clipboard access outside a direct gesture; the link is still created,
        // and the row carries a copy button for the reader to press themselves.
      }
      useUi.getState().toast({
        title: copied ? t('tools.compare.projects.shared') : t('tools.compare.projects.shared_ready'),
        tone: 'success',
      })
      refresh()
    } catch {
      useUi.getState().toast({ title: t('tools.compare.projects.share_failed'), tone: 'danger' })
    }
  }

  const copyShareLink = async (slug: string) => {
    try {
      await navigator.clipboard.writeText(sharePageUrl(slug))
      useUi.getState().toast({ title: t('tools.compare.projects.shared'), tone: 'success' })
    } catch {
      useUi.getState().toast({ title: t('tools.compare.projects.copy_failed'), tone: 'danger' })
    }
  }

  const unshare = async (item: CompareProjectListItem) => {
    try {
      await compareApi.unshareProject(item.id)
      useUi.getState().toast({ title: t('tools.compare.projects.unshared'), tone: 'success' })
      refresh()
    } catch {
      useUi.getState().toast({ title: t('tools.compare.projects.share_failed'), tone: 'danger' })
    }
  }

  const rename = async (item: CompareProjectListItem) => {
    const name = await prompt({ title: t('tools.compare.projects.rename'), defaultValue: item.name, confirmLabel: t('tools.compare.projects.rename_submit') })
    if (!name?.trim()) return
    try {
      await compareApi.updateProject(item.id, { name: name.trim() })
      refresh()
    } catch {
      useUi.getState().toast({ title: t('tools.compare.projects.rename_failed'), tone: 'danger' })
    }
  }

  const remove = async (item: CompareProjectListItem) => {
    const yes = await confirm({
      title: t('tools.compare.projects.delete'),
      description: t('tools.compare.projects.delete_confirm'),
      confirmLabel: t('tools.compare.projects.delete'),
      tone: 'danger',
    })
    if (!yes) return
    try {
      await compareApi.deleteProject(item.id)
      useUi.getState().toast({ title: t('tools.compare.projects.deleted'), tone: 'success' })
      refresh()
    } catch {
      useUi.getState().toast({ title: t('tools.compare.projects.delete_failed'), tone: 'danger' })
    }
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-3 overflow-y-auto p-3 sm:p-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">{t('tools.compare.projects.title')}</h2>
          <p className="mt-1 text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('tools.compare.projects.desc')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center gap-1.5">
            <Search size={14} aria-hidden="true" className="text-[var(--text-tertiary)]" />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t('tools.compare.projects.search_placeholder')}
              aria-label={t('tools.compare.projects.search_placeholder')}
              className="w-[190px]"
            />
          </div>
          <SelectMenu
            label={t('tools.compare.projects.kind_filter')}
            value={kind}
            options={[
              { value: 'all', label: t('tools.compare.projects.all_kinds') },
              ...COMPARE_KINDS.map((entry) => ({ value: entry, label: t(COMPARE_KIND_LABEL_KEY[entry]) })),
            ]}
            onChange={(value) => setKind(value)}
            size="sm"
            width={190}
          />
          <Tooltip label={t('tools.compare.projects.refresh')}>
            <IconButton size="sm" label={t('tools.compare.projects.refresh')} onClick={refresh}>
              <RefreshCw size={14} />
            </IconButton>
          </Tooltip>
        </div>
      </header>

      {loading ? (
        <div className="flex-1 rounded-[var(--r-md)] border border-[var(--border-subtle)]">
          <LoadingBlock label={t('tools.compare.projects.loading')} />
        </div>
      ) : error ? (
        <div className="rounded-[var(--r-md)] border border-[var(--danger)]/40 bg-[var(--danger)]/10 p-4 text-[length:var(--text-12)] text-[var(--danger)]">
          <p>{t('tools.compare.projects.load_failed')}</p>
          <Button size="sm" variant="secondary" className="mt-2" onClick={refresh}>{t('tools.compare.projects.refresh')}</Button>
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]">
          <Empty art="select" compact title={t('tools.compare.projects.empty')} description={t('tools.compare.projects.empty_desc')} />
        </div>
      ) : (
        <>
          <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('tools.compare.projects.count', { count: total })}</p>
          <ul className="grid list-none grid-cols-1 gap-2 xl:grid-cols-2">
            {items.map((item) => {
              const shared = isShareActive(item)
              return (
                <li key={item.id} className="flex flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="truncate text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]" title={item.name}>{item.name}</h3>
                      <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                        <span className="rounded-full border border-[var(--border-subtle)] px-1.5 py-0.5">{t(COMPARE_KIND_LABEL_KEY[item.kind])}</span>
                        <span className="truncate">{item.left_label ?? item.left_filename ?? '—'} ↔ {item.right_label ?? item.right_filename ?? '—'}</span>
                      </p>
                    </div>
                    {shared && (
                      <span
                        className="shrink-0 rounded-full border border-[var(--accent)]/40 px-1.5 py-0.5 text-[length:var(--text-10-5)] text-[var(--accent)]"
                        title={item.share_expires_at ? t('tools.compare.projects.expires', { date: formatDay(item.share_expires_at) }) : undefined}
                      >
                        {t('tools.compare.projects.shared_badge')}
                        {item.share_expires_at ? ` · ${t('tools.compare.projects.expires', { date: formatDay(item.share_expires_at) })}` : ''}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                      {summaryText(item)}
                    </span>
                    <div className="flex items-center gap-0.5">
                      <Tooltip label={t('tools.compare.projects.open')}>
                        <IconButton size="sm" label={t('tools.compare.projects.open')} onClick={() => void open(item)}>
                          {item.kind === 'image' ? <ImageIcon size={13} /> : <FolderOpen size={13} />}
                        </IconButton>
                      </Tooltip>
                      <Tooltip label={t('tools.compare.projects.rename')}>
                        <IconButton size="sm" label={t('tools.compare.projects.rename')} onClick={() => void rename(item)}>
                          <Pencil size={13} />
                        </IconButton>
                      </Tooltip>
                      {shared ? (
                        <>
                          <Tooltip label={t('tools.compare.projects.copy_link')}>
                            <IconButton size="sm" label={t('tools.compare.projects.copy_link')} onClick={() => void copyShareLink(item.share_slug!)}>
                              <Link2 size={13} />
                            </IconButton>
                          </Tooltip>
                          <Tooltip label={t('tools.compare.projects.unshare')}>
                            <IconButton size="sm" label={t('tools.compare.projects.unshare')} onClick={() => void unshare(item)}>
                              <Unlink size={13} />
                            </IconButton>
                          </Tooltip>
                        </>
                      ) : (
                        <Tooltip label={t('tools.compare.projects.share')}>
                          <IconButton size="sm" label={t('tools.compare.projects.share')} onClick={() => void share(item)}>
                            <Share2 size={13} />
                          </IconButton>
                        </Tooltip>
                      )}
                      <Tooltip label={t('tools.compare.projects.delete')}>
                        <IconButton size="sm" label={t('tools.compare.projects.delete')} onClick={() => void remove(item)}>
                          <Trash2 size={13} />
                        </IconButton>
                      </Tooltip>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
          {items.length < total && (
            <div className="flex justify-center py-2">
              <Button size="sm" variant="secondary" loading={loadingMore} onClick={() => void loadPage(items.length, true)}>
                {t('tools.compare.projects.load_more')}
              </Button>
            </div>
          )}
        </>
      )}

      <Modal
        open={Boolean(detail)}
        onClose={closeDetail}
        title={detail?.name}
        width={720}
        footer={detail?.share_slug && isShareActive(detail) ? (
          <Button variant="secondary" onClick={() => window.open(sharePageUrl(detail.share_slug!), '_blank', 'noopener')}>
            <span className="flex items-center gap-1"><ExternalLink size={13} aria-hidden="true" />{t('tools.compare.projects.view_share')}</span>
          </Button>
        ) : undefined}
      >
        {detail && (
          <div className="flex flex-col gap-3">
            <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
              {(detail.left_asset?.filename ?? '—')} ↔ {(detail.right_asset?.filename ?? '—')}
            </p>
            {detail.kind === 'image' ? (
              <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {detailImages.left && <img src={detailImages.left} alt={detail.left_asset?.filename ?? ''} className="max-h-[42vh] w-full rounded-[var(--r-sm)] object-contain" />}
                  {detailImages.right && <img src={detailImages.right} alt={detail.right_asset?.filename ?? ''} className="max-h-[42vh] w-full rounded-[var(--r-sm)] object-contain" />}
                </div>
                {detail.summary.image?.sizeMismatch && (
                  <p className="text-[length:var(--text-11)] text-[var(--warning)]">{t('tools.compare.image.size_mismatch_note')}</p>
                )}
              </>
            ) : detail.kind === 'binary' ? (
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[length:var(--text-12)]">
                <dt className="text-[var(--text-tertiary)]">{t('tools.compare.text.left')}</dt>
                <dd className="font-mono break-all">{detail.left_asset?.filename} · {formatBytes(detail.left_asset?.size ?? 0)}</dd>
                <dt className="text-[var(--text-tertiary)]">{'sha256'}</dt>
                <dd className="font-mono break-all text-[var(--text-secondary)]">{detail.left_asset?.sha256 ?? '—'}</dd>
                <dt className="text-[var(--text-tertiary)]">{t('tools.compare.text.right')}</dt>
                <dd className="font-mono break-all">{detail.right_asset?.filename} · {formatBytes(detail.right_asset?.size ?? 0)}</dd>
                <dt className="text-[var(--text-tertiary)]">{'sha256'}</dt>
                <dd className="font-mono break-all text-[var(--text-secondary)]">{detail.right_asset?.sha256 ?? '—'}</dd>
              </dl>
            ) : detail.kind === 'dir' ? (
              <div className="flex flex-wrap gap-2">
                <span className="rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[length:var(--text-11)]">{t('tools.compare.dir.same')} {detail.summary.dirCounts?.same ?? 0}</span>
                <span className="rounded-full border border-[var(--warning)]/40 px-2 py-0.5 text-[length:var(--text-11)] text-[var(--warning)]">{t('tools.compare.dir.different')} {detail.summary.dirCounts?.different ?? 0}</span>
                <span className="rounded-full border border-[var(--accent)]/40 px-2 py-0.5 text-[length:var(--text-11)] text-[var(--accent)]">{t('tools.compare.dir.left_only')} {detail.summary.dirCounts?.leftOnly ?? 0}</span>
                <span className="rounded-full border border-[var(--accent)]/40 px-2 py-0.5 text-[length:var(--text-11)] text-[var(--accent)]">{t('tools.compare.dir.right_only')} {detail.summary.dirCounts?.rightOnly ?? 0}</span>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{t('tools.compare.projects.edit_options')}</p>
                <OptionsPanel options={detailOptions} onChange={(patch) => setDetailOptions((current) => normalizeTextOptions({ ...current, ...patch }))} onReset={() => setDetailOptions(DEFAULT_TEXT_OPTIONS)} />
                <div className="flex justify-end">
                  <Button size="sm" variant="secondary" loading={savingOptions} onClick={() => void saveDetailOptions()}>
                    {t('tools.compare.option.save')}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  )
}

async function fetchBlobUrl(assetId: string): Promise<string | null> {
  try {
    return URL.createObjectURL(await compareApi.fetchAssetBlob(assetId))
  } catch {
    return null
  }
}

function summaryText(item: CompareProjectListItem): string {
  if (item.kind === 'text') return `${item.summary.added ?? 0}+ ${item.summary.removed ?? 0}- ${item.summary.changed ?? 0}~`
  if (item.kind === 'dir') {
    const counts = item.summary.dirCounts
    return counts ? `${counts.different}Δ ${counts.leftOnly}← ${counts.rightOnly}→` : '—'
  }
  if (item.kind === 'image') {
    if (!item.summary.image) return '—'
    const base = `${item.summary.image.differing}/${item.summary.image.total}`
    return item.summary.image.sizeMismatch ? `${base} · ${t('tools.compare.image.size_mismatch_note')}` : base
  }
  return item.summary.binary?.same ? t('tools.compare.files.identical') : t('tools.compare.files.different')
}