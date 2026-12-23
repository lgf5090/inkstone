import type {
  IconAssetDetail,
  IconAssetSummary,
  IconBootstrap,
  IconCollection,
  IconCollectionStats,
  IconExport,
  IconExportPreset,
  IconImport,
  IconImportItem,
  IconJob,
  IconJobItem,
  IconLimits,
  IconOptimizeResult,
  IconPage,
  IconSettings,
  IconTag,
  IconUploadResult,
  IconUsageStats,
} from '@shared/development/icons/types'
import { request } from '../../../lib/api'

const BASE = '/api/development/icons'

interface Envelope<T> {
  ok: true
  data: T
}

function readData<T>(path: string, signal?: AbortSignal): Promise<T> {
  return request<Envelope<T>>(`${BASE}${path}`, { signal }).then((response) => response.data)
}

export function fetchBootstrap(): Promise<IconBootstrap> {
  return readData('/bootstrap')
}

export function fetchAssets(query: Record<string, string | number | undefined>): Promise<IconPage<IconAssetSummary>> {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') search.set(key, String(value))
  }
  return readData(`/assets?${search.toString()}`)
}

export function fetchAsset(id: string, signal?: AbortSignal): Promise<IconAssetDetail> {
  return readData(`/assets/${id}`, signal)
}

export function updateAsset(id: string, patch: Record<string, unknown>): Promise<IconAssetDetail> {
  return request<Envelope<IconAssetDetail>>(`${BASE}/assets/${id}`, { method: 'PATCH', body: patch }).then((response) => response.data)
}

export function deleteAsset(id: string): Promise<void> {
  return request(`${BASE}/assets/${id}`, { method: 'DELETE' }).then(() => undefined)
}

export function uploadAsset(file: File, collectionId?: string, name?: string, optimize = false): Promise<IconUploadResult> {
  const form = new FormData()
  form.set('file', file)
  if (collectionId) form.set('collectionId', collectionId)
  if (name) form.set('name', name)
  if (optimize) form.set('optimize', '1')
  return request<Envelope<IconUploadResult>>(`${BASE}/assets`, { method: 'POST', formData: form }).then((response) => response.data)
}

export function importIconFromUrl(url: string, collectionId?: string, optimize = false, license = ''): Promise<IconUploadResult> {
  return request<Envelope<IconUploadResult>>(`${BASE}/imports/url`, { method: 'POST', body: { url, collectionId, optimize, license } }).then((response) => response.data)
}

export function optimizeAsset(id: string, mode: 'safe' | 'aggressive' = 'safe'): Promise<IconOptimizeResult> {
  return request<Envelope<IconOptimizeResult>>(`${BASE}/assets/${id}/optimize`, { method: 'POST', body: { mode } }).then((response) => response.data)
}

export function deriveAsset(id: string, options: { mode: 'stroke' | 'fill' | 'multi'; color?: string; stroke?: number; size?: number }): Promise<IconUploadResult> {
  return request<Envelope<IconUploadResult>>(`${BASE}/assets/${id}/derive`, { method: 'POST', body: options }).then((response) => response.data)
}

export function fetchDuplicates(id: string): Promise<{ sameSha: { id: string; name: string; format: string }[]; sameName: { id: string; name: string; format: string }[]; similar: { id: string; name: string; format: string }[] }> {
  return readData(`/assets/${id}/duplicates`)
}

export async function fetchTrash(): Promise<{ id: string; name: string; format: string; bytes: number; width: number | null; height: number | null; deletedAt: number }[]> {
  const response = await request<Envelope<{ id: string; name: string; format: string; bytes: number; width: number | null; height: number | null; deletedAt: number }[]>>(`${BASE}/trash`)
  return response.data ?? []
}

export function restoreTrashAsset(id: string): Promise<IconAssetDetail> {
  return request<Envelope<IconAssetDetail>>(`${BASE}/assets/${id}/restore`, { method: 'POST' }).then((response) => response.data)
}

export function purgeTrashAsset(id: string): Promise<void> {
  return request(`${BASE}/trash/${id}`, { method: 'DELETE' }).then(() => undefined)
}

export function fetchRevisions(id: string): Promise<{ id: string; sha256: string; bytes: number; width: number | null; height: number | null; viewBox: string | null; note: string; createdAt: number }[]> {
  return readData(`/assets/${id}/revisions`)
}

export function restoreRevision(id: string, revisionId: string): Promise<IconAssetDetail> {
  return request<Envelope<IconAssetDetail>>(`${BASE}/assets/${id}/revisions/${revisionId}/restore`, { method: 'POST' }).then((response) => response.data)
}

