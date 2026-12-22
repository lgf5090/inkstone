import { CLIENT_HEADER } from '@shared/constants'
import { ApiError } from '../../lib/api'
import { getLocale, t } from '../../lib/i18n'
import type {
  NavAiModelsResponse,
  NavAiSuggestResponse,
  NavApiToken,
  NavApiTokenCreated,
  NavBackupConfigResponse,
  NavBootstrapResponse,
  NavCategoryResponse,
  NavCheckResponse,
  NavFaviconResponse,
  NavIconsResponse,
  NavImportResponse,
  NavLinkDuplicateResponse,
  NavLinkResponse,
  NavMetadataResponse,
  NavRestoreResponse,
  NavWebdavBackupResponse,
  NavWebdavBackupsResponse,
  NavWebdavTestResponse,
} from '@shared/nav/api'
import { navIconPath, NAV_UNCATEGORIZED } from '@shared/nav/model'
import type {
  NavBackup,
  NavArchive,
  NavBatchResult,
  NavCategory,
  NavCategoryKind,
  NavCheckResult,
  NavCollection,
  NavDuplicateGroup,
  NavHighlight,
  NavImportCategory,
  NavImportLink,
  NavLink,
  NavSearchResult,
  NavTrashEntry,
  NavSettings,
} from '@shared/nav/model'

const ERROR_KEYS: Record<string, string> = {
  unauthenticated: 'nav.error.unauthenticated',
  forbidden: 'nav.error.forbidden',
  not_found: 'nav.error.not_found',
  conflict: 'nav.error.conflict',
  bad_request: 'nav.error.bad_request',
  payload_too_large: 'nav.error.too_large',
  nav_import_limit: 'nav.error.import_limit',
  storage_unavailable: 'nav.error.storage',
  wrong_password: 'nav.error.wrong_password',
  too_many_attempts: 'nav.error.too_many',
  nav_default_password_not_configured: 'nav.error.default_password',
  nav_ai_unavailable: 'nav.error.ai_unavailable',
  nav_ai_invalid_response: 'nav.error.ai_invalid',
  nav_metadata_unavailable: 'nav.error.metadata_unavailable',
  nav_metadata_invalid: 'nav.error.metadata_invalid',
  nav_archive_unavailable: 'nav.error.archive_unavailable',
  nav_archive_invalid: 'nav.error.archive_invalid',
  nav_blocked_target: 'nav.error.blocked_target',
  nav_icon_invalid: 'nav.error.icon_invalid',
  nav_icon_not_found: 'nav.link.icon_not_found',
  nav_webdav_failed: 'nav.error.webdav',
  internal: 'nav.error.internal',
  nav_order_mismatch: 'nav.error.order_mismatch',
  nav_lease_busy: 'nav.error.lease_busy',
  nav_locked_categories: 'nav.error.locked_categories',
  insufficient_scope: 'nav.error.insufficient_scope',
}

function localizedError(code: string, fallback: string): string {
  const key = ERROR_KEYS[code]
  return key ? t(key as never) : fallback || t('nav.error.generic' as never)
}

export interface NavRequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  body?: unknown
  formData?: FormData
  signal?: AbortSignal
  unlocks?: readonly string[]
  keepalive?: boolean
}

async function navRequest(path: string, options: NavRequestOptions = {}): Promise<Response> {
  const headers: Record<string, string> = {
    [CLIENT_HEADER]: '1',
    'Accept-Language': getLocale(),
  }
  if (options.unlocks?.length) headers['X-Nav-Unlocks'] = options.unlocks.join(',')
  let payload: BodyInit | undefined
  if (options.formData) payload = options.formData
  else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(options.body)
  }
  const response = await fetch(path, {
    method: options.method ?? 'GET',
    headers,
    body: payload,
    signal: options.signal,
    keepalive: options.keepalive,
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: { code?: string; message?: string } } | null
    const code = body?.error?.code ?? 'internal'
    throw new ApiError(response.status, code, localizedError(code, body?.error?.message ?? ''), undefined, body?.error?.message)
  }
  return response
}

