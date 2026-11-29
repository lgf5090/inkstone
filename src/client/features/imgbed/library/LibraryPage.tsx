import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactElement, type PointerEvent as ReactPointerEvent } from 'react'
import { downloadZip } from 'client-zip'
import { ArrowLeft, Check, Copy, Download, ExternalLink, Eye, FileText, Folder, FolderInput, Image, Images, Link2, ListFilter, Maximize2, MoreHorizontal, PanelLeft, Pencil, Pin, QrCode, RefreshCw, Save, ScanLine, Search, Star, Tag, Trash2, X } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import type { ImgbedFile, ImgbedListResult } from '@shared/imgbed/model'
import { formatImgbedLink, IMGBED_TAG_COLOR_PALETTE, imgbedChannelDisplayName, imgbedChannelLabel, type ImgbedTagColor } from '@shared/imgbed/model'
import type { AssistantPageContext } from '@shared/assistant'
import type { MessageKey } from '@shared/locales/en-US'
import { Button, Badge, IconButton } from '../../../components/primitives'
import { TooltipIconButton } from '../../../components/tooltip-icon-button'
import { Checkbox, Input, Select, SettingRow, Switch } from '../../../components/form'
import { Empty, LoadingBlock } from '../../../components/feedback'
import { Drawer, Menu, Modal, confirm, prompt, useContextMenu, type MenuItem } from '../../../components/overlay'
import { copyText } from '../../../lib/clipboard'
import { downloadBlob } from '../../../lib/export-note'
import { QR_BG_COLOR, QR_FG_COLOR } from '../../../lib/qr-export'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { imgbedApi, imgbedAddAlbumFiles, imgbedClearTagColor, imgbedCopyLinks, imgbedCreateShare, imgbedDelete, imgbedDeleteMany, imgbedFileLinks, imgbedList, imgbedListAlbums, imgbedListShares, imgbedMove, imgbedRename, imgbedSetAccess, imgbedSetAlbumCover, imgbedSetFlags, imgbedSetTagColor, imgbedSetTags, imgbedSidebar, imgbedTagColors, imgbedTagMany, type ImgbedAlbum, type ImgbedSidebarResponse } from '../api'
import { cn } from '../../../lib/cn'
import { ImgbedSidebar, type ImgbedFilters } from './ImgbedSidebar'
import { ShareDialog, type ShareTarget } from './ShareDialog'
import { TagCapsule } from './tag-capsule'

const PAGE_SIZE = 30
const LONG_PRESS_MS = 550

interface FileShareStatus {
  activeCount: number
  hasPassword?: boolean
  expiresAt?: number | null
  url?: string
}
interface PublicGalleryStatus {
  visible: boolean
  published?: boolean
  reason?: string | null
}
type LibraryFile = ImgbedFile & {
  shareStatus?: FileShareStatus | null
  publicGalleryStatus?: PublicGalleryStatus | null
  galleryPublished?: boolean
  albumCount?: number
}

const LIBRARY_TEXT: Record<string, MessageKey> = {
  status: 'imgbed.library.card_status', copy_html: 'imgbed.library.copy_html', copy_bbcode: 'imgbed.library.copy_bbcode',
  copy_id: 'imgbed.library.copy_id', copy_path: 'imgbed.library.copy_path', thumbnail: 'imgbed.library.thumbnail',
  no_thumbnail: 'imgbed.library.no_thumbnail', qr: 'imgbed.library.share_qr', add_album: 'imgbed.library.add_album',
  cover: 'imgbed.library.set_cover', gallery_publish: 'imgbed.library.gallery_publish', gallery_remove: 'imgbed.library.gallery_remove',
  gallery_visible: 'imgbed.library.gallery_visible', gallery_hidden: 'imgbed.library.gallery_hidden', gallery_hint: 'imgbed.library.gallery_hint',
  albums: 'imgbed.library.albums', fit: 'imgbed.library.fit', original: 'imgbed.library.original_size',
  fullscreen: 'imgbed.library.fullscreen', exit_fullscreen: 'imgbed.library.exit_fullscreen', copy_image: 'imgbed.library.copy_image',
  add_tag: 'imgbed.library.add_tag', add: 'imgbed.library.add', remove_tag: 'imgbed.library.remove_tag', no_album: 'imgbed.library.no_album',
  album_load_failed: 'imgbed.library.album_load_failed', qr_hint: 'imgbed.library.qr_hint', create_qr: 'imgbed.library.create_qr',
  qr_ready: 'imgbed.library.qr_ready', object_path: 'imgbed.library.object_path', access_status: 'imgbed.library.access_status',
}
function libraryText(key: string): string {
  return t(LIBRARY_TEXT[key] ?? 'imgbed.common.error')
}

