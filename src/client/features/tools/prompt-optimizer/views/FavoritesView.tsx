/**
 * The favorites library: a searchable shelf of prompts, their versions and their examples.
 */

import { useEffect, useMemo, useState } from 'react'
import { Download, FolderPlus, Pencil, Plus, RotateCcw, Search, Share2, Star, Trash2, Upload } from 'lucide-react'
import { Badge, Button, IconButton } from '../../../../components/primitives'
import { Field, Input, Textarea } from '../../../../components/form'
import { SelectMenu } from '../../../../components/select-menu'
import { Modal, confirm } from '../../../../components/overlay'
import { t } from '../../../../lib/i18n'
import type { FavoritePrompt, FavoriteStats, FavoriteVersion, Workspace } from '@shared/tools/prompt-optimizer/types'
import type { FavoriteInput } from '@shared/tools/prompt-optimizer/schemas'
import type { PromptSharePayload } from '@shared/tools/prompt-optimizer/prompt-share-code'
import { promptOptimizerApi } from '../api'
import { useUiStore } from '../../../../lib/ui-store'
import { errorText, usePromptOptimizerStore } from '../store'
import { CategoriesModal, FavoriteEditorModal, downloadJson } from './favorites-dialogs'
import { SourceImportModal } from './workspace/SourceImportModal'

