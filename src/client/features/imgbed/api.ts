import type {
  ImgbedChannel,
  ImgbedFile,
  ImgbedListResult,
  ImgbedTagColor,
  ImgbedTokenScope,
} from '@shared/imgbed/model'
import type { ImgbedPageSettings, ImgbedUploadSettings } from '@shared/imgbed/settings'
import { CLIENT_HEADER } from '@shared/constants'
import { IMGBED_SINGLE_UPLOAD_MAX_MB } from '@shared/imgbed/model'
import type { MessageKey } from '@shared/locales/en-US'
import { ApiError, request, routeApiError } from '../../lib/api'
import { t } from '../../lib/i18n'

export interface ImgbedConfigResponse {
  page: ImgbedPageSettings
  upload: Pick<ImgbedUploadSettings, 'maxFileSizeMB' | 'chunkThresholdMB' | 'partSizeMB' | 'allowedFileTypes' | 'stripMetadata' | 'watermark' | 'guestUpload' | 'loadBalance'>
  channels: { id: string; type: string; name: string; fixed: boolean; publicUrl?: string }[]
  user: { id: string; role: string | null }
}

export interface ImgbedChannelResponse extends ImgbedChannel {
  hasPassword?: boolean
  hasToken?: boolean
}

export interface ImgbedToken {
  id: string
  name: string
  prefix: string
  scopes: ImgbedTokenScope[]
  expiresAt: number | null
  autoDelete: boolean
  owner: string
  createdAt: number
  lastUsedAt: number | null
}

export interface ImgbedShare {
  id: string
  fileId: string
  hasPassword: boolean
  expiresAt: number | null
  revokedAt: number | null
  createdAt: number
}

export interface ImgbedAlbum {
  id: string
  name: string
  description: string
  coverFileId: string | null
  fileCount: number
  hasPublicShare: boolean
  shareHasPassword: boolean
  shareExpiresAt: number | null
  createdAt: number
  updatedAt: number
}

export interface ImgbedAlbumDetail {
  album: ImgbedAlbum
  files: ImgbedFile[]
}

export interface ImgbedGuestClaim {
  tokenPrefix: string
  folder: string
  quotaBytes: number
  expiresAt: number
  createdAt: number
  status: 'active' | 'expired' | 'revoked'
  usedBytes: number
  reservedBytes: number
  uploadedFiles: number
}

export interface ImgbedGuestClaimSession {
  folder: string
  quotaBytes: number
  expiresAt: number
  sessionExpiresAt: number
}

export interface ImgbedStatsResponse {
  totalFiles: number
  totalBytes: number
  totalViews: number
  totalBandwidthBytes: number
  popularFiles: { id: string; fileName: string; sizeBytes: number; viewCount: number; bandwidthBytes: number }[]
  topBandwidthFiles: { id: string; fileName: string; sizeBytes: number; viewCount: number; bandwidthBytes: number }[]
  categoryStats: Record<string, number>
  accessStats: { normal: number; blocked: number }
  labelStats: Record<string, number>
  oldestAt: number | null
  newestAt: number | null
  lastUpdated: number | null
  uploadTrend: {
    labels: string[]
    total: number[]
    range: { startDate: string; endDate: string } | null
    groupBy: {
      category: { series: { name: string; total: number; data: number[] }[]; limited: boolean }
      directory: { series: { name: string; total: number; data: number[] }[]; limited: boolean }
    }
  }
}

export interface ImgbedSidebarResponse {
  counts: { all: number; favorite: number; pinned: number; images: number; videos: number; audios: number; other: number }
  channels: { channel: string; channelName: string; channelId: string; count: number }[]
  tags: { tag: string; count: number }[]
  activity: { date: string; count: number }[]
}

export function imgbedSidebar(tz: number, days = 120): Promise<ImgbedSidebarResponse> {
  return imgbedApi(`/api/imgbed/manage/sidebar${imgbedQuery({ tz, days })}`)
}

export async function imgbedSetFlags(ids: string[], flags: { favorite?: boolean; pinned?: boolean }): Promise<{ ok: boolean; updated: number; results: { id: string; ok: boolean }[] }> {
  return imgbedApi('/api/imgbed/manage/files/flags', { method: 'POST', body: { ids, ...flags } })
}

