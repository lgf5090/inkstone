import { z } from 'zod'
import { CRON_EXPRESSION_MAX_LENGTH, isValidCronExpression } from './cron'
import {
  EXPORT_FORMATS,
  INKSTONE_BLOB_KEY,
  INKSTONE_INT64_KEY,
  SQLITE_INT64_MAX,
  SQLITE_INT64_MIN,
  HISTORY_LIMIT_MAX,
  HISTORY_LIMIT_MIN,
  MAX_AI_MESSAGE_CHARS,
  MAX_AI_MESSAGES,
  MAX_DATABASE_PREFERENCES,
  MAX_DATABASE_PREFERENCES_BYTES,
  MAX_DATABASE_PREFERENCE_VALUE_BYTES,
  MAX_EXPORT_BYTES,
  MAX_HISTORY_SQL_LENGTH,
  MAX_QUERY_ROWS,
  MAX_SAVED_SQL_LENGTH,
  MAX_SQL_LENGTH,
  MAX_TRANSACTION_STATEMENTS,
  type DatabaseParam,
  type EncodedDatabaseParam,
} from './types'

export const DATABASE_ID_RE = /^[0-9a-hjkmnp-tv-z]{26}$/

export const DatabaseIdSchema = z.string().regex(DATABASE_ID_RE, 'Invalid id')
const ConnectionIdSchema = DatabaseIdSchema
const ConnectionNameSchema = z.string().trim().min(1).max(100)
const AccountIdSchema = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, 'Invalid account id')
const D1DatabaseIdSchema = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9-]+$/, 'Invalid database id')
const TursoUrlSchema = z.string().trim().min(1).max(2_048)
const SecretSchema = z.string().min(1).max(4_096)

const Base64Schema = z.string().regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/).refine((value) => {
  try {
    return btoa(atob(value)) === value
  } catch {
    return false
  }
}, 'Invalid base64')

const Int64TextSchema = z.string().regex(/^-?(?:0|[1-9]\d*)$/).refine((value) => {
  const parsed = BigInt(value)
  return parsed >= SQLITE_INT64_MIN && parsed <= SQLITE_INT64_MAX && parsed.toString() === value
}, 'Expected a signed 64-bit integer')

const InkstoneBlobSchema = z.object({ [INKSTONE_BLOB_KEY]: Base64Schema }).strict()
const InkstoneInt64Schema = z.object({ [INKSTONE_INT64_KEY]: Int64TextSchema }).strict()
const SqliteInt64Schema = z.bigint().refine(
  (value) => value >= SQLITE_INT64_MIN && value <= SQLITE_INT64_MAX,
  'Expected a signed 64-bit integer',
)

export const DatabaseParamSchema = z.union([
  z.null(),
  z.string(),
  z.number().finite(),
  z.boolean(),
  SqliteInt64Schema,
  z.instanceof(Uint8Array),
  InkstoneBlobSchema,
  InkstoneInt64Schema,
  z.undefined(),
])

export const EncodedDatabaseParamSchema = z.union([
  z.null(),
  z.string(),
  z.number().finite(),
  z.boolean(),
  InkstoneBlobSchema,
  InkstoneInt64Schema,
])

export const ParamsSchema = z.array(DatabaseParamSchema).max(1_000).transform(normalizeDatabaseParams)
export const EncodedDatabaseParamsSchema = z.array(EncodedDatabaseParamSchema).max(1_000)

const BASE64_CHUNK_BYTES = 32_768

function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let offset = 0; offset < bytes.byteLength; offset += BASE64_CHUNK_BYTES) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK_BYTES))
  }
  return btoa(binary)
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value)
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

function parameterError(index: number, error: unknown): Error {
  const detail = error instanceof z.ZodError ? error.issues[0]?.message ?? 'Invalid value' : String(error)
  return new Error(`Invalid database parameter at index ${index}: ${detail}`, { cause: error })
}

export function encodeDatabaseParam(value: unknown): EncodedDatabaseParam {
  const parsed = DatabaseParamSchema.parse(value)
  if (parsed === undefined || parsed === null) return null
  if (typeof parsed === 'bigint') return { [INKSTONE_INT64_KEY]: parsed.toString() }
  if (parsed instanceof Uint8Array) return { [INKSTONE_BLOB_KEY]: encodeBase64(parsed) }
  if (typeof parsed === 'object') {
    if (INKSTONE_BLOB_KEY in parsed) return { [INKSTONE_BLOB_KEY]: parsed[INKSTONE_BLOB_KEY] }
    if (INKSTONE_INT64_KEY in parsed) return { [INKSTONE_INT64_KEY]: parsed[INKSTONE_INT64_KEY] }
  }
  return parsed
}

