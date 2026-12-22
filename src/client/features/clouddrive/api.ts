import { CLIENT_HEADER } from '@shared/constants'
import type {
  CloudDriveBootstrap,
  CloudDriveEntry,
  CloudDriveListing,
  CloudDriveSortDirection,
  CloudDriveSortKey,
} from '@shared/clouddrive/model'
import type { CloudDrivePublicSettings, CloudDriveSettingsPatch } from '@shared/clouddrive/settings'

export class CloudDriveApiError extends Error {
  constructor(readonly code: string, message: string, readonly status: number) {
    super(message)
    this.name = 'CloudDriveApiError'
  }
}

let vaultUnlockToken: string | null = null

export function setVaultUnlockToken(token: string | null): void {
  vaultUnlockToken = token
}

export async function request<T>(path: string, init: RequestInit = {}, acceptFailureResult = false): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set(CLIENT_HEADER, '1')
  if (vaultUnlockToken) headers.set('X-CloudDrive-Vault-Unlock', vaultUnlockToken)
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  const response = await fetch(path, { ...init, headers, credentials: 'same-origin' })
  const type = response.headers.get('content-type') ?? ''
  const body = type.includes('application/json') ? await response.json().catch(() => null) : null
  if (!response.ok) {
    if (acceptFailureResult && body && typeof (body as { ok?: unknown }).ok === 'boolean') return body as T
    const error = body as { error?: { code?: string; message?: string } } | null
    throw new CloudDriveApiError(error?.error?.code ?? 'internal', error?.error?.message ?? response.statusText, response.status)
  }
  return body as T
}

function json(body: unknown): RequestInit {
  return { method: 'POST', body: JSON.stringify(body) }
}

export interface CloudDriveMetaView {
  mountId: string
  mountName: string
  mountPath: string
  path: string
  header: string
  footer: string
  hidePatterns: string[]
  hasPassword: boolean
  inheritHeader: boolean
  inheritFooter: boolean
  inheritHide: boolean
  inheritPassword: boolean
  createdAt: number
  updatedAt: number
}

export type CloudDriveAclRole = 'viewer' | 'commenter' | 'editor'

export interface CloudDriveAclGrant {
  granteeId: string
  username: string
  name: string
  role: CloudDriveAclRole
  expiresAt: number | null
  createdAt: number
}

export interface CloudDriveCommentAuthor {
  id: string
  username: string
  name: string
  avatarUrl: string
}

export interface CloudDriveCommentMention {
  userId: string
  username: string
  name: string
}

export interface CloudDriveComment {
  id: string
  fileId: string
  body: string
  author: CloudDriveCommentAuthor
  mentions: CloudDriveCommentMention[]
  createdAt: number
  canDelete: boolean
}

export interface CloudDriveCommentNotification {
  id: string
  type: 'clouddrive_comment_mention'
  recipientId: string
  commentId: string
  ownerId: string
  fileId: string
  createdAt: number
}

export interface CloudDriveCommentPerson {
  id: string
  username: string
  name: string
  avatarUrl: string
}

export interface CloudDriveSharedItem {
  ownerId: string
  ownerUsername: string
  ownerName: string
  fileId: string
  name: string
  path: string
  kind: 'file' | 'folder'
  size: number
  mime: string
  modifiedAt: number
  role: CloudDriveAclRole
  expiresAt: number | null
  sharedAt: number
}

export interface CloudDriveSharedEntry {
  ownerId: string
  fileId: string
  name: string
  path: string
  kind: 'file' | 'folder'
  size: number
  mime: string
  modifiedAt: number
}

export interface CloudDriveFileRequest {
  slug: string
  url: string
  name: string
  targetPath: string
  hasPassword: boolean
  expiresAt: number | null
  maxFiles: number
  maxBytes: number
  maxFileBytes: number
  receivedFiles: number
  receivedBytes: number
  isEnabled: boolean
  createdAt: number
  lastUploadAt: number | null
  revokedAt: number | null
}