export function imgbedQuery(params: Record<string, string | number | boolean | string[] | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '' || value === false) continue
    search.set(key, Array.isArray(value) ? value.join(',') : String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ''
}

const IMGBED_ERROR_KEYS: Record<string, MessageKey> = {
  file_too_large: 'imgbed.error.file_too_large',
  quota_exceeded: 'imgbed.error.guest_quota',
  remote_too_large: 'imgbed.error.remote_too_large',
  invalid_file_type: 'imgbed.error.invalid_file_type',
  invalid_external_url: 'imgbed.error.external_url',
  password_length: 'imgbed.error.password_length',
  size_mismatch: 'imgbed.error.size_mismatch',
  too_many_attempts: 'imgbed.error.rate_limited',
  no_channel: 'imgbed.error.no_channel',
  moderation_unavailable: 'imgbed.error.moderation',
}

export function imgbedApi<T>(path: string, options: Parameters<typeof request>[1] = {}): Promise<T> {
  return request<T>(path, options).catch((error: unknown) => {
    if (!(error instanceof ApiError)) throw error
    const key = IMGBED_ERROR_KEYS[error.code]
    if (!key) throw error
    throw new ApiError(error.status, error.code, t(key), error.details, error.serverMessage, error.retryAfterMs)
  })
}

function uploadRequest(file: File, folder: string, nameType: string, channel: string, channelName: string, onProgress: (percent: number) => void, signal?: AbortSignal): Promise<{ src: string; url?: string; publicUrl?: string; id?: string; channel?: string; channelName?: string }[]> {
  const form = new FormData()
  form.append('file', file)
  const query = imgbedQuery({ uploadFolder: folder, uploadNameType: nameType, uploadChannel: channel, channelName })
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `/api/imgbed/upload${query}`)
    xhr.setRequestHeader(CLIENT_HEADER, '1')
    xhr.responseType = 'json'
    xhr.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100)) }
    xhr.onload = () => {
      const body = xhr.response as { error?: { code?: string; message?: string } } | unknown[] | null
      if (xhr.status >= 200 && xhr.status < 300) resolve(body as { src: string }[])
      else {
        const failure = (body as { error?: { code?: string; message?: string } } | null)?.error
        const parsed = routeApiError(xhr.status, body)
        const retryAfter = xhr.getResponseHeader('Retry-After')
        const retryAfterMs = retryAfter === null ? undefined : Number.isFinite(Number(retryAfter)) ? Number(retryAfter) * 1000 : Math.max(0, Date.parse(retryAfter) - Date.now())
        reject(new ApiError(xhr.status, failure?.code ?? 'UPLOAD_FAILED', failure?.message ?? `Upload failed (${xhr.status})`, parsed.details, parsed.serverMessage, retryAfterMs !== undefined && Number.isFinite(retryAfterMs) ? retryAfterMs : undefined))
      }
    }
    xhr.onerror = () => reject(new Error('Upload failed'))
    xhr.onabort = () => reject(new DOMException('Aborted', 'AbortError'))
    if (signal) signal.addEventListener('abort', () => xhr.abort(), { once: true })
    xhr.send(form)
  })
}

const UPLOAD_SESSION_KEY = 'imgbed.upload.sessions.v1'

type UploadSessionStatus = 'uploading' | 'interrupted' | 'expired' | 'forbidden' | 'mismatch' | 'failed'

interface StoredUploadSession {
  uploadId: string
  fileName: string
  size: number
  lastModified: number
  folder: string
  nameType: string
  channel: string
  channelName: string
  uploadedParts: number[]
  status: UploadSessionStatus
  resumeToken?: string
  lastError?: string
}

export class ImgbedUploadError extends ApiError {
  constructor(error: ApiError, readonly uploadId: string, readonly resumable: boolean) {
    super(error.status, error.code, error.message, error.details, error.serverMessage, error.retryAfterMs)
    this.name = 'ImgbedUploadError'
  }
}

