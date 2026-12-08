import { D1_MAX_BOUND_PARAMETERS, D1_MAX_SQL_BYTES, MAX_QUERY_BYTES, MAX_QUERY_ROWS } from '@shared/development/database/types'
import type { D1DatabasePage, D1DatabasePagination } from '@shared/development/database/types'
import { NO_REDIRECT, isRedirectResponse } from '../../lib/no-redirect'
import { utf8ByteLength } from '@shared/text-utils'

export const D1_API_BASE = 'https://api.cloudflare.com/client/v4'

export const D1_REQUEST_TIMEOUT_MS = 30_000
export const D1_SINGLE_RESPONSE_BYTES = MAX_QUERY_BYTES + 1024 * 1024
export const D1_BATCH_RESPONSE_BYTES = MAX_QUERY_BYTES * 2

export interface D1RawResult {
  columns: string[]
  rows: unknown[][]
  rowsAffected?: number
  meta?: Record<string, unknown>
  truncated?: boolean
}

export interface D1QueryOptions {
  accountId: string
  apiToken: string
  databaseId: string
  sql: string
  params?: unknown[]
  signal?: AbortSignal
}

export interface D1DatabaseListOptions {
  accountId: string
  apiToken: string
  page?: number
  perPage?: number
  name?: string
  signal?: AbortSignal
}

export interface D1BatchOptions {
  accountId: string
  apiToken: string
  databaseId: string
  statements: Array<{ sql: string; params?: unknown[] }>
  signal?: AbortSignal
}

export interface D1DatabaseInfo {
  uuid: string
  name: string
}

export class D1ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly statementIndex?: number,
  ) {
    super(message)
    this.name = 'D1ApiError'
  }
}

interface D1ApiEnvelope<T> {
  success?: boolean
  result?: T
  result_info?: {
    page?: number
    per_page?: number
    total_pages?: number
  }
  errors?: Array<{ message?: string }>
}

interface D1ApiQueryEntry {
  success?: boolean
  results?: Array<Record<string, unknown>>
  meta?: Record<string, unknown>
}

function queryUrl(accountId: string, databaseId: string): string {
  return `${D1_API_BASE}/accounts/${encodeURIComponent(accountId)}/d1/database/${encodeURIComponent(databaseId)}/query`
}

function authorizationHeader(apiToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiToken}`,
    'Content-Type': 'application/json',
  }
}

function blobLiteral(bytes: Uint8Array): string {
  let hex = ''
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0')
  return `X'${hex}'`
}

export function encodeD1Statement(sql: string, params: unknown[] = []): { sql: string; params: unknown[] } {
  if (params.length > D1_MAX_BOUND_PARAMETERS) {
    throw new D1ApiError(400, `D1 accepts at most ${D1_MAX_BOUND_PARAMETERS} bound parameters per statement`)
  }
  const used = new Set<number>()
  const encodedParams: unknown[] = []
  let output = ''
  let nextIndex = 0

  const nextParameterIndex = (): number => {
    while (used.has(nextIndex) && nextIndex < params.length) nextIndex += 1
    if (nextIndex >= params.length) throw new D1ApiError(400, 'The SQL statement has more placeholders than bound parameters')
    return nextIndex
  }
  const appendParameter = (index: number): string => {
    if (!Number.isInteger(index) || index < 0 || index >= params.length) {
      throw new D1ApiError(400, `The SQL statement references missing parameter ${index + 1}`)
    }
    used.add(index)
    const value = params[index]
    if (value === undefined) throw new D1ApiError(400, 'D1 parameters cannot be undefined')
    if (value instanceof Uint8Array) return blobLiteral(value)
    if (typeof value === 'bigint') {
      encodedParams.push(value.toString())
      return 'CAST(? AS INTEGER)'
    }
    encodedParams.push(value)
    return '?'
  }

  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index]!
    if (char === "'" || char === '"' || char === '`' || char === '[') {
      const closing = char === '[' ? ']' : char
      output += char
      index += 1
      while (index < sql.length) {
        const quoted = sql[index]!
        output += quoted
        if (quoted === closing) {
          if (sql[index + 1] === closing && char !== '[') {
            output += sql[index + 1]
            index += 1
          } else {
            break
          }
        }
        index += 1
      }
      continue
    }
    if (char === '-' && sql[index + 1] === '-') {
      const end = sql.indexOf('\n', index + 2)
      if (end < 0) {
        output += sql.slice(index)
        break
      }
      output += sql.slice(index, end)
      index = end - 1
      continue
    }
    if (char === '/' && sql[index + 1] === '*') {
      const end = sql.indexOf('*/', index + 2)
      if (end < 0) throw new D1ApiError(400, 'The SQL statement has an unclosed block comment')
      output += sql.slice(index, end + 2)
      index = end + 1
      continue
    }
    if (char === '?') {
      let end = index + 1
      while (end < sql.length && /\d/.test(sql[end]!)) end += 1
      const parameterIndex = end > index + 1 ? Number(sql.slice(index + 1, end)) - 1 : nextParameterIndex()
      output += appendParameter(parameterIndex)
      index = end - 1
      continue
    }
    if ((char === ':' || char === '@' || char === '$') && /[A-Za-z_]/.test(sql[index + 1] ?? '')) {
      let end = index + 2
      while (end < sql.length && /[A-Za-z0-9_]/.test(sql[end]!)) end += 1
      output += appendParameter(nextParameterIndex())
      index = end - 1
      continue
    }
    output += char
  }
  if (used.size !== params.length) {
    throw new D1ApiError(400, 'The SQL statement does not use every bound parameter')
  }
  if (utf8ByteLength(output) > D1_MAX_SQL_BYTES) {
    throw new D1ApiError(400, `D1 SQL exceeds the ${D1_MAX_SQL_BYTES} byte limit after parameter encoding`)
  }
  return { sql: output, params: encodedParams }
}