export function encodeDatabaseParams(params: readonly unknown[]): EncodedDatabaseParam[] {
  if (!Array.isArray(params)) throw new Error('Database parameters must be an array.')
  return params.map((value, index) => {
    try {
      return encodeDatabaseParam(value)
    } catch (error) {
      throw parameterError(index, error)
    }
  })
}

export function decodeDatabaseParam(value: unknown): DatabaseParam {
  const parsed = EncodedDatabaseParamSchema.parse(value)
  if (parsed !== null && typeof parsed === 'object') {
    if (INKSTONE_BLOB_KEY in parsed) return decodeBase64(parsed[INKSTONE_BLOB_KEY])
    if (INKSTONE_INT64_KEY in parsed) return BigInt(parsed[INKSTONE_INT64_KEY])
  }
  return parsed
}

export function decodeDatabaseParams(params: readonly unknown[]): DatabaseParam[] {
  if (!Array.isArray(params)) throw new Error('Database parameters must be an array.')
  return params.map((value, index) => {
    try {
      return decodeDatabaseParam(value)
    } catch (error) {
      throw parameterError(index, error)
    }
  })
}

export function normalizeDatabaseParam(value: unknown): DatabaseParam {
  const parsed = DatabaseParamSchema.parse(value)
  if (parsed === undefined || parsed === null) return null
  if (typeof parsed === 'bigint' || parsed instanceof Uint8Array) return parsed
  return decodeDatabaseParam(parsed)
}

export function normalizeDatabaseParams(params: readonly unknown[]): DatabaseParam[] {
  if (!Array.isArray(params)) throw new Error('Database parameters must be an array.')
  return params.map((value, index) => {
    try {
      return normalizeDatabaseParam(value)
    } catch (error) {
      throw parameterError(index, error)
    }
  })
}

export const CreateConnectionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('d1'),
    name: ConnectionNameSchema,
    d1AccountId: AccountIdSchema,
    d1DatabaseId: D1DatabaseIdSchema,
    d1DatabaseName: z.string().max(200).optional(),
    secret: SecretSchema,
  }),
  z.object({
    type: z.literal('turso'),
    name: ConnectionNameSchema,
    tursoUrl: TursoUrlSchema,
    secret: SecretSchema,
  }),
])

export const UpdateConnectionSchema = z.object({
  name: ConnectionNameSchema.optional(),
  d1AccountId: AccountIdSchema.optional(),
  d1DatabaseId: D1DatabaseIdSchema.optional(),
  d1DatabaseName: z.string().max(200).optional(),
  tursoUrl: TursoUrlSchema.optional(),
  secret: z.string().max(4_096).optional(),
})

export const ConnectionFlagsSchema = z.object({
  isFavorite: z.boolean().optional(),
  isPinned: z.boolean().optional(),
  readOnly: z.boolean().optional(),
  production: z.boolean().optional(),
})

export const ConnectionUnlockSchema = z.object({
  minutes: z.number().int().min(0).max(60),
})

export const ConnectionOrderSchema = z.object({
  ids: z.array(ConnectionIdSchema).max(200),
})

export const D1DatabasesSchema = z
  .object({
    accountId: AccountIdSchema.optional(),
    apiToken: SecretSchema.optional(),
    connectionId: ConnectionIdSchema.optional(),
  })
  .refine(
    (value) => Boolean(value.connectionId) || Boolean(value.accountId && value.apiToken),
    'Provide connectionId or accountId with apiToken',
  )

export const TestConnectionSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('d1'),
      connectionId: ConnectionIdSchema.optional(),
      d1AccountId: AccountIdSchema.optional(),
      d1DatabaseId: D1DatabaseIdSchema.optional(),
      secret: SecretSchema.optional(),
    })
    .refine(
      (value) => Boolean(value.connectionId) || Boolean(value.d1AccountId && value.d1DatabaseId && value.secret),
      'Provide connectionId or account, database and secret',
    ),
  z
    .object({
      type: z.literal('turso'),
      connectionId: ConnectionIdSchema.optional(),
      tursoUrl: TursoUrlSchema.optional(),
      secret: SecretSchema.optional(),
    })
    .refine(
      (value) => Boolean(value.connectionId) || Boolean(value.tursoUrl && value.secret),
      'Provide connectionId or url and secret',
    ),
])

export const QuerySchema = z.object({
  connectionId: ConnectionIdSchema,
  sql: z.string().min(1).max(MAX_SQL_LENGTH),
  params: ParamsSchema.optional(),
  recordHistory: z.boolean().optional(),
  confirmProduction: z.boolean().optional(),
})

export const QueryBatchSchema = z.object({
  connectionId: ConnectionIdSchema,
  statements: z
    .array(
      z.object({
        sql: z.string().min(1).max(MAX_SQL_LENGTH),
        params: ParamsSchema.optional(),
      }),
    )
    .min(1)
    .max(20),
  recordHistory: z.boolean().optional(),
  confirmProduction: z.boolean().optional(),
})