export function FavoritesView() {
  const favorites = usePromptOptimizerStore((s) => s.favorites)
  const favoritesHasMore = usePromptOptimizerStore((s) => s.favoritesHasMore)
  const loadMoreFavorites = usePromptOptimizerStore((s) => s.loadMoreFavorites)
  const categories = usePromptOptimizerStore((s) => s.categories)
  const search = usePromptOptimizerStore((s) => s.favoriteSearch)
  const category = usePromptOptimizerStore((s) => s.favoriteCategory)
  const tag = usePromptOptimizerStore((s) => s.favoriteTag)
  const setSearch = usePromptOptimizerStore((s) => s.setFavoriteSearch)
  const setCategory = usePromptOptimizerStore((s) => s.setFavoriteCategory)
  const setTag = usePromptOptimizerStore((s) => s.setFavoriteTag)
  const refreshFavorites = usePromptOptimizerStore((s) => s.refreshFavorites)
  const refreshCategories = usePromptOptimizerStore((s) => s.refreshCategories)
  const deleteFavorite = usePromptOptimizerStore((s) => s.deleteFavorite)
  const saveFavorite = usePromptOptimizerStore((s) => s.saveFavorite)
  const setWorkspace = usePromptOptimizerStore((s) => s.setWorkspace)
  const [editing, setEditing] = useState<FavoritePrompt | null>(null)
  const [editorOpen, setEditorOpen] = useState(false)
  const [categoriesOpen, setCategoriesOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [importText, setImportText] = useState('')
  const [detail, setDetail] = useState<{ favorite: FavoritePrompt; versions: FavoriteVersion[] } | null>(null)
  const [stats, setStats] = useState<FavoriteStats | null>(null)
  const [expandedVersion, setExpandedVersion] = useState<string | null>(null)
  const [shareOpen, setShareOpen] = useState(false)
  const [shareFavorite, setShareFavorite] = useState<FavoritePrompt | null>(null)
  const tags = useMemo(() => {
    const set = new Set<string>()
    for (const favorite of favorites) for (const item of favorite.tags) set.add(item)
    return [...set].sort()
  }, [favorites])

  useEffect(() => {
    void refreshFavorites()
    void refreshCategories()
    void promptOptimizerApi.favoriteStats()
      .then(setStats)
      .catch((error: unknown) => {
        useUiStore.getState().toast(errorText(error), 'error')
      })
  }, [refreshFavorites, refreshCategories])

  // Escape leaves the shelf and returns to the workspace, matching the reference favourites page.
  // A dialog in front of the page owns Escape itself, so its handler marks the event handled first.
  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape' || event.isComposing || event.repeat) return
      const state = usePromptOptimizerStore.getState()
      void state.setActiveView(state.workspace)
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [])

  const applyFavorite = async (favorite: FavoritePrompt) => {
    const workspaceFor = (): Workspace => {
      if (favorite.functionMode === 'image') {
        if (favorite.imageSubMode === 'image2image') return 'image_image2image'
        if (favorite.imageSubMode === 'multiimage') return 'image_multiimage'
        return 'image_text2image'
      }
      if (favorite.functionMode === 'context') {
        return favorite.optimizationMode === 'system' ? 'pro_multi' : 'pro_variable'
      }
      return favorite.optimizationMode === 'system' ? 'basic_system' : 'basic_user'
    }
    try {
      await promptOptimizerApi.useFavorite(favorite.id)
      await setWorkspace(workspaceFor(), { prompt: favorite.content, optimized: favorite.content })
      useUiStore.getState().toast(t('tools.prompt_optimizer.favorites.used'), 'success')
    } catch (error) {
      useUiStore.getState().toast(errorText(error), 'error')
    }
  }

  const openDetail = async (favorite: FavoritePrompt) => {
    try {
      const payload = await promptOptimizerApi.favorite(favorite.id)
      setDetail(payload)
    } catch (error) {
      useUiStore.getState().toast(errorText(error), 'error')
    }
  }

  const exportAll = async () => {
    if (!favorites.length) return
    try {
      const rows = await Promise.all(favorites.map((favorite) => promptOptimizerApi.favorite(favorite.id)))
      downloadJson('prompt-optimizer-favorites.json', {
        exportedAt: Date.now(),
        favorites: rows.map((row) => ({ ...row.favorite, versions: row.versions })),
      })
    } catch (error) {
      useUiStore.getState().toast(errorText(error), 'error')
    }
  }

  const importFavorites = async (text: string) => {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      useUiStore.getState().toast(t('tools.prompt_optimizer.errors.invalid_json'), 'error')
      return
    }
    const record = parsed as { favorites?: unknown[] } | unknown[]
    const rows = Array.isArray(record) ? record : Array.isArray(record?.favorites) ? record.favorites : []
    let imported = 0
    let skipped = 0
    try {
      for (const row of rows) {
        const item = row as Record<string, unknown>
        if (typeof item.title !== 'string' || typeof item.content !== 'string') {
          skipped += 1
          continue
        }
        const functionMode = item.functionMode === 'context' || item.functionMode === 'image' ? item.functionMode : 'basic'
        const optimizationMode = item.optimizationMode === 'user' || item.optimizationMode === 'system' ? item.optimizationMode : undefined
        const imageSubMode = item.imageSubMode === 'text2image' || item.imageSubMode === 'image2image' || item.imageSubMode === 'multiimage'
          ? item.imageSubMode
          : undefined
        await promptOptimizerApi.createFavorite({
          title: item.title,
          content: item.content,
          description: typeof item.description === 'string' ? item.description : '',
          functionMode,
          ...(optimizationMode ? { optimizationMode } : {}),
          ...(imageSubMode ? { imageSubMode } : {}),
          ...(typeof item.categoryId === 'string' ? { categoryId: item.categoryId } : {}),
          tags: Array.isArray(item.tags) ? item.tags.filter((tag): tag is string => typeof tag === 'string') : [],
          metadata: item.metadata && typeof item.metadata === 'object' && !Array.isArray(item.metadata)
            ? { ...(item.metadata as Record<string, unknown>), origin: 'import' }
            : { origin: 'import' },
          ...(Array.isArray(item.examples) ? { examples: item.examples as FavoriteInput['examples'] } : {}),
          ...(Array.isArray(item.versions) ? { versions: item.versions as FavoriteInput['versions'] } : {}),
        })
        imported += 1
      }
    } catch (error) {
      useUiStore.getState().toast(errorText(error), 'error')
    }
    await refreshFavorites()
    await promptOptimizerApi.favoriteStats().then(setStats).catch((error: unknown) => {
      useUiStore.getState().toast(errorText(error), 'error')
    })
    if (imported > 0 || skipped === 0) {
      useUiStore.getState().toast(t('tools.prompt_optimizer.favorites.imported').replace('{count}', String(imported)), 'success')
      setImportOpen(false)
      setImportText('')
    }
  }

  const applySharedText = async (text: string) => {
    const saved = await saveFavorite({ title: t('tools.prompt_optimizer.favorites.new'), content: text, description: '', functionMode: 'basic', tags: [], metadata: { origin: 'share' } })
    if (!saved) throw new Error(t('tools.prompt_optimizer.errors.save_failed').replace('{message}', 'favorite'))
    await refreshFavorites()
  }

  const applySharePayload = async (payload: PromptSharePayload) => {
    const saved = await saveFavorite({
      title: payload.title || t('tools.prompt_optimizer.favorites.new'),
      content: payload.content,
      description: payload.description ?? '',
      functionMode: 'basic',
      tags: payload.tags ?? [],
      metadata: { origin: 'share' },
    })
    if (!saved) throw new Error(t('tools.prompt_optimizer.errors.save_failed').replace('{message}', 'favorite'))
    await refreshFavorites()
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-2">
        <h1 className="text-[length:var(--text-15)] font-semibold text-[var(--text-primary)]">
          {t('tools.prompt_optimizer.favorites.title')}
        </h1>
        <div className="relative ml-2 min-w-[180px] flex-1">
          <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-quaternary)]" aria-hidden="true" />
          <Input
            aria-label={t('tools.prompt_optimizer.favorites.search')}
            value={search}
            onChange={(event) => void setSearch(event.target.value)}
            placeholder={t('tools.prompt_optimizer.favorites.search')}
            className="pl-8"
          />
        </div>
        <SelectMenu
          label={t('tools.prompt_optimizer.favorites.category')}
          value={category}
          options={[{ value: '', label: t('tools.prompt_optimizer.favorites.all_categories') }, ...categories.map((item) => ({ value: item.id, label: item.name }))]}
          onChange={(value) => void setCategory(value)}
          width={200}
          size="sm"
        />
        {tags.length > 0 && (
          <SelectMenu
            label={t('tools.prompt_optimizer.favorites.tags')}
            value={tag}
            options={[{ value: '', label: t('tools.prompt_optimizer.favorites.all_tags') }, ...tags.map((item) => ({ value: item, label: item }))]}
            onChange={(value) => void setTag(value)}
            width={180}
            size="sm"
          />
        )}
        <Button variant="ghost" size="sm" onClick={() => setCategoriesOpen(true)}>
          <FolderPlus size={13} />
          {t('tools.prompt_optimizer.favorites.manage_categories')}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => { setShareFavorite(null); setShareOpen(true) }}>
          <Share2 size={13} />
          {t('tools.prompt_optimizer.share.title')}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setImportOpen(true)}>
          <Upload size={13} />
          {t('tools.prompt_optimizer.favorites.import')}
        </Button>
        <Button variant="ghost" size="sm" disabled={!favorites.length} onClick={() => void exportAll()}>
          <Download size={13} />
          {t('tools.prompt_optimizer.favorites.export_all')}
        </Button>
        <Button variant="primary" size="sm" onClick={() => { setEditing(null); setEditorOpen(true) }}>
          <Plus size={13} />
          {t('tools.prompt_optimizer.favorites.new')}
        </Button>
      </header>

      {stats && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5">
          <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {t('tools.prompt_optimizer.favorites.stats_total').replace('{count}', String(stats.total))}
          </span>
          {stats.tags.slice(0, 8).map((item) => (
            <Badge key={item.tag} tone="neutral">{`${item.tag} · ${item.count}`}</Badge>
          ))}
          {stats.categories.filter((item) => item.count > 0).slice(0, 4).map((item) => (
            <Badge key={item.id} tone="accent">{`${item.name} · ${item.count}`}</Badge>
          ))}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {favorites.length === 0 ? (
          <p className="py-16 text-center text-[length:var(--text-13)] text-[var(--text-tertiary)]">
            {t('tools.prompt_optimizer.favorites.empty')}
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {favorites.map((favorite) => (
              <article key={favorite.id} className="flex flex-col rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
                {favorite.metadata.coverAssetId && (
                  <img
                    src={`/api/tools/prompt-optimizer/assets/${favorite.metadata.coverAssetId}`}
                    alt={favorite.title}
                    className="mb-2 h-24 w-full rounded-[var(--r-sm)] object-cover"
                  />
                )}
                <div className="mb-1 flex items-start gap-2">
                  <button
                    type="button"
                    className="min-w-0 flex-1 truncate text-left text-[length:var(--text-13)] font-semibold text-[var(--text-primary)] hover:underline"
                    onClick={() => void openDetail(favorite)}
                  >
                    {favorite.title}
                  </button>
                  <IconButton label={t('tools.prompt_optimizer.workspace.copy')} size="xs" onClick={() => { setShareFavorite(favorite); setShareOpen(true) }}>
                    <Share2 size={12} />
                  </IconButton>
                  <IconButton label={t('tools.prompt_optimizer.common.edit')} size="xs" onClick={() => { setEditing(favorite); setEditorOpen(true) }}>
                    <Pencil size={12} />
                  </IconButton>
                  <IconButton
                    label={t('tools.prompt_optimizer.common.delete')}
                    size="xs"
                    onClick={() => void confirm({
                      title: t('tools.prompt_optimizer.favorites.delete_confirm').replace('{title}', favorite.title),
                      tone: 'danger',
                    }).then((ok) => { if (ok) void deleteFavorite(favorite.id) })}
                  >
                    <Trash2 size={12} />
                  </IconButton>
                </div>
                {favorite.description && (
                  <p className="mb-2 line-clamp-2 text-[length:var(--text-12)] text-[var(--text-tertiary)]">{favorite.description}</p>
                )}
                <pre className="mb-2 line-clamp-4 whitespace-pre-wrap text-[length:var(--text-12)] text-[var(--text-secondary)]">{favorite.content}</pre>
                <div className="mt-auto flex flex-wrap items-center gap-1">
                  {favorite.tags.slice(0, 4).map((item) => <Badge key={item} tone="neutral">{item}</Badge>)}
                  {favorite.useCount > 0 && <Badge tone="accent">{favorite.useCount}</Badge>}
                  <Button variant="ghost" size="sm" className="ml-auto" onClick={() => void applyFavorite(favorite)}>
                    <Star size={13} />
                    {t('tools.prompt_optimizer.favorites.use')}
                  </Button>
                </div>
              </article>
            ))}
          </div>
        )}
        {favoritesHasMore && (
          <div className="mt-3 flex justify-center">
            <Button variant="secondary" size="sm" onClick={() => void loadMoreFavorites()}>
              {t('tools.prompt_optimizer.common.load_more')}
            </Button>
          </div>
        )}
      </div>

      <SourceImportModal
        open={shareOpen}
        onClose={() => { setShareOpen(false); setShareFavorite(null) }}
        title={shareFavorite?.title ?? t('tools.prompt_optimizer.share.title')}
        content={shareFavorite?.content ?? ''}
        description={shareFavorite?.description ?? ''}
        sharePayload={shareFavorite ? { kind: 'favorite', title: shareFavorite.title, description: shareFavorite.description, tags: shareFavorite.tags } : undefined}
        onApply={applySharedText}
        onApplyPayload={applySharePayload}
      />
      <FavoriteEditorModal open={editorOpen} editing={editing} onClose={() => setEditorOpen(false)} />
      <CategoriesModal open={categoriesOpen} onClose={() => setCategoriesOpen(false)} />
      <Modal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title={t('tools.prompt_optimizer.favorites.import')}
        width={560}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setImportOpen(false)}>{t('tools.prompt_optimizer.common.cancel')}</Button>
            <Button
              variant="primary"
              disabled={!importText.trim()}
              onClick={() => void importFavorites(importText)}
            >
              {t('tools.prompt_optimizer.common.import')}
            </Button>
          </>
        )}
      >
        <Field label={t('tools.prompt_optimizer.favorites.import_hint')}>
          <Textarea value={importText} rows={10} onChange={(event) => setImportText(event.target.value)} className="font-mono text-[length:var(--text-12)]" />
        </Field>
      </Modal>
      <Modal
        open={Boolean(detail)}
        onClose={() => setDetail(null)}
        title={detail?.favorite.title ?? ''}
        width={680}
        footer={<Button variant="ghost" onClick={() => setDetail(null)}>{t('tools.prompt_optimizer.common.close')}</Button>}
      >
        {detail && (
          <div className="flex flex-col gap-3">
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-[var(--r-sm)] bg-[var(--bg-raised)] p-3 font-mono text-[length:var(--text-12)]">
              {detail.favorite.content}
            </pre>
            <div>
              <h3 className="mb-1 text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">
                {t('tools.prompt_optimizer.favorites.versions')}
              </h3>
              {detail.versions.length === 0 ? (
                <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('tools.prompt_optimizer.common.empty')}</p>
              ) : (
                <ul className="flex max-h-64 flex-col gap-1 overflow-auto">
                  {detail.versions.map((version) => (
                    <li key={version.id} className="rounded-[var(--r-sm)] bg-[var(--bg-raised)] px-2 py-1 text-[length:var(--text-11)]">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[var(--text-tertiary)]">{`v${version.version}`}</span>
                        <span className="min-w-0 flex-1 truncate text-[var(--text-secondary)]">{version.title}</span>
                        <span className="text-[var(--text-tertiary)]">{new Date(version.createdAt).toLocaleDateString()}</span>
                        <Button variant="ghost" size="sm" onClick={() => setExpandedVersion(expandedVersion === version.id ? null : version.id)}>
                          {t('tools.prompt_optimizer.favorites.version_preview')}
                        </Button>
                        <IconButton
                          label={t('tools.prompt_optimizer.favorites.version_restore')}
                          size="xs"
                          onClick={() => void confirm({
                            title: t('tools.prompt_optimizer.favorites.version_restore_confirm').replace('{title}', version.title),
                            tone: 'danger',
                          }).then(async (ok) => {
                            if (!ok) return
                            const saved = await saveFavorite({
                              title: version.title,
                              content: version.content,
                              description: version.description,
                              functionMode: detail.favorite.functionMode === 'image' || detail.favorite.functionMode === 'video' || detail.favorite.functionMode === 'context' ? detail.favorite.functionMode : 'basic',
                              optimizationMode: detail.favorite.optimizationMode === 'user' || detail.favorite.optimizationMode === 'system' ? detail.favorite.optimizationMode : undefined,
                              imageSubMode: detail.favorite.imageSubMode === 'image2image' || detail.favorite.imageSubMode === 'multiimage' || detail.favorite.imageSubMode === 'text2image' ? detail.favorite.imageSubMode : undefined,
                              categoryId: detail.favorite.categoryId,
                              tags: detail.favorite.tags,
                              metadata: version.metadata,
                              examples: detail.favorite.examples,
                            }, detail.favorite.id)
                            if (saved) await openDetail(detail.favorite)
                          })}
                        >
                          <RotateCcw size={12} />
                        </IconButton>
                      </div>
                      {expandedVersion === version.id && (
                        <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded-[var(--r-sm)] bg-[var(--bg-sunken)] p-2 font-mono text-[length:var(--text-11)] text-[var(--text-secondary)]">
                          {version.content}
                        </pre>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <h3 className="mb-1 text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">
                {t('tools.prompt_optimizer.favorites.examples')}
              </h3>
              {detail.favorite.examples.length === 0 ? (
                <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('tools.prompt_optimizer.favorites.no_examples')}</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {detail.favorite.examples.map((example) => (
                    <li key={example.id} className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] p-2 text-[length:var(--text-12)]">
                      <div className="mb-1 flex items-center gap-2">
                        <Badge tone="neutral">{example.label}</Badge>
                        {example.evaluation?.score !== undefined && <Badge tone="success">{example.evaluation.score}</Badge>}
                      </div>
                      <p className="text-[var(--text-tertiary)]">{t('tools.prompt_optimizer.workspace.test_input')}: {example.userPrompt}</p>
                      <pre className="mt-1 whitespace-pre-wrap text-[var(--text-secondary)]">{example.output}</pre>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => downloadJson(`${detail.favorite.id}.json`, {
                ...detail.favorite,
                versions: detail.versions,
              })}
            >
              <Download size={13} />
              {t('tools.prompt_optimizer.favorites.export')}
            </Button>
          </div>
        )}
      </Modal>
    </div>
  )
}