export function replaceAsset(id: string, file: File, optimize = false, name?: string): Promise<IconUploadResult> {
  const form = new FormData()
  form.append('file', file)
  if (optimize) form.append('optimize', '1')
  if (name?.trim()) form.append('name', name.trim())
  return request<Envelope<IconUploadResult>>(`${BASE}/assets/${id}/replace`, { method: 'POST', body: form }).then((response) => response.data)
}

export interface IconShareSummary {
  id: string
  collectionId: string
  collectionName: string
  passwordProtected: boolean
  allowDownload: boolean
  expiresAt: number | null
  views: number
  createdAt: number
}

export function createShare(collectionId: string, input: { password?: string; allowDownload?: boolean; expiresAt?: number | null }): Promise<{ share: IconShareSummary; token: string; url: string }> {
  return request<Envelope<{ share: IconShareSummary; token: string; url: string }>>(`${BASE}/collections/${collectionId}/shares`, { method: 'POST', body: input }).then((response) => response.data)
}

export function listShares(): Promise<IconShareSummary[]> {
  return readData('/shares')
}

export function deleteShare(id: string): Promise<void> {
  return request(`${BASE}/shares/${id}`, { method: 'DELETE' }).then(() => undefined)
}

export function batchAssets(action: string, ids: string[], extra: Record<string, unknown> = {}): Promise<{ results: { id: string; ok: boolean; error?: string }[] }> {
  return request<Envelope<{ results: { id: string; ok: boolean; error?: string }[] }>>(`${BASE}/assets/batch`, {
    method: 'POST',
    body: { action, ids, ...extra },
  }).then((response) => response.data)
}

export function fetchStats(days = 30): Promise<IconUsageStats> {
  return readData(`/stats?days=${days}`)
}

export function recordUsage(id: string, action: 'copy' | 'download' | 'view'): Promise<void> {
  return request(`${BASE}/assets/${id}/usage`, { method: 'POST', body: { action } }).then(() => undefined)
}


export function createCollection(input: Record<string, unknown>): Promise<IconCollection> {
  return request<Envelope<IconCollection>>(`${BASE}/collections`, { method: 'POST', body: input }).then((response) => response.data)
}

export function updateCollection(id: string, input: Record<string, unknown>): Promise<void> {
  return request(`${BASE}/collections/${id}`, { method: 'PATCH', body: input }).then(() => undefined)
}

export function deleteCollection(id: string): Promise<void> {
  return request(`${BASE}/collections/${id}`, { method: 'DELETE' }).then(() => undefined)
}

export function createTag(input: Record<string, unknown>): Promise<IconTag> {
  return request<Envelope<IconTag>>(`${BASE}/tags`, { method: 'POST', body: input }).then((response) => response.data)
}

export function updateTag(id: string, input: Record<string, unknown>): Promise<void> {
  return request(`${BASE}/tags/${id}`, { method: 'PATCH', body: input }).then(() => undefined)
}

export function deleteTag(id: string): Promise<void> {
  return request(`${BASE}/tags/${id}`, { method: 'DELETE' }).then(() => undefined)
}


export function updateSettings(patch: Record<string, number>): Promise<IconSettings> {
  return request<Envelope<IconSettings>>(`${BASE}/settings`, { method: 'PATCH', body: patch }).then((response) => response.data)
}

export function updateGlobalLimits(patch: Record<string, number>): Promise<IconLimits> {
  return request<Envelope<IconLimits>>(`${BASE}/settings/global`, { method: 'PATCH', body: patch }).then((response) => response.data)
}

export function fetchJobs(): Promise<IconJob[]> {
  return readData('/jobs')
}

export function createJob(assetIds: string[], options: Record<string, unknown>): Promise<IconJob> {
  return request<Envelope<IconJob>>(`${BASE}/jobs`, { method: 'POST', body: { assetIds, options } }).then((response) => response.data)
}

export function fetchJob(id: string): Promise<IconJob> {
  return readData(`/jobs/${id}`)
}

export function fetchJobItems(id: string): Promise<IconJobItem[]> {
  return readData(`/jobs/${id}/items`)
}

export function cancelJob(id: string): Promise<void> {
  return request(`${BASE}/jobs/${id}/cancel`, { method: 'POST' }).then(() => undefined)
}

export function retryJob(id: string): Promise<void> {
  return request(`${BASE}/jobs/${id}/retry`, { method: 'POST' }).then(() => undefined)
}

