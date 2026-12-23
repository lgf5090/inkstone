import { useRef, useState } from 'react'
import { Calendar, Check, ChevronLeft, ChevronRight, Copy, Download, FileCode, Globe, LayoutGrid, List, Lock, PanelLeft, PanelRight, Pin, Plus, RefreshCw, Settings2, Star, Tag as TagIcon, Trash2, X } from 'lucide-react'
import type { GithubTag, GistPrefs, SavedGist } from '@shared/development/github/types'
import { GIST_SORT_OPTIONS } from '@shared/development/github/types'
import { t } from '../../../../lib/i18n'
import { isImeComposing } from '../../../../lib/ime'
import { cn } from '../../../../lib/cn'
import { copyText } from '../../../../lib/clipboard'
import { useUi } from '../../../../store/ui'
import { Button, IconButton, Spinner } from '../../../../components/primitives'
import { Checkbox, Input } from '../../../../components/form'
import { Empty } from '../../../../components/feedback'
import { Menu, type MenuItem } from '../../../../components/overlay'
import { formatDate } from '../lib/format'
import { useWindowedRows } from '../lib/use-windowed-rows'
import { AssignedTagChips, TagAssign } from './TagAssign'

const ROW_VISIBLE_FILES = 4
const CARD_PREVIEW_CHARS = 200
const CARD_VISIBLE_FILES = 3
const CARD_VISIBLE_TAGS = 3

