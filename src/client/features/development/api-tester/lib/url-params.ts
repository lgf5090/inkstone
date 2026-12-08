import { newApiTesterId } from '@shared/development/api-tester/ids'
import type { KeyValue } from '@shared/development/api-tester/types'

/**
 * The URL field and the params table are two views of one query string.
 *
 * Keeping them independent is what produced duplicate keys and a rewritten encoding: a reader who
 * pasted `?a=1` and then added an `a` row sent `?a=1&a=1`, and re-serialising the whole query through
 * `URLSearchParams` turned `a=b+c` into `a=b%2Bc` without anyone asking. Here the URL owns the query,
 * the table is derived from it, and a table edit is the only thing that rewrites the query.
 */

/** The one placeholder syntax `resolveVariable` understands; a table cell may still hold one. */
const PLACEHOLDER = /(\{\{\s*[^}]+?\s*\}\})/g

/** Characters RFC 3986 lets a query carry unencoded, including `%` so an existing escape survives. */
function isQuerySafe(character: string): boolean {
  return /[A-Za-z0-9\-._~!$&'()*+,;=:@/?%]/.test(character)
}

function encodeQueryText(text: string): string {
  let out = ''
  for (const character of text) out += isQuerySafe(character) ? character : encodeURIComponent(character)
  return out
}

/** Encodes a table cell for the query while leaving any `{{variable}}` it holds resolvable. */
function encodeKeepingPlaceholders(value: string): string {
  return value
    .split(PLACEHOLDER)
    .map((part, index) => (index % 2 === 1 ? part : encodeURIComponent(part)))
    .join('')
}

function decodePart(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    // A query a reader typed by hand can hold a lone `%`; showing it as typed beats throwing.
    return raw
  }
}

/** Where the query starts and ends, or `null` when the `?` sits inside a fragment. */
function queryBounds(url: string): { start: number; end: number } | null {
  const start = url.indexOf('?')
  if (start < 0) return null
  const hash = url.indexOf('#')
  if (hash >= 0 && hash < start) return null
  return { start, end: hash >= 0 ? hash : url.length }
}

/** The URL with its query removed, keeping any fragment. */
export function urlWithoutQuery(url: string): string {
  const bounds = queryBounds(url)
  if (!bounds) return url
  return url.slice(0, bounds.start) + url.slice(bounds.end)
}

function rebuild(url: string, query: string): string {
  if (query === '') return urlWithoutQuery(url)
  const base = urlWithoutQuery(url)
  const hash = base.indexOf('#')
  return hash < 0 ? `${base}?${query}` : `${base.slice(0, hash)}?${query}${base.slice(hash)}`
}

/**
 * The table rows a URL's query describes, followed by the rows the URL does not carry.
 *
 * A row the URL does not carry is off — that is what disabling means — so it is marked unchecked
 * rather than dropped, and a reader who deletes a pair from the URL can still see it and turn it
 * back on. A row with no key cannot appear in a query at all, so it keeps whatever the reader set.
 */
export function paramsFromUrl(url: string, previous: readonly KeyValue[]): KeyValue[] {
  const bounds = queryBounds(url)
  const query = bounds ? url.slice(bounds.start + 1, bounds.end) : ''
  const rows: KeyValue[] = []
  const reused = new Set<string>()
  for (const pair of query.split('&')) {
    if (pair === '') continue
    const separator = pair.indexOf('=')
    const key = decodePart(separator < 0 ? pair : pair.slice(0, separator))
    const value = decodePart(separator < 0 ? '' : pair.slice(separator + 1))
    const earlier = previous.find((row) => row.key === key && row.value === value && !reused.has(row.id))
    if (earlier) reused.add(earlier.id)
    rows.push({ id: earlier?.id ?? newApiTesterId(), key, value, enabled: true })
  }
  const inUrl = new Set(rows.map((row) => row.key))
  for (const row of previous) {
    if (inUrl.has(row.key) || reused.has(row.id)) continue
    rows.push(row.key.trim() === '' ? row : { ...row, enabled: false })
  }
  return rows
}

/** The URL a table's enabled rows describe, leaving the rest of the URL alone. */
export function urlFromParams(url: string, params: readonly KeyValue[]): string {
  const query = params
    .filter((param) => param.enabled && param.key.trim() !== '')
    .map((param) => `${encodeKeepingPlaceholders(param.key)}=${encodeKeepingPlaceholders(param.value)}`)
    .join('&')
  return rebuild(url, query)
}

/** The keys a URL's query already carries, so a send never appends a second copy of one. */
export function queryKeysOf(url: string): Set<string> {
  const bounds = queryBounds(url)
  const query = bounds ? url.slice(bounds.start + 1, bounds.end) : ''
  const keys = new Set<string>()
  for (const pair of query.split('&')) {
    if (pair === '') continue
    const separator = pair.indexOf('=')
    keys.add(decodePart(separator < 0 ? pair : pair.slice(0, separator)))
  }
  return keys
}

/**
 * Appends one pair to a resolved URL's query.
 *
 * An appended pair is a new pair, so its key and value are escaped in full — `&` and `=` are the
 * separators and leaving them raw would split the pair in two. Everything already in the query is
 * left alone rather than round-tripped through `URLSearchParams`, which is what used to turn
 * `a=b+c` into `a=b%2Bc`.
 */
export function appendQueryPair(url: string, key: string, value: string): string {
  const bounds = queryBounds(url)
  const existing = bounds ? url.slice(bounds.start + 1, bounds.end) : ''
  const pair = `${encodeURIComponent(key)}=${encodeURIComponent(value)}`
  return rebuild(url, existing === '' ? pair : `${existing}&${pair}`)
}

/** Encodes only the characters a resolved query cannot carry raw, leaving the path untouched. */
export function encodeResolvedQuery(url: string): string {
  const bounds = queryBounds(url)
  if (!bounds) return url
  const query = url.slice(bounds.start + 1, bounds.end)
  return rebuild(url, encodeQueryText(query))
}
