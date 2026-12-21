import { useCallback, useEffect, useRef, useState, type ReactElement, type PointerEvent as ReactPointerEvent } from 'react'
import { downloadZip } from 'client-zip'
import { ArrowLeft, Check, Copy, Download, ExternalLink, Eye, FileText, Folder, FolderInput, Image, Images, Link2, ListFilter, MoreHorizontal, PanelLeft, Pencil, Pin, QrCode, RefreshCw, Save, Search, Star, Tag, Trash2, X } from 'lucide-react'
import type { ImgbedFile, ImgbedListResult } from '@shared/imgbed/model'
import { formatImgbedLink, imgbedChannelDisplayName, type ImgbedTagColor } from '@shared/imgbed/model'
import type { AssistantPageContext } from '@shared/assistant'
import { Button, IconButton } from '../../../components/primitives'
import { TooltipIconButton } from '../../../components/tooltip-icon-button'
import { Checkbox, Input, Select } from '../../../components/form'
import { Empty, LoadingBlock } from '../../../components/feedback'
import { Drawer, Menu, Modal, confirm, prompt, useContextMenu, type MenuItem } from '../../../components/overlay'
import { copyText } from '../../../lib/clipboard'
import { downloadBlob } from '../../../lib/export-note'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { imgbedApi, imgbedAddAlbumFiles, imgbedCopyLinks, imgbedDelete, imgbedDeleteMany, imgbedList, imgbedListAlbums, imgbedMove, imgbedRename, imgbedSetAccess, imgbedSetFlags, imgbedSetTags, imgbedSidebar, imgbedTagColors, imgbedTagMany, type ImgbedAlbum, type ImgbedSidebarResponse } from '../api'
import { cn } from '../../../lib/cn'
import { ImgbedSidebar, type ImgbedFilters } from './ImgbedSidebar'
import { ShareDialog, type ShareTarget } from './ShareDialog'
import { TagCapsule } from './tag-capsule'
import { ACTIVE_VIEW_STORAGE_KEY, EMPTY_SMART_FILTERS, LONG_PRESS_MS, PAGE_SIZE, TYPE_LABELS, VIEWS_STORAGE_KEY, filePath, formatBytes, libraryText, mapWithConcurrency, readSavedViews, smartFilters } from './library-page-support'
import { AlbumFileDialog, BulkAlbumDialog, FileQrDialog, FilterChip, GalleryStatusDialog, SmartFiltersDialog, TagColorDialog } from './LibraryDialogs'
import { FileDetail } from './LibraryFileDetail'
import type { LibraryFile, SavedImgbedView, SmartFilters } from './library-page-support'
export function LibraryPage({ onContextChange }: { onContextChange?: (context: AssistantPageContext | null) => void } = {}): ReactElement {
  const [data, setData] = useState<ImgbedListResult | null>(null)
  const [savedViews, setSavedViews] = useState(readSavedViews)
  const [activeViewId, setActiveViewId] = useState(() => { try { return localStorage.getItem(ACTIVE_VIEW_STORAGE_KEY) ?? '' } catch (error) { console.warn('[inkstone] Image bed active view could not be read', error); return '' } })
  const initialView = savedViews.find((view) => view.id === activeViewId)
  const [dir, setDir] = useState(initialView?.dir ?? '')
  const [search, setSearch] = useState(initialView?.search ?? '')
  const [searchInput, setSearchInput] = useState(initialView?.search ?? '')
  const [sort, setSort] = useState(initialView?.sort ?? 'time')
  const [typeFilter, setTypeFilter] = useState(initialView?.filters.type ?? '')
  const [accessFilter, setAccessFilter] = useState(initialView?.access ?? '')
  const [channelFilter, setChannelFilter] = useState(initialView?.filters.channelName ?? '')
  const [quick, setQuick] = useState<ImgbedFilters['quick']>(initialView?.filters.quick ?? 'all')
  const [tagFilter, setTagFilter] = useState(initialView?.filters.tag ?? '')
  const [sharedOnly, setSharedOnly] = useState(initialView?.filters.shared ?? false)
  const [publishedFilter, setPublishedFilter] = useState<ImgbedFilters['published']>(initialView?.filters.published ?? 'any')
  const [untaggedOnly, setUntaggedOnly] = useState(initialView?.filters.untagged ?? false)
  const [duplicateOnly, setDuplicateOnly] = useState(initialView?.filters.duplicate ?? false)
  const [minSizeMB, setMinSizeMB] = useState(initialView?.filters.minSizeMB ?? '')
  const [albumFilter, setAlbumFilter] = useState(initialView?.filters.albumId ?? '')
  const [start, setStart] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [detail, setDetail] = useState<ImgbedFile | null>(null)
  const [marquee, setMarquee] = useState<{ left: number; top: number; width: number; height: number } | null>(null)
  const [actionsOpen, setActionsOpen] = useState(false)
  const [smartOpen, setSmartOpen] = useState(false)
  const [smartDraft, setSmartDraft] = useState<SmartFilters>(EMPTY_SMART_FILTERS)
  const [filterAlbums, setFilterAlbums] = useState<ImgbedAlbum[]>([])
  const [filterAlbumsLoading, setFilterAlbumsLoading] = useState(false)
  const [filterAlbumsError, setFilterAlbumsError] = useState('')
  const [bulkAlbumOpen, setBulkAlbumOpen] = useState(false)
  const [bulkBusy, setBulkBusy] = useState(false)
  const [batchFailed, setBatchFailed] = useState<string[]>([])
  const [sidebar, setSidebar] = useState<ImgbedSidebarResponse | null>(null)
  const [sidebarLoading, setSidebarLoading] = useState(true)
  const [sidebarError, setSidebarError] = useState('')
  const [tagColors, setTagColors] = useState<Record<string, ImgbedTagColor>>({})
  const [tagColorsOpen, setTagColorsOpen] = useState(false)
  const [sidebarHidden, setSidebarHidden] = useState(() => { try { return localStorage.getItem('inkstone.imgbed.sidebarHidden') === '1' } catch (error) { console.warn('[inkstone] Image bed sidebar preference is unreadable', error); return false } })
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [menuFile, setMenuFile] = useState<ImgbedFile | null>(null)
  const [shareTarget, setShareTarget] = useState<ShareTarget | null>(null)
  const [albumFile, setAlbumFile] = useState<LibraryFile | null>(null)
  const [albumMode, setAlbumMode] = useState<'add' | 'cover'>('add')
  const [galleryFile, setGalleryFile] = useState<LibraryFile | null>(null)
  const [qrFile, setQrFile] = useState<LibraryFile | null>(null)
  const [busyFlags, setBusyFlags] = useState<Set<string>>(() => new Set())
  const filtersTriggerRef = useRef<HTMLButtonElement>(null)
  const menu = useContextMenu()
  const gridRef = useRef<HTMLDivElement>(null)
  const loadSeq = useRef(0)
  const sidebarFetchedAt = useRef(0)
  const busyFlagsRef = useRef(new Set<string>())
  const longPressRef = useRef<{ timer: number; x: number; y: number } | null>(null)
  const longPressOpenedRef = useRef(false)
  const dragRef = useRef<{
    x: number; y: number; base: Set<string>
    boxes: { id: string; left: number; top: number; right: number; bottom: number }[]
    last: { x: number; y: number } | null; frame: number
  } | null>(null)
  const toast = useUi((state) => state.toast)
  const globalScope = quick !== 'all' || Boolean(typeFilter) || Boolean(channelFilter) || Boolean(tagFilter)
    || sharedOnly || publishedFilter !== 'any' || untaggedOnly || duplicateOnly || Boolean(minSizeMB) || Boolean(albumFilter)
  const filters: ImgbedFilters = {
    quick, type: typeFilter, channelName: channelFilter, tag: tagFilter,
    shared: sharedOnly, published: publishedFilter, untagged: untaggedOnly,
    duplicate: duplicateOnly, minSizeMB, albumId: albumFilter,
  }
  const clearActiveView = (): void => {
    setActiveViewId('')
    try { localStorage.removeItem(ACTIVE_VIEW_STORAGE_KEY) } catch (error) { console.warn('[inkstone] Image bed active view could not be cleared', error) }
  }
  const updateFilters = (patch: Partial<ImgbedFilters>): void => {
    clearActiveView()
    if (patch.quick !== undefined) setQuick(patch.quick)
    if (patch.type !== undefined) setTypeFilter(patch.type)
    if (patch.channelName !== undefined) setChannelFilter(patch.channelName)
    if (patch.tag !== undefined) setTagFilter(patch.tag)
    if (patch.shared !== undefined) setSharedOnly(patch.shared)
    if (patch.published !== undefined) setPublishedFilter(patch.published)
    if (patch.untagged !== undefined) setUntaggedOnly(patch.untagged)
    if (patch.duplicate !== undefined) setDuplicateOnly(patch.duplicate)
    if (patch.minSizeMB !== undefined) setMinSizeMB(patch.minSizeMB)
    if (patch.albumId !== undefined) setAlbumFilter(patch.albumId)
  }
  const updateFiltersAndClose = (patch: Partial<ImgbedFilters>): void => {
    updateFilters(patch)
    closeFilters()
  }
  const closeFilters = (): void => {
    setFiltersOpen(false)
    window.setTimeout(() => filtersTriggerRef.current?.focus(), 0)
  }
  const storeViews = (next: SavedImgbedView[]): boolean => {
    setSavedViews(next)
    try { localStorage.setItem(VIEWS_STORAGE_KEY, JSON.stringify(next)); return true } catch (error) {
      console.warn('[inkstone] Image bed saved views could not be saved', error)
      toast({ title: t('imgbed.common.error'), tone: 'danger' })
      return false
    }
  }
  const selectView = (id: string, views = savedViews): void => {
    const view = views.find((item) => item.id === id)
    if (!view) { clearActiveView(); return }
    setDir(view.dir)
    setSearch(view.search)
    setSearchInput(view.search)
    setSort(view.sort)
    setAccessFilter(view.access)
    setQuick(view.filters.quick)
    setTypeFilter(view.filters.type)
    setChannelFilter(view.filters.channelName)
    setTagFilter(view.filters.tag)
    setSharedOnly(view.filters.shared)
    setPublishedFilter(view.filters.published)
    setUntaggedOnly(view.filters.untagged)
    setDuplicateOnly(view.filters.duplicate)
    setMinSizeMB(view.filters.minSizeMB)
    setAlbumFilter(view.filters.albumId)
    setActiveViewId(view.id)
    try { localStorage.setItem(ACTIVE_VIEW_STORAGE_KEY, view.id) } catch (error) {
      console.warn('[inkstone] Image bed active view could not be saved', error)
      toast({ title: t('imgbed.common.error'), tone: 'danger' })
    }
  }
  const saveCurrentView = async (): Promise<void> => {
    const name = await prompt({ title: t('imgbed.library.save_view'), description: t('imgbed.library.save_view_hint') })
    if (!name?.trim()) return
    const view: SavedImgbedView = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: name.trim().slice(0, 60),
      filters, access: accessFilter, sort, search, dir,
    }
    if (!storeViews([view, ...savedViews])) return
    selectView(view.id, [view, ...savedViews])
    toast({ title: t('imgbed.library.view_saved'), tone: 'success' })
  }
  const deleteCurrentView = async (): Promise<void> => {
    if (!activeViewId || !await confirm({ title: t('imgbed.library.delete_view_confirm'), tone: 'danger', confirmLabel: t('imgbed.library.delete_view') })) return
    if (!storeViews(savedViews.filter((view) => view.id !== activeViewId))) return
    clearActiveView()
  }
  const openSmartFilters = (): void => {
    setSmartDraft(smartFilters(filters))
    setSmartOpen(true)
  }
  useEffect(() => {
    if (!smartOpen && !albumFilter) return
    let active = true
    setFilterAlbumsLoading(true)
    setFilterAlbumsError('')
    imgbedListAlbums()
      .then((albums) => { if (active) setFilterAlbums(albums) })
      .catch((reason: unknown) => { if (active) setFilterAlbumsError(reason instanceof Error ? reason.message : t('imgbed.common.error')) })
      .finally(() => { if (active) setFilterAlbumsLoading(false) })
    return () => { active = false }
  }, [smartOpen, albumFilter])

  const onGridPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.pointerType !== 'mouse' || event.button !== 0) return
    const target = event.target as HTMLElement
    if (target.closest('button,a,input,label,[data-imgbed-sidebar],[role=dialog]')) return
    const boxes = [...(gridRef.current?.querySelectorAll<HTMLElement>('[data-file-id]') ?? [])].map((element) => {
      const box = element.getBoundingClientRect()
      return { id: element.dataset.fileId ?? '', left: box.left, top: box.top, right: box.right, bottom: box.bottom }
    }).filter((box) => box.id)
    dragRef.current = { x: event.clientX, y: event.clientY, base: new Set(selected), boxes, last: null, frame: 0 }
    setMarquee({ left: event.clientX, top: event.clientY, width: 0, height: 0 })
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const onGridPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag) return
    drag.last = { x: event.clientX, y: event.clientY }
    if (drag.frame) return
    drag.frame = requestAnimationFrame(() => {
      const active = dragRef.current
      if (!active?.last) return
      const left = Math.min(active.x, active.last.x)
      const top = Math.min(active.y, active.last.y)
      const width = Math.abs(active.last.x - active.x)
      const height = Math.abs(active.last.y - active.y)
      setMarquee({ left, top, width, height })
      const next = new Set(active.base)
      for (const box of active.boxes) {
        if (box.left < left + width && box.right > left && box.top < top + height && box.bottom > top) next.add(box.id)
      }
      setSelected(next)
      active.frame = 0
    })
  }
  const endMarquee = (): void => {
    const drag = dragRef.current
    if (drag?.frame) cancelAnimationFrame(drag.frame)
    dragRef.current = null
    setMarquee(null)
  }

  const load = useCallback(async (reset = true) => {
    const sequence = ++loadSeq.current
    if (reset) setLoading(true)
    else setLoadingMore(true)
    setError('')
    try {
      const offset = reset ? 0 : start
      const last = reset ? undefined : data?.files.at(-1)
      const next = await imgbedList({
        dir: globalScope ? '' : dir, search, sort, count: PAGE_SIZE, start: offset,
        ...(last && sort === 'time' ? { afterCreatedAt: last.createdAt, afterId: last.id, afterPinned: last.pinned } : {}),
        recursive: globalScope || Boolean(search),
        skipDirectories: globalScope,
        favorite: quick === 'favorite' || undefined,
        pinned: quick === 'pinned' || undefined,
        tagPrefix: tagFilter || undefined,
        fileType: typeFilter ? [typeFilter] : undefined,
        accessStatus: accessFilter ? [accessFilter] : undefined,
        channelName: channelFilter ? [channelFilter] : undefined,
        shared: sharedOnly || undefined,
        published: publishedFilter === 'any' ? undefined : publishedFilter === 'yes' ? 'true' : 'false',
        untagged: untaggedOnly || undefined,
        duplicate: duplicateOnly || undefined,
        minSizeBytes: minSizeMB && Number.isFinite(Number(minSizeMB)) ? Math.max(0, Number(minSizeMB) * 1024 * 1024) : undefined,
        albumId: albumFilter || undefined,
      })
      if (sequence !== loadSeq.current) return
      if (reset) {
        setData(next)
        setStart(next.files.length)
        setDetail((current) => current ? next.files.find((file) => file.id === current.id) ?? null : current)
        setGalleryFile((current) => current ? next.files.find((file) => file.id === current.id) ?? current : current)
      } else {
        setData((current) => current ? { ...next, directories: current.directories, files: [...current.files, ...next.files] } : next)
        setStart(offset + next.files.length)
      }
      setSelected((current) => new Set([...current].filter((id) => next.files.some((file) => file.id === id) || !reset)))
    } catch (loadError) {
      if (sequence === loadSeq.current) setError(loadError instanceof Error ? loadError.message : t('imgbed.common.error'))
    } finally {
      if (sequence === loadSeq.current) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [dir, search, sort, typeFilter, accessFilter, channelFilter, quick, tagFilter, sharedOnly, publishedFilter, untaggedOnly, duplicateOnly, minSizeMB, albumFilter, globalScope, start, data])

  const loadSidebar = useCallback(async (force = false): Promise<void> => {
    if (!force && Date.now() - sidebarFetchedAt.current < 10_000) return
    sidebarFetchedAt.current = Date.now()
    setSidebarLoading(true)
    setSidebarError('')
    try { setSidebar(await imgbedSidebar(-new Date().getTimezoneOffset(), 120)) }
    catch (error) {
      console.warn('[inkstone] Image bed sidebar counts failed to load', error)
      setSidebarError(error instanceof Error ? error.message : t('imgbed.common.error'))
    }
    finally { setSidebarLoading(false) }
  }, [])
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchInput.trim()), 280)
    return () => window.clearTimeout(timer)
  }, [searchInput])
  useEffect(() => { void load(true) }, [dir, search, sort, typeFilter, accessFilter, channelFilter, quick, tagFilter, sharedOnly, publishedFilter, untaggedOnly, duplicateOnly, minSizeMB, albumFilter])
  useEffect(() => { void loadSidebar() }, [loadSidebar])
  useEffect(() => {
    let active = true
    imgbedTagColors()
      .then((colors) => { if (active) setTagColors(colors) })
      .catch((reason: unknown) => { if (active) console.warn('[inkstone] Image bed tag colors could not be loaded', reason) })
    return () => { active = false }
  }, [])
  useEffect(() => () => {
    if (longPressRef.current) window.clearTimeout(longPressRef.current.timer)
  }, [])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== '?' || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target
      if (target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"]')) return
      event.preventDefault()
      window.open('/imgbed/help/keyboard-shortcuts', '_blank', 'noopener,noreferrer')
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  /**
   * What the assistant is told about this screen.
   *
   * The dock lives one level up, so the library reports rather than owns: the label is the folder the
   * reader is actually looking at, and the facts are the filters currently applied and what they leave.
   * The key is a string, so a new object with the same words does not re-attach a chip the reader took off.
   */
  const pageContextKey = JSON.stringify({
    quick, typeFilter, accessFilter, channelFilter, tagFilter, search, dir,
    sharedOnly, publishedFilter, untaggedOnly, duplicateOnly, minSizeMB, albumFilter,
    files: data?.files.length ?? 0, total: data?.totalCount ?? 0, all: sidebar?.counts.all ?? 0,
  })
  useEffect(() => {
    if (!onContextChange) return
    const base = globalScope || !dir ? t('imgbed.library.all_files') : `/${dir}`
    const label = tagFilter ? `${base} · #${tagFilter}` : base
    const facts = [
      `view: ${quick}`,
      typeFilter ? `type: ${typeFilter}` : '',
      tagFilter ? `tag: #${tagFilter}` : '',
      channelFilter ? `channel: ${imgbedChannelDisplayName(channelFilter) || channelFilter}` : '',
      accessFilter ? `access: ${accessFilter}` : '',
      search ? `search: ${search}` : '',
      `files on screen: ${data?.files.length ?? 0}`,
      `matching files: ${data?.totalCount ?? 0}`,
    ].filter(Boolean).slice(0, 8)
    onContextChange({ surface: 'imgbed', label, facts })
    // The key carries every value the effect reads; the object itself is rebuilt on every render.

  }, [pageContextKey, onContextChange])

  const ids = [...selected]
  const allSelected = Boolean(data?.files.length) && data!.files.every((file) => selected.has(file.id))

  const toggle = (id: string): void => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const notifyBatch = (failed: string[], total: number): void => {
    setBatchFailed(failed)
    toast(failed.length
      ? { title: t('imgbed.library.batch_partial', { failed: failed.length, total }), tone: 'warning' }
      : { title: t('imgbed.library.batch_success', { count: total }), tone: 'success' })
  }
  const flagSelected = async (key: 'favorite' | 'pinned', value: boolean): Promise<void> => {
    if (!ids.length || bulkBusy) return
    setBulkBusy(true)
    try {
      const result = await imgbedSetFlags(ids, { [key]: value })
      notifyBatch(result.results.filter((item) => !item.ok).map((item) => item.id), ids.length)
      await refresh()
    } catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
    finally { setBulkBusy(false) }
  }
  const publishSelected = async (published: boolean): Promise<void> => {
    if (!ids.length || bulkBusy) return
    if (!await confirm({ title: t(published ? 'imgbed.library.publish_confirm' : 'imgbed.library.unpublish_confirm', { count: ids.length }), confirmLabel: t(published ? 'imgbed.library.gallery_publish' : 'imgbed.library.gallery_remove') })) return
    setBulkBusy(true)
    try {
      const result = await imgbedApi<{ results: { id: string; ok: boolean }[] }>('/api/imgbed/manage/files/publish', { method: 'POST', body: { ids, published } })
      notifyBatch(result.results.filter((item) => !item.ok).map((item) => item.id), ids.length)
      await refresh()
    } catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
    finally { setBulkBusy(false) }
  }
  const addSelectedToAlbum = async (album: ImgbedAlbum): Promise<void> => {
    if (!ids.length || bulkBusy) return
    setBulkBusy(true)
    try {
      const added = await imgbedAddAlbumFiles(album.id, ids)
      setBulkAlbumOpen(false)
      toast({ title: t('imgbed.album.files_added', { count: added }), tone: 'success' })
      await refresh()
    } catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
    finally { setBulkBusy(false) }
  }
  const deleteSelected = async (): Promise<void> => {
    if (!ids.length) return
    if (!(await confirm({ title: t('imgbed.library.confirm_delete'), tone: 'danger', confirmLabel: t('imgbed.library.delete') }))) return
    try {
      const result = await imgbedDeleteMany(ids)
      setSelected(new Set())
      if (result.failed.length) toast({ title: t('imgbed.common.error'), tone: 'danger' })
      else toast({ title: t('imgbed.library.deleted'), tone: 'success' })
      await refresh()
    } catch (deleteError) {
      toast({ title: deleteError instanceof Error ? deleteError.message : t('imgbed.common.error'), tone: 'danger' })
    }
  }

  const moveSelected = async (): Promise<void> => {
    if (!ids.length) return
    const dist = await prompt({ title: t('imgbed.library.move'), description: t('imgbed.library.move_prompt'), defaultValue: dir })
    if (dist === null) return
    try {
      await imgbedMove(ids, dist)
      setSelected(new Set())
      await load(true)
    } catch (moveError) {
      toast({ title: moveError instanceof Error ? moveError.message : t('imgbed.common.error'), tone: 'danger' })
    }
  }

  const tagSelected = async (): Promise<void> => {
    if (!ids.length) return
    const value = await prompt({ title: t('imgbed.library.tags'), description: t('imgbed.library.tags_prompt'), defaultValue: '' })
    if (value === null) return
    const tags = value.split(',').map((tag) => tag.trim()).filter(Boolean)
    try {
      const result = await imgbedTagMany(ids, tags, 'add')
      notifyBatch(result.results.filter((item) => !item.ok).map((item) => item.id), ids.length)
      await refresh()
    } catch (tagError) {
      toast({ title: tagError instanceof Error ? tagError.message : t('imgbed.common.error'), tone: 'danger' })
    }
  }

  const copySelected = async (format = 'originUrl'): Promise<void> => {
    if (!ids.length) return
    try {
      const links = await imgbedCopyLinks(ids, format)
      if (await copyText(links)) toast({ title: t('imgbed.upload.copied'), tone: 'success' })
    } catch (copyError) {
      toast({ title: copyError instanceof Error ? copyError.message : t('imgbed.common.error'), tone: 'danger' })
    }
  }

  const downloadSelected = async (): Promise<void> => {
    const files = (data?.files ?? []).filter((file) => selected.has(file.id))
    if (!files.length) return
    try {
      const entries = await mapWithConcurrency(files, 4, async (file) => {
        const response = await fetch(`/imgbed/file/${filePath(file.id)}?from=admin&v=${file.updatedAt}`)
        if (!response.ok) throw new Error(t('imgbed.common.error'))
        return { name: file.fileName, lastModified: new Date(file.createdAt), input: response }
      })
      downloadBlob(`imgbed-${Date.now()}.zip`, await downloadZip(entries).blob())
    } catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
  }

  const accessSelected = async (listType: string): Promise<void> => {
    if (!ids.length) return
    try {
      const result = await imgbedSetAccess(ids, listType)
      notifyBatch(result.results.filter((item) => !item.ok).map((item) => item.id), ids.length)
      await load(true)
    } catch (accessError) {
      toast({ title: accessError instanceof Error ? accessError.message : t('imgbed.common.error'), tone: 'danger' })
    }
  }

  const refresh = async (): Promise<void> => { await Promise.all([load(true), loadSidebar(true)]) }
  const patchFile = (id: string, patch: Partial<LibraryFile>): void => {
    const update = (entry: ImgbedFile): ImgbedFile => entry.id === id ? { ...entry, ...patch } : entry
    setData((current) => current ? { ...current, files: current.files.map(update) } : current)
    setDetail((current) => current?.id === id ? update(current) : current)
    setAlbumFile((current) => current?.id === id ? update(current) as LibraryFile : current)
    setGalleryFile((current) => current?.id === id ? update(current) as LibraryFile : current)
    setQrFile((current) => current?.id === id ? update(current) as LibraryFile : current)
  }
  const toggleFlag = async (file: ImgbedFile, key: 'favorite' | 'pinned'): Promise<void> => {
    const busyKey = `${file.id}:${key}`
    if (busyFlagsRef.current.has(busyKey)) return
    const previous = file[key]
    const next = !previous
    busyFlagsRef.current.add(busyKey)
    setBusyFlags(new Set(busyFlagsRef.current))
    patchFile(file.id, { [key]: next })
    try {
      const result = await imgbedSetFlags([file.id], { [key]: next })
      if (!result.ok) throw new Error(t('imgbed.common.error'))
      setSidebar((current) => current ? {
        ...current,
        counts: { ...current.counts, [key]: Math.max(0, current.counts[key] + (next ? 1 : -1)) },
      } : current)
      if (quick !== 'all') await load(true)
      toast({ title: t('imgbed.library.saved'), tone: 'success' })
    } catch (error) {
      patchFile(file.id, { [key]: previous })
      toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' })
    } finally {
      busyFlagsRef.current.delete(busyKey)
      setBusyFlags(new Set(busyFlagsRef.current))
    }
  }
  const setFileAccess = async (file: ImgbedFile, listType: ImgbedFile['listType']): Promise<void> => {
    if (file.listType === listType || busyFlagsRef.current.has(`${file.id}:access`)) return
    const previous = file.listType
    busyFlagsRef.current.add(`${file.id}:access`)
    setBusyFlags(new Set(busyFlagsRef.current))
    patchFile(file.id, { listType })
    try {
      const result = await imgbedSetAccess([file.id], listType)
      if (!result.results.every((item) => item.ok)) throw new Error(t('imgbed.common.error'))
      toast({ title: t('imgbed.library.saved'), tone: 'success' })
      await load(true)
    } catch (error) {
      patchFile(file.id, { listType: previous })
      toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' })
    } finally {
      busyFlagsRef.current.delete(`${file.id}:access`)
      setBusyFlags(new Set(busyFlagsRef.current))
    }
  }
  const setFileGallery = async (file: ImgbedFile, published?: boolean): Promise<void> => {
    const busyKey = `${file.id}:gallery`
    if (busyFlagsRef.current.has(busyKey)) return
    const previous = (file as LibraryFile).galleryPublished ?? (file as LibraryFile).publicGalleryStatus?.published
    const next = published ?? previous !== true
    const previousStatus = (file as LibraryFile).publicGalleryStatus
    busyFlagsRef.current.add(busyKey)
    setBusyFlags(new Set(busyFlagsRef.current))
    patchFile(file.id, {
      galleryPublished: next,
      publicGalleryStatus: previousStatus ? { ...previousStatus, published: next, visible: next ? previousStatus.visible : false } : previousStatus,
    })
    try {
      const result = await imgbedApi<{ results: { id: string; ok: boolean }[] }>('/api/imgbed/manage/files/publish', { method: 'POST', body: { ids: [file.id], published: next } })
      if (!result.results.every((entry) => entry.ok)) throw new Error(t('imgbed.common.error'))
      toast({ title: t('imgbed.library.saved'), tone: 'success' })
      await load(true)
    } catch (error) {
      patchFile(file.id, { galleryPublished: previous, publicGalleryStatus: previousStatus })
      toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' })
    } finally {
      busyFlagsRef.current.delete(busyKey)
      setBusyFlags(new Set(busyFlagsRef.current))
    }
  }
  const absoluteFileUrl = (file: ImgbedFile): string => `${location.origin}/imgbed/file/${filePath(file.id)}?v=${file.updatedAt}`
  const copyFileValue = async (value: string): Promise<void> => {
    try {
      const ok = await copyText(value)
      toast({ title: ok ? t('imgbed.upload.copied') : t('imgbed.common.error'), tone: ok ? 'success' : 'danger' })
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' })
    }
  }
  const copyFileLink = async (file: ImgbedFile): Promise<void> => { await copyFileValue(absoluteFileUrl(file)) }
  const copyFileMarkdown = async (file: ImgbedFile): Promise<void> => { await copyFileValue(formatImgbedLink(absoluteFileUrl(file), file.fileName, 'mdUrl')) }
  const openFileInNewTab = (file: ImgbedFile): void => { window.open(absoluteFileUrl(file), '_blank', 'noopener,noreferrer') }
  const downloadFile = (file: ImgbedFile, thumbnail = false): void => {
    const anchor = document.createElement('a')
    const path = `/imgbed/file/${filePath(file.id)}?from=admin&v=${file.updatedAt}${thumbnail ? '&thumbnail=1' : ''}`
    anchor.href = `${location.origin}${path}${thumbnail ? '' : '&download=1'}`
    anchor.download = thumbnail ? `${file.fileName.replace(/\.[^.]+$/, '') || file.id}-thumbnail.webp` : file.fileName
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
  }
  const tagFile = async (file: ImgbedFile): Promise<void> => {
    const value = await prompt({ title: t('imgbed.library.tags'), description: t('imgbed.library.tags_prompt'), defaultValue: file.tags.join(', ') })
    if (value === null) return
    try {
      await imgbedSetTags(file.id, value.split(',').map((tag) => tag.trim()).filter(Boolean), 'set')
      toast({ title: t('imgbed.library.saved'), tone: 'success' })
      await refresh()
    } catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
  }
  const renameFile = async (file: ImgbedFile): Promise<void> => {
    const next = await prompt({ title: t('imgbed.library.rename'), description: t('imgbed.library.rename_prompt'), defaultValue: file.id })
    if (!next) return
    try { await imgbedRename(file.id, next); toast({ title: t('imgbed.library.saved'), tone: 'success' }); await refresh() }
    catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
  }
  const moveFile = async (file: ImgbedFile): Promise<void> => {
    const dist = await prompt({ title: t('imgbed.library.move'), description: t('imgbed.library.move_prompt'), defaultValue: dir })
    if (dist === null) return
    try { await imgbedMove([file.id], dist); await refresh() }
    catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
  }
  const deleteFile = async (file: ImgbedFile): Promise<void> => {
    if (!(await confirm({ title: t('imgbed.library.confirm_delete'), tone: 'danger', confirmLabel: t('imgbed.library.delete') }))) return
    try { await imgbedDelete(file.id); toast({ title: t('imgbed.library.deleted'), tone: 'success' }); setDetail(null); await refresh() }
    catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
  }
  const closeCardMenu = (): void => { menu.close(); setMenuFile(null) }
  const openCardMenu = (file: ImgbedFile, at: { x: number; y: number }): void => {
    setMenuFile(file)
    menu.openAt(at)
  }
  const cancelLongPress = (): void => {
    if (longPressRef.current) window.clearTimeout(longPressRef.current.timer)
    longPressRef.current = null
  }
  const startCardLongPress = (file: ImgbedFile, event: ReactPointerEvent<HTMLElement>): void => {
    if (event.pointerType === 'mouse' || (event.target as HTMLElement).closest('button:not([data-card-preview]),a,input,label')) return
    cancelLongPress()
    const x = event.clientX
    const y = event.clientY
    const timer = window.setTimeout(() => {
      longPressRef.current = null
      longPressOpenedRef.current = true
      openCardMenu(file, { x, y })
    }, LONG_PRESS_MS)
    longPressRef.current = { timer, x, y }
  }
  const moveCardLongPress = (event: ReactPointerEvent<HTMLElement>): void => {
    const press = longPressRef.current
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) cancelLongPress()
  }
  const activeMenuFile = menuFile ? data?.files.find((file) => file.id === menuFile.id) ?? menuFile : null
  const cardMenuItems = (file: ImgbedFile): MenuItem[] => {
    const gallery = file as LibraryFile
    return [
      { id: 'open', label: t('imgbed.library.preview'), icon: <Eye size={13} />, combo: 'Enter', onSelect: () => setDetail(file) },
      { id: 'select', label: t('imgbed.library.select_file', { name: file.fileName }), icon: <Check size={13} />, combo: 'Space', checked: selected.has(file.id), onSelect: () => toggle(file.id) },
      { id: 'new-tab', label: t('imgbed.library.open_new_tab'), icon: <ExternalLink size={13} />, onSelect: () => openFileInNewTab(file) },
      { id: 'download', label: t('imgbed.library.download'), icon: <Download size={13} />, onSelect: () => downloadFile(file) },
      { id: 'download-thumbnail', label: libraryText('thumbnail'), icon: <Image size={13} />, disabled: !file.thumbnailKey, reason: file.thumbnailKey ? undefined : libraryText('no_thumbnail'), onSelect: () => downloadFile(file, true) },
      { id: 'copy', label: t('imgbed.upload.copy'), icon: <Copy size={13} />, separatorBefore: true, onSelect: () => void copyFileLink(file) },
      { id: 'copy-md', label: t('imgbed.library.copy_markdown'), icon: <FileText size={13} />, onSelect: () => void copyFileMarkdown(file) },
      { id: 'copy-html', label: libraryText('copy_html'), icon: <FileText size={13} />, onSelect: () => void copyFileValue(formatImgbedLink(absoluteFileUrl(file), file.fileName, 'htmlUrl')) },
      { id: 'copy-bbcode', label: libraryText('copy_bbcode'), icon: <FileText size={13} />, onSelect: () => void copyFileValue(formatImgbedLink(absoluteFileUrl(file), file.fileName, 'bbUrl')) },
      { id: 'copy-id', label: libraryText('copy_id'), icon: <Link2 size={13} />, onSelect: () => void copyFileValue(file.id) },
      { id: 'copy-path', label: libraryText('copy_path'), icon: <Folder size={13} />, onSelect: () => void copyFileValue(file.objectKey || file.id) },
      { id: 'qr', label: libraryText('qr'), icon: <QrCode size={13} />, onSelect: () => setQrFile(file) },
      { id: 'share', label: t('imgbed.share.title'), icon: <Link2 size={13} />, combo: 'S', separatorBefore: true, onSelect: () => setShareTarget({ kind: 'file', id: file.id, name: file.fileName }) },
      { id: 'favorite', label: t((file.favorite ? 'imgbed.library.unfavorite' : 'imgbed.library.favorite')), icon: <Star size={13} />, combo: 'F', checked: file.favorite, disabled: busyFlags.has(`${file.id}:favorite`), onSelect: () => void toggleFlag(file, 'favorite') },
      { id: 'pinned', label: t((file.pinned ? 'imgbed.library.unpin' : 'imgbed.library.pinned')), icon: <Pin size={13} />, combo: 'P', checked: file.pinned, disabled: busyFlags.has(`${file.id}:pinned`), onSelect: () => void toggleFlag(file, 'pinned') },
      { id: 'album', label: libraryText('add_album'), icon: <Images size={13} />, separatorBefore: true, onSelect: () => { setAlbumMode('add'); setAlbumFile(file) } },
      { id: 'cover', label: libraryText('cover'), icon: <Image size={13} />, disabled: busyFlags.has(`${file.id}:cover`), onSelect: () => { setAlbumMode('cover'); setAlbumFile(file) } },
      { id: 'gallery', label: libraryText((gallery.galleryPublished ?? gallery.publicGalleryStatus?.published) ? 'gallery_remove' : 'gallery_publish'), icon: <Images size={13} />, checked: gallery.galleryPublished ?? gallery.publicGalleryStatus?.published, disabled: busyFlags.has(`${file.id}:gallery`), onSelect: () => void setFileGallery(file) },
      { id: 'tags', label: t('imgbed.library.tags'), icon: <Tag size={13} />, combo: 'T', onSelect: () => void tagFile(file) },
      { id: 'rename', label: t('imgbed.library.rename'), icon: <Pencil size={13} />, onSelect: () => void renameFile(file) },
      { id: 'move', label: t('imgbed.library.move'), icon: <FolderInput size={13} />, onSelect: () => void moveFile(file) },
      { id: 'white', label: t('imgbed.library.white'), icon: <Star size={13} />, separatorBefore: true, checked: file.listType === 'White', onSelect: () => void setFileAccess(file, 'White') },
      { id: 'block', label: t('imgbed.library.blocked'), icon: <X size={13} />, checked: file.listType === 'Block', tone: file.listType === 'Block' ? 'danger' : 'default', onSelect: () => void setFileAccess(file, 'Block') },
      { id: 'delete', label: t('imgbed.library.delete'), icon: <Trash2 size={13} />, combo: 'Delete', tone: 'danger', separatorBefore: true, onSelect: () => void deleteFile(file) },
    ]
  }
  const up = (): void => {
    clearActiveView()
    const parts = dir.split('/').filter(Boolean)
    parts.pop()
    setDir(parts.length ? `${parts.join('/')}/` : '')
  }
  const sidebarContent = sidebarError
    ? <Empty art="search" title={sidebarError} action={<Button size="sm" loading={sidebarLoading} onClick={() => void loadSidebar(true)}>{t('imgbed.common.retry')}</Button>} />
    : <ImgbedSidebar data={sidebar} loading={sidebarLoading} filters={filters} onChange={updateFilters} />
  const sidebarContentForDrawer = sidebarError
    ? <Empty art="search" title={sidebarError} action={<Button size="sm" loading={sidebarLoading} onClick={() => void loadSidebar(true)}>{t('imgbed.common.retry')}</Button>} />
    : <ImgbedSidebar data={sidebar} loading={sidebarLoading} filters={filters} onChange={updateFiltersAndClose} />

  return (
    <div
      ref={gridRef}
      className="flex min-h-full"
      onPointerDown={onGridPointerDown}
      onPointerMove={onGridPointerMove}
      onPointerUp={endMarquee}
      onPointerCancel={endMarquee}
    >
      <aside inert={filtersOpen || undefined} data-imgbed-sidebar className={cn('hidden w-[236px] shrink-0 overflow-hidden border-r border-[var(--border-subtle)] bg-[var(--bg-sunken)] lg:block', sidebarHidden && 'lg:hidden')}>
        {sidebarContent}
      </aside>
      <div inert={filtersOpen || undefined} className="mx-auto flex w-full max-w-6xl min-w-0 flex-1 flex-col gap-3 p-3 md:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <IconButton ref={filtersTriggerRef} label={t('imgbed.library.filters')} className="lg:hidden" onClick={() => setFiltersOpen(true)}><ListFilter size={15} /></IconButton>
        <span className="hidden lg:inline-flex"><IconButton label={t((sidebarHidden ? 'imgbed.library.sidebar_show' : 'imgbed.library.sidebar_hide'))} onClick={() => setSidebarHidden((current) => { const next = !current; try { localStorage.setItem('inkstone.imgbed.sidebarHidden', next ? '1' : '0') } catch (error) { console.warn('[inkstone] Image bed sidebar preference could not be saved', error) } return next })}><PanelLeft size={15} /></IconButton></span>
        <IconButton label={t('imgbed.library.folder_up')} onClick={up} disabled={!dir || globalScope}><ArrowLeft size={15} /></IconButton>
        <div className="min-w-0 flex-1 truncate text-[length:var(--text-12)] text-[var(--text-tertiary)]">{globalScope || !dir ? t('imgbed.library.all_files') : `/${dir}`}</div>
        <div className="order-last w-full min-w-[200px] sm:order-none sm:w-auto sm:min-w-[220px] sm:flex-1">
          <Input leading={<Search size={13} />} value={searchInput} onChange={(event) => { clearActiveView(); setSearchInput(event.target.value) }} placeholder={t('imgbed.library.search')} />
        </div>
        <Select value={accessFilter} onChange={(event) => { clearActiveView(); setAccessFilter(event.target.value) }} className="w-[112px]" aria-label={t('imgbed.library.access')}>
          <option value="">{t('imgbed.library.access')}</option>
          <option value="normal">{t('imgbed.library.normal')}</option>
          <option value="blocked">{t('imgbed.library.blocked')}</option>
        </Select>
        <Select value={sort} onChange={(event) => { clearActiveView(); setSort(event.target.value) }} className="w-[116px]" aria-label={t('imgbed.sort.time')}>
          <option value="time">{t('imgbed.sort.time')}</option>
          <option value="size">{t('imgbed.sort.size')}</option>
          <option value="fileName">{t('imgbed.sort.file_name')}</option>
        </Select>
        <IconButton label={t('imgbed.common.retry')} onClick={() => void refresh()}><RefreshCw size={15} /></IconButton>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Select value={activeViewId} onChange={(event) => selectView(event.target.value)} className="min-w-[160px] flex-1 sm:max-w-[240px] sm:flex-none" aria-label={t('imgbed.library.saved_views')}>
          <option value="">{t('imgbed.library.saved_views')}</option>
          {savedViews.map((view) => <option key={view.id} value={view.id}>{view.name}</option>)}
        </Select>
        <Button size="sm" variant="secondary" icon={<Save size={13} />} onClick={() => void saveCurrentView()}>{t('imgbed.library.save_view')}</Button>
        {activeViewId ? <IconButton size="sm" label={t('imgbed.library.delete_view')} variant="danger" onClick={() => void deleteCurrentView()}><Trash2 size={13} /></IconButton> : null}
        <Button size="sm" variant="secondary" icon={<ListFilter size={13} />} onClick={openSmartFilters}>{t('imgbed.library.smart_filters')}</Button>
        <Button size="sm" variant="secondary" icon={<Tag size={13} />} onClick={() => setTagColorsOpen(true)}>{t('imgbed.library.tag_colors')}</Button>
      </div>
      {globalScope ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{t('imgbed.library.showing_all')}</span>
          {quick !== 'all' ? <FilterChip label={t((quick === 'favorite' ? 'imgbed.library.favorite' : 'imgbed.library.pinned'))} onClear={() => updateFilters({ quick: 'all' })} /> : null}
          {typeFilter ? <FilterChip label={t((TYPE_LABELS[typeFilter] ?? 'imgbed.public.all'))} onClear={() => updateFilters({ type: '' })} /> : null}
          {channelFilter ? <FilterChip label={imgbedChannelDisplayName(channelFilter)} onClear={() => updateFilters({ channelName: '' })} /> : null}
          {tagFilter ? <FilterChip label={`#${tagFilter}`} onClear={() => updateFilters({ tag: '' })} /> : null}
          {sharedOnly ? <FilterChip label={t('imgbed.library.shared_only')} onClear={() => updateFilters({ shared: false })} /> : null}
          {publishedFilter !== 'any' ? <FilterChip label={t(publishedFilter === 'yes' ? 'imgbed.library.published_only' : 'imgbed.library.unpublished_only')} onClear={() => updateFilters({ published: 'any' })} /> : null}
          {untaggedOnly ? <FilterChip label={t('imgbed.library.untagged_only')} onClear={() => updateFilters({ untagged: false })} /> : null}
          {duplicateOnly ? <FilterChip label={t('imgbed.library.duplicate_only')} onClear={() => updateFilters({ duplicate: false })} /> : null}
          {minSizeMB ? <FilterChip label={t('imgbed.library.min_size_chip', { size: minSizeMB })} onClear={() => updateFilters({ minSizeMB: '' })} /> : null}
          {albumFilter ? <FilterChip label={filterAlbums.find((album) => album.id === albumFilter)?.name ?? albumFilter} onClear={() => updateFilters({ albumId: '' })} /> : null}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Checkbox checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(data?.files.map((file) => file.id) ?? []))} label={t('imgbed.library.select_page')} />
        {ids.length > 0 && <span className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('imgbed.library.selected', { count: ids.length })}</span>}
        {bulkBusy ? <span role="status" className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('imgbed.library.batch_busy', { count: ids.length })}</span> : null}
        {ids.length > 0 && (
          <div className="hidden flex-wrap items-center gap-1 md:flex">
            <Button size="sm" variant="secondary" icon={<Copy size={13} />} onClick={() => void copySelected()}>{t('imgbed.library.copy_links')}</Button>
            <Button size="sm" variant="secondary" icon={<Download size={13} />} onClick={() => void downloadSelected()}>{t('imgbed.library.download')}</Button>
            <Button size="sm" variant="secondary" disabled={bulkBusy} data-bulk-action="favorite" onClick={() => void flagSelected('favorite', true)}>{t('imgbed.library.favorite')}</Button>
            <Button size="sm" variant="secondary" disabled={bulkBusy} data-bulk-action="pinned" onClick={() => void flagSelected('pinned', true)}>{t('imgbed.library.pinned')}</Button>
            <Button size="sm" variant="secondary" disabled={bulkBusy} onClick={() => void moveSelected()}>{t('imgbed.library.move')}</Button>
            <Button size="sm" variant="secondary" disabled={bulkBusy} onClick={() => void tagSelected()}>{t('imgbed.library.tags')}</Button>
            <Button size="sm" variant="secondary" disabled={bulkBusy} data-bulk-action="album" onClick={() => setBulkAlbumOpen(true)}>{libraryText('add_album')}</Button>
            <Button size="sm" variant="secondary" disabled={bulkBusy} data-bulk-action="publish" onClick={() => void publishSelected(true)}>{libraryText('gallery_publish')}</Button>
            <Button size="sm" variant="secondary" disabled={bulkBusy} data-bulk-action="unpublish" onClick={() => void publishSelected(false)}>{libraryText('gallery_remove')}</Button>
            <Button size="sm" variant="secondary" disabled={bulkBusy} onClick={() => void accessSelected('White')}>{t('imgbed.library.white')}</Button>
            <Button size="sm" variant="secondary" disabled={bulkBusy} onClick={() => void accessSelected('Block')}>{t('imgbed.library.blocked')}</Button>
            <Button size="sm" variant="danger" icon={<Trash2 size={13} />} disabled={bulkBusy} onClick={() => void deleteSelected()}>{t('imgbed.library.delete')}</Button>
          </div>
        )}
        {ids.length > 0 && <Button size="sm" variant="secondary" className="md:hidden" onClick={() => setActionsOpen(true)}>{t('imgbed.library.actions')}</Button>}
      </div>

      {loading ? <LoadingBlock label={t('imgbed.common.loading')} /> : error ? (
        <Empty art="search" title={error} action={<Button onClick={() => void load()}>{t('imgbed.common.retry')}</Button>} />
      ) : !data?.files.length && !data?.directories.length ? (
        <Empty art="search" title={t('imgbed.library.empty')} />
      ) : (
        <div className="flex flex-col gap-3">
          {marquee && <div className="pointer-events-none fixed z-[var(--z-pop)] border border-[var(--accent)] bg-[var(--accent-soft)]/20" style={{ left: marquee.left, top: marquee.top, width: marquee.width, height: marquee.height }} />}
          {!globalScope && data.directories.length > 0 && (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-6">
              {data.directories.map((directory) => (
                <button
                  key={directory}
                  type="button"
                  onClick={() => { clearActiveView(); setDir(directory) }}
                  className="flex min-h-[64px] items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-left transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <Folder size={18} className="shrink-0 text-[var(--accent)]" />
                  <span className="min-w-0 flex-1 truncate text-[length:var(--text-11-5)] text-[var(--text-secondary)]">{directory.split('/').filter(Boolean).pop()}</span>
                </button>
              ))}
            </div>
          )}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
          {data.files.map((file) => {
            const image = file.fileType.startsWith('image/') && file.fileType !== 'image/svg+xml'
            const galleryPublished = (file as LibraryFile).galleryPublished
            return (
              <div
                key={file.id}
                data-file-id={file.id}
                className="group relative overflow-hidden rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                onContextMenu={(event) => { setMenuFile(file); menu.onContextMenu(event) }}
                onPointerDown={(event) => startCardLongPress(file, event)}
                onPointerMove={moveCardLongPress}
                onPointerUp={cancelLongPress}
                onPointerCancel={cancelLongPress}
              >
                <div className="absolute left-1.5 top-1.5 z-20 rounded bg-[var(--bg-overlay)]/80 p-0.5">
                  <Checkbox checked={selected.has(file.id)} onChange={() => toggle(file.id)} ariaLabel={t('imgbed.library.select_file', { name: file.fileName })} />
                </div>
                <button
                  type="button"
                  data-card-preview
                  onClick={() => {
                    if (longPressOpenedRef.current) { longPressOpenedRef.current = false; return }
                    setDetail(file)
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                      event.preventDefault()
                      const rect = event.currentTarget.getBoundingClientRect()
                      openCardMenu(file, { x: rect.left + 12, y: rect.top + 12 })
                      return
                    }
                    if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.key === 'Enter') return
                    if (event.key === ' ') { event.preventDefault(); toggle(file.id); return }
                    if (event.key === 'Delete') { event.preventDefault(); void deleteFile(file); return }
                    const key = event.key.toLowerCase()
                    if (key === 'f') { event.preventDefault(); void toggleFlag(file, 'favorite'); return }
                    if (key === 'p') { event.preventDefault(); void toggleFlag(file, 'pinned'); return }
                    if (key === 's') { event.preventDefault(); setShareTarget({ kind: 'file', id: file.id, name: file.fileName }); return }
                    if (key === 't') { event.preventDefault(); void tagFile(file) }
                  }}
                  className="block w-full text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                >
                  <div className="flex aspect-[4/3] items-center justify-center overflow-hidden bg-[var(--bg-inset)]">
                    {image
                      ? <img src={`/imgbed/file/${filePath(file.id)}?from=admin&v=${file.updatedAt}&thumbnail=1`} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
                      : <FileText size={26} className="text-[var(--text-quaternary)]" />}
                  </div>
                  <div className="px-2 py-1.5">
                    <div className="truncate text-[length:var(--text-11-5)] text-[var(--text-primary)]" title={file.fileName}>{file.fileName}</div>
                    <div className="flex items-center gap-1 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
                      <span className="min-w-0 flex-1 truncate">{formatBytes(file.sizeBytes)} · {imgbedChannelDisplayName(file.channelName)} · {new Date(file.createdAt).toLocaleDateString()}</span>
                    </div>
                  </div>
                </button>
                <div className="px-2 pb-1">
                  {file.tags.length ? <div className="flex flex-wrap gap-1">{file.tags.slice(0, 3).map((tag) => <TagCapsule key={tag} tag={tag} color={tagColors[tag]} onClick={() => { setTagFilter(tag); setQuick('all') }} />)}{file.tags.length > 3 ? <span className="self-center text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">+{file.tags.length - 3}</span> : null}</div> : null}
                </div>
                <div data-card-actions className="flex flex-wrap items-center justify-end gap-0.5 border-t border-[var(--border-subtle)] p-1">
                  <TooltipIconButton size="xs" className="size-10 sm:size-7" data-card-action="favorite" data-card-status={file.favorite ? 'favorite' : undefined} label={t((file.favorite ? 'imgbed.library.unfavorite' : 'imgbed.library.favorite'))} active={file.favorite} disabled={busyFlags.has(`${file.id}:favorite`)} onClick={() => void toggleFlag(file, 'favorite')}><Star size={13} /></TooltipIconButton>
                  <TooltipIconButton size="xs" className="size-10 sm:size-7" data-card-action="pinned" data-card-status={file.pinned ? 'pinned' : undefined} label={t((file.pinned ? 'imgbed.library.unpin' : 'imgbed.library.pinned'))} active={file.pinned} disabled={busyFlags.has(`${file.id}:pinned`)} onClick={() => void toggleFlag(file, 'pinned')}><Pin size={13} /></TooltipIconButton>
                  <TooltipIconButton size="xs" className="size-10 sm:size-7" data-card-action="share" data-card-status={file.shareStatus ? 'share' : undefined} label={file.shareStatus ? `${t('imgbed.share.title')} · ${file.shareStatus.activeCount}` : t('imgbed.share.title')} active={Boolean(file.shareStatus?.activeCount)} onClick={() => setShareTarget({ kind: 'file', id: file.id, name: file.fileName })}><Link2 size={13} /></TooltipIconButton>
                  <TooltipIconButton size="xs" className="size-10 sm:size-7" data-card-action="gallery" data-card-status={file.publicGalleryStatus ? 'gallery' : undefined} label={`${file.publicGalleryStatus ? libraryText(file.publicGalleryStatus.visible ? 'gallery_visible' : 'gallery_hidden') : libraryText('gallery_hint')} · ${libraryText(galleryPublished ? 'gallery_remove' : 'gallery_publish')}`} disabledHint={file.publicGalleryStatus?.reason ?? undefined} active={galleryPublished} disabled={busyFlags.has(`${file.id}:gallery`)} onClick={() => void setFileGallery(file)}><Images size={13} /></TooltipIconButton>
                  <TooltipIconButton size="xs" className="size-10 sm:size-7" data-card-action="album" data-card-status={file.albumCount !== undefined ? 'album' : undefined} label={file.albumCount !== undefined ? `${libraryText('add_album')} · ${file.albumCount}` : libraryText('add_album')} active={Boolean(file.albumCount)} onClick={() => { setAlbumMode('add'); setAlbumFile(file) }}><FolderInput size={13} /></TooltipIconButton>
                  <TooltipIconButton size="xs" className="size-10 sm:size-7" data-card-action="copy" label={t('imgbed.upload.copy')} onClick={() => void copyFileLink(file)}><Copy size={13} /></TooltipIconButton>
                  <TooltipIconButton size="xs" className="size-10 sm:size-7" data-card-action="tags" label={t('imgbed.library.tags')} onClick={() => void tagFile(file)}><Tag size={13} /></TooltipIconButton>
                  <TooltipIconButton size="xs" className="size-10 sm:size-7" data-card-action="more" label={t('imgbed.library.more_actions')} onClick={(event) => { const rect = event.currentTarget.getBoundingClientRect(); openCardMenu(file, { x: rect.left, y: rect.bottom + 4 }) }}><MoreHorizontal size={13} /></TooltipIconButton>
                </div>
              </div>
            )
          })}
          </div>
          {data && data.files.length < data.totalCount ? (
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <span className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{t('imgbed.library.loaded_count', { loaded: data.files.length, total: data.totalCount })}</span>
              <Button size="sm" variant="secondary" loading={loadingMore} onClick={() => void load(false)}>{t('imgbed.library.load_more')}</Button>
            </div>
          ) : null}
        </div>
      )}

      </div>

      <Drawer open={filtersOpen} onClose={closeFilters} side="left" width={286} title={t('imgbed.library.filters')} className="lg:hidden" bodyClassName="overflow-hidden bg-[var(--bg-sunken)]">
        {sidebarContentForDrawer}
      </Drawer>

      <Menu anchor={menu.point ?? { x: 0, y: 0 }} open={Boolean(menu.point && activeMenuFile)} onClose={closeCardMenu} items={activeMenuFile ? cardMenuItems(activeMenuFile).map((item) => ({ ...item, onSelect: () => { closeCardMenu(); item.onSelect?.() } })) : []} width={240} label={t('imgbed.library.more_actions')} />

      <Modal open={actionsOpen} onClose={() => setActionsOpen(false)} title={t('imgbed.library.actions')} width={360}>
        <div className="flex flex-col gap-2">
          {[
            { label: t('imgbed.library.copy_links'), run: () => copySelected('originUrl'), danger: false },
            { label: t('imgbed.library.copy_markdown'), run: () => copySelected('mdUrl'), danger: false },
            { label: libraryText('copy_html'), run: () => copySelected('htmlUrl'), danger: false },
            { label: libraryText('copy_bbcode'), run: () => copySelected('bbUrl'), danger: false },
            { label: t('imgbed.library.download'), run: downloadSelected, danger: false },
            { label: t('imgbed.library.favorite'), run: () => flagSelected('favorite', true), danger: false },
            { label: t('imgbed.library.pinned'), run: () => flagSelected('pinned', true), danger: false },
            { label: t('imgbed.library.move'), run: moveSelected, danger: false },
            { label: t('imgbed.library.tags'), run: tagSelected, danger: false },
            { label: libraryText('add_album'), run: () => setBulkAlbumOpen(true), danger: false },
            { label: libraryText('gallery_publish'), run: () => publishSelected(true), danger: false },
            { label: libraryText('gallery_remove'), run: () => publishSelected(false), danger: false },
            { label: t('imgbed.library.white'), run: () => accessSelected('White'), danger: false },
            { label: t('imgbed.library.blocked'), run: () => accessSelected('Block'), danger: false },
            { label: t('imgbed.library.delete'), run: deleteSelected, danger: true },
          ].map((action) => (
            <Button key={action.label} variant={action.danger ? 'danger' : 'secondary'} onClick={() => { setActionsOpen(false); void action.run() }}>{action.label}</Button>
          ))}
        </div>
      </Modal>

      <Modal open={batchFailed.length > 0} onClose={() => setBatchFailed([])} title={t('imgbed.library.batch_failed_title')} width={480} footer={
        <div className="flex justify-end gap-2"><Button onClick={() => setBatchFailed([])}>{t('imgbed.common.close')}</Button><Button variant="primary" onClick={() => { setSelected(new Set(batchFailed)); setBatchFailed([]) }}>{t('imgbed.library.batch_retry')}</Button></div>
      }>
        <ul className="max-h-[40vh] space-y-1 overflow-auto">{batchFailed.map((id) => <li key={id} className="break-all rounded-[var(--r-sm)] bg-[var(--bg-inset)] px-2 py-1 text-[length:var(--text-12)] text-[var(--text-secondary)]">{id}</li>)}</ul>
      </Modal>

      <SmartFiltersDialog
        open={smartOpen}
        draft={smartDraft}
        albums={filterAlbums}
        loading={filterAlbumsLoading}
        error={filterAlbumsError}
        onChange={setSmartDraft}
        onClose={() => setSmartOpen(false)}
        onApply={() => { updateFilters(smartDraft); setSmartOpen(false) }}
      />
      <BulkAlbumDialog open={bulkAlbumOpen && ids.length > 0} count={ids.length} busy={bulkBusy} onClose={() => setBulkAlbumOpen(false)} onPick={(album) => void addSelectedToAlbum(album)} />

      <TagColorDialog open={tagColorsOpen} tags={[...new Set([...(sidebar?.tags.map((item) => item.tag) ?? []), ...Object.keys(tagColors)])]} colors={tagColors} onClose={() => setTagColorsOpen(false)} onSaved={(name, color) => setTagColors((current) => { const next = { ...current }; if (color) next[name] = color; else delete next[name]; return next })} />

      <FileDetail
        file={detail}
        onClose={() => setDetail(null)}
        onChanged={(close = false) => { if (close) setDetail(null); void refresh() }}
        busyFlags={busyFlags}
        tagColors={tagColors}
        onToggleFlag={(file, key) => void toggleFlag(file, key)}
        onAccess={(file, listType) => void setFileAccess(file, listType)}
        onShare={(file) => { setDetail(null); setShareTarget({ kind: 'file', id: file.id, name: file.fileName }) }}
        onAlbum={(file) => { setAlbumMode('add'); setAlbumFile(file) }}
        onCover={(file) => { setAlbumMode('cover'); setAlbumFile(file) }}
        onGallery={setGalleryFile}
        onQr={setQrFile}
      />
      <ShareDialog target={shareTarget} open={Boolean(shareTarget)} onClose={() => setShareTarget(null)} onChanged={() => void refresh()} />
      <AlbumFileDialog mode={albumMode} file={albumFile} onClose={() => setAlbumFile(null)} onAdded={() => { setAlbumFile(null); void refresh() }} />
      <GalleryStatusDialog file={galleryFile} busy={Boolean(galleryFile && busyFlags.has(`${galleryFile.id}:gallery`))} onClose={() => setGalleryFile(null)} onPublish={(file) => setFileGallery(file)} />
      <FileQrDialog file={qrFile} onClose={() => setQrFile(null)} onCreated={() => void refresh()} />
    </div>
  )
}