function GistRow({ gist, tags, selected, checked, remote, savedRemote, onCheck, onSelect, onTogglePin, onToggleFav, onToggleTag, onSaveToLocal }: { gist: SavedGist; tags: GithubTag[]; selected: boolean; checked: boolean; remote: boolean; savedRemote: boolean; onCheck: (id: string, checked: boolean) => void; onSelect: () => void; onTogglePin: () => void; onToggleFav: () => void; onToggleTag: (tagId: string) => void; onSaveToLocal: () => void }) {
  const toast = useUi((state) => state.toast)
  const assigned = tags.filter((tag) => gist.tagIds.includes(tag.id))
  const first = gist.data.files[0]
  const title = gist.description || first?.filename || gist.id
  const copy = async () => {
    const ok = await copyText(gist.url || gist.data.url)
    toast({ title: ok ? t('development.github.gists.url_copied') : t('development.github.common.copy_failed'), tone: ok ? 'success' : 'danger' })
  }
  return (
    <li data-slot="github-gist-row" onClick={onSelect} className={cn('group cursor-pointer border-l-2 px-3 py-3 transition-colors hover:bg-[var(--bg-hover)]', selected ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-transparent')}>
      <div className="flex gap-2">
        {!remote && <span onClick={(event) => event.stopPropagation()}><Checkbox checked={checked} onChange={(next) => onCheck(gist.id, next)} ariaLabel={t('development.github.gists.select_item', { name: title })} className="mt-1 shrink-0" /></span>}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            {gist.data.isPublic ? <Globe size={13} className="shrink-0 text-[var(--success)]" /> : <Lock size={13} className="shrink-0 text-[var(--warning)]" />}
            <button type="button" data-slot="gist-select" onClick={(event) => { event.stopPropagation(); onSelect() }} aria-current={selected ? 'true' : undefined} className="min-w-0 flex-1 truncate bg-transparent text-left text-[length:var(--text-13)] font-medium hover:text-[var(--accent)] hover:underline focus-visible:underline focus-visible:outline-none" title={title}>{title}</button>
            <div className="github-row-actions flex shrink-0 items-center gap-0.5">
              {remote ? (
                <>
                  <IconButton label={savedRemote ? t('development.github.gists.saved_local') : t('development.github.gists.save_local')} size="sm" onClick={(event) => { event.stopPropagation(); if (!savedRemote) onSaveToLocal() }}>{savedRemote ? <Check size={13} className="text-[var(--success)]" /> : <Download size={13} />}</IconButton>
                  <IconButton label={t('development.github.gists.copy_url')} size="sm" onClick={(event) => { event.stopPropagation(); void copy() }}><Copy size={13} /></IconButton>
                </>
              ) : (
                <>
                  <IconButton label={gist.pinned ? t('development.github.repos.unpin') : t('development.github.repos.pin')} size="sm" onClick={(event) => { event.stopPropagation(); onTogglePin() }}><Pin size={13} className={cn(gist.pinned && 'fill-current text-[var(--warning)]')} /></IconButton>
                  <IconButton label={gist.favorited ? t('development.github.repos.unfavorite') : t('development.github.repos.favorite')} size="sm" onClick={(event) => { event.stopPropagation(); onToggleFav() }}><Star size={13} className={cn(gist.favorited && 'fill-current text-[var(--warning)]')} /></IconButton>
                  <IconButton label={t('development.github.gists.copy_url')} size="sm" onClick={(event) => { event.stopPropagation(); void copy() }}><Copy size={13} /></IconButton>
                  <TagAssign assignedTags={assigned} allTags={tags} onToggle={onToggleTag} />
                </>
              )}
            </div>
          </div>
          {gist.data.files.length > 0 && <div className="mt-1 flex flex-wrap gap-1">{gist.data.files.slice(0, ROW_VISIBLE_FILES).map((file, index) => <span key={`${file.filename}-${index}`} className="inline-flex items-center gap-1 rounded bg-[var(--bg-raised)] px-1.5 py-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]"><FileCode size={9} />{file.filename}</span>)}{gist.data.files.length > ROW_VISIBLE_FILES && <span className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">+{gist.data.files.length - ROW_VISIBLE_FILES}</span>}</div>}
          {!remote && assigned.length > 0 && <div className="mt-1.5 flex flex-wrap items-center gap-1"><AssignedTagChips tags={assigned} /></div>}
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            <span className="inline-flex items-center gap-0.5"><FileCode size={10} />{t('development.github.gists.file_count', { count: gist.data.fileCount })}</span>
            {gist.data.owner && <span>{gist.data.owner.login}</span>}
            <span className="inline-flex items-center gap-0.5"><Calendar size={10} />{formatDate(gist.data.updatedAt)}</span>
          </div>
        </div>
      </div>
    </li>
  )
}

function GistCard({ gist, tags, selected, checked, remote, savedRemote, onCheck, onSelect, onTogglePin, onToggleFav, onToggleTag, onSaveToLocal }: { gist: SavedGist; tags: GithubTag[]; selected: boolean; checked: boolean; remote: boolean; savedRemote: boolean; onCheck: (id: string, checked: boolean) => void; onSelect: () => void; onTogglePin: () => void; onToggleFav: () => void; onToggleTag: (tagId: string) => void; onSaveToLocal: () => void }) {
  const toast = useUi((state) => state.toast)
  const assigned = tags.filter((tag) => gist.tagIds.includes(tag.id))
  const first = gist.data.files[0]
  const copy = async () => {
    const ok = await copyText(gist.url || gist.data.url)
    toast({ title: ok ? t('development.github.gists.url_copied') : t('development.github.common.copy_failed'), tone: ok ? 'success' : 'danger' })
  }
  return (
    <div data-slot="github-gist-card" className={cn('group relative flex cursor-pointer flex-col rounded-[var(--r-lg)] border p-3 transition-all', selected ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]' : 'border-[var(--border-subtle)] hover:shadow-[var(--shadow-pop)]')}>
      <button type="button" onClick={onSelect} aria-label={gist.description || first?.filename || gist.id} aria-current={selected ? 'true' : undefined} className="absolute inset-0 rounded-[var(--r-lg)] bg-transparent focus-visible:shadow-[var(--shadow-ring-focus)] focus-visible:outline-none" />
      <div className="pointer-events-none relative z-10 flex items-center gap-2 [&_button]:pointer-events-auto [&_input]:pointer-events-auto">
        {!remote && <span onClick={(event) => event.stopPropagation()}><Checkbox checked={checked} onChange={(next) => onCheck(gist.id, next)} ariaLabel={t('development.github.gists.select_item', { name: gist.description || first?.filename || gist.id })} className="shrink-0" /></span>}
        {gist.data.isPublic ? <Globe size={13} className="shrink-0 text-[var(--success)]" /> : <Lock size={13} className="shrink-0 text-[var(--warning)]" />}
        <button type="button" data-slot="gist-select" onClick={(event) => { event.stopPropagation(); onSelect() }} aria-current={selected ? 'true' : undefined} className="min-w-0 flex-1 truncate bg-transparent text-left text-[length:var(--text-13)] font-medium hover:text-[var(--accent)] hover:underline focus-visible:underline focus-visible:outline-none">{gist.description || first?.filename || gist.id}</button>
        {remote ? (
          <>
            <IconButton label={savedRemote ? t('development.github.gists.saved_local') : t('development.github.gists.save_local')} size="sm" onClick={(event) => { event.stopPropagation(); if (!savedRemote) onSaveToLocal() }}>{savedRemote ? <Check size={13} className="text-[var(--success)]" /> : <Download size={13} />}</IconButton>
            <IconButton label={t('development.github.gists.copy_url')} size="sm" onClick={(event) => { event.stopPropagation(); void copy() }}><Copy size={13} /></IconButton>
          </>
        ) : (
          <>
            <IconButton label={gist.pinned ? t('development.github.repos.unpin') : t('development.github.repos.pin')} size="sm" onClick={(event) => { event.stopPropagation(); onTogglePin() }}><Pin size={13} className={cn(gist.pinned && 'fill-current text-[var(--warning)]')} /></IconButton>
            <IconButton label={gist.favorited ? t('development.github.repos.unfavorite') : t('development.github.repos.favorite')} size="sm" onClick={(event) => { event.stopPropagation(); onToggleFav() }}><Star size={13} className={cn(gist.favorited && 'fill-current text-[var(--warning)]')} /></IconButton>
            <TagAssign assignedTags={assigned} allTags={tags} onToggle={onToggleTag} />
          </>
        )}
      </div>
      {first && <pre className="pointer-events-none relative z-10 mt-2 max-h-24 overflow-hidden rounded bg-[var(--bg-inset)] p-2 text-[length:var(--text-11)] leading-relaxed text-[var(--text-tertiary)]"><code className="line-clamp-4 font-mono">{(first.preview ?? first.content).slice(0, CARD_PREVIEW_CHARS) || t('development.github.gists.empty_file')}</code></pre>}
      <div className="pointer-events-none relative z-10 mt-2 flex flex-wrap gap-1">{gist.data.files.slice(0, CARD_VISIBLE_FILES).map((file, index) => <span key={`${file.filename}-${index}`} className="inline-flex items-center gap-0.5 rounded bg-[var(--bg-raised)] px-1.5 py-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]"><FileCode size={9} />{file.filename}</span>)}</div>
      {!remote && <div className="pointer-events-none relative z-10 mt-2 flex items-center gap-2"><div className="flex min-w-0 flex-1 flex-wrap items-center gap-1"><AssignedTagChips tags={assigned.slice(0, CARD_VISIBLE_TAGS)} /></div><span className="shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{gist.data.fileCount} · {formatDate(gist.data.updatedAt)}</span></div>}
      {remote && <div className="pointer-events-none relative z-10 mt-2 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{gist.data.fileCount} · {formatDate(gist.data.updatedAt)}</div>}
    </div>
  )
}

export function GistList({
  query,
  onQueryChange,
  onClear,
  searchRef,
  totalCount,
  savedTotal,
  savedTruncated,
  onLoadAllSaved,
  viewMode,
  onViewModeChange,
  prefs,
  onUpdatePrefs,
  onRefresh,
  items,
  tags,
  selectedGistId,
  onSelectGist,
  onTogglePin,
  onToggleFav,
  onToggleTag,
  selectedIds,
  onCheck,
  onSelectAll,
  onBatchDelete,
  onBatchPin,
  onBatchFav,
  onBatchTag,
  onCreate,
  onImport,
  exportsEnabled,
  onOpenExportHistory,
  loading,
  error,
  remote,
  savedRemoteIds,
  onSaveToLocal,
  hasNextPage,
  currentPage,
  onLoadPage,
  remoteTitle,
  toggleSidebar,
  toggleDetail,
  detailDisabled,
}: {
  query: string
  onQueryChange: (value: string) => void
  onClear: () => void
  searchRef?: React.RefObject<HTMLInputElement | null>
  totalCount: number
  savedTotal: number
  savedTruncated: boolean
  onLoadAllSaved: () => void
  viewMode: 'list' | 'card'
  onViewModeChange: (mode: 'list' | 'card') => void
  prefs: GistPrefs
  onUpdatePrefs: (patch: Partial<GistPrefs>) => void
  onRefresh: () => void
  items: SavedGist[]
  tags: GithubTag[]
  selectedGistId: string | null
  onSelectGist: (gist: SavedGist) => void
  onTogglePin: (gist: SavedGist) => void
  onToggleFav: (gist: SavedGist) => void
  onToggleTag: (gist: SavedGist, tagId: string) => void
  selectedIds: Set<string>
  onCheck: (id: string, checked: boolean) => void
  onSelectAll: () => void
  onBatchDelete: () => void
  onBatchPin: (pinned: boolean) => void
  onBatchFav: (favorited: boolean) => void
  onBatchTag: (tagId: string, action: 'add' | 'remove') => void
  onCreate: () => void
  onImport: () => void
  exportsEnabled: boolean
  onOpenExportHistory: () => void
  loading: boolean
  error: string | null
  remote: boolean
  savedRemoteIds?: Set<string>
  onSaveToLocal?: (gist: SavedGist) => void
  hasNextPage: boolean
  currentPage: number
  onLoadPage: (page: number) => void
  remoteTitle?: string
  toggleSidebar: () => void
  toggleDetail: () => void
  detailDisabled: boolean
}) {
  const sortAnchor = useRef<HTMLButtonElement>(null)
  const tagAnchor = useRef<HTMLButtonElement>(null)
  const [sortOpen, setSortOpen] = useState(false)
  const [tagOpen, setTagOpen] = useState(false)
  const { visibleItems, remaining, onScroll: onListScroll, showMore } = useWindowedRows(items)
  const allSelected = items.length > 0 && items.every((gist) => selectedIds.has(gist.id))
  const someSelected = items.some((gist) => selectedIds.has(gist.id))
  const savedOnPage = remote && savedRemoteIds
    ? items.reduce((count, gist) => count + (savedRemoteIds.has(gist.id) ? 1 : 0), 0)
    : 0
  const selectedGists = items.filter((gist) => selectedIds.has(gist.id))
  const allSelectedPinned = selectedGists.length > 0 && selectedGists.every((gist) => gist.pinned)
  const allSelectedFavorited = selectedGists.length > 0 && selectedGists.every((gist) => gist.favorited)
  const sortItems: MenuItem[] = [
    ...(remote ? [] : [{ id: 'select-all', label: t('development.github.gists.select_all'), checked: allSelected, onSelect: onSelectAll }]),
    { id: 'view-mode', label: viewMode === 'list' ? t('development.github.gists.card_view') : t('development.github.gists.list_view'), icon: viewMode === 'list' ? <LayoutGrid size={13} /> : <List size={13} />, onSelect: () => onViewModeChange(viewMode === 'list' ? 'card' : 'list') },
    ...GIST_SORT_OPTIONS.map((option) => ({ id: option.value, label: t(option.labelKey), checked: prefs.sort === option.value, onSelect: () => onUpdatePrefs({ sort: option.value }) })),
    { id: 'order', label: prefs.order === 'desc' ? t('development.github.gists.current_desc') : t('development.github.gists.current_asc'), separatorBefore: true, onSelect: () => onUpdatePrefs({ order: prefs.order === 'desc' ? 'asc' : 'desc' }) },
    { id: 'refresh', label: t('development.github.common.refresh'), icon: <RefreshCw size={13} />, separatorBefore: true, onSelect: onRefresh },
    ...(exportsEnabled ? [{ id: 'exports', label: t('development.github.gists.exports_title'), icon: <Download size={13} />, onSelect: onOpenExportHistory }] : []),
  ]
  const tagItems: MenuItem[] = tags.length > 0 ? [
    { id: 'tag-add-header', label: t('development.github.tags.assign'), disabled: true },
    ...tags.map((tag) => ({ id: `tag-add-${tag.id}`, label: tag.name, icon: <span className="size-2.5 rounded-full" style={{ backgroundColor: tag.color }} />, onSelect: () => onBatchTag(tag.id, 'add') })),
    { id: 'tag-remove-header', label: t('development.github.tags.remove_tag'), disabled: true, separatorBefore: true },
    ...tags.map((tag) => ({ id: `tag-remove-${tag.id}`, label: tag.name, icon: <span className="size-2.5 rounded-full" style={{ backgroundColor: tag.color }} />, onSelect: () => onBatchTag(tag.id, 'remove') })),
  ] : [{ id: 'none', label: t('development.github.tags.no_tags'), disabled: true }]
  return (
    <div className="github-list flex h-full min-w-0 flex-col border-r border-[var(--border-subtle)]" data-slot="gist-list">
      <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)]">
        <div className="flex items-center gap-1.5 px-2 py-2">
          <IconButton label={t('development.github.common.toggle_sidebar')} size="sm" className="size-8 md:size-8" onClick={toggleSidebar}><PanelLeft size={15} /></IconButton>
          {!remote && <Checkbox checked={allSelected} indeterminate={someSelected && !allSelected} onChange={onSelectAll} ariaLabel={t('development.github.gists.select_all')} className="github-gist-select-all shrink-0" />}
          <div className="min-w-0 flex-1"><Input ref={searchRef} type="search" value={query} onChange={(event) => onQueryChange(event.target.value)} onKeyDown={(event) => { if (isImeComposing(event)) return; if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (query) onClear(); else event.currentTarget.blur() } }} placeholder={t(remote ? 'development.github.gists.remote_search_placeholder' : 'development.github.gists.search_placeholder')} aria-label={t(remote ? 'development.github.gists.remote_search_placeholder' : 'development.github.gists.search_placeholder')} title={remote ? t('development.github.gists.page_search_hint') : undefined} className="h-8 pr-11 text-[length:var(--text-12)] md:pr-9" trailing={query ? <IconButton label={t('common.clear')} size="sm" onClick={() => { onClear(); searchRef?.current?.focus() }}><X size={12} /></IconButton> : undefined} /></div>
          <div className="github-gist-view-toggle shrink-0 items-center rounded-[var(--r-sm)] border border-[var(--border-default)]">
            <IconButton label={t('development.github.gists.list_view')} size="sm" className="size-8 md:size-8" variant={viewMode === 'list' ? 'subtle' : 'ghost'} onClick={() => onViewModeChange('list')}><List size={13} /></IconButton>
            <IconButton label={t('development.github.gists.card_view')} size="sm" className="size-8 md:size-8" variant={viewMode === 'card' ? 'subtle' : 'ghost'} onClick={() => onViewModeChange('card')}><LayoutGrid size={13} /></IconButton>
          </div>
          <IconButton ref={sortAnchor} variant="secondary" size="sm" className="size-8 md:size-8" label={t('development.github.gists.sort_by')} onClick={() => setSortOpen(true)}><Settings2 size={14} /></IconButton>
          <Button variant="primary" size="sm" className="h-8 shrink-0 md:h-8" onClick={onCreate}><Plus size={13} />{t('development.github.gists.create')}</Button>
          <IconButton label={t('development.github.common.toggle_detail')} size="sm" className="size-8 md:size-8" onClick={toggleDetail} disabled={detailDisabled}><PanelRight size={15} /></IconButton>
        </div>
        <div className="flex flex-wrap items-center gap-2 px-2 pb-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          <span aria-live="polite">{t('development.github.gists.count', { count: totalCount })}</span>
          {savedTruncated && <>
            <span className="text-[var(--warning)]">{t('development.github.gists.partial_saved', { shown: totalCount, total: savedTotal })}</span>
            <Button variant="ghost" size="sm" onClick={onLoadAllSaved}><RefreshCw size={11} />{t('development.github.gists.load_all')}</Button>
          </>}
          {!remote && selectedIds.size > 0 && <>
            <span className="font-medium text-[var(--accent)]">{t('development.github.gists.selected', { count: selectedIds.size })}</span>
            <Button variant="ghost" size="sm" onClick={() => onBatchPin(!allSelectedPinned)}><Pin size={11} />{allSelectedPinned ? t('development.github.repos.unpin') : t('development.github.repos.pin')}</Button>
            <Button variant="ghost" size="sm" onClick={() => onBatchFav(!allSelectedFavorited)}><Star size={11} />{allSelectedFavorited ? t('development.github.repos.unfavorite') : t('development.github.repos.favorite')}</Button>
            <Button ref={tagAnchor} variant="ghost" size="sm" onClick={() => setTagOpen(true)}><TagIcon size={11} />{t('development.github.tags.section')}</Button>
            <Button variant="ghost" size="sm" onClick={onBatchDelete}><Trash2 size={11} />{t('common.delete')}</Button>
          </>}
        </div>
      </div>
      <Menu anchor={sortAnchor} open={sortOpen} onClose={() => setSortOpen(false)} items={sortItems} align="end" width={240} label={t('development.github.gists.sort_by')} />
      <Menu anchor={tagAnchor} open={tagOpen} onClose={() => setTagOpen(false)} items={tagItems} align="start" width={220} label={t('development.github.tags.section')} />
      {remote && <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-1.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]"><Globe size={12} className="text-[var(--accent)]" /><span className="min-w-0 flex-1 truncate font-medium">{remoteTitle || t('development.github.gists.explore_github')}</span><span className="shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('development.github.gists.current_page_only')}</span>{savedOnPage > 0 && <span className="text-[var(--success)]">{t('development.github.gists.saved_count', { count: savedOnPage })}</span>}</div>}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {error ? <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center"><p className="text-[length:var(--text-12)] font-medium">{t('development.github.common.load_failed')}</p><p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{error}</p><Button variant="secondary" size="sm" onClick={onRefresh}><RefreshCw size={12} />{t('development.github.common.retry')}</Button></div>
        : items.length === 0 && !loading ? <Empty art={remote ? 'search' : 'notes'} title={remote ? t('development.github.gists.empty_remote') : query ? t('development.github.gists.no_match') : t('development.github.gists.empty')} action={query ? <Button variant="secondary" size="sm" onClick={onClear}><X size={12} />{t('common.clear')}</Button> : remote ? <Button variant="secondary" size="sm" onClick={onRefresh}><RefreshCw size={12} />{t('development.github.common.refresh')}</Button> : <div className="flex gap-2"><Button variant="secondary" size="sm" onClick={onCreate}><Plus size={12} />{t('development.github.gists.create')}</Button><Button variant="secondary" size="sm" onClick={onImport}>{t('development.github.gists.import')}</Button></div>} />
        : viewMode === 'list' ? <div className="absolute inset-0 overflow-y-auto overscroll-contain" onScroll={onListScroll}><ul className="github-windowed-list divide-y divide-[var(--border-subtle)]">{visibleItems.map((gist) => <GistRow key={gist.id} gist={gist} tags={tags} selected={selectedGistId === gist.id} checked={selectedIds.has(gist.id)} remote={remote} savedRemote={savedRemoteIds?.has(gist.id) ?? false} onCheck={onCheck} onSelect={() => onSelectGist(gist)} onTogglePin={() => onTogglePin(gist)} onToggleFav={() => onToggleFav(gist)} onToggleTag={(tagId) => onToggleTag(gist, tagId)} onSaveToLocal={() => onSaveToLocal?.(gist)} />)}{remaining > 0 && <li className="flex justify-center p-3"><Button variant="ghost" size="sm" onClick={showMore}>{t('development.github.common.show_more', { count: remaining })}</Button></li>}{loading && <li className="flex items-center justify-center gap-2 py-10 text-[length:var(--text-11)] text-[var(--text-tertiary)]"><Spinner size={14} />{t('development.github.common.loading')}</li>}</ul></div>
        : <div className="@container absolute inset-0 overflow-y-auto overscroll-contain" onScroll={onListScroll}><div className="github-windowed-list grid grid-cols-1 gap-2 p-3 @xl:grid-cols-2">{visibleItems.map((gist) => <GistCard key={gist.id} gist={gist} tags={tags} selected={selectedGistId === gist.id} checked={selectedIds.has(gist.id)} remote={remote} savedRemote={savedRemoteIds?.has(gist.id) ?? false} onCheck={onCheck} onSelect={() => onSelectGist(gist)} onTogglePin={() => onTogglePin(gist)} onToggleFav={() => onToggleFav(gist)} onToggleTag={(tagId) => onToggleTag(gist, tagId)} onSaveToLocal={() => onSaveToLocal?.(gist)} />)}</div>{remaining > 0 && <div className="flex justify-center p-3"><Button variant="ghost" size="sm" onClick={showMore}>{t('development.github.common.show_more', { count: remaining })}</Button></div>}</div>}
      </div>
      {remote && items.length > 0 && <div className="flex shrink-0 items-center justify-between border-t border-[var(--border-subtle)] px-3 py-2"><span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.github.common.page', { page: currentPage })}</span><div className="flex gap-1"><Button variant="secondary" size="sm" disabled={currentPage <= 1 || loading} onClick={() => onLoadPage(currentPage - 1)}><ChevronLeft size={12} />{t('development.github.common.prev_page')}</Button>{hasNextPage && <Button variant="secondary" size="sm" disabled={loading} onClick={() => onLoadPage(currentPage + 1)}>{t('development.github.common.next_page')}<ChevronRight size={12} /></Button>}</div></div>}
    </div>
  )
}
