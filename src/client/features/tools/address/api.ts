import type {
  AddressBackupRecord,
  AddressBatchUpdateResult,
  AddressCountryCode,
  AddressExportFormat,
  AddressExportJob,
  AddressFieldKey,
  AddressHistoryEntry,
  AddressHistoryInput,
  AddressRecord,
  AddressRecordFacets,
  AddressSettings,
  AddressShare,
  AddressShareCreateResult,
  GeneratedAddress,
} from '@shared/tools/address/types'

const BASE_URL = '/api/tools/address'
const REQUEST_TIMEOUT_MS = 15_000

const CLIENT_HEADERS = {
  'Content-Type': 'application/json',
  'X-Inkstone-Client': '1',
}

async function responseError(res: Response): Promise<Error> {
  let message = `HTTP ${res.status}`
  try {
    const data = await res.json() as { error?: { message?: string } | string; message?: string }
    if (typeof data.error === 'string') message = data.error
    else if (data.error?.message) message = data.error.message
    else if (data.message) message = data.message
  } catch {
    // Keep the status line; the response was not JSON.
  }
  return new Error(message)
}

function fetchInit(init: RequestInit): RequestInit {
  return {
    credentials: 'same-origin',
    ...init,
    signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      ...CLIENT_HEADERS,
      ...(init.headers || {}),
    },
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`, fetchInit(init))
  if (!res.ok) throw await responseError(res)
  if (res.status === 204) return undefined as T
  const text = await res.text()
  if (!text) return undefined as T
  const json = JSON.parse(text) as { data?: T }
  return json.data as T
}

async function requestVoid(path: string, init: RequestInit = {}): Promise<void> {
  const res = await fetch(`${BASE_URL}${path}`, fetchInit(init))
  if (!res.ok) throw await responseError(res)
}

function queryString(params: Record<string, string | number | boolean | undefined>): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '' || value === false) continue
    query.set(key, String(value))
  }
  const value = query.toString()
  return value ? `?${value}` : ''
}

export interface AddressListResult<T> {
  items: T[]
  total: number
}

export const addressApi = {
  listRecords(params: {
    query?: string
    country?: AddressCountryCode
    category?: string
    tag?: string
    pinned?: boolean
    sort?: 'recent' | 'oldest' | 'pinned' | 'last_used'
    limit?: number
    offset?: number
  } = {}) {
    return request<AddressListResult<AddressRecord>>(`/records${queryString(params)}`)
  },

  listRecordFacets() {
    return request<AddressRecordFacets>('/records/facets')
  },

  getRecord(id: string) {
    return request<AddressRecord>(`/records/${encodeURIComponent(id)}`)
  },

  createRecord(payload: {
    label?: string
    note?: string
    category?: string
    tags?: string[]
    displayMode: AddressRecord['displayMode']
    data: GeneratedAddress
  }) {
    return request<AddressRecord>('/records', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  updateRecord(
    id: string,
    payload: {
      label?: string
      note?: string
      category?: string
      tags?: string[]
      isPinned?: boolean
    },
  ) {
    return request<AddressRecord>(`/records/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    })
  },

  deleteRecord(id: string) {
    return requestVoid(`/records/${encodeURIComponent(id)}`, { method: 'DELETE' })
  },

  batchDeleteRecords(ids: string[]) {
    return request<{ deleted: number }>('/records/batch-delete', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    })
  },

  batchUpdateRecords(payload: {
    ids: string[]
    category?: string
    addTags?: string[]
    removeTags?: string[]
  }) {
    return request<AddressBatchUpdateResult>('/records/batch-update', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  importRecords(payload: { version?: 1; records: AddressBackupRecord[] }) {
    return request<{ imported: number }>('/records/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  touchRecord(id: string) {
    return request<AddressRecord>(`/records/${encodeURIComponent(id)}/touch`, {
      method: 'POST',
    })
  },

  deleteAllRecords() {
    return requestVoid('/records', { method: 'DELETE' })
  },

  createShare(recordId: string, expiresInDays: 1 | 7 | 30) {
    return request<AddressShareCreateResult>(`/records/${encodeURIComponent(recordId)}/share`, {
      method: 'POST',
      body: JSON.stringify({ expiresInDays }),
    })
  },

  listShares(recordId?: string) {
    return request<AddressShare[]>(`/shares${queryString({ recordId })}`)
  },

  revokeShare(token: string) {
    return requestVoid(`/shares/${encodeURIComponent(token)}`, { method: 'DELETE' })
  },

  listHistory(params: {
    query?: string
    country?: AddressCountryCode
    limit?: number
    offset?: number
  } = {}) {
    return request<AddressListResult<AddressHistoryEntry>>(`/history${queryString(params)}`)
  },

  appendHistory(items: AddressHistoryInput[]) {
    return request<{ inserted: number }>('/history', {
      method: 'POST',
      body: JSON.stringify({ items }),
    })
  },

  clearHistory() {
    return requestVoid('/history', { method: 'DELETE' })
  },

  deleteHistory(id: string) {
    return requestVoid(`/history/${encodeURIComponent(id)}`, { method: 'DELETE' })
  },

  createExport(payload: {
    country: AddressCountryCode
    regionCode?: string | null
    districtCode?: string | null
    displayMode: AddressRecord['displayMode']
    locale: 'zh-CN' | 'en-US'
    count: number
    format: AddressExportFormat
    fieldKeys: AddressFieldKey[]
    seed?: string
    includeSensitive?: boolean
  }) {
    return request<AddressExportJob>('/exports', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  listExports(params: { limit?: number; offset?: number } = {}) {
    return request<AddressListResult<AddressExportJob>>(`/exports${queryString(params)}`)
  },

  deleteExport(id: string) {
    return requestVoid(`/exports/${encodeURIComponent(id)}`, { method: 'DELETE' })
  },

  deleteAllExports() {
    return requestVoid('/exports', { method: 'DELETE' })
  },

  getSettings() {
    return request<AddressSettings>('/settings')
  },

  saveSettings(settings: Omit<AddressSettings, 'updatedAt'>) {
    return request<AddressSettings>('/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    })
  },
}

export function addressExportDownloadUrl(id: string): string {
  return `${BASE_URL}/exports/${encodeURIComponent(id)}/file`
}
