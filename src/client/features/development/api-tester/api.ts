import { CLIENT_HEADER } from '@shared/constants'
import type {
  ApiTesterFile,
  ApiTesterSaveResponse,
  ApiTesterStateResponse,
  FileKind,
  HistoryEntry,
  MockRoute,
  MockRouteInput,
  MockWorkspace,
  OAuthTokenRequest,
  OAuthTokenResponse,
  ProxyRequest,
  ProxyResponse,
  Workspace,
  WsTicketResponse,
} from '@shared/development/api-tester/types'
import { request, routeApiError, type RequestOptions } from '../../../lib/api'
import { getLocale } from '../../../lib/i18n'

const BASE = '/api/development/api-tester'

function data<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return request<T>(`${BASE}${path}`, options)
}

export function listWorkspaces(): Promise<Workspace[]> {
  return data<Workspace[]>('/workspaces')
}

export function createWorkspace(name: string, color: string): Promise<{ workspace: Workspace; workspaces: Workspace[] }> {
  return data('/workspaces', { method: 'POST', body: { name, color } })
}

export function updateWorkspace(id: string, patch: { name?: string; color?: string }): Promise<Workspace[]> {
  return data(`/workspaces/${encodeURIComponent(id)}`, { method: 'PUT', body: patch })
}