function firstErrorMessage(body: unknown, fallback: string): string {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fallback
  const errors = (body as { errors?: unknown }).errors
  if (!Array.isArray(errors)) return fallback
  for (const entry of errors) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const message = (entry as { message?: unknown }).message
    if (typeof message === 'string' && message.trim()) return message
  }
  return fallback
}

export function d1DatabasePath(accountId: string, databaseId?: string, suffix = ''): string {
  const base = `/accounts/${encodeURIComponent(accountId)}/d1/database`
  return `${base}${databaseId === undefined ? '' : `/${encodeURIComponent(databaseId)}`}${suffix}`
}

export interface D1JsonRequestOptions {
  accountId: string
  apiToken: string
  path: string
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  signal?: AbortSignal
  maxBytes?: number
}

/** Fixed-host JSON control-plane request shared by D1 platform operations. */
export async function requestD1Json<T>(options: D1JsonRequestOptions): Promise<T> {
  if (!options.path.startsWith('/accounts/')) {
    throw new D1ApiError(400, 'Invalid Cloudflare API path')
  }
  const response = await fetch(`${D1_API_BASE}${options.path}`, {
    method: options.method ?? 'GET',
    headers: authorizationHeader(options.apiToken),
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    signal: options.signal ?? AbortSignal.timeout(D1_REQUEST_TIMEOUT_MS),
    redirect: NO_REDIRECT,
  })
  if (isRedirectResponse(response)) throw new D1ApiError(502, 'Cloudflare API responded with a redirect')
  const body = await readBody(response, options.maxBytes ?? D1_SINGLE_RESPONSE_BYTES)
  if (!response.ok) {
    throw new D1ApiError(
      response.status,
      firstErrorMessage(body, `Cloudflare API responded with ${response.status}`),
    )
  }
  const envelope = body as D1ApiEnvelope<T> | null
  if (!envelope || envelope.success !== true) {
    throw new D1ApiError(
      response.status,
      firstErrorMessage(body, 'Cloudflare API did not accept the request'),
    )
  }
  return envelope.result as T
}

async function readBody(response: Response, maxBytes: number): Promise<unknown> {
  if (!response.body) return null
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > maxBytes) {
        await reader.cancel()
        throw new D1ApiError(413, `Cloudflare API response exceeded the ${maxBytes} byte limit`)
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
    return JSON.parse(text) as unknown
  } catch (error) {
    if (error instanceof D1ApiError) throw error
    // An aborted read is the timeout path; let the caller classify it instead of reporting a 502.
    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) throw error
    if (error instanceof SyntaxError) throw new D1ApiError(502, 'Cloudflare API returned invalid JSON')
    throw new D1ApiError(
      502,
      `Cloudflare API response could not be read: ${error instanceof Error ? error.message : String(error)}`,
    )
  } finally {
    reader.releaseLock()
  }
}

