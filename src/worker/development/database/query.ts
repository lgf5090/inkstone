import { classifyDatabaseError, databaseErrorMessage } from '@shared/development/database/errors'
import { MAX_QUERY_BYTES, MAX_QUERY_ROWS, INKSTONE_BLOB_KEY } from '@shared/development/database/types'
import type { DatabaseErrorKind, QueryResult } from '@shared/development/database/types'
import { isWriteSql, splitSqlStatements } from '@shared/development/database/sql-utils'
import { utf8ByteLength } from '@shared/text-utils'
import type { Env } from '../../env'
import { toBase64 } from '../../lib/encoding'
import { ApiError } from '../../lib/errors'
import { openConnectionSecret } from './credentials'
import { D1ApiError, D1_REQUEST_TIMEOUT_MS, executeD1Batch, executeD1Query } from './d1'
import type { D1RawResult } from './d1'
import { findConnection } from './store'
import type { ConnectionRecord } from './store'
import { assertTursoUrl, executeTursoBatch, executeTursoQuery } from './turso'
import type { TursoStatementResult } from './turso'

export const QUERY_TIMEOUT_MS = D1_REQUEST_TIMEOUT_MS

export interface QueryTarget {
  connection: ConnectionRecord
  token: string
}

export interface QueryRunOptions {
  confirmProduction?: boolean
}

export function assertWritePolicy(
  connection: ConnectionRecord,
  statements: ReadonlyArray<{ sql: string }>,
  options: QueryRunOptions = {},
): void {
  if (!statements.some((statement) => isWriteSql(statement.sql))) return
  const unlocked = connection.unlockedUntil > Date.now()
  if (connection.readOnly && !unlocked) {
    throw new ApiError(403, 'database_read_only', 'This database connection is read-only')
  }
  if (connection.production && options.confirmProduction !== true) {
    throw new ApiError(400, 'database_production_confirm', 'Writes to a production connection require explicit confirmation')
  }
}

export class QueryTimeoutError extends Error {
  constructor() {
    super('The query timed out')
    this.name = 'QueryTimeoutError'
  }
}

export class QueryFailure extends Error {
  constructor(
    readonly kind: DatabaseErrorKind,
    readonly detail: string,
    readonly statementIndex?: number,
    /** Upstream 5xx responses keep their status instead of becoming a generic 400. */
    readonly upstreamStatus?: 500 | 502 | 503,
  ) {
    super(databaseErrorMessage(kind))
    this.name = 'QueryFailure'
  }
}

export interface RawQueryResult {
  columns: string[]
  rows: unknown[][]
  rowsAffected?: number
  meta?: Record<string, unknown>
  truncated?: boolean
}

