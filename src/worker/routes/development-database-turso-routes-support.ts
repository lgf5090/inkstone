/** Turso platform route schemas and credential/access helpers. */
import type { Context } from 'hono'
import { z } from 'zod'
import { DatabaseIdSchema } from '@shared/development/database/schemas'
import type { TursoPlatformAccessInput } from '@shared/development/database/types'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { openConnectionSecret } from '../development/database/credentials'
import { assertWritePolicy, failureFromError } from '../development/database/query'
import { decodeTursoConnectionSecret } from '../development/database/turso'
import { TursoPlatformError } from '../development/database/turso-platform'
import type { ConnectionRecord } from '../development/database/store'
import { queryFailure, requireConnection } from './development-database-support'

export const TursoOrganizationSchema = z.string().trim().min(1).max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Invalid Turso organization')

export const TursoDatabaseNameSchema = z.string().trim().min(1).max(64).regex(/^[a-z0-9][a-z0-9-]*$/, 'Invalid Turso database name')

export const TursoGroupSchema = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, 'Invalid Turso group')

export const TursoPlatformTokenSchema = z.string().trim().min(1).max(4_096).refine(
  (value) => !/[\u0000-\u001f\u007f]/.test(value),
  'Invalid Turso platform token',
)

export const TursoPlatformAccessSchema = z.object({
  connectionId: DatabaseIdSchema.optional(),
  organization: TursoOrganizationSchema.optional(),
  platformToken: TursoPlatformTokenSchema.optional(),
  confirmProduction: z.boolean().optional(),
}).refine(
  (value) => Boolean(value.connectionId || (value.organization && value.platformToken)),
  'Provide connectionId or organization with platformToken',
)

export const TursoCreateDatabaseSchema = TursoPlatformAccessSchema.extend({
  name: TursoDatabaseNameSchema,
  group: TursoGroupSchema,
  sourceDatabaseName: TursoDatabaseNameSchema.optional(),
  timestamp: z.string().trim().min(1).max(64).optional(),
}).refine((value) => !value.timestamp || Boolean(value.sourceDatabaseName), 'A recovery timestamp requires a source database')

export const TursoDeleteDatabaseSchema = TursoPlatformAccessSchema.extend({
  name: TursoDatabaseNameSchema,
  confirmation: z.string().trim().min(1).max(64),
}).refine((value) => value.confirmation === value.name, 'Database name confirmation does not match')

export const TursoDatabaseTokenSchema = TursoPlatformAccessSchema.extend({
  databaseName: TursoDatabaseNameSchema,
  authorization: z.enum(['full-access', 'read-only']).default('full-access'),
  expiration: z.string().trim().min(1).max(64).optional(),
})

export const TursoPlatformTokenCreateSchema = TursoPlatformAccessSchema.extend({
  name: z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9._-]+$/, 'Invalid token name'),
  group: TursoGroupSchema.optional(),
  scopes: z.array(z.enum([
    'read', 'db:create', 'db:delete', 'db:configure', 'db:mint-token', 'db:rotate-creds',
    'group:configure', 'group:mint-token', 'group:rotate-creds', 'group:create', 'group:delete',
    'org:read', 'read-only', 'full-access',
  ])).max(32).default([]),
})

export const TursoPlatformTokenRevokeSchema = TursoPlatformAccessSchema.extend({
  tokenId: z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/, 'Invalid token id'),
})

export const TursoPlatformCredentialsSchema = z.object({
  connectionId: DatabaseIdSchema,
  organization: TursoOrganizationSchema,
  platformToken: TursoPlatformTokenSchema,
})

export const TursoConnectionCredentialsSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  tursoUrl: z.string().trim().min(1).max(2_048).optional(),
  databaseToken: TursoPlatformTokenSchema,
})

export async function requireTursoConnection(c: Context<AppBindings>, id: string): Promise<ConnectionRecord> {
  const connection = await requireConnection(c, id)
  if (connection.type !== 'turso') throw ApiError.badRequest('The saved connection is not a Turso connection')
  return connection
}

export async function openTursoConnectionBundle(
  c: Context<AppBindings>,
  connection: ConnectionRecord,
): Promise<ReturnType<typeof decodeTursoConnectionSecret>> {
  try {
    return decodeTursoConnectionSecret(await openConnectionSecret(c.env, connection.id, connection.secretCiphertext))
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw ApiError.badRequest('The stored Turso credential bundle is invalid')
  }
}

export async function resolveTursoPlatformAccess(
  c: Context<AppBindings>,
  body: TursoPlatformAccessInput,
): Promise<{ organization: string; token: string; connection?: ConnectionRecord }> {
  let stored: ReturnType<typeof decodeTursoConnectionSecret> | undefined
  let connection: ConnectionRecord | undefined
  if (body.connectionId) {
    connection = await requireTursoConnection(c, body.connectionId)
    if (connection.secretCiphertext) stored = await openTursoConnectionBundle(c, connection)
  }
  const organization = body.organization?.trim() || stored?.organization
  const token = body.platformToken?.trim() || stored?.platformToken
  if (!organization || !token) {
    throw ApiError.badRequest('Turso Platform API requires a separate organization-scoped platform token; the database token cannot manage databases')
  }
  return { organization, token, ...(connection ? { connection } : {}) }
}

export function tursoPlatformFailure(error: unknown, token: string): never {
  if (error instanceof ApiError) throw error
  const failure = failureFromError(error, [token])
  if (!(error instanceof TursoPlatformError)) queryFailure(failure)
  const upstreamStatus = error.status
  const status = upstreamStatus === 401 ? 403
    : upstreamStatus === 403 ? 403
      : upstreamStatus === 404 ? 404
        : upstreamStatus === 409 ? 409
          : upstreamStatus === 413 ? 413
            : upstreamStatus === 429 ? 429
              : upstreamStatus === 400 ? 400 : 502
  const code = status === 403 ? 'forbidden'
    : status === 404 ? 'not_found'
      : status === 409 ? 'conflict'
        : status === 413 ? 'payload_too_large'
          : status === 429 ? 'too_many_attempts'
            : status === 502 ? 'upstream_unavailable' : 'bad_request'
  throw new ApiError(status, code, failure.detail || failure.message, { kind: failure.kind })
}

export function tursoPlatformJson<T>(c: Context<AppBindings>, data: T): Response {
  c.header('Cache-Control', 'no-store')
  return c.json({ ok: true, data })
}

export async function runTursoPlatform<T>(
  c: Context<AppBindings>,
  body: TursoPlatformAccessInput,
  run: (access: { organization: string; token: string; signal?: AbortSignal }) => Promise<T>,
  options: { destructive?: boolean } = {},
): Promise<Response> {
  const access = await resolveTursoPlatformAccess(c, body)
  if (options.destructive && access.connection) {
    // The caller marks its own destructive confirmation; the server no longer assumes it.
    assertWritePolicy(access.connection, [{ sql: 'DELETE FROM "__turso_platform_operation__"' }], {
      confirmProduction: body.confirmProduction === true,
    })
  }
  try {
    return tursoPlatformJson(c, await run({ organization: access.organization, token: access.token, signal: c.req.raw.signal }))
  } catch (error) {
    tursoPlatformFailure(error, access.token)
  }
}