export const TransactionSchema = z.object({
  connectionId: ConnectionIdSchema,
  statements: z
    .array(
      z.object({
        sql: z.string().min(1).max(MAX_SQL_LENGTH),
        params: ParamsSchema.optional(),
      }),
    )
    .min(1)
    .max(MAX_TRANSACTION_STATEMENTS),
  recordHistory: z.boolean().optional(),
  confirmProduction: z.boolean().optional(),
})

export const SavedQueryCreateSchema = z.object({
  connectionId: ConnectionIdSchema,
  name: ConnectionNameSchema,
  sql: z.string().min(1).max(MAX_SAVED_SQL_LENGTH),
  namespace: z.string().trim().max(50).optional(),
})

export const SavedQueryUpdateSchema = z.object({
  name: ConnectionNameSchema.optional(),
  sql: z.string().min(1).max(MAX_SAVED_SQL_LENGTH).optional(),
  namespace: z.string().trim().max(50).optional(),
})

export const DatabaseSettingsSchema = z.object({
  historyLimit: z.number().int().min(HISTORY_LIMIT_MIN).max(HISTORY_LIMIT_MAX),
})

export const ExportCreateSchema = z.object({
  format: z.enum(EXPORT_FORMATS),
  filename: z.string().trim().min(1).max(200),
  content: z.string().max(MAX_EXPORT_BYTES),
})

export const AiChatSchema = z.object({
  mode: z.enum(['generate', 'explain', 'optimize']),
  prompt: z.string().max(MAX_AI_MESSAGE_CHARS).optional(),
  currentSql: z.string().max(MAX_AI_MESSAGE_CHARS).optional(),
  schemaText: z.string().max(MAX_AI_MESSAGE_CHARS).optional(),
})

const AiMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().min(1).max(MAX_AI_MESSAGE_CHARS),
})

export const AgentChatSchema = z.object({
  messages: z.array(AiMessageSchema).min(1).max(MAX_AI_MESSAGES),
  allowWrites: z.boolean().optional(),
})

export const ToolRunQuerySchema = z.object({
  connectionId: ConnectionIdSchema,
  sql: z.string().min(1).max(MAX_SQL_LENGTH),
  params: ParamsSchema.optional(),
  confirm: z.boolean().optional(),
})

export const PreviewTableSchema = z.object({
  connectionId: ConnectionIdSchema,
  table: z.string().trim().min(1).max(200),
  limit: z.number().int().min(1).max(MAX_QUERY_ROWS).optional(),
})

export const HistoryQuerySchema = z.object({
  connectionId: ConnectionIdSchema,
  limit: z.number().int().min(1).max(HISTORY_LIMIT_MAX).optional(),
})

export const HistorySqlSchema = z.string().min(1).max(MAX_HISTORY_SQL_LENGTH)

const PREFERENCE_KEY_RE = /^inkstone\.development\.database\.[A-Za-z0-9._-]{1,180}$/
const textEncoder = new TextEncoder()

function utf8Bytes(value: string): number {
  return textEncoder.encode(value).byteLength
}

export const DatabasePreferencesSchema = z
  .object({
    preferences: z
      .record(
        z.string().regex(PREFERENCE_KEY_RE, 'Invalid preference key'),
        z.string().refine((value) => utf8Bytes(value) <= MAX_DATABASE_PREFERENCE_VALUE_BYTES, 'Preference value is too large'),
      )
      .refine((value) => Object.keys(value).length <= MAX_DATABASE_PREFERENCES, 'Too many preferences'),
  })
  .refine(
    (value) => utf8Bytes(JSON.stringify(value.preferences)) <= MAX_DATABASE_PREFERENCES_BYTES,
    'Preferences payload is too large',
  )

export const ScheduledTaskScheduleSchema = z.string().trim().min(1).max(CRON_EXPRESSION_MAX_LENGTH)

export const ScheduledTaskCreateSchema = z.object({
  connectionId: ConnectionIdSchema,
  name: ConnectionNameSchema,
  sql: z.string().min(1).max(MAX_SAVED_SQL_LENGTH),
  schedule: ScheduledTaskScheduleSchema.refine(isValidCronExpression, 'Invalid cron expression'),
  enabled: z.boolean().optional(),
  allowWrite: z.boolean().optional(),
})

export const ScheduledTaskUpdateSchema = z.object({
  connectionId: ConnectionIdSchema.optional(),
  name: ConnectionNameSchema.optional(),
  sql: z.string().min(1).max(MAX_SAVED_SQL_LENGTH).optional(),
  schedule: ScheduledTaskScheduleSchema.refine(isValidCronExpression, 'Invalid cron expression').optional(),
  enabled: z.boolean().optional(),
  allowWrite: z.boolean().optional(),
})