function readUploadSessions(): StoredUploadSession[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(UPLOAD_SESSION_KEY) || '[]') as unknown
    return Array.isArray(parsed) ? parsed.filter((entry): entry is StoredUploadSession => Boolean(entry && typeof entry === 'object' && 'uploadId' in entry && 'fileName' in entry && 'size' in entry)) : []
  } catch (error) {
    console.warn('[inkstone] Image bed upload sessions could not be read', error)
    return []
  }
}

function saveUploadSession(session: StoredUploadSession): void {
  const sessions = readUploadSessions().filter((entry) => entry.uploadId !== session.uploadId)
  localStorage.setItem(UPLOAD_SESSION_KEY, JSON.stringify([session, ...sessions].slice(0, 20)))
}

function removeUploadSession(uploadId: string): void {
  localStorage.setItem(UPLOAD_SESSION_KEY, JSON.stringify(readUploadSessions().filter((entry) => entry.uploadId !== uploadId)))
}

export function listImgbedUploadSessions(): ReadonlyArray<Readonly<StoredUploadSession>> {
  return readUploadSessions()
}

export function findImgbedUploadSession(file: File, folder: string, nameType: string, channel: string, channelName: string): string | undefined {
  return readUploadSessions().find((entry) => entry.fileName === file.name && entry.size === file.size && entry.lastModified === file.lastModified
    && entry.folder === folder && entry.nameType === nameType && entry.channel === channel && entry.channelName === channelName
    && !['expired', 'forbidden', 'mismatch', 'failed'].includes(entry.status))?.uploadId
}

export async function cancelImgbedUpload(uploadId: string): Promise<void> {
  const resumeToken = readUploadSessions().find((entry) => entry.uploadId === uploadId)?.resumeToken
  try {
    await imgbedApi(`/api/imgbed/uploads/${encodeURIComponent(uploadId)}${imgbedQuery({ resumeToken })}`, { method: 'DELETE' })
    removeUploadSession(uploadId)
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 410)) removeUploadSession(uploadId)
    throw error
  }
}

export function imgbedUpload(
  file: File,
  folder: string,
  nameType: string,
  channel: string,
  channelName: string,
  onProgress: (percent: number) => void,
  signal?: AbortSignal,
  chunkThresholdMB = 20,
  resumeId?: string,
): Promise<{ src: string; url?: string; publicUrl?: string; id?: string; channel?: string; channelName?: string }[]> {
  if (file.size > chunkThresholdMB * 1024 * 1024) return imgbedChunkedUpload(file, folder, nameType, channel, channelName, onProgress, signal, resumeId ?? findImgbedUploadSession(file, folder, nameType, channel, channelName))
  return uploadRequest(file, folder, nameType, channel, channelName, onProgress, signal)
}