async function withTimeout<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new QueryTimeoutError())
    }, QUERY_TIMEOUT_MS)
  })
  try {
    return await Promise.race([run(controller.signal), timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function sanitizeDetail(message: string, secrets: string[]): string {
  let text = message
  for (const secret of secrets) {
    if (secret) text = text.split(secret).join('[redacted]')
  }
  return text.replace(/\s+/g, ' ').trim().slice(0, 500)
}

function errorStatus(error: unknown): number {
  if (error instanceof D1ApiError) return error.status
  const status = (error as { status?: unknown }).status
  return typeof status === 'number' ? status : 0
}

function errorStatementIndex(error: unknown): number | undefined {
  const index = (error as { statementIndex?: unknown }).statementIndex
  return typeof index === 'number' && Number.isInteger(index) && index >= 0 ? index : undefined
}

export function failureFromError(error: unknown, secrets: string[] = []): QueryFailure {
  if (error instanceof QueryFailure) return error
  if (error instanceof QueryTimeoutError) return new QueryFailure('timeout', 'The query timed out')
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : 'The query could not be executed'
  const status = errorStatus(error)
  let kind = classifyDatabaseError(message)
  if (kind === 'unknown' && (status === 401 || status === 403)) kind = 'permission'
  if (kind === 'unknown' && status === 429) kind = 'rate_limit'
  const upstreamStatus = status === 500 || status === 502 || status === 503 ? status : undefined
  return new QueryFailure(kind, sanitizeDetail(message, secrets), errorStatementIndex(error), upstreamStatus)
}

export function failureToApiError(failure: QueryFailure): ApiError {
  if (failure.kind === 'timeout') {
    return new ApiError(503, 'database_query_timeout', failure.message, { kind: failure.kind })
  }
  const status = failure.upstreamStatus
    ?? (failure.kind === 'rate_limit' ? 429 : failure.kind === 'permission' ? 403 : 400)
  const code = status === 429 ? 'too_many_attempts' : status === 403 ? 'forbidden' : 'bad_request'
  const details: Record<string, unknown> = { kind: failure.kind }
  if (failure.detail) details.detail = failure.detail
  if (failure.statementIndex !== undefined) details.statementIndex = failure.statementIndex
  return new ApiError(status, code, failure.message, details)
}

function safeBigInt(value: bigint): number | string {
  if (value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)) {
    return Number(value)
  }
  return value.toString()
}

function blobCell(bytes: ArrayBuffer | Uint8Array): Record<string, string> {
  return { [INKSTONE_BLOB_KEY]: toBase64(bytes) }
}

function normalizeCell(value: unknown): unknown {
  if (value === null || value === undefined) return null
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value
    case 'number':
      return Number.isFinite(value) ? value : null
    case 'bigint':
      return safeBigInt(value)
    case 'object':
      break
    default:
      return null
  }
  if (value instanceof ArrayBuffer) return blobCell(value)
  if (ArrayBuffer.isView(value)) {
    return blobCell(
      new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)),
    )
  }
  if (Array.isArray(value) && value.every((entry) => Number.isInteger(entry) && entry >= 0 && entry <= 255)) {
    return blobCell(new Uint8Array(value).buffer)
  }
  return null
}