async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  const worker = async (): Promise<void> => {
    while (cursor < items.length) {
      const index = cursor++
      results[index] = await run(items[index]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

const ACCESS_LABEL: Record<string, MessageKey> = {
  None: 'imgbed.library.normal',
  White: 'imgbed.library.white',
  Block: 'imgbed.library.blocked',
}

const LINK_LABEL: Record<string, MessageKey> = {
  originUrl: 'imgbed.link.origin_url',
  tgId: 'imgbed.link.tg_file_id',
  s3Location: 'imgbed.link.s3_key',
  s3CdnFileUrl: 'imgbed.link.s3_cdn_url',
  webdavPublicUrl: 'imgbed.link.webdav_public_url',
}

const TYPE_LABELS: Record<string, MessageKey> = {
  image: 'imgbed.public.images',
  video: 'imgbed.public.videos',
  audio: 'imgbed.public.audio',
  other: 'imgbed.public.other',
}

type SmartFilters = Pick<ImgbedFilters, 'shared' | 'published' | 'untagged' | 'duplicate' | 'minSizeMB' | 'albumId'>
interface SavedImgbedView {
  id: string
  name: string
  filters: ImgbedFilters
  access: string
  sort: string
  search: string
  dir: string
}
const VIEWS_STORAGE_KEY = 'inkstone.imgbed.savedViews'
const ACTIVE_VIEW_STORAGE_KEY = 'inkstone.imgbed.activeView'
const EMPTY_SMART_FILTERS: SmartFilters = { shared: false, published: 'any', untagged: false, duplicate: false, minSizeMB: '', albumId: '' }

function isSavedImgbedView(value: unknown): value is SavedImgbedView {
  if (!value || typeof value !== 'object') return false
  const view = value as Partial<SavedImgbedView>
  const filters = view.filters as Partial<ImgbedFilters> | undefined
  return typeof view.id === 'string' && typeof view.name === 'string'
    && typeof view.access === 'string' && typeof view.sort === 'string'
    && typeof view.search === 'string' && typeof view.dir === 'string'
    && Boolean(filters && typeof filters === 'object'
      && (filters.quick === 'all' || filters.quick === 'favorite' || filters.quick === 'pinned')
      && typeof filters.type === 'string' && typeof filters.channelName === 'string' && typeof filters.tag === 'string'
      && typeof filters.shared === 'boolean' && typeof filters.untagged === 'boolean' && typeof filters.duplicate === 'boolean'
      && (filters.published === 'any' || filters.published === 'yes' || filters.published === 'no')
      && typeof filters.minSizeMB === 'string' && typeof filters.albumId === 'string')
}

function readSavedViews(): SavedImgbedView[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(VIEWS_STORAGE_KEY) || '[]') as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isSavedImgbedView)
  } catch (error) {
    console.warn('[inkstone] Image bed saved views could not be read', error)
    return []
  }
}

function smartFilters(filters: ImgbedFilters): SmartFilters {
  return { shared: filters.shared, published: filters.published, untagged: filters.untagged, duplicate: filters.duplicate, minSizeMB: filters.minSizeMB, albumId: filters.albumId }
}

function accessLabel(listType: string): string {
  return t(ACCESS_LABEL[listType] ?? 'imgbed.library.normal')
}

function filePath(id: string): string {
  return id.split('/').map(encodeURIComponent).join('/')
}

