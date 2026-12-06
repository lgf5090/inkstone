/**
 * R2 Data Catalog (Basin Catalog) and R2 SQL.
 *
 * A catalog is an R2 bucket that holds Apache Iceberg metadata; the catalog endpoints are ordinary
 * Cloudflare API calls, so they go through `cfFetch`. R2 SQL is not on api.cloudflare.com: it has its
 * own host, and its response shape is not the `{ result }` envelope the rest of the API uses. The
 * query route therefore calls that host directly, normalises rows here, and passes the raw body back
 * so a reader can still inspect an unfamiliar shape.
 *
 * R2 SQL only accepts a bearer API token. A global-key account gets a clear error instead of a
 * request that would fail upstream with a message about the wrong credential type.
 */
import type { CloudflareAuth } from './cf-api'
import { cfFetch, CloudflareApiError, upstreamApiError } from './cf-api'
import { ApiError } from '../lib/errors'

const R2_SQL_BASE = 'https://api.sql.cloudflarestorage.com/api/v1'
const R2_SQL_TIMEOUT_MS = 60_000
const R2_SQL_MAX_QUERY = 4_000
const PAGE_SIZE = 100

export interface R2CatalogInfo {
  id: string
  bucket: string
  name: string
  status: string
  credentialStatus: string | null
}

export interface R2CatalogNamespace {
  namespace: string[]
  uuid: string | null
  createdAt: string | null
  updatedAt: string | null
}

export interface R2CatalogTable {
  name: string
  namespace: string[]
  uuid: string | null
  location: string | null
  metadataLocation: string | null
  createdAt: string | null
  updatedAt: string | null
}

export interface R2SqlResult {
  warehouse: string
  query: string
  columns: string[]
  rows: Record<string, unknown>[]
  raw: unknown
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function catalogPath(accountId: string): string {
  return `/accounts/${encodeURIComponent(accountId)}/basin-catalog`
}

export async function listR2Catalogs(auth: CloudflareAuth, accountId: string): Promise<R2CatalogInfo[]> {
  const body = await cfFetch<{ result?: { warehouses?: unknown[] } }>(auth, catalogPath(accountId))
  return (body.result?.warehouses ?? []).flatMap((raw): R2CatalogInfo[] => {
    const row = record(raw)
    const bucket = text(row.bucket)
    if (!bucket) return []
    return [{
      id: text(row.id) ?? bucket,
      bucket,
      name: text(row.name) ?? bucket,
      status: text(row.status) ?? 'unknown',
      credentialStatus: text(row.credential_status),
    }]
  })
}

export async function listR2CatalogNamespaces(
  auth: CloudflareAuth,
  accountId: string,
  bucket: string,
): Promise<R2CatalogNamespace[]> {
  const query = new URLSearchParams({
    page_size: String(PAGE_SIZE),
    return_details: 'true',
    return_uuids: 'true',
  })
  const body = await cfFetch<{
    result?: {
      namespaces?: unknown[]
      details?: unknown[]
      namespace_uuids?: unknown[]
      next_page_token?: unknown
    }
  }>(auth, `${catalogPath(accountId)}/${encodeURIComponent(bucket)}/namespaces?${query.toString()}`)
  const result = body.result ?? {}
  if (Array.isArray(result.details) && result.details.length > 0) {
    return result.details.flatMap((raw): R2CatalogNamespace[] => {
      const row = record(raw)
      const namespace = strings(row.namespace)
      if (namespace.length === 0) return []
      return [{
        namespace,
        uuid: text(row.namespace_uuid),
        createdAt: text(row.created_at),
        updatedAt: text(row.updated_at),
      }]
    })
  }
  const uuids = Array.isArray(result.namespace_uuids) ? result.namespace_uuids : []
  return (result.namespaces ?? []).flatMap((raw, index): R2CatalogNamespace[] => {
    const namespace = strings(raw)
    if (namespace.length === 0) return []
    return [{
      namespace,
      uuid: text(uuids[index]),
      createdAt: null,
      updatedAt: null,
    }]
  })
}

export async function listR2CatalogTables(
  auth: CloudflareAuth,
  accountId: string,
  bucket: string,
  namespace: string[],
): Promise<R2CatalogTable[]> {
  if (namespace.length === 0) throw ApiError.badRequest('A namespace is required')
  const query = new URLSearchParams({
    page_size: String(PAGE_SIZE),
    return_details: 'true',
    return_uuids: 'true',
  })
  // Nested namespaces are joined with the unit separator the catalog API documents (`%1F`).
  const namespacePath = encodeURIComponent(namespace.join('\u001f'))
  const body = await cfFetch<{
    result?: {
      identifiers?: unknown[]
      details?: unknown[]
      table_uuids?: unknown[]
      next_page_token?: unknown
    }
  }>(
    auth,
    `${catalogPath(accountId)}/${encodeURIComponent(bucket)}/namespaces/${namespacePath}/tables?${query.toString()}`,
  )
  const result = body.result ?? {}
  if (Array.isArray(result.details) && result.details.length > 0) {
    return result.details.flatMap((raw): R2CatalogTable[] => {
      const row = record(raw)
      const identifier = record(row.identifier)
      const name = text(identifier.name)
      if (!name) return []
      return [{
        name,
        namespace: strings(identifier.namespace),
        uuid: text(row.table_uuid),
        location: text(row.location),
        metadataLocation: text(row.metadata_location),
        createdAt: text(row.created_at),
        updatedAt: text(row.updated_at),
      }]
    })
  }
  const uuids = Array.isArray(result.table_uuids) ? result.table_uuids : []
  return (result.identifiers ?? []).flatMap((raw, index): R2CatalogTable[] => {
    const row = record(raw)
    const name = text(row.name)
    if (!name) return []
    return [{
      name,
      namespace: strings(row.namespace),
      uuid: text(uuids[index]),
      location: null,
      metadataLocation: null,
      createdAt: null,
      updatedAt: null,
    }]
  })
}

function rowsOf(value: unknown, columns: string[]): Record<string, unknown>[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item): Record<string, unknown>[] => {
    if (Array.isArray(item)) {
      const row: Record<string, unknown> = {}
      item.forEach((cell, index) => {
        row[columns[index] ?? `column_${index + 1}`] = cell
      })
      return [row]
    }
    if (item && typeof item === 'object') return [item as Record<string, unknown>]
    return [{ value: item }]
  })
}

