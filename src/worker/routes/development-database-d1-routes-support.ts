/** D1 database route schemas and request guards. */
import type { Context } from 'hono'
import { z } from 'zod'
import { DatabaseIdSchema } from '@shared/development/database/schemas'
import { D1_NATIVE_IMPORT_MAX_BYTES } from '@shared/development/database/types'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { assertWritePolicy, failureFromError, resolveQueryTarget, type QueryTarget } from '../development/database/query'
import { DAY_MS, queryFailure, userIdOf } from './development-database-support'

export const D1DatabaseIdSchema = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9-]+$/, 'Invalid database id')

export const D1BookmarkSchema = z.string().min(1).max(512).regex(/^[A-Za-z0-9_-]+$/, 'Invalid bookmark')

export const D1DatabasePageSchema = z
  .object({
    accountId: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/).optional(),
    apiToken: z.string().min(1).max(4_096).optional(),
    connectionId: DatabaseIdSchema.optional(),
    page: z.number().int().min(1).max(10_000).default(1),
    perPage: z.number().int().min(10).max(100).default(20),
    name: z.string().trim().max(200).optional(),
  })
  .refine(
    (value) => Boolean(value.connectionId) || Boolean(value.accountId && value.apiToken),
    'Provide connectionId or accountId with apiToken',
  )

export const D1CreateDatabaseSchema = z
  .object({
    connectionId: DatabaseIdSchema.optional(),
    accountId: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/).optional(),
    apiToken: z.string().min(1).max(4_096).optional(),
    name: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, 'Invalid database name'),
  })
  .refine(
    (value) => Boolean(value.connectionId) || Boolean(value.accountId && value.apiToken),
    'Provide connectionId or accountId with apiToken',
  )

export const D1DeleteDatabaseSchema = z.object({
  connectionId: DatabaseIdSchema,
  databaseId: D1DatabaseIdSchema,
  confirmDelete: z.literal(true),
})

export const D1TimeTravelSchema = z.object({
  connectionId: DatabaseIdSchema,
  timestamp: z.string().datetime({ offset: true }).max(64)
    .refine((value) => Date.parse(value) <= Date.now(), 'Time Travel timestamp cannot be in the future')
    .refine((value) => Date.parse(value) >= Date.now() - 30 * DAY_MS, 'Time Travel timestamp is outside the 30 day retention window')
    .optional(),
})

export const D1RestoreSchema = z.object({
  connectionId: DatabaseIdSchema,
  bookmark: D1BookmarkSchema,
  confirmDestructive: z.literal(true),
})

export const D1ExportSchema = z.object({
  connectionId: DatabaseIdSchema,
  currentBookmark: D1BookmarkSchema.optional(),
})

export const D1ImportSchema = z.object({
  connectionId: DatabaseIdSchema,
  sql: z.string().min(1).max(D1_NATIVE_IMPORT_MAX_BYTES),
  confirmImport: z.literal(true),
})

export const D1ImportPollSchema = z.object({
  connectionId: DatabaseIdSchema,
  currentBookmark: D1BookmarkSchema,
})

export async function requireD1Target(c: Context<AppBindings>, connectionId: string): Promise<QueryTarget> {
  const target = await resolveQueryTarget(c.env, c.env.DB, userIdOf(c), connectionId)
  if (target.connection.type !== 'd1') {
    throw ApiError.badRequest('The saved connection is not a D1 connection')
  }
  return target
}

export function d1TargetRequest(c: Context<AppBindings>, target: QueryTarget) {
  return {
    accountId: target.connection.d1AccountId,
    apiToken: target.token,
    databaseId: target.connection.d1DatabaseId,
    signal: c.req.raw.signal,
  }
}

export function assertD1Destructive(target: QueryTarget, confirmed: boolean): void {
  // Platform restore/import/delete have the same data-loss risk as an unqualified SQL DELETE. Each
  // request carries its own false-by-default confirmation field (confirmDelete/confirmDestructive/
  // confirmImport), and that field satisfies the production guard; read-only still requires the
  // existing timed unlock.
  assertWritePolicy(target.connection, [{ sql: 'DELETE FROM "__d1_platform_operation__"' }], {
    confirmProduction: confirmed,
  })
}

export function throwD1PlatformError(error: unknown, target: QueryTarget): never {
  return queryFailure(failureFromError(error, [target.token, target.connection.secretCiphertext]))
}
