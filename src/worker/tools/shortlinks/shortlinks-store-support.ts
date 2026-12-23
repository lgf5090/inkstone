/** Shortlinks store constants and pure row mapping helpers. */
import type { OgPreview, RoutingRules } from '@shared/tools/shortlinks/types'
import { parseRoutingRules } from '@shared/tools/shortlinks/routing'
import { parseOgPreview } from './og'
/** One visitor's repeat visit inside this window is a reload, not a second click. */
export const CLICK_DEDUPE_WINDOW_SECONDS = 30

/**
 * D1 rejects a statement past roughly a hundred bound parameters. A slug lookup binds one user id
 * per link plus a trailing scope id, so wide pages, exports and bundle reads have to ask in slices.
 */
export const LINK_ID_CHUNK_SIZE = 50

export function routingRulesFromRow(raw: string | null | undefined): RoutingRules | null {
  const rules = parseRoutingRules(raw)
  return Object.keys(rules).length > 0 ? rules : null
}

export function ogPreviewFromRow(raw: string | null | undefined): OgPreview | null {
  return parseOgPreview(raw)
}

/** Escapes LIKE wildcards so a user search is matched literally (use with ESCAPE '\'). */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&')
}

export function normalizeUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/[?#]+$/, '')
}

/**
 * Dedupe key for a target URL. Only the scheme and authority (host, port, credentials) are
 * case-insensitive; path and query values keep their case because servers may treat them as distinct.
 */
export function normalizedUrlKey(rawUrl: string): string {
  const cleaned = normalizeUrl(rawUrl)
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)(.*)$/i.exec(cleaned)
  if (!match) return cleaned.toLowerCase()
  return `${match[1].toLowerCase()}://${match[2].toLowerCase()}${match[3]}`
}

export function clip(value: string | null | undefined, max: number): string | null {
  if (!value) return null
  return value.length > max ? value.slice(0, max) : value
}

export function csvCell(value: string): string {
  const guarded = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return `"${guarded.replace(/"/g, '""')}"`
}