async function imgbedChunkedUpload(
  file: File,
  folder: string,
  nameType: string,
  channel: string,
  channelName: string,
  onProgress: (percent: number) => void,
  signal?: AbortSignal,
  resumeId?: string,
): Promise<{ src: string; url?: string; publicUrl?: string; id?: string }[]> {
  let init: { mode?: string; uploadId?: string; partSize?: number; totalParts?: number; fileName?: string; size?: number; uploadedParts?: number[]; folder?: string; nameType?: string; channel?: string; channelName?: string; resumeToken?: string }
  const resumedSession = resumeId ? readUploadSessions().find((entry) => entry.uploadId === resumeId) : undefined
  if (resumeId) {
    try {
      init = await imgbedApi(`/api/imgbed/uploads/${encodeURIComponent(resumeId)}${imgbedQuery({ resumeToken: resumedSession?.resumeToken })}`)
    } catch (error) {
      const status = error instanceof ApiError ? error.status : 0
      const expired = status === 404 || status === 410 || (error instanceof ApiError && ['upload_session_expired', 'upload_session_failed'].includes(error.code))
        || (error instanceof Error && /expired/i.test(error.message))
      const existing = readUploadSessions().find((entry) => entry.uploadId === resumeId)
      if (expired) removeUploadSession(resumeId)
      else if (existing) saveUploadSession({
        ...existing,
        status: status === 401 || status === 403 ? 'forbidden' : 'interrupted',
        lastError: error instanceof Error ? error.message : String(error),
      })
      throw error instanceof ApiError ? new ImgbedUploadError(error, resumeId, false) : error
    }
    if (init.fileName !== file.name || init.size !== file.size || init.folder !== folder || init.nameType !== nameType || init.channel !== channel || init.channelName !== channelName) {
      const existing = readUploadSessions().find((entry) => entry.uploadId === resumeId)
      if (existing) saveUploadSession({ ...existing, status: 'mismatch', lastError: 'The selected file or upload options do not match the interrupted upload' })
      throw new ImgbedUploadError(new ApiError(409, 'upload_session_mismatch', 'The selected file or upload options do not match the interrupted upload'), resumeId, false)
    }
  } else {
    try {
      init = await imgbedApi('/api/imgbed/uploads/init', { method: 'POST', body: { fileName: file.name, fileType: file.type || 'application/octet-stream', size: file.size, folder, nameType, channel, channelName } })
    } catch (error) {
      if (file.size <= IMGBED_SINGLE_UPLOAD_MAX_MB * 1024 * 1024) return uploadRequest(file, folder, nameType, channel, channelName, onProgress, signal)
      throw error
    }
  }
  if (init.mode === 'single' || !init.uploadId || !init.partSize || !init.totalParts) {
    return uploadRequest(file, folder, nameType, channel, channelName, onProgress, signal)
  }
  const uploadId = init.uploadId
  const resumeToken = init.resumeToken ?? resumedSession?.resumeToken
  const stored: StoredUploadSession = {
    uploadId, fileName: file.name, size: file.size, lastModified: file.lastModified,
    folder, nameType, channel, channelName, uploadedParts: [], status: 'uploading',
    ...(resumeToken ? { resumeToken } : {}),
  }
  saveUploadSession(stored)
  const partSize = init.partSize
  const totalParts = init.totalParts
  const uploaded = new Set(init.uploadedParts ?? [])
  stored.uploadedParts = [...uploaded].sort((left, right) => left - right)
  saveUploadSession(stored)
  const progress = new Array(totalParts).fill(0)
  for (const index of uploaded) progress[index] = 100
  let completeStarted = false
  const update = (): void => { onProgress(Math.round(progress.reduce((sum, value) => sum + value, 0) / totalParts)) }
  update()
  const uploadPart = async (index: number): Promise<void> => {
    if (uploaded.has(index)) return
    const start = index * partSize
    const chunk = file.slice(start, Math.min(start + partSize, file.size))
    await new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      const abort = (): void => xhr.abort()
      xhr.open('PUT', `/api/imgbed/uploads/${encodeURIComponent(uploadId)}/parts/${index}${imgbedQuery({ resumeToken: stored.resumeToken })}`)
      xhr.setRequestHeader(CLIENT_HEADER, '1')
      xhr.upload.onprogress = (event) => { if (event.lengthComputable) { progress[index] = Math.round((event.loaded / event.total) * 100); update() } }
      xhr.onload = () => {
        signal?.removeEventListener('abort', abort)
        if (xhr.status >= 200 && xhr.status < 300) { resolve(); return }
        const parsed = routeApiError(xhr.status, xhr.response)
        const retryAfter = xhr.getResponseHeader('Retry-After')
        const seconds = retryAfter === null ? NaN : Number(retryAfter)
        const retryAfterMs = Number.isFinite(seconds) ? seconds * 1000 : retryAfter === null ? undefined : Math.max(0, Date.parse(retryAfter) - Date.now())
        reject(new ApiError(xhr.status, parsed.code, parsed.message, parsed.details, parsed.serverMessage, Number.isFinite(retryAfterMs) ? retryAfterMs : undefined))
      }
      xhr.onerror = () => { signal?.removeEventListener('abort', abort); reject(new ApiError(0, 'offline', `Part ${index + 1} failed`)) }
      xhr.onabort = () => { signal?.removeEventListener('abort', abort); reject(new DOMException('Aborted', 'AbortError')) }
      if (signal) signal.addEventListener('abort', abort, { once: true })
      xhr.send(chunk)
    })
    uploaded.add(index)
    stored.uploadedParts = [...uploaded].sort((left, right) => left - right)
    saveUploadSession(stored)
    progress[index] = 100
    update()
  }
  try {
    let next = 0
    let failure: unknown = null
    const workers = Array.from({ length: Math.min(3, totalParts) }, async () => {
      while (!failure && next < totalParts) {
        const index = next++
        try { await uploadPart(index) } catch (error) { failure ??= error }
      }
    })
    await Promise.all(workers)
    if (failure) throw failure
    completeStarted = true
    const result = await imgbedApi<{ src: string; url?: string; id?: string; channel?: string; channelName?: string }>(`/api/imgbed/uploads/${encodeURIComponent(uploadId)}/complete${imgbedQuery({ resumeToken: stored.resumeToken })}`, { method: 'POST', signal })
    removeUploadSession(uploadId)
    onProgress(100)
    return [result]
  } catch (error) {
    const status = error instanceof ApiError ? error.status : 0
    const sessionGone = status === 404 || status === 410 || (error instanceof ApiError && ['upload_session_expired', 'upload_session_failed'].includes(error.code))
    const terminal = status === 401 || status === 403 || sessionGone
      || (error instanceof ApiError && (error.code === 'upload_session_mismatch' || /expired/i.test(error.message)))
    if (sessionGone) removeUploadSession(uploadId)
    else saveUploadSession({
      ...stored,
      status: terminal ? status === 401 || status === 403 ? 'forbidden' : /expired/i.test(error instanceof Error ? error.message : '') ? 'expired' : 'mismatch'
        : completeStarted ? 'failed' : 'interrupted',
      lastError: error instanceof Error ? error.message : String(error),
    })
    if (signal?.aborted && !completeStarted) {
      await cancelImgbedUpload(uploadId).catch((cleanupError) => {
        console.warn('[inkstone] Image bed upload cancellation failed', cleanupError)
      })
    }
    throw error instanceof ApiError ? new ImgbedUploadError(error, uploadId, !terminal && !completeStarted && !signal?.aborted) : error
  }
}