function normalizeMeta(meta: unknown): Record<string, unknown> | undefined {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return undefined
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(meta)) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') {
      out[key] = value
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = value
    } else if (typeof value === 'bigint') {
      out[key] = value.toString()
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function entryToResult(entry: D1ApiQueryEntry | undefined, status: number, body: unknown): D1RawResult {
  if (entry && entry.success === false) {
    throw new D1ApiError(status, firstErrorMessage(body, 'Cloudflare API did not accept the query'))
  }
  const sourceRows = Array.isArray(entry?.results) ? entry.results : []
  const columns: string[] = []
  const seenColumns = new Set<string>()
  for (const row of sourceRows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    for (const column of Object.keys(row)) {
      if (seenColumns.has(column)) continue
      seenColumns.add(column)
      columns.push(column)
    }
  }
  const limited = sourceRows.slice(0, MAX_QUERY_ROWS)
  const rows = limited.map((row) => columns.map((column) => (row[column] === undefined ? null : row[column])))
  const meta = normalizeMeta(entry?.meta)
  const rowsAffected =
    meta && typeof meta.changes === 'number' && Number.isFinite(meta.changes) ? meta.changes : undefined
  return {
    columns,
    rows,
    rowsAffected,
    meta,
    ...(sourceRows.length > MAX_QUERY_ROWS ? { truncated: true } : {}),
  }
}

export async function executeD1Query(options: D1QueryOptions): Promise<D1RawResult> {
  const encoded = encodeD1Statement(options.sql, options.params ?? [])
  const response = await fetch(queryUrl(options.accountId, options.databaseId), {
    method: 'POST',
    headers: authorizationHeader(options.apiToken),
    body: JSON.stringify(encoded),
    signal: options.signal,
    redirect: NO_REDIRECT,
  })
  if (isRedirectResponse(response)) throw new D1ApiError(502, 'Cloudflare API responded with a redirect')
  const body = await readBody(response, D1_SINGLE_RESPONSE_BYTES)
  if (!response.ok) {
    throw new D1ApiError(
      response.status,
      firstErrorMessage(body, `Cloudflare API responded with ${response.status}`),
    )
  }
  const envelope = body as D1ApiEnvelope<D1ApiQueryEntry[]> | null
  if (!envelope || envelope.success !== true) {
    throw new D1ApiError(
      response.status,
      firstErrorMessage(body, 'Cloudflare API did not accept the query'),
    )
  }
  const entries = Array.isArray(envelope.result) ? envelope.result : []
  if (entries.length !== 1) {
    throw new D1ApiError(
      response.status,
      `Cloudflare API returned ${entries.length} result(s) for one statement`,
    )
  }
  return entryToResult(entries[0], response.status, body)
}

// D1 REST batch is the transaction boundary: a failed entry rolls the whole sequence back.
export async function executeD1Batch(options: D1BatchOptions): Promise<D1RawResult[]> {
  const encoded = options.statements.map((statement) => encodeD1Statement(statement.sql, statement.params ?? []))
  const response = await fetch(queryUrl(options.accountId, options.databaseId), {
    method: 'POST',
    headers: authorizationHeader(options.apiToken),
    body: JSON.stringify({ batch: encoded }),
    signal: options.signal,
    redirect: NO_REDIRECT,
  })
  if (isRedirectResponse(response)) throw new D1ApiError(502, 'Cloudflare API responded with a redirect')
  const body = await readBody(response, D1_BATCH_RESPONSE_BYTES)
  if (!response.ok) {
    throw new D1ApiError(
      response.status,
      firstErrorMessage(body, `Cloudflare API responded with ${response.status}`),
    )
  }
  const envelope = body as D1ApiEnvelope<D1ApiQueryEntry[]> | null
  if (!envelope || envelope.success !== true) {
    throw new D1ApiError(
      response.status,
      firstErrorMessage(body, 'Cloudflare API did not accept the batch'),
    )
  }
  const entries = Array.isArray(envelope.result) ? envelope.result : []
  if (entries.length !== options.statements.length) {
    throw new D1ApiError(
      response.status,
      `Cloudflare API returned ${entries.length} result(s) for ${options.statements.length} statement(s)`,
    )
  }
  return entries.map((entry, index) => {
    try {
      return entryToResult(entry, response.status, body)
    } catch (error) {
      if (error instanceof D1ApiError) {
        throw new D1ApiError(error.status, `Statement ${index + 1}: ${error.message}`, index)
      }
      throw error
    }
  })
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined
}

function databasePagination(
  requestedPage: number,
  requestedPerPage: number,
  count: number,
  resultInfo: unknown,
): D1DatabasePagination {
  const info = resultInfo && typeof resultInfo === 'object' && !Array.isArray(resultInfo)
    ? resultInfo as { total_count?: unknown; total_pages?: unknown }
    : null
  const totalCount = nonNegativeInteger(info?.total_count)
  const reportedTotalPages = positiveInteger(info?.total_pages)
  const pagination: D1DatabasePagination = {
    page: requestedPage,
    perPage: requestedPerPage,
  }
  if (totalCount !== undefined) {
    pagination.totalCount = totalCount
    pagination.totalPages = Math.max(1, Math.ceil(totalCount / requestedPerPage))
  } else if (reportedTotalPages !== undefined) {
    pagination.totalPages = reportedTotalPages
  } else {
    pagination.totalPages = Math.max(requestedPage, count === requestedPerPage ? requestedPage + 1 : requestedPage)
  }
  return pagination
}

export async function listD1DatabasePage(
  options: D1DatabaseListOptions,
  signal?: AbortSignal,
): Promise<D1DatabasePage> {
  const page = options.page ?? 1
  const perPage = options.perPage ?? 100
  if (!Number.isInteger(page) || page < 1 || page > 10_000) {
    throw new D1ApiError(400, 'D1 database page must be between 1 and 10000')
  }
  if (!Number.isInteger(perPage) || perPage < 10 || perPage > 100) {
    throw new D1ApiError(400, 'D1 database perPage must be between 10 and 100')
  }
  const name = options.name?.trim() ?? ''
  if (name.length > 200) throw new D1ApiError(400, 'D1 database search is too long')
  const query = new URLSearchParams({ per_page: String(perPage) })
  if (page !== 1) query.set('page', String(page))
  if (name) query.set('name', name)
  const response = await fetch(
    `${D1_API_BASE}${d1DatabasePath(options.accountId)}?${query.toString()}`,
    {
      method: 'GET',
      headers: authorizationHeader(options.apiToken),
      signal: signal ?? options.signal ?? AbortSignal.timeout(D1_REQUEST_TIMEOUT_MS),
      redirect: NO_REDIRECT,
    },
  )
  if (isRedirectResponse(response)) throw new D1ApiError(502, 'Cloudflare API responded with a redirect')
  const body = await readBody(response, D1_SINGLE_RESPONSE_BYTES)
  if (!response.ok) {
    throw new D1ApiError(
      response.status,
      firstErrorMessage(body, `Cloudflare API responded with ${response.status}`),
    )
  }
  const envelope = body as D1ApiEnvelope<unknown[]> & { result_info?: unknown } | null
  if (!envelope || envelope.success !== true) {
    throw new D1ApiError(response.status, firstErrorMessage(body, 'Cloudflare API did not return databases'))
  }
  const databases: D1DatabaseInfo[] = []
  for (const entry of Array.isArray(envelope.result) ? envelope.result : []) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const uuid = (entry as { uuid?: unknown }).uuid
    const name = (entry as { name?: unknown }).name
    if (typeof uuid === 'string' && uuid && typeof name === 'string') databases.push({ uuid, name })
  }
  return {
    databases,
    pagination: databasePagination(page, perPage, Array.isArray(envelope.result) ? envelope.result.length : 0, envelope.result_info),
  }
}

export async function listD1Databases(
  options: D1DatabaseListOptions,
  signal?: AbortSignal,
): Promise<D1DatabaseInfo[]> {
  const databases: D1DatabaseInfo[] = []
  const seen = new Set<string>()
  for (let page = options.page ?? 1; ; page++) {
    const result = await listD1DatabasePage({ ...options, page }, signal)
    for (const database of result.databases) {
      if (seen.has(database.uuid)) continue
      seen.add(database.uuid)
      databases.push(database)
    }
    if (page >= (result.pagination.totalPages ?? page)) return databases
  }
}
