import { MAX_QUERY_BYTES, MAX_QUERY_ROWS } from '@shared/development/database/types'
import { NO_REDIRECT, isRedirectResponse } from '../../lib/no-redirect'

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
    return null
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
  const columns = sourceRows.length > 0 && sourceRows[0] ? Object.keys(sourceRows[0]) : []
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
  const response = await fetch(queryUrl(options.accountId, options.databaseId), {
    method: 'POST',
    headers: authorizationHeader(options.apiToken),
    body: JSON.stringify({ sql: options.sql, params: options.params ?? [] }),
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
  const response = await fetch(queryUrl(options.accountId, options.databaseId), {
    method: 'POST',
    headers: authorizationHeader(options.apiToken),
    body: JSON.stringify({
      batch: options.statements.map((statement) => ({
        sql: statement.sql,
        params: statement.params ?? [],
      })),
    }),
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

export async function listD1Databases(
  options: D1DatabaseListOptions,
  signal: AbortSignal = AbortSignal.timeout(D1_REQUEST_TIMEOUT_MS),
): Promise<D1DatabaseInfo[]> {
  const response = await fetch(
    `${D1_API_BASE}/accounts/${encodeURIComponent(options.accountId)}/d1/database?per_page=100`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${options.apiToken}`,
        'Content-Type': 'application/json',
      },
      signal,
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
  const envelope = body as D1ApiEnvelope<unknown[]> | null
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
  return databases
}