export interface CloudDriveSyncTarget {
  id: string
  name: string
  localLabel: string
  mountId: string
  remotePath: string
  enabled: boolean
  lastSyncAt: number | null
  lastStatus: string | null
  lastError: string | null
  lastFileCount: number
  lastBytes: number
  createdAt: number
  updatedAt: number
}

export interface CloudDriveActivity {
  id: string
  action: string
  targetPath: string
  severity: 'info' | 'warning'
  detail: string
  createdAt: number
}

export interface CloudDriveSnapshot {
  id: string
  name: string
  mountId: string
  itemCount: number
  totalBytes: number
  createdAt: number
}

export interface CloudDriveBackupStatus {
  enabled: boolean
  intervalSec: number
  lastRunAt: number | null
  nextRunAfter: number | null
  note: string
}

export interface CloudDriveTransferResult {
  id: string
  ok: boolean
  error?: string
  toPath?: string
  sourceRetained?: boolean
  entry?: CloudDriveEntry
}

export interface CloudDriveTransferResponse {
  results: CloudDriveTransferResult[]
  taskId?: string
}

export interface CloudDriveExternalWriteResult {
  path: string
  skipped: boolean
}

export interface CloudDriveListParams {
  mountId?: string
  path?: string
  sort?: CloudDriveSortKey
  dir?: CloudDriveSortDirection
  cursor?: string | null
  limit?: number
  q?: string
  type?: string
  starred?: boolean
  tag?: string
}