function fileUrl(file: ImgbedFile, admin = false): string {
  const query = new URLSearchParams({ v: String(file.updatedAt) })
  if (admin) query.set('from', 'admin')
  return `/imgbed/file/${filePath(file.id)}?${query.toString()}`
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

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

function SmartFiltersDialog({ open, draft, albums, loading, error, onChange, onClose, onApply }: {
  open: boolean
  draft: SmartFilters
  albums: ImgbedAlbum[]
  loading: boolean
  error: string
  onChange: (value: SmartFilters) => void
  onClose: () => void
  onApply: () => void
}): ReactElement {
  return <Modal open={open} onClose={onClose} title={t('imgbed.library.smart_filters')} width={520} footer={
    <div className="flex justify-end gap-2"><Button onClick={onClose}>{t('imgbed.common.cancel')}</Button><Button variant="primary" onClick={onApply}>{t('imgbed.library.apply_filters')}</Button></div>
  }>
    <div className="space-y-3">
      <SettingRow title={t('imgbed.library.shared_only')} description={t('imgbed.library.shared_only_hint')}>
        <Switch checked={draft.shared} onChange={(shared) => onChange({ ...draft, shared })} label={t('imgbed.library.shared_only')} />
      </SettingRow>
      <SettingRow title={t('imgbed.library.published_filter')} description={t('imgbed.library.gallery_hint')}>
        <Select value={draft.published} onChange={(event) => onChange({ ...draft, published: event.target.value as SmartFilters['published'] })} aria-label={t('imgbed.library.published_filter')} className="w-[150px]">
          <option value="any">{t('imgbed.library.published_any')}</option>
          <option value="yes">{t('imgbed.library.published_only')}</option>
          <option value="no">{t('imgbed.library.unpublished_only')}</option>
        </Select>
      </SettingRow>
      <SettingRow title={t('imgbed.library.untagged_only')}>
        <Switch checked={draft.untagged} onChange={(untagged) => onChange({ ...draft, untagged })} label={t('imgbed.library.untagged_only')} />
      </SettingRow>
      <SettingRow title={t('imgbed.library.duplicate_only')} description={t('imgbed.library.duplicate_only_hint')}>
        <Switch checked={draft.duplicate} onChange={(duplicate) => onChange({ ...draft, duplicate })} label={t('imgbed.library.duplicate_only')} />
      </SettingRow>
      <label className="block space-y-1">
        <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{t('imgbed.library.min_size')}</span>
        <Input type="number" min={0} step={0.1} value={draft.minSizeMB} onChange={(event) => onChange({ ...draft, minSizeMB: event.target.value })} placeholder={t('imgbed.library.min_size_placeholder')} />
      </label>
      <label className="block space-y-1">
        <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{t('imgbed.library.album_filter')}</span>
        <Select value={draft.albumId} onChange={(event) => onChange({ ...draft, albumId: event.target.value })} disabled={loading}>
          <option value="">{t('imgbed.library.any_album')}</option>
          {albums.map((album) => <option key={album.id} value={album.id}>{album.name}</option>)}
        </Select>
      </label>
      {loading ? <LoadingBlock label={t('imgbed.common.loading')} /> : null}
      {error ? <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p> : null}
    </div>
  </Modal>
}

function BulkAlbumDialog({ open, count, busy, onClose, onPick }: { open: boolean; count: number; busy: boolean; onClose: () => void; onPick: (album: ImgbedAlbum) => void }): ReactElement {
  const [albums, setAlbums] = useState<ImgbedAlbum[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!open) return
    let active = true
    setLoading(true)
    setError('')
    imgbedListAlbums()
      .then((items) => { if (active) setAlbums(items) })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : t('imgbed.common.error')) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [open, attempt])
  return (
    <Modal open={open} onClose={onClose} title={libraryText('add_album')} description={t('imgbed.library.bulk_album_hint', { count })} width={480}>
      <div className="space-y-2">
        {error ? <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p> : null}
        {loading ? <LoadingBlock label={t('imgbed.common.loading')} /> : null}
        {!loading && !albums.length && !error ? (
          <Empty art="search" title={libraryText('no_album')} action={<Button size="sm" onClick={onClose}>{t('imgbed.common.close')}</Button>} />
        ) : null}
        {!loading && albums.map((album) => (
          <Button key={album.id} block variant="secondary" loading={busy} disabled={busy} className="justify-between" onClick={() => onPick(album)}>
            <span className="truncate">{album.name}</span>
            <span className="shrink-0 text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">{t('imgbed.album.file_count', { count: album.fileCount })}</span>
          </Button>
        ))}
        {!loading && error ? (
          <Button size="sm" onClick={() => setAttempt((current) => current + 1)}>{t('imgbed.common.retry')}</Button>
        ) : null}
      </div>
    </Modal>
  )
}

