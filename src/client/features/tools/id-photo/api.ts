import type {
  IdPhotoRecord,
  IdPhotoSpec,
  IdPhotoUserSettings,
  IdPhotoCategory,
  IdPhotoExportFormat,
} from '@shared/tools/id-photo/types'
import { request as apiRequest, type RequestOptions } from '../../../lib/api-core'

const REQUEST_TIMEOUT_MS = 20_000

type IdPhotoRequestOptions = Pick<RequestOptions, 'method' | 'body' | 'signal' | 'timeoutMs' | 'keepalive'>

/** The id-photo routes wrap their payload in `{ ok, data }`; api-core owns auth headers, errors and timeouts. */
async function request<T>(path: string, options: IdPhotoRequestOptions = {}): Promise<T> {
  const response = await apiRequest<T | { data: T }>(path, {
    timeoutMs: REQUEST_TIMEOUT_MS,
    ...options,
  })
  if (response && typeof response === 'object' && 'data' in response) {
    return (response as { data: T }).data
  }
  return response as T
}

export async function listIdPhotoRecords(
  query: {
    specId?: string
    limit?: number
    offset?: number
    cursor?: string
    search?: string
  } = {},
  signal?: AbortSignal,
): Promise<{ records: IdPhotoRecord[]; total: number; nextCursor?: string | null; orphansPending?: number }> {
  const params = new URLSearchParams()
  if (query.specId) params.set('specId', query.specId)
  if (query.limit) params.set('limit', String(query.limit))
  if (query.offset) params.set('offset', String(query.offset))
  if (query.cursor) params.set('cursor', query.cursor)
  if (query.search) params.set('search', query.search)

  const qs = params.toString()
  return request<{ records: IdPhotoRecord[]; total: number; nextCursor?: string | null; orphansPending?: number }>(
    `/api/tools/id-photo/records${qs ? `?${qs}` : ''}`,
    { signal },
  )
}

export async function createIdPhotoRecord(payload: {
  title?: string
  specId: string
  specName: string
  widthPx: number
  heightPx: number
  widthMm?: number
  heightMm?: number
  dpi?: number
  bgColor: string
  options?: Record<string, unknown>
  fileData: string
  printFileData?: string
  fileType: IdPhotoExportFormat
}): Promise<IdPhotoRecord> {
  return request<IdPhotoRecord>('/api/tools/id-photo/records', {
    method: 'POST',
    body: payload,
  })
}

export async function deleteIdPhotoRecord(
  id: string,
): Promise<{ deleted: boolean; storageCleaned: boolean }> {
  return request<{ deleted: boolean; storageCleaned: boolean }>(`/api/tools/id-photo/records/${id}`, {
    method: 'DELETE',
  })
}

export async function renameIdPhotoRecord(id: string, title: string): Promise<IdPhotoRecord> {
  return request<IdPhotoRecord>(`/api/tools/id-photo/records/${id}`, {
    method: 'PATCH',
    body: { title },
  })
}

export async function listCustomSpecs(): Promise<IdPhotoSpec[]> {
  return request<IdPhotoSpec[]>('/api/tools/id-photo/specs')
}

export async function createCustomSpec(spec: {
  name: string
  category?: IdPhotoCategory
  countryCode?: string
  widthMm: number
  heightMm: number
  dpi?: number
  recommendedBgColors?: string[]
  faceRatioMin?: number
  faceRatioMax?: number
  fileSizeMaxKb?: number
}): Promise<IdPhotoSpec> {
  return request<IdPhotoSpec>('/api/tools/id-photo/specs', {
    method: 'POST',
    body: spec,
  })
}

export async function updateCustomSpec(
  id: string,
  patch: { name?: string; isFavorite?: boolean },
): Promise<IdPhotoSpec> {
  return request<IdPhotoSpec>(`/api/tools/id-photo/specs/${id}`, {
    method: 'PATCH',
    body: patch,
  })
}

export async function deleteCustomSpec(id: string): Promise<void> {
  await request<{ deleted: boolean }>(`/api/tools/id-photo/specs/${id}`, {
    method: 'DELETE',
  })
}

export async function getIdPhotoSettings(): Promise<IdPhotoUserSettings> {
  return request<IdPhotoUserSettings>('/api/tools/id-photo/settings')
}

export async function updateIdPhotoSettings(
  patch: Partial<Omit<IdPhotoUserSettings, 'userId' | 'updatedAt'>>,
): Promise<IdPhotoUserSettings> {
  return request<IdPhotoUserSettings>('/api/tools/id-photo/settings', {
    method: 'PUT',
    body: patch,
  })
}

/** Downloads an archived photo or print sheet with explicit HTTP error handling. */
export async function downloadIdPhotoFile(
  id: string,
  kind: 'photo' | 'print',
): Promise<Blob> {
  const endpoint = kind === 'print' ? 'print-file' : 'file'
  const response = await fetch(`/api/tools/id-photo/records/${id}/${endpoint}?download=1`, {
    credentials: 'same-origin',
  })
  if (!response.ok) throw new Error(`download_failed_${response.status}`)
  return response.blob()
}