export async function imgbedExternalUpload(url: string, folder: string, nameType: string): Promise<{ src: string; url?: string; publicUrl?: string; id?: string }[]> {
  const form = new FormData()
  form.append('url', url)
  const query = imgbedQuery({ uploadChannel: 'external', uploadFolder: folder, uploadNameType: nameType })
  const response = await fetch(`/api/imgbed/upload${query}`, { method: 'POST', headers: { [CLIENT_HEADER]: '1' }, body: form })
  const body = await response.json().catch(() => null) as { error?: { message?: string } } | unknown[] | null
  if (!response.ok) throw new Error((body as { error?: { message?: string } })?.error?.message ?? 'External link failed')
  return body as { src: string }[]
}

export async function imgbedFetchUrl(url: string): Promise<{ blob: Blob; fileName: string }> {
  const response = await fetch('/api/imgbed/fetch-url', {
    method: 'POST',
    headers: { [CLIENT_HEADER]: '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: { message?: string } } | null
    throw new Error(body?.error?.message ?? 'The URL could not be fetched')
  }
  const disposition = response.headers.get('content-disposition') ?? ''
  const match = /filename\*=UTF-8''([^;]+)/i.exec(disposition) ?? /filename="?([^";]+)"?/i.exec(disposition)
  const fileName = match?.[1] ? decodeURIComponent(match[1]) : (new URL(url).pathname.split('/').pop() || 'pasted-file')
  return { blob: await response.blob(), fileName }
}

export async function imgbedDelete(id: string, folder = false): Promise<void> {
  await imgbedApi(`/api/imgbed/manage/files${imgbedQuery({ id, folder })}`, { method: 'DELETE' })
}

export async function imgbedDeleteMany(ids: string[]): Promise<{ deleted: number; failed: { id: string; error: string }[] }> {
  return imgbedApi('/api/imgbed/manage/files/delete', { method: 'POST', body: { ids } })
}

export function imgbedTrash(params: Record<string, string | number | boolean | string[] | undefined>): Promise<ImgbedListResult> {
  return imgbedApi(`/api/imgbed/manage/trash${imgbedQuery(params)}`)
}

export async function imgbedRestoreTrash(ids: string[]): Promise<{ restored: number; failed: { id: string; error: string }[] }> {
  return imgbedApi('/api/imgbed/manage/trash/restore', { method: 'POST', body: { ids } })
}

