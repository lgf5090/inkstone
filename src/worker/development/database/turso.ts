import { MAX_QUERY_ROWS } from '@shared/development/database/types'
import { isWriteSql } from '@shared/development/database/sql-utils'
import { assertRelayableEndpoint } from '@shared/ai-proxy-guard'

const TURSO_SECRET_BUNDLE_PREFIX = 'inkstone.turso.v1.'
export const MAX_TURSO_CONNECTION_SECRET_LENGTH = 4_096
const TURSO_ORGANIZATION_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/

export interface TursoConnectionSecret {
  databaseToken: string
  platformToken?: string
  organization?: string
}

function assertSecretValue(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_TURSO_CONNECTION_SECRET_LENGTH || CONTROL_CHARS_RE.test(value)) {
    throw new Error(`Invalid ${label}`)
  }
}

/** The existing vault field stores one opaque token; this bundle keeps SQL and control-plane credentials separate inside it. */
export function encodeTursoConnectionSecret(credentials: TursoConnectionSecret): string {
  assertSecretValue(credentials.databaseToken, 'Turso database token')
  if (credentials.organization !== undefined && !TURSO_ORGANIZATION_RE.test(credentials.organization)) {
    throw new Error('Invalid Turso organization')
  }
  if (credentials.platformToken !== undefined) assertSecretValue(credentials.platformToken, 'Turso platform token')
  const encoded = TURSO_SECRET_BUNDLE_PREFIX + JSON.stringify({
    databaseToken: credentials.databaseToken,
    ...(credentials.platformToken ? { platformToken: credentials.platformToken } : {}),
    ...(credentials.organization ? { organization: credentials.organization } : {}),
  })
  if (encoded.length > MAX_TURSO_CONNECTION_SECRET_LENGTH) {
    throw new Error('The combined Turso credentials exceed the credential vault limit')
  }
  return encoded
}

/** Single-token records created before platform management remain valid SQL credentials. */
export function decodeTursoConnectionSecret(secret: string): TursoConnectionSecret {
  if (!secret.startsWith(TURSO_SECRET_BUNDLE_PREFIX)) {
    assertSecretValue(secret, 'Turso database token')
    return { databaseToken: secret }
  }
  let value: unknown
  try {
    value = JSON.parse(secret.slice(TURSO_SECRET_BUNDLE_PREFIX.length))
  } catch {
    throw new Error('The stored Turso credential bundle is invalid')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The stored Turso credential bundle is invalid')
  }
  const bundle = value as Record<string, unknown>
  assertSecretValue(bundle.databaseToken, 'Turso database token')
  if (bundle.organization !== undefined && (
    typeof bundle.organization !== 'string' || !TURSO_ORGANIZATION_RE.test(bundle.organization)
  )) {
    throw new Error('The stored Turso organization is invalid')
  }
  if (bundle.platformToken !== undefined) assertSecretValue(bundle.platformToken, 'Turso platform token')
  return {
    databaseToken: bundle.databaseToken,
    ...(typeof bundle.organization === 'string' ? { organization: bundle.organization } : {}),
    ...(typeof bundle.platformToken === 'string' ? { platformToken: bundle.platformToken } : {}),
  }
}

export function tursoDatabaseToken(secret: string): string {
  return decodeTursoConnectionSecret(secret).databaseToken
}

export interface TursoStatementResult {
  columns: string[]
  rows: unknown[][]
  rowsAffected?: number
  truncated?: boolean
}

export interface TursoQueryOptions {
  url: string
  token: string
  sql: string
  params?: unknown[]
  signal?: AbortSignal
}

export interface TursoBatchOptions {
  url: string
  token: string
  statements: Array<{ sql: string; params?: unknown[] }>
  signal?: AbortSignal
}

export function assertTursoUrl(raw: string): string {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('The Turso URL is not a valid URL')
  }
  if (parsed.protocol !== 'libsql:' && parsed.protocol !== 'https:') {
    throw new Error('The Turso URL must use libsql:// or https://')
  }
  if (parsed.search) {
    throw new Error('The Turso URL must not contain query parameters')
  }
  if (parsed.username || parsed.password) {
    throw new Error('The Turso URL must not carry credentials')
  }
  if (!parsed.hostname) throw new Error('The Turso URL is not a valid URL')
  const relay = new URL(`https://${parsed.host}${parsed.pathname}`)
  try {
    assertRelayableEndpoint(relay.toString())
  } catch (error) {
    const reason = error instanceof Error
      ? error.message.replace(/AI provider/g, 'database host')
      : 'the address is not reachable'
    throw new Error(`The Turso URL is not reachable: ${reason}`, { cause: error })
  }
  return parsed.toString()
}

function toStatementResult(result: {
  columns: string[]
  rows: ArrayLike<unknown>
  rowsAffected: number
}): TursoStatementResult {
  const rows: unknown[][] = []
  const limit = Math.min(result.rows.length, MAX_QUERY_ROWS)
  for (let index = 0; index < limit; index++) {
    rows.push(Array.from(result.rows[index] as ArrayLike<unknown>))
  }
  return {
    columns: [...result.columns],
    rows,
    rowsAffected: result.rowsAffected,
    ...(result.rows.length > MAX_QUERY_ROWS ? { truncated: true } : {}),
  }
}

function attachAbortClose(client: { close(): void }, signal?: AbortSignal): () => void {
  if (!signal) return () => {}
  const onAbort = () => {
    try {
      client.close()
    } catch (error) {
      console.warn('[inkstone] Closing the Turso client after an abort failed:', error)
    }
  }
  if (signal.aborted) onAbort()
  else signal.addEventListener('abort', onAbort, { once: true })
  return () => signal.removeEventListener('abort', onAbort)
}

function redactTursoError(error: unknown, token: string): unknown {
  if (!(error instanceof Error) || !error.message.includes(token)) return error
  const redacted = new Error(error.message.split(token).join('[redacted]'), { cause: error })
  redacted.name = error.name
  return redacted
}

async function openTursoClient(url: string, token: string, signal?: AbortSignal) {
  try {
    const { createClient } = await import('@libsql/client/web')
    const client = createClient({ url, authToken: token })
    return { client, detach: attachAbortClose(client, signal) }
  } catch (error) {
    throw redactTursoError(error, token)
  }
}

export async function executeTursoQuery(options: TursoQueryOptions): Promise<TursoStatementResult> {
  const url = assertTursoUrl(options.url)
  const token = tursoDatabaseToken(options.token)
  const { client, detach } = await openTursoClient(url, token, options.signal)
  try {
    const result = await client.execute({
      sql: options.sql,
      args: (options.params ?? []) as never,
    })
    return toStatementResult(result)
  } catch (error) {
    throw redactTursoError(error, token)
  } finally {
    detach()
    client.close()
  }
}

export async function executeTursoBatch(options: TursoBatchOptions): Promise<TursoStatementResult[]> {
  const url = assertTursoUrl(options.url)
  const token = tursoDatabaseToken(options.token)
  const { client, detach } = await openTursoClient(url, token, options.signal)
  try {
    const results = await client.batch(
      options.statements.map((statement) => ({
        sql: statement.sql,
        args: (statement.params ?? []) as never,
      })),
      // A read-only token can still run SELECT batches; asking for write mode made libSQL acquire a
      // write lock (and reject the batch) for statements that never mutate anything.
      options.statements.some((statement) => isWriteSql(statement.sql)) ? 'write' : 'read',
    )
    return results.map((result) => toStatementResult(result))
  } catch (error) {
    throw redactTursoError(error, token)
  } finally {
    detach()
    client.close()
  }
}