function TagColorDialog({ open, tags, colors, onClose, onSaved }: { open: boolean; tags: readonly string[]; colors: Record<string, ImgbedTagColor>; onClose: () => void; onSaved: (name: string, color: ImgbedTagColor | null) => void }): ReactElement {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  useEffect(() => { if (open) setError('') }, [open])
  if (!open) return <Modal open={false} onClose={onClose} title="">{null}</Modal>
  const save = async (name: string, color: ImgbedTagColor | null): Promise<void> => {
    setBusy(name)
    setError('')
    try {
      if (color) await imgbedSetTagColor(name, color)
      else await imgbedClearTagColor(name)
      onSaved(name, color)
    } catch (reason) { setError(reason instanceof Error ? reason.message : t('imgbed.common.error')) }
    finally { setBusy('') }
  }
  return (
    <Modal open onClose={onClose} title={t('imgbed.library.tag_colors')} width={520}>
      <div className="space-y-3">
        <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('imgbed.library.tag_colors_hint')}</p>
        {error ? <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p> : null}
        {!tags.length ? <Empty art="search" title={t('imgbed.library.tags_empty')} /> : (
          <div className="max-h-[50vh] space-y-2 overflow-auto">
            {tags.map((tag) => (
              <div key={tag} className="flex items-center gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] p-2">
                <TagCapsule tag={tag} color={colors[tag]} />
                <Select value={colors[tag] ?? ''} disabled={busy === tag} aria-label={t('imgbed.library.tag_color', { tag })} onChange={(event) => void save(tag, event.target.value ? event.target.value as ImgbedTagColor : null)}>
                  <option value="">{t('imgbed.library.tag_color_auto')}</option>
                  {IMGBED_TAG_COLOR_PALETTE.map((color) => <option key={color} value={color}>{color}</option>)}
                </Select>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  )
}

function FileDetail({ file, onClose, onChanged, busyFlags, tagColors, onToggleFlag, onAccess, onShare, onAlbum, onCover, onGallery, onQr }: {
  file: ImgbedFile | null
  onClose: () => void
  onChanged: (close?: boolean) => void
  busyFlags: Set<string>
  tagColors: Record<string, ImgbedTagColor>
  onToggleFlag: (file: ImgbedFile, key: 'favorite' | 'pinned') => void
  onAccess: (file: ImgbedFile, listType: ImgbedFile['listType']) => void
  onShare: (file: ImgbedFile) => void
  onAlbum: (file: LibraryFile) => void
  onCover: (file: LibraryFile) => void
  onGallery: (file: LibraryFile) => void
  onQr: (file: LibraryFile) => void
}): ReactElement {
  const toast = useUi((state) => state.toast)
  const [busy, setBusy] = useState(false)
  const [aiEnabled, setAiEnabled] = useState(false)
  const [aiTags, setAiTags] = useState<string[] | null>(null)
  const [moreLinks, setMoreLinks] = useState<{ kind: string; value: string }[] | null>(null)
  const [aiBusy, setAiBusy] = useState(false)
  const [previewMode, setPreviewMode] = useState<'fit' | 'original'>('fit')
  const [fullscreen, setFullscreen] = useState(false)
  const [tagInput, setTagInput] = useState('')
  useEffect(() => {
    setPreviewMode('fit')
    setFullscreen(false)
    setTagInput('')
  }, [file?.id])
  useEffect(() => {
    if (!file) return
    imgbedApi<{ enabled: boolean }>('/api/imgbed/ai/tags').then((result) => setAiEnabled(result.enabled)).catch((error: unknown) => {
      console.warn('[inkstone] Image bed AI tag status could not be loaded', error)
      setAiEnabled(false)
    })
  }, [file?.id])
  if (!file) return <Modal open={false} onClose={onClose} title="">{null}</Modal>
  const libraryFile = file as LibraryFile
  const url = fileUrl(file)
  const adminUrl = fileUrl(file, true)
  const channelLabel = imgbedChannelLabel(file.channel)
  const channelDisplay = imgbedChannelDisplayName(file.channelName)
  const channelValue = channelDisplay === channelLabel ? channelDisplay : `${channelDisplay} (${channelLabel})`
  const image = file.fileType.startsWith('image/') && file.fileType !== 'image/svg+xml'
  const copy = async (value: string): Promise<void> => {
    try {
      const ok = await copyText(value)
      toast({ title: ok ? t('imgbed.upload.copied') : t('imgbed.common.error'), tone: ok ? 'success' : 'danger' })
    } catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
  }
  const copyImage = async (): Promise<void> => {
    try {
      const response = await fetch(adminUrl)
      if (!response.ok) throw new Error(t('imgbed.common.error'))
      const blob = await response.blob()
      if (!blob.type.startsWith('image/')) throw new Error(t('imgbed.common.error'))
      await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })])
      toast({ title: t('common.copied'), tone: 'success' })
    } catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
  }
  const rename = async (): Promise<void> => {
    const next = await prompt({ title: t('imgbed.library.rename'), description: t('imgbed.library.rename_prompt'), defaultValue: file.id })
    if (!next) return
    setBusy(true)
    try { await imgbedRename(file.id, next); toast({ title: t('imgbed.library.saved'), tone: 'success' }); onChanged(true) }
    catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
    finally { setBusy(false) }
  }
  const saveTags = async (tags: string[], action: 'set' | 'add' | 'remove'): Promise<void> => {
    setBusy(true)
    try {
      await imgbedSetTags(file.id, tags, action)
      setTagInput('')
      toast({ title: t('imgbed.library.saved'), tone: 'success' })
      onChanged()
    } catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
    finally { setBusy(false) }
  }
  const addTags = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const tags = tagInput.split(',').map((tag) => tag.trim()).filter(Boolean)
    if (tags.length) await saveTags(tags, 'add')
  }
  const remove = async (): Promise<void> => {
    if (!(await confirm({ title: t('imgbed.library.confirm_delete'), tone: 'danger', confirmLabel: t('imgbed.library.delete') }))) return
    setBusy(true)
    try { await imgbedDelete(file.id); onChanged(true) }
    catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
    finally { setBusy(false) }
  }
  const generateAi = async (): Promise<void> => {
    setAiBusy(true)
    setAiTags(null)
    try {
      const response = await fetch(adminUrl)
      if (!response.ok) throw new Error(t('imgbed.common.error'))
      const bitmap = await createImageBitmap(await response.blob())
      const scale = Math.min(1, 512 / Math.max(bitmap.width, bitmap.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      bitmap.close()
      let blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85))
      if (blob && blob.size > 256 * 1024) blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.55))
      if (!blob) throw new Error(t('imgbed.common.error'))
      const form = new FormData()
      form.append('items', JSON.stringify([{ fileId: file.id }]))
      form.append('image0', new File([blob], 'preview.jpg', { type: 'image/jpeg' }))
      const result = await imgbedApi<{ results: { tags?: string[]; error?: string }[] }>('/api/imgbed/ai/tags', { method: 'POST', formData: form })
      const tags = result.results[0]?.tags ?? []
      if (!tags.length) { toast({ title: result.results[0]?.error ?? t('imgbed.ai.empty'), tone: 'warning' }); return }
      setAiTags(tags)
    } catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
    finally { setAiBusy(false) }
  }
  const applyAi = async (): Promise<void> => {
    if (!aiTags?.length) return
    setAiBusy(true)
    try { await imgbedSetTags(file.id, aiTags, 'add'); toast({ title: t('imgbed.library.saved'), tone: 'success' }); onChanged() }
    catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
    finally { setAiBusy(false) }
  }
  return (
    <Modal open onClose={onClose} title={file.fileName} width={760} variant={fullscreen ? 'fullscreen' : 'dialog'} footer={
      <div className="flex flex-wrap items-center justify-end gap-2">
        <IconButton label={t((file.favorite ? 'imgbed.library.unfavorite' : 'imgbed.library.favorite'))} active={file.favorite} disabled={busyFlags.has(`${file.id}:favorite`)} onClick={() => onToggleFlag(file, 'favorite')}><Star size={14} /></IconButton>
        <IconButton label={t((file.pinned ? 'imgbed.library.unpin' : 'imgbed.library.pinned'))} active={file.pinned} disabled={busyFlags.has(`${file.id}:pinned`)} onClick={() => onToggleFlag(file, 'pinned')}><Pin size={14} /></IconButton>
        {aiEnabled && <Button size="sm" variant="secondary" loading={aiBusy} onClick={() => void (aiTags ? applyAi() : generateAi())}>{aiTags ? t('imgbed.ai.apply') : t('imgbed.ai.generate')}</Button>}
        <Button size="sm" variant="secondary" icon={<Images size={12} />} onClick={() => onAlbum(file)}>{libraryText('add_album')}</Button>
        <Button size="sm" variant="secondary" icon={<Image size={12} />} disabled={busyFlags.has(`${file.id}:cover`)} onClick={() => onCover(file)}>{libraryText('cover')}</Button>
        <Button size="sm" variant="secondary" icon={<QrCode size={12} />} onClick={() => onQr(file)}>{libraryText('qr')}</Button>
        <Button size="sm" variant="secondary" icon={<Link2 size={12} />} onClick={() => onShare(file)}>{t('imgbed.share.title')}</Button>
        <Button size="sm" variant="secondary" onClick={() => void rename()}>{t('imgbed.library.rename')}</Button>
        <Button size="sm" variant="danger" loading={busy} onClick={() => void remove()}>{t('imgbed.library.delete')}</Button>
      </div>
    }>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-1.5" aria-label={libraryText('status')}>
          <StatusCapsule icon={<Star size={12} />} label={t('imgbed.library.favorite')} active={file.favorite} onClick={() => onToggleFlag(file, 'favorite')} />
          <StatusCapsule icon={<Pin size={12} />} label={t('imgbed.library.pinned')} active={file.pinned} onClick={() => onToggleFlag(file, 'pinned')} />
          {libraryFile.shareStatus ? <StatusCapsule icon={<Link2 size={12} />} label={`${t('imgbed.share.title')} · ${libraryFile.shareStatus.activeCount}`} active={libraryFile.shareStatus.activeCount > 0} onClick={() => onShare(file)} /> : null}
          {libraryFile.publicGalleryStatus ? <StatusCapsule icon={<Images size={12} />} label={libraryText(libraryFile.publicGalleryStatus.visible ? 'gallery_visible' : 'gallery_hidden')} active={libraryFile.publicGalleryStatus.visible} onClick={() => onGallery(file)} /> : null}
          {libraryFile.albumCount !== undefined ? <StatusCapsule icon={<Images size={12} />} label={`${libraryText('albums')} · ${libraryFile.albumCount}`} active={libraryFile.albumCount > 0} onClick={() => onAlbum(file)} /> : null}
        </div>
        <div className="grid gap-3 md:grid-cols-[1fr_280px]">
          <div className="min-w-0 space-y-2">
            <div className={cn('relative flex min-h-[180px] overflow-auto rounded-[var(--r-md)] bg-[var(--bg-inset)]', previewMode === 'fit' ? 'items-center justify-center' : 'items-start justify-start')}>
              {image ? <>
                <img src={adminUrl} alt={file.fileName} className={previewMode === 'fit' ? 'max-h-[420px] max-w-full object-contain' : 'max-w-none'} />
                <div className="sticky right-2 top-2 ml-auto flex shrink-0 gap-1 self-start">
                  <Button size="sm" variant="secondary" icon={<ScanLine size={12} />} onClick={() => setPreviewMode('fit')}>{libraryText('fit')}</Button>
                  <Button size="sm" variant="secondary" icon={<Image size={12} />} onClick={() => setPreviewMode('original')}>{libraryText('original')}</Button>
                  <IconButton size="sm" label={libraryText(fullscreen ? 'exit_fullscreen' : 'fullscreen')} onClick={() => setFullscreen((current) => !current)}>{fullscreen ? <X size={14} /> : <Maximize2 size={14} />}</IconButton>
                </div>
              </> : file.fileType.startsWith('video/') ? <video src={adminUrl} controls className="max-h-[420px] max-w-full" /> : file.fileType.startsWith('audio/') ? <audio src={adminUrl} controls /> : <FileText size={36} className="text-[var(--text-quaternary)]" />}
            </div>
            {image ? <Button size="sm" variant="secondary" icon={<Copy size={12} />} onClick={() => void copyImage()}>{libraryText('copy_image')}</Button> : null}
            <section aria-label={t('imgbed.library.tags')} className="space-y-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2">
              <div className="flex flex-wrap gap-1.5">
                {file.tags.map((tag) => <span key={tag} className="inline-flex items-center gap-1"><TagCapsule tag={tag} color={tagColors[tag]} /><IconButton size="xs" label={libraryText('remove_tag').replace('{tag}', tag)} disabled={busy} onClick={() => void saveTags([tag], 'remove')}><X size={11} /></IconButton></span>)}
                {!file.tags.length ? <span className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">—</span> : null}
              </div>
              <form className="flex gap-2" onSubmit={(event) => void addTags(event)}>
                <label className="min-w-0 flex-1"><span className="sr-only">{libraryText('add_tag')}</span><Input value={tagInput} onChange={(event) => setTagInput(event.target.value)} placeholder={libraryText('add_tag')} /></label>
                <Button type="submit" size="sm" loading={busy} disabled={!tagInput.trim()}>{libraryText('add')}</Button>
              </form>
            </section>
          </div>
        <dl className="space-y-1.5 text-[length:var(--text-11-5)]">
          <Row label={t('imgbed.library.channel')} value={channelValue} />
          <Row label={t('imgbed.library.size')} value={formatBytes(file.sizeBytes)} />
          <Row label={t('imgbed.library.views')} value={file.viewCount.toLocaleString()} />
          <Row label={t('imgbed.library.bandwidth')} value={formatBytes(file.bandwidthBytes)} />
          <Row label={t('imgbed.library.access')} value={accessLabel(file.listType)} />
          <Row label={t('imgbed.library.created')} value={new Date(file.createdAt).toLocaleString()} />
          {file.width && file.height ? <Row label={t('imgbed.library.dimensions')} value={`${file.width} × ${file.height}`} /> : null}
          {file.sha256 ? <Row label={t('imgbed.library.sha256')} value={file.sha256} /> : null}
          <Row label={libraryText('object_path')} value={file.objectKey || file.id} />
          {libraryFile.albumCount !== undefined ? <Row label={libraryText('albums')} value={String(libraryFile.albumCount)} /> : null}
          {aiTags && <Row label={t('imgbed.ai.title')} value={aiTags.join(', ')} />}
          <div className="space-y-1 pt-2">
            <label className="block text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{libraryText('access_status')}
              <Select value={file.listType} onChange={(event) => onAccess(file, event.target.value as ImgbedFile['listType'])} aria-label={libraryText('access_status')}>
                <option value="None">{t('imgbed.library.normal')}</option>
                <option value="White">{t('imgbed.library.white')}</option>
                <option value="Block">{t('imgbed.library.blocked')}</option>
              </Select>
            </label>
            <Button size="sm" variant="secondary" icon={<Images size={12} />} disabled={busyFlags.has(`${file.id}:gallery`)} onClick={() => onGallery(file)}>{libraryText(libraryFile.galleryPublished ? 'gallery_remove' : 'gallery_publish')}</Button>
          </div>
          <div className="flex flex-wrap gap-1 pt-2">
            <Button size="sm" variant="secondary" icon={<Copy size={12} />} onClick={() => void copy(`${location.origin}${url}`)}>{t('imgbed.upload.copy')}</Button>
            <Button size="sm" variant="secondary" onClick={() => {
              if (moreLinks) { setMoreLinks(null); return }
              imgbedFileLinks(file.id).then(setMoreLinks).catch((reason: Error) => toast({ title: reason.message, tone: 'danger' }))
            }}>{t('imgbed.library.more_links')}</Button>
            <a href={`${adminUrl}&download=1`} className="inline-flex min-h-8 items-center gap-1 rounded-[var(--r-sm)] border border-[var(--border-default)] px-2 text-[length:var(--text-11-5)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"><Download size={12} />{t('imgbed.library.download')}</a>
          </div>
          {moreLinks && <ul className="space-y-1 pt-1">{moreLinks.map((link) => {
            const value = link.value.startsWith('/') ? `${location.origin}${link.value}` : link.value
            return <li key={link.kind} className="flex items-center gap-1"><span className="w-24 shrink-0 text-[var(--text-quaternary)]">{t(LINK_LABEL[link.kind] ?? 'imgbed.public.other')}</span><code className="min-w-0 flex-1 truncate font-mono text-[length:var(--text-10-5)] text-[var(--text-secondary)]">{value}</code><IconButton label={t('imgbed.upload.copy')} onClick={() => void copy(value)}><Copy size={12} /></IconButton></li>
          })}</ul>}
        </dl>
        </div>
      </div>
    </Modal>
  )
}