export async function imgbedPurgeTrash(ids: string[]): Promise<{ deleted: number; failed: { id: string; error: string }[] }> {
  return imgbedApi('/api/imgbed/manage/trash', { method: 'DELETE', body: { ids } })
}

export async function imgbedTagMany(ids: string[], tags: string[], action: 'set' | 'add' | 'remove' = 'add'): Promise<{ results: { id: string; tags: string[]; ok: boolean }[] }> {
  return imgbedApi('/api/imgbed/manage/tags', { method: 'POST', body: { ids, tags, action } })
}

export async function imgbedMove(ids: string[], dist: string): Promise<void> {
  await imgbedApi('/api/imgbed/manage/files/move', { method: 'POST', body: { ids, dist } })
}

export async function imgbedRename(id: string, newId: string): Promise<ImgbedFile> {
  return imgbedApi('/api/imgbed/manage/files/rename', { method: 'POST', body: { id, newId } })
}

export async function imgbedSetAccess(ids: string[], listType: string, label?: string): Promise<{ results: { id: string; ok: boolean }[] }> {
  return imgbedApi('/api/imgbed/manage/files/access', { method: 'POST', body: { ids, listType, label } })
}

export async function imgbedFileLinks(id: string): Promise<{ kind: string; value: string }[]> {
  const result = await imgbedApi<{ links: { kind: string; value: string }[] }>(`/api/imgbed/manage/files/links${imgbedQuery({ id })}`)
  return result.links
}

export async function imgbedSetTags(id: string, tags: string[], action: 'set' | 'add' | 'remove' = 'add'): Promise<string[]> {
  const result = await imgbedApi<{ results: { tags: string[] }[] }>('/api/imgbed/manage/tags', { method: 'POST', body: { id, tags, action } })
  return result.results[0]?.tags ?? []
}

export async function imgbedTagColors(): Promise<Record<string, ImgbedTagColor>> {
  const result = await imgbedApi<{ colors: Record<string, ImgbedTagColor> }>('/api/imgbed/manage/tags/colors')
  if (!result.colors || typeof result.colors !== 'object' || Array.isArray(result.colors)) throw new Error(t('api.invalid_server_response'))
  return result.colors
}

export async function imgbedSetTagColor(name: string, color: ImgbedTagColor): Promise<void> {
  await imgbedApi('/api/imgbed/manage/tags/colors', { method: 'PATCH', body: { name, color } })
}

export async function imgbedClearTagColor(name: string): Promise<void> {
  await imgbedApi(`/api/imgbed/manage/tags/colors${imgbedQuery({ name })}`, { method: 'DELETE' })
}

export async function imgbedList(params: Record<string, string | number | boolean | string[] | undefined>, signal?: AbortSignal): Promise<ImgbedListResult> {
  return imgbedApi(`/api/imgbed/manage/list${imgbedQuery(params)}`, { signal })
}

export async function imgbedCopyLinks(ids: string[], format: string): Promise<string> {
  const result = await imgbedApi<{ links: string }>('/api/imgbed/manage/files/copy-links', { method: 'POST', body: { ids, format } })
  return result.links
}

export async function imgbedListShares(fileId: string): Promise<ImgbedShare[]> {
  const result = await imgbedApi<{ shares: ImgbedShare[] }>(`/api/imgbed/manage/shares${imgbedQuery({ fileId })}`)
  return result.shares
}

export async function imgbedCreateShare(fileId: string, password: string, expiresAt: number | null): Promise<{ share: ImgbedShare; token: string; url: string }> {
  return imgbedApi('/api/imgbed/manage/shares', { method: 'POST', body: { fileId, password, expiresAt } })
}

export async function imgbedRotateShare(id: string): Promise<{ share: ImgbedShare; token: string; url: string }> {
  return imgbedApi(`/api/imgbed/manage/shares/${encodeURIComponent(id)}/rotate`, { method: 'POST' })
}