export async function navFetch<T>(path: string, options: NavRequestOptions = {}): Promise<T> {
  const response = await navRequest(path, options)
  if (response.status === 204) return undefined as T
  return await response.json() as T
}

export async function navFetchText(path: string, options: NavRequestOptions = {}): Promise<string> {
  const response = await navRequest(path, options)
  return await response.text()
}

export const navApi = {
  bootstrap: (unlocks: readonly string[], offset = 0) => navFetch<NavBootstrapResponse>(`/api/nav${offset ? `?offset=${offset}` : ''}`, { unlocks }),
  duplicates: (unlocks?: readonly string[]) => navFetch<{ groups: NavDuplicateGroup[] }>('/api/nav/duplicates', { unlocks }),
  trash: (unlocks?: readonly string[]) => navFetch<{ entries: NavTrashEntry[] }>('/api/nav/trash', { unlocks }),
  restoreTrash: (id: string, fallbackCategoryId?: string, unlocks?: readonly string[]) => navFetch<{ link: NavLink }>(`/api/nav/trash/${id}/restore`, { method: 'POST', body: { fallbackCategoryId }, unlocks }),
  purgeTrash: (id: string, unlocks?: readonly string[]) => navFetch<{ ok: true }>(`/api/nav/trash/${id}`, { method: 'DELETE', unlocks }),
  search: (query: string, categoryId: string | null, includeChildren: boolean, offset = 0, unlocks?: readonly string[], tag?: string | null) => {
    const params = new URLSearchParams({ q: query, offset: String(offset), includeChildren: includeChildren ? '1' : '0' })
    if (tag) params.set('tag', tag)
    if (categoryId) params.set('categoryId', categoryId)
    return navFetch<NavSearchResult>(`/api/nav/search?${params}`, { unlocks })
  },
  createCategory: (body: unknown, unlocks?: readonly string[]) => navFetch<NavCategoryResponse>('/api/nav/categories', { method: 'POST', body, unlocks }),
  updateCategory: (id: string, body: unknown, unlocks?: readonly string[]) => navFetch<NavCategoryResponse>(`/api/nav/categories/${id}`, { method: 'PATCH', body, unlocks }),
  deleteCategory: (id: string, fallbackCategoryId: string, unlocks?: readonly string[]) => navFetch<{ ok: true }>(`/api/nav/categories/${id}`, { method: 'DELETE', body: { fallbackCategoryId }, unlocks }),
  orderCategories: (parentId: string | null, orderedIds: string[], unlocks?: readonly string[]) => navFetch<{ ok: true }>('/api/nav/categories/order', { method: 'POST', body: { parentId, orderedIds }, unlocks }),
  orderCategoryGroups: (groups: { parentId: string | null; orderedIds: string[] }[], unlocks?: readonly string[]) => navFetch<{ ok: true }>('/api/nav/categories/order-batch', { method: 'POST', body: { groups }, unlocks }),
  unlockCategory: (id: string, password: string) => navFetch<{ token: string; expiresAt: number }>(`/api/nav/categories/${id}/unlock`, { method: 'POST', body: { password } }),
  createLink: (body: unknown, unlocks?: readonly string[]) => navFetch<NavLinkResponse>('/api/nav/links', { method: 'POST', body, unlocks }),
  findDuplicateLink: (url: string, unlocks?: readonly string[]) => navFetch<NavLinkDuplicateResponse>(`/api/nav/links/duplicate?url=${encodeURIComponent(url)}`, { unlocks }),
  updateLink: (id: string, body: unknown, unlocks?: readonly string[]) => navFetch<NavLinkResponse>(`/api/nav/links/${id}`, { method: 'PATCH', body, unlocks }),
  deleteLink: (id: string, unlocks?: readonly string[]) => navFetch<{ ok: true }>(`/api/nav/links/${id}`, { method: 'DELETE', unlocks }),
  orderLinks: (body: { scope: 'pinned' | 'category'; categoryId?: string; orderedIds: string[] }, unlocks?: readonly string[]) => navFetch<{ ok: true }>('/api/nav/links/order', { method: 'POST', body, unlocks }),
  visits: (batchId: string, visits: { linkId: string; count: number }[], keepalive = false) => navFetch<{ ok: true }>('/api/nav/visits', { method: 'POST', body: { batchId, visits }, keepalive }),
  importBookmarks: (body: { categories: NavImportCategory[]; links: NavImportLink[]; skipExisting?: boolean; semanticDedup?: boolean }) => navFetch<NavImportResponse>('/api/nav/import', { method: 'POST', body: { ...body, fallbackCategoryName: NAV_UNCATEGORIZED } }),
  batch: (body: { action: 'delete' | 'move' | 'rewrite' | 'tags'; ids: string[]; fallbackCategoryId?: string; template?: string; tags?: string[] }, unlocks?: readonly string[]) => navFetch<NavBatchResult>('/api/nav/links/batch', { method: 'POST', body, unlocks }),
  saveSettings: <K extends keyof NavSettings>(group: K, value: NavSettings[K]) => navFetch<{ value: NavSettings[K] }>(`/api/nav/settings/${group}`, { method: 'PUT', body: value }),
  backupConfig: () => navFetch<NavBackupConfigResponse>('/api/nav/webdav/config'),
  saveBackupConfig: (body: { url?: string; username?: string; password?: string; schedule?: string; retention?: number }) => navFetch<NavBackupConfigResponse>('/api/nav/webdav/config', { method: 'PUT', body }),
  webdavTest: (config?: { url?: string; username?: string; password?: string }) => navFetch<NavWebdavTestResponse>('/api/nav/webdav/test', { method: 'POST', body: config ?? {} }),
  webdavBackup: (body: { timestamped?: boolean }, unlocks?: readonly string[]) => navFetch<NavWebdavBackupResponse>('/api/nav/webdav/backup', { method: 'POST', body, unlocks }),
  webdavBackups: (config?: { url: string; username: string; password: string }) => config
    ? navFetch<NavWebdavBackupsResponse>('/api/nav/webdav/backups', { method: 'POST', body: config })
    : navFetch<NavWebdavBackupsResponse>('/api/nav/webdav/backups'),
  webdavRestore: (body: { filename?: string; url?: string; username?: string; password?: string }, unlocks?: readonly string[]) => navFetch<NavRestoreResponse>('/api/nav/webdav/restore', { method: 'POST', body, unlocks }),
  exportBackup: (unlocks?: readonly string[]) => navFetch<NavBackup>('/api/nav/backup', { unlocks }),
  exportBookmarkHtml: (unlocks?: readonly string[]) => navFetchText('/api/nav/export/bookmark-html', { unlocks }),
  restoreBackup: (body: NavBackup, unlocks?: readonly string[]) => navFetch<NavRestoreResponse>('/api/nav/backup/restore', { method: 'POST', body, unlocks }),
  webdavForget: () => navFetch<{ ok: true }>('/api/nav/webdav/forget', { method: 'POST' }),
  uploadIcon: (file: File) => {
    const form = new FormData()
    form.set('file', file)
    return navFetch<NavIconsResponse>('/api/nav/icons', { method: 'POST', formData: form })
  },
  captureIcon: (url: string) => navFetch<NavIconsResponse>('/api/nav/icons/capture', { method: 'POST', body: { url } }),
  probeIcon: (url: string) => navFetch<NavIconsResponse>('/api/nav/icons/probe', { method: 'POST', body: { url } }),
  deleteIcon: (id: string) => navFetch<{ ok: true }>(navIconPath(id), { method: 'DELETE' }),
  favicon: (domain: string) => navFetch<NavFaviconResponse>(`/api/nav/favicon?domain=${encodeURIComponent(domain)}`),
  cacheFavicon: (domain: string, icon: string) => navFetch<{ ok: true }>('/api/nav/favicon', { method: 'POST', body: { domain, icon } }),
  aiModels: () => navFetch<NavAiModelsResponse>('/api/nav/ai/models'),
  listApiTokens: () => navFetch<{ tokens: NavApiToken[] }>('/api/nav/tokens'),
  createApiToken: (name: string, options: { scope?: 'read' | 'read_write'; expiresAt?: number | null } = {}) => navFetch<NavApiTokenCreated>('/api/nav/tokens', { method: 'POST', body: { name, ...options } }),
  revokeApiToken: (id: string) => navFetch<{ ok: true }>(`/api/nav/tokens/${id}`, { method: 'DELETE' }),
  listCollections: (unlocks?: readonly string[]) => navFetch<{ collections: NavCollection[] }>('/api/nav/collections', { unlocks }),
  saveCollection: (body: Omit<NavCollection, 'id' | 'createdAt' | 'updatedAt'>, id?: string, unlocks?: readonly string[]) => navFetch<{ collection: NavCollection }>(id ? `/api/nav/collections/${id}` : '/api/nav/collections', { method: id ? 'PUT' : 'POST', body, unlocks }),
  deleteCollection: (id: string) => navFetch<{ ok: true }>(`/api/nav/collections/${id}`, { method: 'DELETE' }),
  archiveLink: (linkId: string, unlocks?: readonly string[]) => navFetch<{ archive: NavArchive }>('/api/nav/archive', { method: 'POST', body: { linkId }, unlocks }),
  readArchive: (linkId: string, unlocks?: readonly string[]) => navFetch<{ archive: NavArchive }>(`/api/nav/archive/${linkId}`, { unlocks }),
  addHighlight: (body: { linkId: string; quote: string; note?: string }, unlocks?: readonly string[]) => navFetch<{ highlight: NavHighlight }>('/api/nav/highlights', { method: 'POST', body, unlocks }),
  deleteHighlight: (id: string, unlocks?: readonly string[]) => navFetch<{ ok: true }>(`/api/nav/highlights/${id}`, { method: 'DELETE', unlocks }),
  fetchMetadata: (url: string) => navFetch<NavMetadataResponse>('/api/nav/metadata', { method: 'POST', body: { url } }),
  aiSuggest: (body: { title: string; url: string }) => navFetch<NavAiSuggestResponse>('/api/nav/ai/suggest', { method: 'POST', body }),
  check: (urls: string[], signal?: AbortSignal) => navFetch<NavCheckResponse>('/api/nav/check', { method: 'POST', body: { urls }, signal }),
}

/**
 * A stored category name, in the language the reader is reading in.
 *
 * The automatic folder is stored as `NAV_UNCATEGORIZED` precisely so this one lookup can translate it;
 * anything the reader typed themselves comes back unchanged.
 */
export function categoryDisplayName(name: string, kind?: NavCategoryKind): string {
  if (name === NAV_UNCATEGORIZED) return t('nav.uncategorized')
  if (kind === 'friends') return t('nav.category.friends')
  if (kind === 'friend_applications') return t('nav.category.friend_requests')
  return name
}

export function categoryOptions(categories: readonly NavCategory[]): { value: string; label: string }[] {
  const roots = categories.filter((category) => !category.parentId)
  const out: { value: string; label: string }[] = []
  for (const root of roots) {
    out.push({ value: root.id, label: categoryDisplayName(root.name, root.kind) })
    for (const child of categories.filter((category) => category.parentId === root.id)) {
      out.push({ value: child.id, label: `${categoryDisplayName(root.name, root.kind)} / ${categoryDisplayName(child.name, child.kind)}` })
    }
  }
  return out
}

export function isNavCheckLevel(value: string): value is NavCheckResult['level'] {
  return value === 'ok' || value === 'warning' || value === 'broken' || value === 'skipped'
}
