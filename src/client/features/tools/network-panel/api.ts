/**
 * API client for `/api/tools/network-panel/*`.
 *
 * The speed test itself is not here: its payload is read straight from the response stream by the
 * engine, because a JSON helper would have to buffer exactly the bytes the measurement is counting.
 */
import type {
  NetworkPanelHistory,
  NetworkPanelInfo,
  NetworkPanelNode,
  NetworkPanelRun,
  NetworkPanelRunInput,
  NetworkPanelSettings,
  TransferDirection,
} from '@shared/tools/network-panel/types'
import { DOWNLOAD_PATH } from '@shared/tools/network-panel/types'
import type { SettingsPatch } from '@shared/tools/network-panel/schemas'
import { request } from '../../../lib/api'

interface ApiData<T> {
  data: T
}

export interface RunListQuery {
  cursor?: string | null
  direction?: TransferDirection
  node?: string | null
}

/**
 * One chunk within five seconds, then cancel.
 *
 * Only the built-in download endpoint is probed with the reader's cookies. Any other address — a
 * same-origin path the reader typed or an external URL — is fetched without credentials, so probing a
 * saved address can never turn into an authenticated GET against an arbitrary page on this origin.
 * External origins also need CORS and the deployment's connect-src policy to allow the request.
 */
export async function probeAddress(url: string, timeoutMs = 5_000): Promise<boolean> {
  const signal = AbortSignal.timeout(timeoutMs)
  try {
    const baseOrigin = typeof location !== 'undefined' ? location.origin : 'http://localhost'
    const parsed = new URL(url, baseOrigin)
    const builtin = parsed.origin === baseOrigin && parsed.pathname === DOWNLOAD_PATH
    const target = builtin ? `${DOWNLOAD_PATH}?bytes=1048576&_np=probe` : url
    const response = await fetch(target, {
      mode: parsed.origin === baseOrigin ? 'same-origin' : 'cors',
      cache: 'no-store',
      credentials: builtin ? 'same-origin' : 'omit',
      referrerPolicy: 'no-referrer',
      signal,
    })
    if (!response.ok || !response.body) return false
    const reader = response.body.getReader()
    const { value } = await reader.read()
    try {
      await reader.cancel()
    } catch {
      // The probe only needs the first chunk; a cancel that races the close is still a success.
    }
    return Boolean(value && value.length > 0)
  } catch {
    return false
  }
}

/** A handful of round trips in a row; throws only when every attempt failed. */
export async function samplePings(count = 3): Promise<number[]> {
  const samples: number[] = []
  let lastError: unknown = null
  for (let index = 0; index < count; index += 1) {
    try {
      samples.push(await networkPanelApi.ping())
    } catch (error) {
      lastError = error
    }
  }
  if (samples.length === 0 && lastError) {
    throw lastError instanceof Error ? lastError : new Error('Latency probe failed')
  }
  return samples
}

export const networkPanelApi = {
  getSettings: () =>
    request<ApiData<NetworkPanelSettings>>('/api/tools/network-panel/settings')
      .then((response) => response.data),

  saveSettings: (patch: SettingsPatch) =>
    request<ApiData<NetworkPanelSettings>>('/api/tools/network-panel/settings', { method: 'PUT', body: patch })
      .then((response) => response.data),

  listNodes: () =>
    request<ApiData<NetworkPanelNode[]>>('/api/tools/network-panel/nodes')
      .then((response) => response.data),

  createNode: (label: string, url: string) =>
    request<ApiData<NetworkPanelNode>>('/api/tools/network-panel/nodes', {
      method: 'POST',
      body: { label, url },
    }).then((response) => response.data),

  deleteNode: (id: string) =>
    request<ApiData<{ removed: boolean }>>(`/api/tools/network-panel/nodes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }).then((response) => response.data),

  listRuns: (limit: number, offset = 0, query: RunListQuery = {}) => {
    const params = new URLSearchParams({ limit: String(limit) })
    if (query.cursor) params.set('cursor', query.cursor)
    else if (offset > 0) params.set('offset', String(offset))
    if (query.direction) params.set('direction', query.direction)
    if (query.node) params.set('node', query.node)
    return request<ApiData<NetworkPanelHistory>>(`/api/tools/network-panel/runs?${params.toString()}`)
      .then((response) => response.data)
  },

  recordRun: (input: NetworkPanelRunInput) =>
    request<ApiData<NetworkPanelRun>>('/api/tools/network-panel/runs', { method: 'POST', body: input })
      .then((response) => response.data),

  deleteRun: (id: string) =>
    request<ApiData<{ removed: boolean; summary: NetworkPanelHistory['summary'] }>>(
      `/api/tools/network-panel/runs/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ).then((response) => response.data),

  clearRuns: () =>
    request<ApiData<{ removed: number }>>('/api/tools/network-panel/runs', { method: 'DELETE' })
      .then((response) => response.data),

  getInfo: () =>
    request<ApiData<NetworkPanelInfo>>('/api/tools/network-panel/info')
      .then((response) => response.data),

  /** Round-trip to this deployment, measured by the caller around this call. */
  ping: async (): Promise<number> => {
    const started = performance.now()
    const response = await fetch('/api/tools/network-panel/ping', {
      cache: 'no-store',
      credentials: 'same-origin',
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    await response.json()
    return Math.round(performance.now() - started)
  },
}