export async function imgbedRevokeShare(id: string): Promise<void> {
  await imgbedApi(`/api/imgbed/manage/shares/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function imgbedListAlbums(): Promise<ImgbedAlbum[]> {
  const result = await imgbedApi<{ albums: ImgbedAlbum[] }>('/api/imgbed/manage/albums')
  return result.albums
}

export async function imgbedCreateAlbum(name: string, description: string): Promise<ImgbedAlbum> {
  const result = await imgbedApi<{ album: ImgbedAlbum }>('/api/imgbed/manage/albums', { method: 'POST', body: { name, description } })
  return result.album
}

export async function imgbedGetAlbum(id: string): Promise<ImgbedAlbumDetail> {
  return imgbedApi(`/api/imgbed/manage/albums/${encodeURIComponent(id)}`)
}

export async function imgbedUpdateAlbum(id: string, patch: { name?: string; description?: string }): Promise<ImgbedAlbum> {
  const result = await imgbedApi<{ album: ImgbedAlbum }>(`/api/imgbed/manage/albums/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch })
  return result.album
}

export async function imgbedDeleteAlbum(id: string): Promise<void> {
  await imgbedApi(`/api/imgbed/manage/albums/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function imgbedAddAlbumFiles(id: string, fileIds: string[]): Promise<number> {
  const result = await imgbedApi<{ added: number }>(`/api/imgbed/manage/albums/${encodeURIComponent(id)}/files`, { method: 'POST', body: { ids: fileIds } })
  return result.added
}

export async function imgbedRemoveAlbumFiles(id: string, fileIds: string[]): Promise<number> {
  const result = await imgbedApi<{ removed: number }>(`/api/imgbed/manage/albums/${encodeURIComponent(id)}/files`, { method: 'DELETE', body: { ids: fileIds } })
  return result.removed
}

export async function imgbedOrderAlbumFiles(id: string, fileIds: string[]): Promise<ImgbedAlbumDetail> {
  return imgbedApi(`/api/imgbed/manage/albums/${encodeURIComponent(id)}/files/order`, { method: 'PUT', body: { ids: fileIds } })
}

export async function imgbedSetAlbumCover(id: string, fileId: string | null): Promise<ImgbedAlbum> {
  const result = await imgbedApi<{ album: ImgbedAlbum }>(`/api/imgbed/manage/albums/${encodeURIComponent(id)}/cover`, { method: 'PUT', body: { fileId } })
  return result.album
}

export function imgbedListGuestClaims(albumId: string): Promise<ImgbedGuestClaim[]> {
  return imgbedApi<{ claims: ImgbedGuestClaim[] }>(`/api/imgbed/manage/albums/${encodeURIComponent(albumId)}/guest-claims`).then((result) => result.claims)
}

export function imgbedCreateGuestClaim(albumId: string, input: { folder: string; quotaMB: number; expiresAt: number }): Promise<{ token: string; url: string; claim: ImgbedGuestClaim }> {
  return imgbedApi(`/api/imgbed/manage/albums/${encodeURIComponent(albumId)}/guest-claims`, { method: 'POST', body: input })
}

export async function imgbedRevokeGuestClaim(albumId: string, tokenPrefix: string): Promise<void> {
  await imgbedApi(`/api/imgbed/manage/albums/${encodeURIComponent(albumId)}/guest-claims/${encodeURIComponent(tokenPrefix)}`, { method: 'DELETE' })
}

export function imgbedRedeemGuestClaim(code: string): Promise<ImgbedGuestClaimSession> {
  return imgbedApi('/api/imgbed/public/guest-claims/redeem', { method: 'POST', body: { code } })
}

export async function imgbedCreateAlbumShare(id: string, password: string, expiresAt: number | null): Promise<{ token: string; url: string }> {
  return imgbedApi(`/api/imgbed/manage/albums/${encodeURIComponent(id)}/share`, { method: 'POST', body: { password, expiresAt } })
}

export async function imgbedRotateAlbumShare(id: string): Promise<{ token: string; url: string }> {
  return imgbedApi(`/api/imgbed/manage/albums/${encodeURIComponent(id)}/share/rotate`, { method: 'POST' })
}

export async function imgbedRevokeAlbumShare(id: string): Promise<void> {
  await imgbedApi(`/api/imgbed/manage/albums/${encodeURIComponent(id)}/share`, { method: 'DELETE' })
}
