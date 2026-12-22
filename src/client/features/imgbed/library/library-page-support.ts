/** Image bed library shared types, view storage, tags, and formatting helpers. */
import type { ImgbedFile } from '@shared/imgbed/model'
import type { MessageKey } from '@shared/locales/en-US'
import { t } from '../../../lib/i18n'
import { type ImgbedFilters } from './ImgbedSidebar'
export const PAGE_SIZE = 30

export const LONG_PRESS_MS = 550

export interface FileShareStatus {
  activeCount: number
  hasPassword?: boolean
  expiresAt?: number | null
  url?: string
}

export interface PublicGalleryStatus {
  visible: boolean
  published?: boolean
  reason?: string | null
}

export type LibraryFile = ImgbedFile & {
  shareStatus?: FileShareStatus | null
  publicGalleryStatus?: PublicGalleryStatus | null
  galleryPublished?: boolean
  albumCount?: number
}

export const LIBRARY_TEXT: Record<string, MessageKey> = {
  status: 'imgbed.library.card_status', copy_html: 'imgbed.library.copy_html', copy_bbcode: 'imgbed.library.copy_bbcode',
  copy_public_url: 'imgbed.library.copy_public_url',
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

export function libraryText(key: string): string {
  return t(LIBRARY_TEXT[key] ?? 'imgbed.common.error')
}

export async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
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

export const ACCESS_LABEL: Record<string, MessageKey> = {
  None: 'imgbed.library.normal',
  White: 'imgbed.library.white',
  Block: 'imgbed.library.blocked',
}

export const LINK_LABEL: Record<string, MessageKey> = {
  originUrl: 'imgbed.link.origin_url',
  tgId: 'imgbed.link.tg_file_id',
  s3Location: 'imgbed.link.s3_key',
  s3CdnFileUrl: 'imgbed.link.s3_cdn_url',
  webdavPublicUrl: 'imgbed.link.webdav_public_url',
}

export const TYPE_LABELS: Record<string, MessageKey> = {
  image: 'imgbed.public.images',
  video: 'imgbed.public.videos',
  audio: 'imgbed.public.audio',
  other: 'imgbed.public.other',
}

export type SmartFilters = Pick<ImgbedFilters, 'shared' | 'published' | 'untagged' | 'duplicate' | 'minSizeMB' | 'albumId'>

export interface SavedImgbedView {
  id: string
  name: string
  filters: ImgbedFilters
  access: string
  sort: string
  search: string
  dir: string
}

export const VIEWS_STORAGE_KEY = 'inkstone.imgbed.savedViews'

export const ACTIVE_VIEW_STORAGE_KEY = 'inkstone.imgbed.activeView'

export const EMPTY_SMART_FILTERS: SmartFilters = { shared: false, published: 'any', untagged: false, duplicate: false, minSizeMB: '', albumId: '' }

export function isSavedImgbedView(value: unknown): value is SavedImgbedView {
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

export function readSavedViews(): SavedImgbedView[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(VIEWS_STORAGE_KEY) || '[]') as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isSavedImgbedView)
  } catch (error) {
    console.warn('[inkstone] Image bed saved views could not be read', error)
    return []
  }
}

export function smartFilters(filters: ImgbedFilters): SmartFilters {
  return { shared: filters.shared, published: filters.published, untagged: filters.untagged, duplicate: filters.duplicate, minSizeMB: filters.minSizeMB, albumId: filters.albumId }
}

export function accessLabel(listType: string): string {
  return t(ACCESS_LABEL[listType] ?? 'imgbed.library.normal')
}

export function filePath(id: string): string {
  return id.split('/').map(encodeURIComponent).join('/')
}

export function fileUrl(file: ImgbedFile, admin = false): string {
  const query = new URLSearchParams({ v: String(file.updatedAt) })
  if (admin) query.set('from', 'admin')
  return `/imgbed/file/${filePath(file.id)}?${query.toString()}`
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