export function deleteWorkspace(id: string): Promise<Workspace[]> {
  return data(`/workspaces/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function getState(workspaceId: string): Promise<ApiTesterStateResponse> {
  return data(`/state?workspaceId=${encodeURIComponent(workspaceId)}`)
}

export function putState(workspaceId: string, rev: number, payload: unknown): Promise<ApiTesterSaveResponse> {
  return data('/state', { method: 'PUT', body: { workspaceId, rev, data: payload } })
}

export function listHistory(workspaceId: string): Promise<HistoryEntry[]> {
  return data(`/history?workspaceId=${encodeURIComponent(workspaceId)}`)
}

export function appendHistory(workspaceId: string, entry: HistoryEntry): Promise<{ ok: true }> {
  return data('/history', {
    method: 'POST',
    body: { workspaceId, entry: { id: entry.id, ts: entry.ts, data: entry } },
  })
}

export function clearHistory(workspaceId: string): Promise<{ ok: true }> {
  return data(`/history?workspaceId=${encodeURIComponent(workspaceId)}`, { method: 'DELETE' })
}

export function deleteHistory(workspaceId: string, id: string): Promise<{ ok: true }> {
  return data(`/history/${encodeURIComponent(id)}?workspaceId=${encodeURIComponent(workspaceId)}`, { method: 'DELETE' })
}

export function setHistoryPinned(workspaceId: string, id: string, pinned: boolean): Promise<{ ok: true }> {
  return data(`/history/${encodeURIComponent(id)}/pin`, {
    method: 'PUT',
    body: { workspaceId, pinned },
  })
}

export function sendProxy(payload: ProxyRequest, signal?: AbortSignal): Promise<ProxyResponse> {
  return data('/proxy', {
    method: 'POST',
    body: payload,
    signal,
    timeoutMs: payload.timeoutMs + 10_000,
  })
}

interface ProxyStreamFrame {
  type: 'meta' | 'chunk' | 'end' | 'error'
  response?: ProxyResponse
  text?: string
  sizeBytes?: number
  durationMs?: number
  timing?: ProxyResponse['timing']
  code?: string
}

/**
 * Sends a request to the streaming relay and reports partial responses as NDJSON frames arrive.
 * SSE bodies grow in place, so the caller can render each event without waiting for the connection
 * to close. Falls back to the same error envelope shape when the relay rejects before streaming.
 */
export async function sendProxyStream(
  payload: ProxyRequest,
  onPartial: (response: ProxyResponse) => void,
  signal?: AbortSignal,
): Promise<ProxyResponse> {
  const response = await fetch(`${BASE}/proxy/stream`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      [CLIENT_HEADER]: '1',
      'Accept-Language': getLocale(),
    },
    body: JSON.stringify(payload),
    credentials: 'same-origin',
    signal,
  })
  if (!response.ok) {
    const body = await response.json().catch((error) => {
      console.warn('[inkstone] API Tester stream error body could not be read', error)
      return null
    })
    throw routeApiError(response.status, body)
  }
  if (!response.body) {
    throw new Error('The stream relay returned an empty body')
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let current: ProxyResponse | null = null
  const handle = (line: string): ProxyResponse | null => {
    if (!line.trim()) return null
    const frame = JSON.parse(line) as ProxyStreamFrame
    if (frame.type === 'meta' && frame.response) {
      current = { ...frame.response, body: frame.response.body ?? '' }
      onPartial({ ...current })
    } else if (frame.type === 'chunk' && current) {
      current = {
        ...current,
        body: `${current.body ?? ''}${frame.text ?? ''}`,
        sizeBytes: frame.sizeBytes ?? current.sizeBytes,
      }
      onPartial({ ...current })
    } else if (frame.type === 'end' && current) {
      current = {
        ...current,
        sizeBytes: frame.sizeBytes ?? current.sizeBytes,
        durationMs: frame.durationMs ?? current.durationMs,
        timing: frame.timing ?? current.timing,
      }
      return current
    } else if (frame.type === 'error' && current) {
      current = { ...current, error: frame.code ?? 'upstream_unreachable' }
      return current
    }
    return null
  }
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      const finished = handle(buffer.slice(0, newline))
      buffer = buffer.slice(newline + 1)
      if (finished) return finished
      newline = buffer.indexOf('\n')
    }
  }
  const finished = handle(buffer + decoder.decode())
  if (finished) return finished
  if (!current) throw new Error('The stream relay ended before sending response metadata')
  return current
}

export function listMocks(workspaceId: string): Promise<MockWorkspace> {
  return data(`/mocks?workspaceId=${encodeURIComponent(workspaceId)}`)
}

export function createMock(input: MockRouteInput): Promise<MockRoute[]> {
  return data('/mocks', { method: 'POST', body: input })
}

export function updateMock(workspaceId: string, id: string, input: Omit<MockRouteInput, 'workspaceId'>): Promise<MockRoute[]> {
  return data(`/mocks/${encodeURIComponent(id)}?workspaceId=${encodeURIComponent(workspaceId)}`, { method: 'PUT', body: input })
}

export function deleteMock(workspaceId: string, id: string): Promise<MockRoute[]> {
  return data(`/mocks/${encodeURIComponent(id)}?workspaceId=${encodeURIComponent(workspaceId)}`, { method: 'DELETE' })
}

export function mockUrl(workspaceId: string, token: string, path: string): string {
  const base = `${BASE}/mock/${encodeURIComponent(workspaceId)}/${encodeURIComponent(token)}`
  const normalized = path.startsWith('/') ? path : `/${path}`
  return `${window.location.origin}${base}${normalized}`
}

export function exchangeOAuthToken(payload: OAuthTokenRequest): Promise<OAuthTokenResponse> {
  return data('/oauth2/token', { method: 'POST', body: payload, timeoutMs: 20_000 })
}

export function createWsTicket(
  url: string,
  headers: Array<{ key: string; value: string }>,
  protocols: string[] = [],
): Promise<WsTicketResponse> {
  return data('/ws-tickets', {
    method: 'POST',
    body: { url, headers, ...(protocols.length > 0 ? { protocols } : {}) },
  })
}

export function listFiles(kind?: FileKind): Promise<ApiTesterFile[]> {
  const query = kind ? `?kind=${encodeURIComponent(kind)}` : ''
  return data(`/files${query}`)
}

export function uploadFile(file: File | Blob, kind: FileKind, name: string): Promise<ApiTesterFile> {
  const form = new FormData()
  form.append('file', file, name)
  form.append('kind', kind)
  form.append('name', name)
  return data('/files', { method: 'POST', formData: form, timeoutMs: 60_000 })
}

export function uploadText(text: string, kind: FileKind, name: string, contentType: string): Promise<ApiTesterFile> {
  return uploadFile(new Blob([text], { type: contentType }), kind, name)
}

export async function deleteFile(id: string): Promise<void> {
  await data(`/files/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function fileUrl(id: string): string {
  return `${BASE}/files/${encodeURIComponent(id)}`
}

export async function fetchFileText(id: string): Promise<string> {
  const response = await fetch(fileUrl(id), {
    headers: {
      [CLIENT_HEADER]: '1',
      'Accept-Language': getLocale(),
    },
    credentials: 'same-origin',
  })
  if (!response.ok) {
    const body = await response.json().catch((error) => {
      console.warn('[inkstone] API Tester file error body could not be read', error)
      return null
    })
    throw routeApiError(response.status, body)
  }
  return response.text()
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