function StatusCapsule({ icon, label, active, onClick }: { icon: ReactElement; label: string; active: boolean; onClick: () => void }): ReactElement {
  return <TooltipIconButton size="sm" label={label} active={active} onClick={onClick}>{icon}</TooltipIconButton>
}

function AlbumFileDialog({ mode, file, onClose, onAdded }: { mode: 'add' | 'cover'; file: LibraryFile | null; onClose: () => void; onAdded: () => void }): ReactElement {
  const toast = useUi((state) => state.toast)
  const [albums, setAlbums] = useState<ImgbedAlbum[]>([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [busyAlbum, setBusyAlbum] = useState('')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!file) return
    let active = true
    setLoading(true)
    setError('')
    setBusy(false)
    setBusyAlbum('')
    imgbedListAlbums()
      .then((items) => { if (active) setAlbums(items) })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : t('imgbed.common.error')) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [file, attempt, mode])
  if (!file) return <Modal open={false} onClose={onClose} title="">{null}</Modal>
  const add = async (album: ImgbedAlbum): Promise<void> => {
    setBusy(true)
    setBusyAlbum(album.id)
    setError('')
    try {
      if (mode === 'cover') {
        await imgbedSetAlbumCover(album.id, file.id)
        toast({ title: t('imgbed.library.saved'), tone: 'success' })
      } else {
        const added = await imgbedAddAlbumFiles(album.id, [file.id])
        toast({ title: t('imgbed.album.files_added', { count: added }), tone: 'success' })
      }
      onAdded()
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : t('imgbed.common.error')
      setError(message)
      toast({ title: message, tone: 'danger' })
    } finally { setBusy(false); setBusyAlbum('') }
  }
  return <Modal open onClose={onClose} title={libraryText(mode === 'cover' ? 'cover' : 'add_album')} description={file.fileName} width={480}>
    <div className="space-y-2">
      {error ? <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p> : null}
      {loading ? <LoadingBlock label={t('imgbed.common.loading')} /> : !albums.length && !error ? <Empty art="search" title={libraryText('no_album')} action={<Button size="sm" onClick={onClose}>{t('imgbed.common.close')}</Button>} /> : null}
      {!loading && albums.map((album) => <Button key={album.id} block variant="secondary" loading={busyAlbum === album.id} disabled={busy} className="justify-between" onClick={() => void add(album)}><span className="truncate">{album.name}</span><span className="shrink-0 text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">{t('imgbed.album.file_count', { count: album.fileCount })}</span></Button>)}
      {!loading && error ? (<Button size="sm" onClick={() => setAttempt((current) => current + 1)}>{t('imgbed.common.retry')}</Button>) : null}
    </div>
  </Modal>
}