export function heartbeatJob(id: string): Promise<{ status: string }> {
  return request<Envelope<{ status: string }>>(`${BASE}/jobs/${id}/heartbeat`, { method: 'POST' }).then((response) => response.data)
}

export function uploadJobItemOutputs(
  jobId: string,
  assetId: string,
  kind: 'png' | 'ico',
  sizes: number[],
  files: Blob[],
): Promise<{ outputs: Record<string, string>; status: string }> {
  const form = new FormData()
  form.set('kind', kind)
  form.set('sizes', JSON.stringify(sizes))
  if (kind === 'ico') {
    form.set('file', files[0]!, 'icon.ico')
  } else {
    files.forEach((file, index) => form.append('f', file, `${sizes[index] ?? index}.png`))
  }
  return request<Envelope<{ outputs: Record<string, string>; status: string }>>(`${BASE}/jobs/${jobId}/items/${assetId}/outputs`, { method: 'POST', formData: form }).then((response) => response.data)
}

export function uploadJobSprite(jobId: string, setHash: string, files: Record<string, Blob>): Promise<{ outputs: Record<string, string>; status: string }> {
  const form = new FormData()
  form.set('setHash', setHash)
  for (const [field, blob] of Object.entries(files)) form.set(field, blob, `${field}.bin`)
  return request<Envelope<{ outputs: Record<string, string>; status: string }>>(`${BASE}/jobs/${jobId}/sprite`, { method: 'POST', formData: form }).then((response) => response.data)
}

export function finishJob(id: string): Promise<{ status: string; job: IconJob }> {
  return request<Envelope<{ status: string; job: IconJob }>>(`${BASE}/jobs/${id}/finish`, { method: 'POST' }).then((response) => response.data)
}

export function createExport(format: string, assetIds: string[], options?: Record<string, unknown>, framework?: string): Promise<IconExport> {
  return request<Envelope<IconExport>>(`${BASE}/exports`, { method: 'POST', body: { format, assetIds, options, framework } }).then((response) => response.data)
}

export function fetchExportPresets(): Promise<IconExportPreset[]> {
  return readData('/presets')
}

export function createExportPreset(input: { name: string; format: string; options?: Record<string, unknown>; framework?: string }): Promise<IconExportPreset> {
  return request<Envelope<IconExportPreset>>(`${BASE}/presets`, { method: 'POST', body: input }).then((response) => response.data)
}

export function deleteExportPreset(id: string): Promise<void> {
  return request(`${BASE}/presets/${id}`, { method: 'DELETE' }).then(() => undefined)
}

export function fetchImports(): Promise<IconImport[]> {
  return readData('/imports')
}

export function startBulkImport(prefix: string, mode: 'full' | 'missing' | 'seed' = 'full'): Promise<IconImport> {
  return request<Envelope<IconImport>>(`${BASE}/imports/bulk`, { method: 'POST', body: { prefix, mode } }).then((response) => response.data)
}

export function stepBulkImport(id: string): Promise<{ import: IconImport; failures: IconImportItem[] }> {
  return request<Envelope<{ import: IconImport; failures: IconImportItem[] }>>(`${BASE}/imports/${id}/step`, { method: 'POST' }).then((response) => response.data)
}

export function cancelBulkImport(id: string): Promise<void> {
  return request(`${BASE}/imports/${id}/cancel`, { method: 'POST' }).then(() => undefined)
}

export function fetchImportFailures(id: string): Promise<IconImportItem[]> {
  return readData(`/imports/${id}/items?status=failed&limit=100`)
}

export function fetchCollectionStats(id: string): Promise<IconCollectionStats> {
  return readData(`/collections/${id}/stats`)
}

export function searchIconify(query: string, prefix?: string, limit = 32): Promise<{ icons: string[]; total: number; limit: number; start: number }> {
  return request<Envelope<{ icons: string[]; total: number; limit: number; start: number }>>(`${BASE}/imports/iconify/search`, {
    method: 'POST',
    body: { query, prefix, limit },
  }).then((response) => response.data)
}

export function pickIconify(prefix: string, icons: string[], collectionId?: string | null, license?: string): Promise<{ imported: { name: string; id: string; deduped: boolean }[]; failed: { name: string; error: string }[] }> {
  return request<Envelope<{ imported: { name: string; id: string; deduped: boolean }[]; failed: { name: string; error: string }[] }>>(`${BASE}/imports/iconify/pick`, {
    method: 'POST',
    body: { prefix, icons, collectionId, license },
  }).then((response) => response.data)
}
