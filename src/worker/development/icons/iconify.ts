import type { Env } from '../../env'
import { ApiError } from '../../lib/errors'
import { sha256Hex } from '../../lib/encoding'
import { getIconObject, putIconObject } from './r2'
import { storeIconBytes } from './upload-ingest'

const ICONIFY_API = 'https://api.iconify.design'
const SEARCH_TTL_MS = 5 * 60 * 1000
const searchMemory = new Map<string, { at: number; data: IconifySearchResult }>()

export interface IconifySearchResult {
  icons: string[]
  total: number
  limit: number
  start: number
}

export interface IconifyPickResult {
  imported: { name: string; id: string; deduped: boolean }[]
  failed: { name: string; error: string }[]
}

function assertPrefix(prefix: string): string {
  if (!/^[a-z0-9-]{1,64}$/i.test(prefix)) throw ApiError.badRequest('The Iconify prefix is not valid')
  return prefix.toLowerCase()
}

async function readLimitedJson<T>(url: string, maxBytes: number): Promise<T> {
  let response: Response
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/json' } })
  } catch {
    throw new ApiError(502, 'icons_import_fetch_failed', 'The Iconify service is unavailable')
  }
  if (!response.ok) throw new ApiError(502, 'icons_import_fetch_failed', `The Iconify service returned ${response.status}`)
  const declared = Number(response.headers.get('content-length') ?? '0')
  if (declared > maxBytes) throw new ApiError(502, 'icons_import_fetch_failed', 'The Iconify response is too large')
  const text = await response.text()
  if (new TextEncoder().encode(text).byteLength > maxBytes) throw new ApiError(502, 'icons_import_fetch_failed', 'The Iconify response is too large')
  try {
    return JSON.parse(text) as T
  } catch {
    throw new ApiError(502, 'icons_import_fetch_failed', 'The Iconify response was not valid JSON')
  }
}

export async function searchIconify(env: Env, query: string, prefix: string | undefined, limit: number): Promise<IconifySearchResult> {
  const normalized = query.trim().slice(0, 80)
  if (!normalized) throw ApiError.badRequest('The search query is empty')
  const prefixFilter = prefix ? assertPrefix(prefix) : ''
  const cacheKey = `development/icons/cache/iconify-search/${await sha256Hex(new TextEncoder().encode(`${normalized}|${prefixFilter}|${limit}`))}.json`
  const now = Date.now()
  const memory = searchMemory.get(cacheKey)
  if (memory && now - memory.at < SEARCH_TTL_MS) return memory.data
  const cached = await getIconObject(env, cacheKey)
  if (cached) {
    try {
      const parsed = JSON.parse(await cached.text()) as { at: number; data: IconifySearchResult }
      if (now - parsed.at < SEARCH_TTL_MS) {
        searchMemory.set(cacheKey, parsed)
        return parsed.data
      }
    } catch {
      searchMemory.delete(cacheKey)
    }
  }
  const params = new URLSearchParams({ query: normalized, limit: String(limit) })
  if (prefixFilter) params.set('prefixes', prefixFilter)
  const raw = await readLimitedJson<Partial<IconifySearchResult>>(`${ICONIFY_API}/search?${params.toString()}`, 512 * 1024)
  const data: IconifySearchResult = {
    icons: Array.isArray(raw.icons) ? raw.icons.filter((value): value is string => typeof value === 'string').slice(0, limit) : [],
    total: Number.isFinite(raw.total) ? Number(raw.total) : 0,
    limit: Number.isFinite(raw.limit) ? Number(raw.limit) : limit,
    start: Number.isFinite(raw.start) ? Number(raw.start) : 0,
  }
  searchMemory.set(cacheKey, { at: now, data })
  await putIconObject(env, cacheKey, new TextEncoder().encode(JSON.stringify({ at: now, data })), 'application/json', 'private, max-age=60')
  return data
}

interface IconifyCollectionResponse {
  width?: number
  height?: number
  icons?: Record<string, { body?: string; width?: number; height?: number }>
}

export async function pickIconifyIcons(
  c: { env: Env },
  userId: string,
  input: { prefix: string; icons: string[]; collectionId?: string | null; license?: string },
): Promise<IconifyPickResult> {
  const prefix = assertPrefix(input.prefix)
  const names = [...new Set(input.icons.map((name) => name.trim()).filter((name) => /^[a-z0-9-]{1,100}$/i.test(name)))].slice(0, 50)
  if (!names.length) throw ApiError.badRequest('No icons were selected')
  const params = new URLSearchParams({ icons: names.join(',') })
  const source = await readLimitedJson<IconifyCollectionResponse>(`${ICONIFY_API}/${encodeURIComponent(prefix)}.json?${params.toString()}`, 2 * 1024 * 1024)
  const result: IconifyPickResult = { imported: [], failed: [] }
  const width = Number.isFinite(source.width) && (source.width ?? 0) > 0 ? source.width! : 24
  const height = Number.isFinite(source.height) && (source.height ?? 0) > 0 ? source.height! : 24
  for (const name of names) {
    const icon = source.icons?.[name]
    if (!icon?.body) {
      result.failed.push({ name, error: 'The icon was not returned by Iconify' })
      continue
    }
    const iconWidth = Number.isFinite(icon.width) && (icon.width ?? 0) > 0 ? icon.width! : width
    const iconHeight = Number.isFinite(icon.height) && (icon.height ?? 0) > 0 ? icon.height! : height
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${iconWidth} ${iconHeight}" width="${iconWidth}" height="${iconHeight}">${icon.body}</svg>`
    try {
      const stored = await storeIconBytes(c, userId, {
        raw: new TextEncoder().encode(svg),
        mime: 'image/svg+xml',
        filename: `${name}.svg`,
        collectionIdRaw: input.collectionId ?? null,
        license: input.license ?? '',
        sourceUrl: `https://icon-sets.iconify.design/${encodeURIComponent(prefix)}/${encodeURIComponent(name)}/`,
      })
      result.imported.push({ name, id: stored.result.asset.id, deduped: stored.result.deduped })
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'The icon could not be imported'
      result.failed.push({ name, error: reason })
    }
  }
  return result
}