function GalleryStatusDialog({ file, busy, onClose, onPublish }: { file: LibraryFile | null; busy: boolean; onClose: () => void; onPublish: (file: LibraryFile) => Promise<void> }): ReactElement {
  if (!file) return <Modal open={false} onClose={onClose} title="">{null}</Modal>
  const status = file.publicGalleryStatus
  const published = file.galleryPublished === true
  return <Modal open onClose={onClose} title={t('imgbed.public.title')} description={file.fileName} width={440}>
    <div className="space-y-3">
      {status ? <Badge tone={status.visible ? 'success' : 'neutral'}>{libraryText(status.visible ? 'gallery_visible' : 'gallery_hidden')}</Badge> : null}
      <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{status?.reason || libraryText('gallery_hint')}</p>
      <Button variant="secondary" loading={busy} onClick={() => void onPublish(file)}>{libraryText(published ? 'gallery_remove' : 'gallery_publish')}</Button>
    </div>
  </Modal>
}

function FileQrDialog({ file, onClose, onCreated }: { file: LibraryFile | null; onClose: () => void; onCreated: () => void }): ReactElement {
  const toast = useUi((state) => state.toast)
  const [url, setUrl] = useState('')
  const [activeCount, setActiveCount] = useState(0)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    setUrl(file?.shareStatus?.url ?? '')
    setError('')
    setBusy(false)
    if (!file) return
    let active = true
    setLoading(true)
    imgbedListShares(file.id)
      .then((shares) => { if (active) setActiveCount(shares.filter((share) => !share.revokedAt && (!share.expiresAt || share.expiresAt > Date.now())).length) })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : t('imgbed.common.error')) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [file])
  if (!file) return <Modal open={false} onClose={onClose} title="">{null}</Modal>
  const create = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const result = await imgbedCreateShare(file.id, '', null)
      setUrl(`${location.origin}${result.url}`)
      setActiveCount((current) => current + 1)
      toast({ title: t('imgbed.share.created'), tone: 'success' })
      onCreated()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('imgbed.common.error'))
    } finally { setBusy(false) }
  }
  return <Modal open onClose={onClose} title={libraryText('qr')} description={file.fileName} width={440}>
    <div className="space-y-3">
      {error ? <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p> : null}
      {loading ? <LoadingBlock label={t('imgbed.common.loading')} /> : null}
      {!loading && !url ? <>
        <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{libraryText('qr_hint')}</p>
        <p className="text-[length:var(--text-11-5)] text-[var(--text-secondary)]">{t('imgbed.share.active')} · {activeCount}</p>
        <Button variant="primary" loading={busy} onClick={() => void create()}>{libraryText('create_qr')}</Button>
      </> : null}
      {url ? <div className="space-y-2 text-center">
        <p role="status" className="text-[length:var(--text-12)] text-[var(--success)]">{libraryText('qr_ready')}</p>
        <div className="inline-block rounded-[var(--r-md)] border border-[var(--border-default)] p-3"><QRCodeSVG value={new URL(url, location.origin).href} size={200} level="M" marginSize={1} bgColor={QR_BG_COLOR} fgColor={QR_FG_COLOR} title={t('attachments.qr_code_title')} /></div>
        <p className="break-all text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">{url}</p>
        <Button size="sm" variant="secondary" icon={<Copy size={12} />} onClick={() => void copyText(url).then((ok) => toast({ title: ok ? t('imgbed.upload.copied') : t('imgbed.common.error'), tone: ok ? 'success' : 'danger' }))}>{t('imgbed.upload.copy')}</Button>
      </div> : null}
    </div>
  </Modal>
}

function FilterChip({ label, onClear }: { label: string; onClear: () => void }): ReactElement {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[length:var(--text-10-5)] text-[var(--accent-on-soft)]">
      {label}
      <button type="button" aria-label={t('imgbed.library.clear_named', { name: label })} onClick={onClear} className="rounded-full p-0.5 hover:bg-[var(--bg-hover)]"><X size={10} /></button>
    </span>
  )
}

function Row({ label, value }: { label: string; value: string }): ReactElement {
  return <div className="flex gap-2"><dt className="w-20 shrink-0 text-[var(--text-quaternary)]">{label}</dt><dd className="min-w-0 break-all text-[var(--text-secondary)]">{value}</dd></div>
}