/** Flatten the shapes R2 SQL has used: a plain array, `{rows}`, `{data}`, or either wrapped in `result`. */
export function normalizeR2SqlRows(raw: unknown): { columns: string[]; rows: Record<string, unknown>[] } {
  let payload: unknown = raw
  const outer = record(payload)
  if (outer.result !== undefined) payload = outer.result
  if (Array.isArray(payload)) {
    const rows = rowsOf(payload, [])
    return { columns: columnsOf(rows), rows }
  }
  const body = record(payload)
  const columns = strings(body.columns)
  const rows = rowsOf(Array.isArray(body.rows) ? body.rows : body.data, columns)
  return { columns: columns.length > 0 ? columns : columnsOf(rows), rows }
}

function columnsOf(rows: Record<string, unknown>[]): string[] {
  const seen: string[] = []
  for (const row of rows) {
    for (const key of Object.keys(row)) if (!seen.includes(key)) seen.push(key)
  }
  return seen
}

export async function runR2Sql(
  auth: CloudflareAuth,
  accountId: string,
  warehouse: string,
  query: string,
): Promise<R2SqlResult> {
  if (auth.auth_type === 'global_key') {
    throw ApiError.badRequest('R2 SQL needs an API token; a global API key cannot be used')
  }
  if (!auth.api_token) throw ApiError.badRequest('This account has no API token for R2 SQL')
  if (query.length > R2_SQL_MAX_QUERY) {
    throw ApiError.tooLarge(`An R2 SQL query may contain at most ${R2_SQL_MAX_QUERY} characters`)
  }
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), R2_SQL_TIMEOUT_MS)
  let response: Response
  try {
    response = await fetch(
      `${R2_SQL_BASE}/accounts/${encodeURIComponent(accountId)}/r2-sql/query/${encodeURIComponent(warehouse)}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.api_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ query }),
        signal: controller.signal,
      },
    )
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') {
      throw new ApiError(502, 'cloudflare_upstream', 'R2 SQL did not answer in time')
    }
    throw new ApiError(
      502,
      'cloudflare_upstream',
      `R2 SQL could not be reached: ${(error as Error)?.message ?? 'network error'}`,
    )
  } finally {
    clearTimeout(timeout)
  }
  const body = await response.text()
  if (!response.ok) throw upstreamApiError(new CloudflareApiError({ status: response.status, body }))
  let raw: unknown = null
  if (body.trim()) {
    try {
      raw = JSON.parse(body) as unknown
    } catch {
      throw new ApiError(502, 'cloudflare_upstream', 'R2 SQL answered with something that is not JSON')
    }
  }
  const normalized = normalizeR2SqlRows(raw)
  return { warehouse, query, columns: normalized.columns, rows: normalized.rows, raw }
}
