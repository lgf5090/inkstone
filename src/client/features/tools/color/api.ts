/**
 * Color Assistant Client REST API
 */

import type { ColorHistorySource } from '@shared/tools/color/contract'
import type {
  AiPaletteRequest,
  AiPaletteResult,
  ColorHistoryItem,
  ColorSettings,
  PaletteColorItem,
  PoeticInterpretResult,
  UserColorFavorite,
  UserColorPalette,
} from '@shared/tools/color/types'

const BASE_URL = '/api/tools/color'

const HEADERS = {
  'Content-Type': 'application/json',
  'X-Inkstone-Client': '1',
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...HEADERS,
      ...(options.headers || {}),
    },
  })

  if (!res.ok) {
    let errorMsg = `HTTP ${res.status}`
    try {
      const data = (await res.json()) as { error?: string; message?: string }
      if (data && (data.error || data.message)) {
        errorMsg = data.error || data.message || errorMsg
      }
    } catch {
      // Best effort: a non-JSON error body (gateway HTML, empty response) keeps the HTTP status message above.
    }
    // The status travels with the error so callers can tell "already saved" (409) from a real failure.
    throw Object.assign(new Error(errorMsg), { status: res.status })
  }

  const json = (await res.json()) as { ok?: unknown; data?: T; error?: string; message?: string } | null
  if (!json || typeof json !== 'object') {
    throw new Error('Invalid response from the color service')
  }
  // A 200 with `ok: false` is still a failure; the old code handed the envelope back as if it were data.
  if (json.ok !== true) {
    throw new Error(json.error || json.message || 'Color request failed')
  }
  if ('data' in json) {
    return json.data as T
  }
  // DELETE endpoints answer `{ ok: true, message }` without a data field; callers type them accordingly.
  return json as unknown as T
}

export const colorApi = {
  // Settings
  getSettings: () => request<ColorSettings>('/settings'),
  updateSettings: (partial: Partial<ColorSettings>) =>
    request<ColorSettings>('/settings', {
      method: 'PUT',
      body: JSON.stringify(partial),
    }),

  // Favorites
  listFavorites: (tag?: string) =>
    request<UserColorFavorite[]>(`/favorites${tag ? `?tag=${encodeURIComponent(tag)}` : ''}`),
  createFavorite: (data: { id?: string; name?: string; hex: string; tags?: string[]; note?: string }) =>
    request<UserColorFavorite>('/favorites', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateFavorite: (id: string, data: { name?: string; tags?: string[]; note?: string }) =>
    request<UserColorFavorite>(`/favorites/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  /**
   * Save the order the reader put the collection in, as the whole list of ids from first to last.
   *
   * One request rather than one per moved row: two writes for a swap would land in whatever order the
   * network chose, and the list would end up sorted by arrival instead of by the reader's drag.
   */
  reorderFavorites: (ids: string[]) =>
    request<UserColorFavorite[]>('/favorites/-/order', { method: 'PUT', body: JSON.stringify({ ids }) }),
  deleteFavorite: (id: string) =>
    request<{ ok: true; message?: string }>(`/favorites/${id}`, {
      method: 'DELETE',
    }),

  // Palettes (Multi-color palette sets)
  listPalettes: (filter?: { sourceType?: string; tag?: string; onlyFavorites?: boolean }) => {
    const params = new URLSearchParams()
    if (filter?.sourceType) params.set('sourceType', filter.sourceType)
    if (filter?.tag) params.set('tag', filter.tag)
    if (filter?.onlyFavorites) params.set('onlyFavorites', 'true')
    const qs = params.toString()
    return request<UserColorPalette[]>(`/palettes${qs ? `?${qs}` : ''}`)
  },
  createPalette: (data: {
    id?: string
    title: string
    colors: PaletteColorItem[]
    sourceType?: UserColorPalette['sourceType']
    description?: string
    tags?: string[]
    likesCount?: number
    previewSvg?: string
    isFavorite?: boolean
  }) =>
    request<UserColorPalette>('/palettes', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updatePalette: (
    id: string,
    data: {
      title?: string
      colors?: PaletteColorItem[]
      description?: string
      tags?: string[]
      isFavorite?: boolean
    },
  ) =>
    request<UserColorPalette>(`/palettes/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  deletePalette: (id: string) =>
    request<{ ok: true; message?: string }>(`/palettes/${id}`, {
      method: 'DELETE',
    }),
  reorderPalettes: (ids: string[]) =>
    request<UserColorPalette[]>('/palettes/-/order', { method: 'PUT', body: JSON.stringify({ ids }) }),
  togglePaletteFavorite: (id: string) =>
    request<UserColorPalette>(`/palettes/${id}/favorite`, {
      method: 'POST',
    }),

  // History
  listHistory: (limit?: number) =>
    request<ColorHistoryItem[]>(`/history${limit ? `?limit=${limit}` : ''}`),
  addHistory: (hex: string, source?: ColorHistorySource) =>
    request<ColorHistoryItem>('/history', {
      method: 'POST',
      body: JSON.stringify({ hex, source }),
    }),
  clearHistory: () =>
    request<{ ok: true; message?: string }>('/history', {
      method: 'DELETE',
    }),

  // AI
  generateAiPalette: (body: AiPaletteRequest) =>
    request<AiPaletteResult>('/ai/generate', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  interpretColors: (colors: string[], theme?: string) =>
    request<PoeticInterpretResult>('/ai/interpret', {
      method: 'POST',
      body: JSON.stringify({ colors, theme }),
    }),

  // Assets (R2)
  uploadAsset: (data: {
    assetType: 'image_card' | 'palette_poster' | 'gradient_export' | 'ase'
    fileFormat: 'png' | 'jpg' | 'svg' | 'ase'
    data: string
    metadata?: Record<string, unknown>
  }) =>
    request<{
      id: string
      r2Key: string
      fileSize: number
      fileFormat: string
      downloadUrl: string
    }>('/assets/upload', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
}