function normalizeMeta(meta: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!meta) return undefined
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(meta)) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') {
      out[key] = value
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = value
    } else if (typeof value === 'bigint') {
      out[key] = safeBigInt(value)
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function normalizeQueryResult(raw: RawQueryResult, startedAt: number): QueryResult {
  const columns = raw.columns.map((column) => String(column))
  const rows: unknown[][] = []
  let truncated = raw.truncated === true || raw.rows.length > MAX_QUERY_ROWS
  let bytes = utf8ByteLength(JSON.stringify(columns))
  for (const row of raw.rows) {
    if (rows.length >= MAX_QUERY_ROWS) {
      truncated = true
      break
    }
    const normalized = columns.map((_, index) => normalizeCell(row[index]))
    const rowBytes = utf8ByteLength(JSON.stringify(normalized)) + 1
    if (bytes + rowBytes > MAX_QUERY_BYTES) {
      truncated = true
      break
    }
    rows.push(normalized)
    bytes += rowBytes
  }
  const meta = normalizeMeta(raw.meta)
  const result: QueryResult = {
    columns,
    rows,
    durationMs: Math.max(0, Date.now() - startedAt),
  }
  if (raw.rowsAffected !== undefined) result.rowsAffected = raw.rowsAffected
  if (meta) result.meta = meta
  if (truncated) result.truncated = true
  while (rows.length > 0 && utf8ByteLength(JSON.stringify(result)) > MAX_QUERY_BYTES) {
    rows.pop()
    result.truncated = true
  }
  return result
}

export async function resolveQueryTarget(
  env: Env,
  db: D1Database,
  userId: string,
  connectionId: string,
): Promise<QueryTarget> {
  const connection = await findConnection(db, userId, connectionId)
  if (!connection) throw ApiError.notFound('Database connection not found')
  const token = await openConnectionSecret(env, connection.id, connection.secretCiphertext)
  if (connection.type === 'd1') {
    if (!connection.d1AccountId || !connection.d1DatabaseId) {
      throw ApiError.badRequest('The D1 connection is missing its account or database id')
    }
  } else {
    if (!connection.tursoUrl) throw ApiError.badRequest('The Turso connection is missing its URL')
    try {
      assertTursoUrl(connection.tursoUrl)
    } catch (error) {
      throw ApiError.badRequest(error instanceof Error ? error.message : 'The Turso URL is not valid')
    }
  }
  return { connection, token }
}

function targetSecrets(target: QueryTarget): string[] {
  return [target.token, target.connection.tursoUrl, target.connection.secretCiphertext]
}

async function runOnTarget(
  target: QueryTarget,
  sql: string,
  params: unknown[],
  signal: AbortSignal,
): Promise<D1RawResult | TursoStatementResult> {
  if (target.connection.type === 'd1') {
    return await executeD1Query({
      accountId: target.connection.d1AccountId,
      apiToken: target.token,
      databaseId: target.connection.d1DatabaseId,
      sql,
      params,
      signal,
    })
  }
  return await executeTursoQuery({
    url: target.connection.tursoUrl,
    token: target.token,
    sql,
    params,
    signal,
  })
}

async function runBatchOnTarget(
  target: QueryTarget,
  statements: Array<{ sql: string; params?: unknown[] }>,
  signal: AbortSignal,
): Promise<Array<D1RawResult | TursoStatementResult>> {
  if (target.connection.type === 'd1') {
    return await executeD1Batch({
      accountId: target.connection.d1AccountId,
      apiToken: target.token,
      databaseId: target.connection.d1DatabaseId,
      statements,
      signal,
    })
  }
  return await executeTursoBatch({
    url: target.connection.tursoUrl,
    token: target.token,
    statements,
    signal,
  })
}

export async function executeQuery(
  env: Env,
  db: D1Database,
  userId: string,
  connectionId: string,
  sql: string,
  params: unknown[] = [],
  options: QueryRunOptions = {},
): Promise<QueryResult> {
  const statements = splitSqlStatements(sql)
  if (statements.length !== 1) {
    throw ApiError.badRequest('Run one statement at a time.')
  }
  const statement = statements[0]!
  const target = await resolveQueryTarget(env, db, userId, connectionId)
  assertWritePolicy(target.connection, [{ sql: statement }], options)
  const startedAt = Date.now()
  try {
    const raw = await withTimeout((signal) => runOnTarget(target, statement, params, signal))
    return normalizeQueryResult(raw, startedAt)
  } catch (error) {
    throw failureFromError(error, targetSecrets(target))
  }
}

export async function executeBatch(
  env: Env,
  db: D1Database,
  userId: string,
  connectionId: string,
  statements: Array<{ sql: string; params?: unknown[] }>,
  options: QueryRunOptions = {},
): Promise<QueryResult[]> {
  const target = await resolveQueryTarget(env, db, userId, connectionId)
  assertWritePolicy(target.connection, statements, options)
  const secrets = targetSecrets(target)
  const startedAt = Date.now()
  try {
    const raw = await withTimeout((signal) => runBatchOnTarget(target, statements, signal))
    return raw.map((result) => normalizeQueryResult(result, startedAt))
  } catch (error) {
    throw failureFromError(error, secrets)
  }
}

export async function executeTransaction(
  env: Env,
  db: D1Database,
  userId: string,
  connectionId: string,
  statements: Array<{ sql: string; params?: unknown[] }>,
  options: QueryRunOptions = {},
): Promise<number> {
  const target = await resolveQueryTarget(env, db, userId, connectionId)
  assertWritePolicy(target.connection, statements, options)
  const secrets = targetSecrets(target)
  try {
    await withTimeout((signal) => runBatchOnTarget(target, statements, signal))
    return statements.length
  } catch (error) {
    throw failureFromError(error, secrets)
  }
}
