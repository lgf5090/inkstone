import { normalizeLinkUrl, type NavCheckError, type NavCheckLevel, type NavLink } from '@shared/nav/model'
import { useSession } from '../../store/session'
import { isNavCheckLevel } from './api'
import { useNavStore } from './nav-store'

export const CACHE_LIMIT = 2_000
export const CACHE_TTL_MS = 24 * 60 * 60 * 1000

export interface CheckRow {
  url: string
  status: number | null
  ok: boolean
  level: NavCheckLevel
  durationMs: number
  errorCode?: NavCheckError
  finalUrl?: string
  checkedAt: number
}

const CHECK_ERRORS: ReadonlySet<string> = new Set<NavCheckError>([
  'timeout',
  'network',
  'dns_unavailable',
  'blocked_target',
  'invalid_url',
  'too_many_redirects',
  'http_error',
])

export function trimCache(rows: Record<string, CheckRow>, now = Date.now()): [string, CheckRow][] {
  return Object.entries(rows)
    .filter(([, row]) => now - row.checkedAt < CACHE_TTL_MS)
    .sort((left, right) => right[1].checkedAt - left[1].checkedAt)
    .slice(0, CACHE_LIMIT)
}

export function normalizedLinkUrl(link: NavLink): string {
  return normalizeLinkUrl(link.url) ?? link.url
}

function parseRow(value: unknown): CheckRow | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (typeof raw.url !== 'string') return null
  if (typeof raw.checkedAt !== 'number' || !Number.isFinite(raw.checkedAt)) return null
  if (typeof raw.durationMs !== 'number' || !Number.isFinite(raw.durationMs)) return null
  if (typeof raw.ok !== 'boolean') return null
  if (typeof raw.level !== 'string' || !isNavCheckLevel(raw.level)) return null
  if (raw.status !== null && typeof raw.status !== 'number') return null
  const row: CheckRow = {
    url: normalizeLinkUrl(raw.url) ?? raw.url,
    status: raw.status as number | null,
    ok: raw.ok,
    level: raw.level,
    durationMs: raw.durationMs,
    checkedAt: raw.checkedAt,
  }
  if (typeof raw.errorCode === 'string' && CHECK_ERRORS.has(raw.errorCode)) row.errorCode = raw.errorCode as NavCheckError
  if (typeof raw.finalUrl === 'string') row.finalUrl = raw.finalUrl
  return row
}

function cacheKey(): string | null {
  const userId = useSession.getState().user?.id
  return userId ? `inkstone.nav.linkCheck.${userId}` : null
}

export function readCache(links: readonly NavLink[], now = Date.now()): { rows: Record<string, CheckRow>; lastCheckedAt: number | null } {
  const empty = { rows: {} as Record<string, CheckRow>, lastCheckedAt: null }
  if (typeof window === 'undefined') return empty
  const key = cacheKey()
  if (!key) return empty
  const byId = new Map(links.map((link) => [link.id, link]))
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return empty
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty
    const rows: Record<string, CheckRow> = {}
    for (const [linkId, value] of Object.entries(parsed as Record<string, unknown>)) {
      const link = byId.get(linkId)
      const row = parseRow(value)
      if (!link || !row || row.url !== normalizedLinkUrl(link) || now - row.checkedAt >= CACHE_TTL_MS) continue
      rows[linkId] = row
    }
    const kept = trimCache(rows, now)
    const lastCheckedAt = kept.reduce((latest, [, row]) => Math.max(latest, row.checkedAt), 0)
    return { rows: Object.fromEntries(kept), lastCheckedAt: lastCheckedAt || null }
  } catch (error) {
    console.warn('[inkstone] Navigation check cache could not be read:', error)
    return empty
  }
}

export function writeCache(rows: Record<string, CheckRow>, now = Date.now()): void {
  if (typeof window === 'undefined') return
  const key = cacheKey()
  if (!key) return
  const byId = new Map(useNavStore.getState().links.map((link) => [link.id, link]))
  const current = Object.fromEntries(Object.entries(rows).filter(([id, row]) => {
    const link = byId.get(id)
    return link && row.url === normalizedLinkUrl(link)
  }))
  const kept = trimCache(current, now)
  try {
    window.localStorage.setItem(key, JSON.stringify(Object.fromEntries(kept)))
  } catch (error) {
    console.warn('[inkstone] Navigation check cache could not be written:', error)
  }
}