export const clouddriveApi = {
  bootstrap: () => request<CloudDriveBootstrap>('/api/clouddrive/bootstrap'),

  list: (params: CloudDriveListParams) => {
    const search = new URLSearchParams()
    if (params.mountId) search.set('mount', params.mountId)
    if (params.path) search.set('path', params.path)
    if (params.sort) search.set('sort', params.sort)
    if (params.dir) search.set('dir', params.dir)
    if (params.cursor) search.set('cursor', params.cursor)
    if (params.limit) search.set('limit', String(params.limit))
    if (params.q) search.set('q', params.q)
    if (params.type) search.set('type', params.type)
    if (params.starred) search.set('starred', '1')
    if (params.tag) search.set('tag', params.tag)
    return request<CloudDriveListing>(`/api/clouddrive/files?${search.toString()}`)
  },

  entry: (id: string) => request<{
    entry: CloudDriveEntry
    parts?: { partNumber: number; mountId: string; size: number; etag: string | null }[]
  }>(`/api/clouddrive/files/${encodeURIComponent(id)}`),
  mkdir: (body: { mountId: string; parentPath: string; name: string; conflict?: 'reuse' }) => request<{ entry: CloudDriveEntry }>('/api/clouddrive/folders', json(body)),
  createFile: (body: { mountId: string; parentPath: string; name: string }) => request<{ entry: CloudDriveEntry }>('/api/clouddrive/files', json(body)),
  patch: (id: string, body: { name?: string; starred?: boolean; color?: string | null; note?: string; hidePatterns?: string[] }) => request<{ entry: CloudDriveEntry }>(`/api/clouddrive/files/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  view: (id: string) => request<{ ok: true }>(`/api/clouddrive/files/${encodeURIComponent(id)}/view`, { method: 'POST', body: '{}' }),
  move: (body: { ids: string[]; mountId?: string; toMountId?: string; toPath: string; conflict?: 'rename' | 'overwrite' | 'skip' }) => request<CloudDriveTransferResponse>('/api/clouddrive/files/move', json(body)),
  copy: (body: { ids: string[]; mountId?: string; toMountId?: string; toPath: string; conflict?: 'rename' | 'overwrite' | 'skip' }) => request<CloudDriveTransferResponse>('/api/clouddrive/files/copy', json(body)),
  remove: (ids: string[]) => request<{ deleted: number; taskId?: string }>('/api/clouddrive/files', { method: 'DELETE', body: JSON.stringify({ ids }) }),
  trash: (mountId: string, cursor?: string | null) => request<CloudDriveListing>(`/api/clouddrive/trash?${new URLSearchParams({ mount: mountId, ...(cursor ? { cursor } : {}) }).toString()}`),
  restore: (ids: string[], mountId: string) => request<CloudDriveTransferResponse>('/api/clouddrive/files/restore', json({ ids, mountId })),
  purge: (body: { ids?: string[]; all?: boolean; mountId?: string }) => request<{ deleted: number; failed: number; taskId?: string }>('/api/clouddrive/files/purge', { method: 'DELETE', body: JSON.stringify(body) }),
  search: (params: { q: string; mountId?: string; scope?: 'drive' | 'all'; type?: string; starred?: boolean; cursor?: string | null; limit?: number }) => {
    const search = new URLSearchParams({ q: params.q })
    if (params.mountId) search.set('mount', params.mountId)
    if (params.scope === 'all') search.set('scope', 'all')
    if (params.type) search.set('type', params.type)
    if (params.starred) search.set('starred', '1')
    if (params.cursor) search.set('cursor', params.cursor)
    if (params.limit) search.set('limit', String(params.limit))
    return request<{ files: CloudDriveEntry[]; cursor: string | null; total: number | null; indexedMountIds?: string[]; skippedMounts?: string[] }>(`/api/clouddrive/search?${search.toString()}`)
  },
  recent: (kind: 'viewed' | 'uploaded' | 'starred', cursor?: string | null) => request<{ files: CloudDriveEntry[]; cursor: string | null }>(`/api/clouddrive/recent?${new URLSearchParams({ kind, ...(cursor ? { cursor } : {}) }).toString()}`),
  album: (params: { cursor?: string | null; kind?: 'images' | 'videos' | 'all' } = {}) => request<{ groups: { month: string; files: CloudDriveEntry[] }[]; cursor: string | null }>(`/api/clouddrive/album?${new URLSearchParams({
    ...(params.cursor ? { cursor: params.cursor } : {}),
    ...(params.kind && params.kind !== 'images' ? { kind: params.kind } : {}),
  }).toString()}`),

  uploadSession: (id: string) => request<{ session: {
    id: string
    mountId: string
    path: string
    name: string
    mime: string
    size: number
    strategy: string
    partSize: number
    totalParts: number
    uploadedParts: number[]
    expiresAt: number
  } }>(`/api/clouddrive/uploads/${encodeURIComponent(id)}`),

  uploadSessions: () => request<{ sessions: {
    id: string
    mountId: string
    entryPath: string
    name: string
    mime: string
    size: number
    strategy: string
    partSize: number
    totalParts: number
    partsUploaded: number
    bytesUploaded: number
    expiresAt: number
  }[] }>(`/api/clouddrive/uploads`),

  initUpload: (body: { mountId: string; parentPath: string; name: string; size: number; mime: string; conflict?: string; sha256?: string }) => request<{
    session?: { id: string; strategy: string; partSize: number; totalParts: number; uploadedParts?: number }
    entryPath: string
    skipped?: boolean
    deduped?: boolean
    existing?: CloudDriveEntry
  }>('/api/clouddrive/uploads', json(body)),
  uploadUrl: (body: { url: string; parentPath: string; name?: string; conflict?: string }) => request<{
    taskId?: string
    sessionId?: string
    entryPath?: string
    strategy?: string
    skipped?: boolean
    existing?: CloudDriveEntry
  }>('/api/clouddrive/uploads/url', json(body)),
  completeUpload: (id: string) => request<{ entry?: CloudDriveEntry; skipped?: boolean; existing?: CloudDriveEntry; entryPath?: string }>(`/api/clouddrive/uploads/${encodeURIComponent(id)}/complete`, json({})),
  abortUpload: (id: string) => request<{ ok: true }>(`/api/clouddrive/uploads/${encodeURIComponent(id)}/abort`, json({})),

  contentUrl: (id: string, download = false, version?: number | string) => `/api/clouddrive/files/${encodeURIComponent(id)}/content?${new URLSearchParams({ ...(download ? { download: '1' } : {}), ...(version !== undefined ? { v: String(version) } : {}) }).toString()}`,
  versionContentUrl: (id: string, version: number, download = false) => `/api/clouddrive/files/${encodeURIComponent(id)}/versions/${version}/content${download ? '?download=1' : ''}`,
  folderSize: (id: string) => request<{ bytes: number; truncated: boolean }>(`/api/clouddrive/files/${encodeURIComponent(id)}/folder-size`),
  externalUpload: async (mountId: string, path: string, file: File, conflict: 'rename' | 'overwrite' | 'skip' = 'rename'): Promise<CloudDriveExternalWriteResult> => {
    const headers = new Headers({ [CLIENT_HEADER]: '1', 'Content-Type': file.type || 'application/octet-stream' })
    const response = await fetch(`/api/clouddrive/external/${encodeURIComponent(mountId)}/upload?${new URLSearchParams({ path, conflict }).toString()}`, {
      method: 'POST', headers, body: file, credentials: 'same-origin',
    })
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: { code?: string; message?: string } } | null
      throw new CloudDriveApiError(body?.error?.code ?? 'internal', body?.error?.message ?? response.statusText, response.status)
    }
    return await response.json() as CloudDriveExternalWriteResult
  },
  externalMkdir: (mountId: string, path: string) => request<{ ok: true }>(`/api/clouddrive/external/${encodeURIComponent(mountId)}/folders`, json({ path })),
  externalMove: (mountId: string, from: string, to: string, conflict: 'rename' | 'overwrite' | 'skip' = 'rename') => request<CloudDriveExternalWriteResult & { from: string; to: string }>(`/api/clouddrive/external/${encodeURIComponent(mountId)}/move`, json({ from, to, conflict })),
  externalDelete: (mountId: string, paths: string[]) => request<{ deleted: number; failed: number }>(`/api/clouddrive/external/${encodeURIComponent(mountId)}/files`, { method: 'DELETE', body: JSON.stringify({ paths }) }),
  thumbnailUrl: (id: string, width = 320, version?: number | string) => `/api/clouddrive/files/${encodeURIComponent(id)}/thumbnail?${new URLSearchParams({ w: String(width), ...(version !== undefined ? { v: String(version) } : {}) }).toString()}`,
  zipUrl: (params: { mountId: string; path: string }) => `/api/clouddrive/download/zip?${new URLSearchParams({ mount: params.mountId, path: params.path }).toString()}`,

  tasks: () => request<{ tasks: { id: string; type: string; status: string; payload: Record<string, unknown>; progress: Record<string, unknown>; error: string | null; createdAt: number; startedAt: number | null; finishedAt: number | null }[] }>('/api/clouddrive/tasks'),
  cancelTask: (id: string) => request<{ ok: true }>(`/api/clouddrive/tasks/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: '{}' }),

  clipboard: () => request<{ clipboard: { mode: 'copy' | 'cut'; mountId: string; sourcePath: string; ids: string[]; updatedAt: number } | null }>('/api/clouddrive/clipboard'),
  setClipboard: (body: { mode: 'copy' | 'cut'; mountId: string; sourcePath: string; ids: string[] }) => request<{ clipboard: { mode: 'copy' | 'cut'; mountId: string; sourcePath: string; ids: string[]; updatedAt: number } }>('/api/clouddrive/clipboard', { method: 'PUT', body: JSON.stringify(body) }),
  clearClipboard: () => request<{ ok: true }>('/api/clouddrive/clipboard', { method: 'DELETE' }),

  requests: () => request<{ requests: CloudDriveFileRequest[] }>('/api/clouddrive/requests'),
  aclGrants: (fileId: string, cursor?: string | null) => request<{ grants: CloudDriveAclGrant[]; cursor: string | null }>(`/api/clouddrive/acl/grants?${new URLSearchParams({ fileId, ...(cursor ? { cursor } : {}) }).toString()}`),
  addAclGrant: (fileId: string, username: string, role: CloudDriveAclRole = 'viewer', expiresAt: number | null = null) => request<{ grant: CloudDriveAclGrant }>('/api/clouddrive/acl/grants', json({ fileId, username, role, expiresAt })),
  patchAclGrant: (fileId: string, granteeId: string, body: { role?: CloudDriveAclRole; expiresAt?: number | null }) => request<{ grant: CloudDriveAclGrant }>('/api/clouddrive/acl/grants', { method: 'PATCH', body: JSON.stringify({ fileId, granteeId, ...body }) }),
  removeAclGrant: (fileId: string, granteeId: string) => request<{ ok: true }>('/api/clouddrive/acl/grants', { method: 'DELETE', body: JSON.stringify({ fileId, granteeId }) }),
  comments: (ownerId: string, fileId: string) => request<{ comments: CloudDriveComment[] }>(`/api/clouddrive/files/${encodeURIComponent(fileId)}/comments?${new URLSearchParams({ ownerId }).toString()}`),
  createComment: (ownerId: string, fileId: string, body: string) => request<{ comment: CloudDriveComment; notifications: CloudDriveCommentNotification[] }>(`/api/clouddrive/files/${encodeURIComponent(fileId)}/comments?${new URLSearchParams({ ownerId }).toString()}`, { method: 'POST', body: JSON.stringify({ body }) }),
  deleteComment: (ownerId: string, fileId: string, commentId: string) => request<{ ok: true }>(`/api/clouddrive/files/${encodeURIComponent(fileId)}/comments/${encodeURIComponent(commentId)}?${new URLSearchParams({ ownerId }).toString()}`, { method: 'DELETE' }),
  commentPeople: (ownerId: string, fileId: string, q = '') => request<{ users: CloudDriveCommentPerson[] }>(`/api/clouddrive/files/${encodeURIComponent(fileId)}/comments/people?${new URLSearchParams({ ownerId, q }).toString()}`),
  sharedWithMe: (cursor?: string | null) => request<{ shared: CloudDriveSharedItem[]; cursor: string | null }>(`/api/clouddrive/acl/shared?${new URLSearchParams(cursor ? { cursor } : {}).toString()}`),
  sharedList: (ownerId: string, fileId: string, path: string, cursor?: string | null) => request<{ ownerId: string; path: string; entries: CloudDriveSharedEntry[]; cursor: string | null }>(`/api/clouddrive/acl/shared/${encodeURIComponent(ownerId)}/${encodeURIComponent(fileId)}/list?${new URLSearchParams({ path, ...(cursor ? { cursor } : {}) }).toString()}`),
  saveShared: (body: { ownerId: string; fileId: string; toPath?: string }) => request<{ saved: number; entry: CloudDriveEntry }>('/api/clouddrive/acl/save', json(body)),
  createSharedFolder: (ownerId: string, folderId: string, name: string) => request<{ entry: CloudDriveEntry }>(`/api/clouddrive/acl/shared/${encodeURIComponent(ownerId)}/${encodeURIComponent(folderId)}/folders`, json({ name })),
  createSharedFile: (ownerId: string, folderId: string, name: string) => request<{ entry: CloudDriveEntry }>(`/api/clouddrive/acl/shared/${encodeURIComponent(ownerId)}/${encodeURIComponent(folderId)}/files`, json({ name })),
  patchShared: (ownerId: string, fileId: string, body: { name?: string; note?: string; hidePatterns?: string[] }) => request<{ entry: CloudDriveEntry }>(`/api/clouddrive/acl/shared/${encodeURIComponent(ownerId)}/${encodeURIComponent(fileId)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  sharedContentUrl: (ownerId: string, fileId: string, download = false, version?: number | string) => `/api/clouddrive/acl/shared/${encodeURIComponent(ownerId)}/${encodeURIComponent(fileId)}/content?${new URLSearchParams({ ...(download ? { download: '1' } : {}), ...(version !== undefined ? { v: String(version) } : {}) }).toString()}`,
  createRequest: (body: { name: string; targetPath: string; password?: string; expiresAt?: number | null; maxFiles?: number; maxBytes?: number; maxFileBytes?: number }) => request<{ request: CloudDriveFileRequest }>('/api/clouddrive/requests', json(body)),
  patchRequest: (slug: string, body: { password?: string; expiresAt?: number | null; isEnabled?: boolean }) => request<{ request: CloudDriveFileRequest }>(`/api/clouddrive/requests/${encodeURIComponent(slug)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  revokeRequest: (slug: string) => request<{ ok: true }>(`/api/clouddrive/requests/${encodeURIComponent(slug)}`, { method: 'DELETE' }),

  syncTargets: () => request<{ targets: CloudDriveSyncTarget[] }>('/api/clouddrive/sync/targets'),
  createSyncTarget: (body: { name: string; localLabel?: string; mountId?: string; remotePath: string }) => request<{ target: CloudDriveSyncTarget }>('/api/clouddrive/sync/targets', json(body)),
  patchSyncTarget: (id: string, body: { name?: string; localLabel?: string; remotePath?: string; enabled?: boolean }) => request<{ target: CloudDriveSyncTarget }>(`/api/clouddrive/sync/targets/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteSyncTarget: (id: string) => request<{ ok: true }>(`/api/clouddrive/sync/targets/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  prepareSync: (id: string) => request<{ snapshot: CloudDriveSnapshot }>(`/api/clouddrive/sync/targets/${encodeURIComponent(id)}/prepare`, json({})),
  reportSync: (id: string, body: { status: 'success' | 'error'; files: number; bytes: number; error?: string }) => request<{ target: CloudDriveSyncTarget }>(`/api/clouddrive/sync/targets/${encodeURIComponent(id)}/report`, json(body)),
  listRemote: (params: { mountId: string; path: string }) => request<{ base: string; truncated: boolean; entries: { path: string; kind: 'file' | 'folder'; size: number; modifiedAt: number }[] }>(`/api/clouddrive/sync/remote?${new URLSearchParams(params).toString()}`),

  activities: (alerts = false) => request<{ activities: { id: string; action: string; target_path: string; severity: 'info' | 'warning'; detail: string; created_at: number }[]; cursor: string | null; alerts: number }>(`/api/clouddrive/activity${alerts ? '?alerts=1' : ''}`),
  snapshots: () => request<{ snapshots: CloudDriveSnapshot[] }>('/api/clouddrive/snapshots'),
  createSnapshot: (name: string) => request<{ snapshot: CloudDriveSnapshot }>('/api/clouddrive/snapshots', json({ name })),
  restoreSnapshot: (id: string) => request<{ restored: number; skipped: number; results: { id: string; ok: boolean; error?: string }[] }>(`/api/clouddrive/snapshots/${encodeURIComponent(id)}/restore`, json({})),
  deleteSnapshot: (id: string) => request<{ ok: boolean }>(`/api/clouddrive/snapshots/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  backupStatus: () => request<{ backup: CloudDriveBackupStatus }>('/api/clouddrive/backups/status'),
  updateBackupSchedule: (body: { enabled: boolean; intervalSec: number }) => request<{ ok: true }>('/api/clouddrive/backups/schedule', { method: 'PATCH', body: JSON.stringify(body) }),
  runBackup: () => request<{ snapshot: CloudDriveSnapshot }>('/api/clouddrive/backups/run', json({})),
  unlockVault: (body: { mountId: string; path: string; password: string; currentPassword: string }) => request<{ ok: true; token: string; expiresAt: number }>('/api/clouddrive/vault/unlock', json(body)),
  lockVault: (body: { mountId: string; path: string }) => request<{ ok: true }>('/api/clouddrive/vault/lock', json(body)),
  createVault: (body: { mountId: string; path: string; password: string; currentPassword: string }) => request<{ ok: true }>('/api/clouddrive/vault', { method: 'PUT', body: JSON.stringify(body) }),
  deleteVault: (body: { mountId: string; path: string; currentPassword: string }) => request<{ ok: true }>('/api/clouddrive/vault', { method: 'DELETE', body: JSON.stringify(body) }),

  versions: (id: string) => request<{ versions: { version: number; size: number; mime: string; createdAt: number }[] }>(`/api/clouddrive/files/${encodeURIComponent(id)}/versions`),
  restoreVersion: (id: string, version: number) => request<{ entry: CloudDriveEntry }>(`/api/clouddrive/files/${encodeURIComponent(id)}/versions/${version}/restore`, { method: 'POST', body: '{}' }),
  deleteVersion: (id: string, version: number) => request<{ ok: true }>(`/api/clouddrive/files/${encodeURIComponent(id)}/versions/${version}`, { method: 'DELETE' }),

  tags: () => request<{ tags: { name: string; color: string; count: number }[] }>('/api/clouddrive/tags'),
  addTag: (id: string, body: { tag: string; color: string }) => request<{ entry: CloudDriveEntry }>(`/api/clouddrive/files/${encodeURIComponent(id)}/tags`, json(body)),
  removeTag: (id: string, tag: string) => request<{ entry: CloudDriveEntry }>(`/api/clouddrive/files/${encodeURIComponent(id)}/tags/${encodeURIComponent(tag)}`, { method: 'DELETE' }),

  mounts: () => request<{ mounts: { id: string; storageId: string; name: string; mountPath: string; readOnly: boolean; cacheTtl: number; signExpires: number | null; sortOrder: number; enabled: boolean; remark: string; folderSummary: boolean; webProxy: boolean; webdavPolicy: string; createdAt: number }[] }>('/api/clouddrive/mounts'),
  createMount: (body: unknown) => request<{ mount: unknown }>('/api/clouddrive/mounts', json(body)),
  patchMount: (id: string, body: unknown) => request<{ mount: unknown }>(`/api/clouddrive/mounts/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteMount: (id: string) => request<{ ok: true }>(`/api/clouddrive/mounts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testMount: (id: string) => request<{ ok: boolean; message: string }>(`/api/clouddrive/mounts/${encodeURIComponent(id)}/test`, { method: 'POST', body: '{}' }, true),
  storages: () => request<{ storages: { id: string; name: string; type: string; config: Record<string, unknown>; status: string; isDefault: boolean; hasCredentials: boolean; defaultPath: string; readQuota: boolean; apiKeyVisible: boolean; usedBytes: number; lastTestAt: number | null; lastTestStatus: string | null; lastUsedAt: number | null; createdAt: number }[] }>('/api/clouddrive/storages'),
  oauthStart: (driver: string, storageId: string) => request<{ url: string; redirectUri: string; callbackPath: string }>(`/api/clouddrive/oauth/${encodeURIComponent(driver)}/start?storageId=${encodeURIComponent(storageId)}`),
  createStorage: (body: unknown) => request<{ storage: unknown }>('/api/clouddrive/storages', json(body)),
  storageAction: (id: string, action: string, payload: Record<string, unknown> = {}) => request<{ ok: true; verificationId?: string }>(`/api/clouddrive/storages/${encodeURIComponent(id)}/action`, json({ action, ...payload })),
  patchStorage: (id: string, body: unknown) => request<{ storage: unknown }>(`/api/clouddrive/storages/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteStorage: (id: string) => request<{ ok: true }>(`/api/clouddrive/storages/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  defaultStorage: (id: string) => request<{ ok: true }>(`/api/clouddrive/storages/${encodeURIComponent(id)}/default`, { method: 'POST', body: '{}' }),
  testStorage: (id: string) => request<{ ok: boolean; message: string; quota?: { used: number; total: number | null } }>(`/api/clouddrive/storages/${encodeURIComponent(id)}/test`, { method: 'POST', body: '{}' }, true),

  capacity: () => request<{ used: number; trashBytes: number; quota: number | null; mounts: unknown[] }>('/api/clouddrive/capacity'),
  metaList: () => request<{ meta: CloudDriveMetaView[] }>('/api/clouddrive/meta'),
  metaUpsert: (body: unknown) => request<{ meta: CloudDriveMetaView | null }>('/api/clouddrive/meta', { method: 'PUT', body: JSON.stringify(body) }),
  metaDelete: (body: { mountId: string; path: string }) => request<{ ok: boolean }>('/api/clouddrive/meta', { method: 'DELETE', body: JSON.stringify(body) }),
  metaUnlock: (body: { mountId: string; path: string; password: string }) => request<{ ok: true; path: string }>('/api/clouddrive/meta/unlock', json(body)),
  settings: () => request<{ settings: CloudDrivePublicSettings }>('/api/clouddrive/settings'),
  patchSettings: (patch: CloudDriveSettingsPatch) => request<{ settings: CloudDrivePublicSettings }>('/api/clouddrive/settings', { method: 'PATCH', body: JSON.stringify(patch) }),

  keys: () => request<{ keys: { id: string; name: string; prefix: string; scopes: string[]; pathPrefix: string; expiresAt: number | null; lastUsedAt: number | null; createdAt: number }[] }>('/api/clouddrive/api-keys'),
  createKey: (body: { name: string; scopes: string[]; pathPrefix?: string; expiresAt?: number | null }) => request<{ key: unknown; token: string }>('/api/clouddrive/api-keys', json(body)),
  revokeKey: (id: string) => request<{ ok: true }>(`/api/clouddrive/api-keys/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  shares: (cursor?: string | null) => request<{ shares: unknown[]; cursor: string | null }>(`/api/clouddrive/shares?${new URLSearchParams(cursor ? { cursor } : {}).toString()}`),
  createShare: (body: unknown) => request<{ share: { slug: string; url: string } }>('/api/clouddrive/shares', json(body)),
  patchShare: (slug: string, body: unknown) => request<{ share: unknown }>(`/api/clouddrive/shares/${encodeURIComponent(slug)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  revokeShare: (slug: string) => request<{ ok: true }>(`/api/clouddrive/shares/${encodeURIComponent(slug)}`, { method: 'DELETE' }),
  shareStats: (slug: string) => request<{ days: { date: string; views: number; downloads: number; bytes: number }[]; visitors: number }>(`/api/clouddrive/shares/${encodeURIComponent(slug)}/stats`),
}

export function contentUrlFor(entry: Pick<CloudDriveEntry, 'id' | 'modifiedAt'>, download = false): string {
  return clouddriveApi.contentUrl(entry.id, download, entry.modifiedAt)
}

export function thumbnailUrlFor(entry: Pick<CloudDriveEntry, 'id' | 'modifiedAt'>, width = 320): string {
  return clouddriveApi.thumbnailUrl(entry.id, width, entry.modifiedAt)
}

export function cloudDriveErrorKey(error: unknown): string {
  if (error instanceof CloudDriveApiError) return `clouddrive.error.${error.code.replace(/^clouddrive_/, '')}`
  if (error instanceof Error && error.message === 'invalid_path') return 'clouddrive.error.path_invalid'
  return 'clouddrive.error.internal'
}
