/**
 * `/api/cloudflare/storage` — KV, D1 and R2 for one of the reader's own accounts.
 *
 * Every route starts at `requireAccount`, which reads the row by `user_id` and `id` and therefore
 * answers 404 for another reader's account. Mutations also pass `assertNotDemo` here, even though the
 * screen hides those controls, and the D1 query route repeats the write check on the server instead of
 * trusting the editor's switch.
 */
import type { Context } from 'hono'
import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { clampInt, readFormDataWithinLimit, readJson } from '../../lib/request'
import {
  accountHasFeature,
  assertNotDemo,
  loadAccount,
  type CloudflareAccountRow,
} from '../../cloudflare/accounts'
import { createAuditLog } from '../../cloudflare/audit'
import type { CloudflareAuth } from '../../cloudflare/cf-api'
import {
  bulkDeleteKvKeys,
  bulkPutKvValues,
  createKvNamespace,
  deleteKvKey,
  deleteKvNamespace,
  getKvValue,
  listKvKeys,
  listKvNamespaces,
  putKvValue,
  type KvBulkEntry,
  type KvKeyListOptions,
} from '../../cloudflare/storage-kv'
import {
  createD1Database,
  deleteD1Database,
  deleteD1Row,
  exportD1,
  getD1Bookmark,
  getD1TableSchema,
  listD1Databases,
  listD1Tables,
  readD1Rows,
  restoreD1,
  runD1Query,
  updateD1Row,
} from '../../cloudflare/storage-d1'
import {
  assertValidBucketName,
  assertValidR2Key,
  attachR2CustomDomain,
  bulkDeleteR2Objects,
  createR2Bucket,
  createR2TempCredential,
  deleteR2Bucket,
  deleteR2EventNotification,
  deleteR2Object,
  detachR2CustomDomain,
  fetchR2Object,
  listR2Buckets,
  listR2EventNotifications,
  listR2Objects,
  putR2EventNotification,
  R2_UPLOAD_MAX_BYTES,
  readR2BucketSettings,
  setR2ManagedDomainEnabled,
  uploadR2Object,
  writeR2CorsPolicy,
  writeR2LifecycleRules,
} from '../../cloudflare/storage-r2'
import {
  listR2CatalogNamespaces,
  listR2Catalogs,
  listR2CatalogTables,
  runR2Sql,
} from '../../cloudflare/r2-catalog'
import { isDestructiveSql, isWriteSql, splitSqlStatements, summarizeSqlForAudit } from '../../../shared/cloudflare/sql-utils'

export const storageRouter = new Hono<AppBindings>()

type AppContext = Context<AppBindings>

interface StorageAccount {
  row: CloudflareAccountRow
  auth: CloudflareAuth
  cfAccountId: string
}

const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,64}$/
const NAMESPACE_ID = /^[A-Za-z0-9_-]{1,64}$/
const DATABASE_ID = /^[A-Za-z0-9-]{1,64}$/
const KV_BULK_MAX_KEYS = 10_000
const KV_BULK_MAX_ENTRIES = 10_000
const R2_BULK_MAX_KEYS = 1_000
const SQL_MAX_BYTES = 1_000_000
const D1_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/
const R2_EVENT_QUEUE_ID = /^[A-Za-z0-9_-]{1,64}$/

function pathId(value: string, pattern: RegExp, label: string): string {
  if (!pattern.test(value)) throw ApiError.badRequest(`Invalid ${label}`)
  return value
}

function readName(body: Record<string, unknown>, field: string, label: string, max = 64): string {
  const value = body[field]
  if (typeof value !== 'string') throw ApiError.badRequest(`${label} is required`)
  const name = value.trim()
  if (!name) throw ApiError.badRequest(`${label} is required`)
  if (name.length > max) throw ApiError.badRequest(`${label} is too long`)
  return name
}

function readKeys(body: Record<string, unknown>, max: number): string[] {
  const value = body.keys
  if (!Array.isArray(value) || value.length === 0) {
    throw ApiError.badRequest('keys must be a non-empty array')
  }
  if (value.length > max) throw ApiError.badRequest(`At most ${max} keys may be sent at once`)
  return value.map((item) => {
    if (typeof item !== 'string' || !item) throw ApiError.badRequest('Every key must be a non-empty string')
    return item
  })
}

function optionalSeconds(value: unknown, field: string, minimum: number): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(parsed) || parsed < minimum) {
    throw ApiError.badRequest(`${field} must be an integer of at least ${minimum}`)
  }
  return parsed
}

async function requireAccount(c: AppContext, accountId: string): Promise<StorageAccount> {
  const userId = c.get('userId')
  pathId(accountId, ACCOUNT_ID, 'account id')
  const { row, auth } = await loadAccount(c.env, userId, accountId)
  if (!accountHasFeature(row, 'storage')) {
    throw ApiError.badRequest('That account does not have the storage feature enabled')
  }
  if (!row.cf_account_id) throw ApiError.badRequest('That account has no Cloudflare account id yet')
  return { row, auth, cfAccountId: row.cf_account_id }
}

async function requireR2Account(c: AppContext, accountId: string): Promise<StorageAccount> {
  const account = await requireAccount(c, accountId)
  const features = (account.row.available_features || '').split(',').map((item) => item.trim())
  if (features.includes('-r2')) throw ApiError.forbidden('R2 is not enabled for this account')
  return account
}

function audit(
  c: AppContext,
  accountId: string,
  action: string,
  target: string | null,
  detail: string | null,
): Promise<void> {
  return createAuditLog(c.env, c.get('userId'), accountId, action, target, detail, 'success')
}

// ---------------------------------------------------------------------------------------------
// KV
// ---------------------------------------------------------------------------------------------

storageRouter.get('/:accountId/kv', async (c) => {
  const { auth, cfAccountId } = await requireAccount(c, c.req.param('accountId'))
  return c.json({ namespaces: await listKvNamespaces(auth, cfAccountId) })
})

storageRouter.post('/:accountId/kv', async (c) => {
  const { row, auth, cfAccountId } = await requireAccount(c, c.req.param('accountId'))
  const body = await readJson<Record<string, unknown>>(c)
  const title = readName(body, 'title', 'Namespace title')
  await assertNotDemo(c.env, c.get('userId'), row.id)
  return c.json(await createKvNamespace(auth, cfAccountId, title), 201)
})

storageRouter.delete('/:accountId/kv/:nsId', async (c) => {
  const { row, auth, cfAccountId } = await requireAccount(c, c.req.param('accountId'))
  const nsId = pathId(c.req.param('nsId'), NAMESPACE_ID, 'namespace id')
  await assertNotDemo(c.env, c.get('userId'), row.id)
  await deleteKvNamespace(auth, cfAccountId, nsId)
  await audit(c, row.id, 'delete_kv_namespace', nsId, 'namespace deleted')
  return c.json({ deleted: true })
})

storageRouter.get('/:accountId/kv/:nsId/keys', async (c) => {
  const { auth, cfAccountId } = await requireAccount(c, c.req.param('accountId'))
  const nsId = pathId(c.req.param('nsId'), NAMESPACE_ID, 'namespace id')
  const prefix = c.req.query('prefix') ?? ''
  if (prefix.length > 512) throw ApiError.badRequest('A KV prefix may be at most 512 characters')
  const options: KvKeyListOptions = {
    ...(prefix ? { prefix } : {}),
    ...(c.req.query('cursor') ? { cursor: c.req.query('cursor') } : {}),
    limit: clampInt(c.req.query('limit'), 1, 1_000, 100),
  }
  return c.json(await listKvKeys(auth, cfAccountId, nsId, options))
})

storageRouter.get('/:accountId/kv/:nsId/values/:key', async (c) => {
  const { auth, cfAccountId } = await requireAccount(c, c.req.param('accountId'))
  const nsId = pathId(c.req.param('nsId'), NAMESPACE_ID, 'namespace id')
  return c.json({ value: await getKvValue(auth, cfAccountId, nsId, c.req.param('key')) })
})

storageRouter.put('/:accountId/kv/:nsId/values/:key', async (c) => {
  const { row, auth, cfAccountId } = await requireAccount(c, c.req.param('accountId'))
  const nsId = pathId(c.req.param('nsId'), NAMESPACE_ID, 'namespace id')
  const body = await readJson<Record<string, unknown>>(c, 26 * 1024 * 1024)
  if (typeof body.value !== 'string') throw ApiError.badRequest('A string value is required')
  const expiration = optionalSeconds(body.expiration, 'expiration', 1)
  const expirationTtl = optionalSeconds(body.expiration_ttl, 'expiration_ttl', 60)
  await assertNotDemo(c.env, c.get('userId'), row.id)
  await putKvValue(auth, cfAccountId, nsId, c.req.param('key'), body.value, {
    ...(expiration !== undefined ? { expiration } : {}),
    ...(expirationTtl !== undefined ? { expirationTtl } : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  })
  return c.json({ saved: true })
})

storageRouter.delete('/:accountId/kv/:nsId/values/:key', async (c) => {
  const { row, auth, cfAccountId } = await requireAccount(c, c.req.param('accountId'))
  const nsId = pathId(c.req.param('nsId'), NAMESPACE_ID, 'namespace id')
  const key = c.req.param('key')
  await assertNotDemo(c.env, c.get('userId'), row.id)
  await deleteKvKey(auth, cfAccountId, nsId, key)
  await audit(c, row.id, 'delete_kv_key', `${nsId}/${key}`, 'key deleted')
  return c.json({ deleted: true })
})

storageRouter.post('/:accountId/kv/:nsId/bulk-delete', async (c) => {
  const { row, auth, cfAccountId } = await requireAccount(c, c.req.param('accountId'))
  const nsId = pathId(c.req.param('nsId'), NAMESPACE_ID, 'namespace id')
  const body = await readJson<Record<string, unknown>>(c)
  const keys = readKeys(body, KV_BULK_MAX_KEYS)
  await assertNotDemo(c.env, c.get('userId'), row.id)
  const deleted = await bulkDeleteKvKeys(auth, cfAccountId, nsId, keys)
  await audit(c, row.id, 'bulk_delete_kv_keys', nsId, `${deleted} keys`)
  return c.json({ deleted })
})

storageRouter.post('/:accountId/kv/:nsId/bulk', async (c) => {
  const { row, auth, cfAccountId } = await requireAccount(c, c.req.param('accountId'))
  const nsId = pathId(c.req.param('nsId'), NAMESPACE_ID, 'namespace id')
  const body = await readJson<Record<string, unknown>>(c, 30 * 1024 * 1024)
  if (!Array.isArray(body.entries) || body.entries.length === 0) {
    throw ApiError.badRequest('entries must be a non-empty array')
  }
  if (body.entries.length > KV_BULK_MAX_ENTRIES) {
    throw ApiError.badRequest(`At most ${KV_BULK_MAX_ENTRIES} entries may be sent at once`)
  }
  const entries: KvBulkEntry[] = body.entries.map((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw ApiError.badRequest('Each entry must be an object')
    const entry = raw as Record<string, unknown>
    if (typeof entry.key !== 'string' || !entry.key) throw ApiError.badRequest('Each entry needs a key')
    if (typeof entry.value !== 'string') throw ApiError.badRequest('Each entry needs a string value')
    const expiration = optionalSeconds(entry.expiration, 'expiration', 1)
    const expirationTtl = optionalSeconds(entry.expiration_ttl, 'expiration_ttl', 60)
    if (entry.base64 !== undefined && typeof entry.base64 !== 'boolean') {
      throw ApiError.badRequest('base64 must be a boolean')
    }
    return {
      key: entry.key,
      value: entry.value,
      ...(expiration !== undefined ? { expiration } : {}),
      ...(expirationTtl !== undefined ? { expiration_ttl: expirationTtl } : {}),
      ...(entry.metadata !== undefined ? { metadata: entry.metadata } : {}),
      ...(entry.base64 === true ? { base64: true } : {}),
    }
  })
  await assertNotDemo(c.env, c.get('userId'), row.id)
  const result = await bulkPutKvValues(auth, cfAccountId, nsId, entries)
  await audit(c, row.id, 'bulk_put_kv_keys', nsId, `${result.successful}/${entries.length} keys`)
  return c.json(result)
})

// ---------------------------------------------------------------------------------------------
// D1
// ---------------------------------------------------------------------------------------------

storageRouter.get('/:accountId/d1', async (c) => {
  const { auth, cfAccountId } = await requireAccount(c, c.req.param('accountId'))
  return c.json({ databases: await listD1Databases(auth, cfAccountId) })
})

storageRouter.post('/:accountId/d1', async (c) => {
  const { row, auth, cfAccountId } = await requireAccount(c, c.req.param('accountId'))
  const body = await readJson<Record<string, unknown>>(c)
  const name = readName(body, 'name', 'Database name')
  await assertNotDemo(c.env, c.get('userId'), row.id)
  return c.json(await createD1Database(auth, cfAccountId, name), 201)
})

storageRouter.delete('/:accountId/d1/:dbId', async (c) => {
  const { row, auth, cfAccountId } = await requireAccount(c, c.req.param('accountId'))
  const dbId = pathId(c.req.param('dbId'), DATABASE_ID, 'database id')
  await assertNotDemo(c.env, c.get('userId'), row.id)
  await deleteD1Database(auth, cfAccountId, dbId)
  await audit(c, row.id, 'delete_d1_database', dbId, 'database deleted')
  return c.json({ deleted: true })
})

storageRouter.get('/:accountId/d1/:dbId/tables', async (c) => {
  const { auth, cfAccountId } = await requireAccount(c, c.req.param('accountId'))
  const dbId = pathId(c.req.param('dbId'), DATABASE_ID, 'database id')
  return c.json({ tables: await listD1Tables(auth, cfAccountId, dbId, { counts: c.req.query('counts') === '1' }) })
})

storageRouter.get('/:accountId/d1/:dbId/tables/:tableName/schema', async (c) => {
  const { auth, cfAccountId } = await requireAccount(c, c.req.param('accountId'))
  const dbId = pathId(c.req.param('dbId'), DATABASE_ID, 'database id')
  const tableName = c.req.param('tableName')
  return c.json({ schema: await getD1TableSchema(auth, cfAccountId, dbId, tableName) })
})

storageRouter.get('/:accountId/d1/:dbId/tables/:tableName/rows', async (c) => {
  const { auth, cfAccountId } = await requireAccount(c, c.req.param('accountId'))
  const dbId = pathId(c.req.param('dbId'), DATABASE_ID, 'database id')
  const tableName = c.req.param('tableName')
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 50), 1), 100)
  const offset = Math.min(Math.max(Number(c.req.query('offset') ?? 0), 0), 1_000_000)
  const search = (c.req.query('search') ?? '').slice(0, 200)
  if (!Number.isInteger(limit) || !Number.isInteger(offset)) throw ApiError.badRequest('Invalid pagination')
  return c.json(await readD1Rows(auth, cfAccountId, dbId, tableName, { limit, offset, search }))
})

storageRouter.patch('/:accountId/d1/:dbId/tables/:tableName/rows', async (c) => {
  const { row, auth, cfAccountId } = await requireAccount(c, c.req.param('accountId'))
  const dbId = pathId(c.req.param('dbId'), DATABASE_ID, 'database id')
  const tableName = c.req.param('tableName')
  const body = await readJson<Record<string, unknown>>(c, 64 * 1024)
  if (body.allowWrite !== true) throw ApiError.forbidden('Row edits need the allow-write switch')
  await assertNotDemo(c.env, c.get('userId'), row.id)
  const result = await updateD1Row(auth, cfAccountId, dbId, tableName, {
    key: body.key,
    values: body.values,
  })
  await audit(c, row.id, 'd1_row_update', tableName, 'one row updated')
  return c.json(result)
})

storageRouter.delete('/:accountId/d1/:dbId/tables/:tableName/rows', async (c) => {
  const { row, auth, cfAccountId } = await requireAccount(c, c.req.param('accountId'))
  const dbId = pathId(c.req.param('dbId'), DATABASE_ID, 'database id')
  const tableName = c.req.param('tableName')
  const body = await readJson<Record<string, unknown>>(c, 64 * 1024)
  if (body.allowWrite !== true) throw ApiError.forbidden('Row deletes need the allow-write switch')
  await assertNotDemo(c.env, c.get('userId'), row.id)
  const result = await deleteD1Row(auth, cfAccountId, dbId, tableName, body.key)
  await audit(c, row.id, 'd1_row_delete', tableName, 'one row deleted')
  return c.json(result)
})

storageRouter.post('/:accountId/d1/:dbId/query', async (c) => {
  const { row, auth, cfAccountId } = await requireAccount(c, c.req.param('accountId'))
  const dbId = pathId(c.req.param('dbId'), DATABASE_ID, 'database id')
  const body = await readJson<Record<string, unknown>>(c, SQL_MAX_BYTES + 64 * 1024)
  if (typeof body.sql !== 'string' || !body.sql.trim()) throw ApiError.badRequest('SQL is required')
  if (body.sql.length > SQL_MAX_BYTES) throw ApiError.tooLarge('The SQL statement is too large')
  const allowWrite = body.allowWrite === true
  const writes = isWriteSql(body.sql)
  if (writes && !allowWrite) {
    throw ApiError.forbidden('Write statements need the allow-write switch')
  }
  if (writes && isDestructiveSql(body.sql) && body.confirmDestructive !== true) {
    throw ApiError.badRequest('Destructive SQL needs an explicit confirmation')
  }
  if (writes) await assertNotDemo(c.env, c.get('userId'), row.id)
  const result = await runD1Query(auth, cfAccountId, dbId, body.sql)
  if (writes) {
    await audit(
      c,
      row.id,
      'd1_write',
      dbId,
      `${summarizeSqlForAudit(body.sql)}; rows=${result.meta.changes ?? 0}`,
    )
  }
  return c.json(result)
})

storageRouter.get('/:accountId/d1/:dbId/time-travel', async (c) => {
  const { auth, cfAccountId } = await requireAccount(c, c.req.param('accountId'))
  const dbId = pathId(c.req.param('dbId'), DATABASE_ID, 'database id')
  const timestamp = (c.req.query('timestamp') ?? '').trim()
  if (timestamp && !D1_TIMESTAMP.test(timestamp)) throw ApiError.badRequest('timestamp must be an ISO 8601 UTC date')
  return c.json(await getD1Bookmark(auth, cfAccountId, dbId, timestamp || undefined))
})

storageRouter.post('/:accountId/d1/:dbId/time-travel/restore', async (c) => {
  const { row, auth, cfAccountId } = await requireAccount(c, c.req.param('accountId'))
  const dbId = pathId(c.req.param('dbId'), DATABASE_ID, 'database id')
  const body = await readJson<Record<string, unknown>>(c)
  const bookmark = typeof body.bookmark === 'string' ? body.bookmark.trim() : ''
  const timestamp = typeof body.timestamp === 'string' ? body.timestamp.trim() : ''
  if (!bookmark && !timestamp) throw ApiError.badRequest('A bookmark or timestamp is required')
  if (bookmark && timestamp) throw ApiError.badRequest('Provide either a bookmark or a timestamp, not both')
  if (timestamp && !D1_TIMESTAMP.test(timestamp)) throw ApiError.badRequest('timestamp must be an ISO 8601 UTC date')
  await assertNotDemo(c.env, c.get('userId'), row.id)
  const result = await restoreD1(auth, cfAccountId, dbId, {
    ...(bookmark ? { bookmark } : {}),
    ...(timestamp ? { timestamp } : {}),
  })
  await audit(c, row.id, 'd1_time_travel_restore', dbId, bookmark ? `bookmark ${bookmark}` : `timestamp ${timestamp}`)
  return c.json(result)
})

storageRouter.post('/:accountId/d1/:dbId/export', async (c) => {
  const { auth, cfAccountId } = await requireAccount(c, c.req.param('accountId'))
  const dbId = pathId(c.req.param('dbId'), DATABASE_ID, 'database id')
  const body = await readJson<Record<string, unknown>>(c)
  const currentBookmark = typeof body.currentBookmark === 'string' ? body.currentBookmark.trim() : ''
  const tables = Array.isArray(body.tables)
    ? body.tables.filter((item): item is string => typeof item === 'string' && item.trim() !== '').slice(0, 200)
    : []
  return c.json(await exportD1(auth, cfAccountId, dbId, {
    ...(currentBookmark ? { currentBookmark } : {}),
    ...(body.noData === true ? { noData: true } : {}),
    ...(body.noSchema === true ? { noSchema: true } : {}),
    ...(tables.length > 0 ? { tables } : {}),
  }))
})

// ---------------------------------------------------------------------------------------------
// R2
// ---------------------------------------------------------------------------------------------

storageRouter.get('/:accountId/r2', async (c) => {
  const { auth, cfAccountId } = await requireR2Account(c, c.req.param('accountId'))
  return c.json({ buckets: await listR2Buckets(auth, cfAccountId) })
})

storageRouter.post('/:accountId/r2', async (c) => {
  const { row, auth, cfAccountId } = await requireR2Account(c, c.req.param('accountId'))
  const body = await readJson<Record<string, unknown>>(c)
  const name = readName(body, 'name', 'Bucket name', 63)
  assertValidBucketName(name)
  await assertNotDemo(c.env, c.get('userId'), row.id)
  return c.json(await createR2Bucket(auth, cfAccountId, name), 201)
})

storageRouter.delete('/:accountId/r2/:bucket', async (c) => {
  const { row, auth, cfAccountId } = await requireR2Account(c, c.req.param('accountId'))
  const bucket = c.req.param('bucket')
  assertValidBucketName(bucket)
  await assertNotDemo(c.env, c.get('userId'), row.id)
  await deleteR2Bucket(auth, cfAccountId, bucket)
  await audit(c, row.id, 'delete_r2_bucket', bucket, 'bucket deleted')
  return c.json({ deleted: true })
})

storageRouter.get('/:accountId/r2/:bucket/objects', async (c) => {
  const { auth, cfAccountId } = await requireR2Account(c, c.req.param('accountId'))
  const bucket = c.req.param('bucket')
  const prefix = c.req.query('prefix') ?? ''
  if (prefix) assertValidR2Key(prefix, 'prefix')
  const delimiter = c.req.query('delimiter') ?? '/'
  const cursor = c.req.query('cursor') ?? ''
  if (cursor.length > 4_096) throw ApiError.badRequest('Invalid cursor')
  return c.json(await listR2Objects(auth, cfAccountId, bucket, {
    ...(prefix ? { prefix } : {}),
    delimiter,
    ...(cursor ? { cursor } : {}),
    limit: clampInt(c.req.query('limit'), 1, 1_000, 100),
  }))
})

storageRouter.get('/:accountId/r2/:bucket/download', async (c) => {
  const { auth, cfAccountId } = await requireR2Account(c, c.req.param('accountId'))
  const bucket = c.req.param('bucket')
  const key = c.req.query('key') ?? ''
  assertValidR2Key(key)
  const upstream = await fetchR2Object(auth, cfAccountId, bucket, key)
  const filename = key.split('/').pop() || 'download'
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\\r\n]/g, '_') || 'download'
  const headers = new Headers()
  headers.set('Content-Type', upstream.headers.get('Content-Type') ?? 'application/octet-stream')
  headers.set('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`)
  headers.set('Cache-Control', 'private, no-store')
  const length = upstream.headers.get('Content-Length')
  if (length) headers.set('Content-Length', length)
  return new Response(upstream.body, { status: 200, headers })
})

storageRouter.put('/:accountId/r2/:bucket/upload', async (c) => {
  const { row, auth, cfAccountId } = await requireR2Account(c, c.req.param('accountId'))
  const bucket = c.req.param('bucket')
  assertValidBucketName(bucket)
  await assertNotDemo(c.env, c.get('userId'), row.id)
  const form = await readFormDataWithinLimit(c.req, R2_UPLOAD_MAX_BYTES + 1024 * 1024)
  const keyValue = form.get('key')
  const file = form.get('file')
  if (typeof keyValue !== 'string' || !keyValue) throw ApiError.badRequest('A key is required')
  if (!(file instanceof File)) throw ApiError.badRequest('A file is required')
  assertValidR2Key(keyValue)
  if (file.size > R2_UPLOAD_MAX_BYTES) {
    throw ApiError.tooLarge(`An R2 object may be at most ${R2_UPLOAD_MAX_BYTES / (1024 * 1024)} MB`)
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  await uploadR2Object(auth, cfAccountId, bucket, keyValue, bytes, file.type)
  await audit(c, row.id, 'r2_upload', `${bucket}/${keyValue}`, `${bytes.byteLength} bytes`)
  return c.json({ uploaded: true, key: keyValue, size: bytes.byteLength })
})

storageRouter.delete('/:accountId/r2/:bucket/objects', async (c) => {
  const { row, auth, cfAccountId } = await requireR2Account(c, c.req.param('accountId'))
  const bucket = c.req.param('bucket')
  const key = c.req.query('key') ?? ''
  assertValidR2Key(key)
  await assertNotDemo(c.env, c.get('userId'), row.id)
  await deleteR2Object(auth, cfAccountId, bucket, key)
  await audit(c, row.id, 'delete_r2_object', `${bucket}/${key}`, 'object deleted')
  return c.json({ deleted: true })
})

storageRouter.get('/:accountId/r2/:bucket/settings', async (c) => {
  const { auth, cfAccountId } = await requireR2Account(c, c.req.param('accountId'))
  const bucket = c.req.param('bucket')
  assertValidBucketName(bucket)
  return c.json(await readR2BucketSettings(auth, cfAccountId, bucket))
})

storageRouter.put('/:accountId/r2/:bucket/cors', async (c) => {
  const { row, auth, cfAccountId } = await requireR2Account(c, c.req.param('accountId'))
  const bucket = c.req.param('bucket')
  const body = await readJson<Record<string, unknown>>(c)
  await assertNotDemo(c.env, c.get('userId'), row.id)
  await writeR2CorsPolicy(auth, cfAccountId, bucket, body.rules)
  await audit(c, row.id, 'update_r2_cors', bucket, 'CORS policy replaced')
  return c.json({ saved: true })
})

storageRouter.put('/:accountId/r2/:bucket/lifecycle', async (c) => {
  const { row, auth, cfAccountId } = await requireR2Account(c, c.req.param('accountId'))
  const bucket = c.req.param('bucket')
  const body = await readJson<Record<string, unknown>>(c)
  await assertNotDemo(c.env, c.get('userId'), row.id)
  await writeR2LifecycleRules(auth, cfAccountId, bucket, body.rules)
  await audit(c, row.id, 'update_r2_lifecycle', bucket, 'lifecycle policy replaced')
  return c.json({ saved: true })
})

storageRouter.put('/:accountId/r2/:bucket/domains/managed', async (c) => {
  const { row, auth, cfAccountId } = await requireR2Account(c, c.req.param('accountId'))
  const bucket = c.req.param('bucket')
  const body = await readJson<Record<string, unknown>>(c)
  if (typeof body.enabled !== 'boolean') throw ApiError.badRequest('enabled must be true or false')
  await assertNotDemo(c.env, c.get('userId'), row.id)
  await setR2ManagedDomainEnabled(auth, cfAccountId, bucket, body.enabled)
  await audit(c, row.id, 'update_r2_managed_domain', bucket, body.enabled ? 'enabled' : 'disabled')
  return c.json({ saved: true })
})

storageRouter.post('/:accountId/r2/:bucket/domains/custom', async (c) => {
  const { row, auth, cfAccountId } = await requireR2Account(c, c.req.param('accountId'))
  const bucket = c.req.param('bucket')
  const body = await readJson<Record<string, unknown>>(c)
  if (typeof body.domain !== 'string') throw ApiError.badRequest('A domain is required')
  if (typeof body.zoneId !== 'string') throw ApiError.badRequest('A zone id is required')
  if (body.minTLS !== undefined && typeof body.minTLS !== 'string') {
    throw ApiError.badRequest('minTLS must be a string')
  }
  await assertNotDemo(c.env, c.get('userId'), row.id)
  await attachR2CustomDomain(auth, cfAccountId, bucket, {
    domain: body.domain,
    zoneId: body.zoneId,
    ...(body.minTLS ? { minTLS: body.minTLS } : {}),
  })
  await audit(c, row.id, 'attach_r2_custom_domain', `${bucket}/${body.domain}`, 'custom domain attached')
  return c.json({ saved: true }, 201)
})

storageRouter.delete('/:accountId/r2/:bucket/domains/custom/:domain', async (c) => {
  const { row, auth, cfAccountId } = await requireR2Account(c, c.req.param('accountId'))
  const bucket = c.req.param('bucket')
  const domain = c.req.param('domain')
  await assertNotDemo(c.env, c.get('userId'), row.id)
  await detachR2CustomDomain(auth, cfAccountId, bucket, domain)
  await audit(c, row.id, 'detach_r2_custom_domain', `${bucket}/${domain}`, 'custom domain detached')
  return c.json({ deleted: true })
})

storageRouter.post('/:accountId/r2/:bucket/bulk-delete', async (c) => {
  const { row, auth, cfAccountId } = await requireR2Account(c, c.req.param('accountId'))
  const bucket = c.req.param('bucket')
  const body = await readJson<Record<string, unknown>>(c)
  const keys = readKeys(body, R2_BULK_MAX_KEYS)
  assertValidBucketName(bucket)
  await assertNotDemo(c.env, c.get('userId'), row.id)
  const deleted = await bulkDeleteR2Objects(auth, cfAccountId, bucket, keys)
  await audit(c, row.id, 'bulk_delete_r2_objects', bucket, `${deleted} objects`)
  return c.json({ deleted })
})

storageRouter.get('/:accountId/r2/:bucket/event-notifications', async (c) => {
  const { auth, cfAccountId } = await requireR2Account(c, c.req.param('accountId'))
  const bucket = c.req.param('bucket')
  assertValidBucketName(bucket)
  return c.json({ queues: await listR2EventNotifications(auth, cfAccountId, bucket) })
})

storageRouter.put('/:accountId/r2/:bucket/event-notifications/:queueId', async (c) => {
  const { row, auth, cfAccountId } = await requireR2Account(c, c.req.param('accountId'))
  const bucket = c.req.param('bucket')
  const queueId = c.req.param('queueId')
  if (!R2_EVENT_QUEUE_ID.test(queueId)) throw ApiError.badRequest('Invalid queue id')
  const body = await readJson<Record<string, unknown>>(c)
  if (!Array.isArray(body.rules)) throw ApiError.badRequest('rules must be an array')
  const rules = body.rules.map((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw ApiError.badRequest('Each rule must be an object')
    const rule = raw as Record<string, unknown>
    if (!Array.isArray(rule.actions) || rule.actions.length === 0) {
      throw ApiError.badRequest('Each rule needs at least one action')
    }
    return {
      actions: rule.actions.filter((action): action is string => typeof action === 'string'),
      ...(typeof rule.prefix === 'string' && rule.prefix ? { prefix: rule.prefix } : {}),
      ...(typeof rule.suffix === 'string' && rule.suffix ? { suffix: rule.suffix } : {}),
      ...(typeof rule.description === 'string' && rule.description
        ? { description: rule.description.slice(0, 256) }
        : {}),
    }
  })
  await assertNotDemo(c.env, c.get('userId'), row.id)
  await putR2EventNotification(auth, cfAccountId, bucket, queueId, rules)
  await audit(c, row.id, 'put_r2_event_notification', `${bucket}/${queueId}`, `${rules.length} rules`)
  return c.json({ saved: true })
})

storageRouter.delete('/:accountId/r2/:bucket/event-notifications/:queueId', async (c) => {
  const { row, auth, cfAccountId } = await requireR2Account(c, c.req.param('accountId'))
  const bucket = c.req.param('bucket')
  const queueId = c.req.param('queueId')
  if (!R2_EVENT_QUEUE_ID.test(queueId)) throw ApiError.badRequest('Invalid queue id')
  const body = await readJson<Record<string, unknown>>(c).catch(() => ({} as Record<string, unknown>))
  const ruleIds = Array.isArray(body.ruleIds)
    ? body.ruleIds.filter((id): id is string => typeof id === 'string' && id !== '')
    : []
  await assertNotDemo(c.env, c.get('userId'), row.id)
  await deleteR2EventNotification(auth, cfAccountId, bucket, queueId, ruleIds)
  await audit(c, row.id, 'delete_r2_event_notification', `${bucket}/${queueId}`, `${ruleIds.length || 'all'} rules`)
  return c.json({ deleted: true })
})

storageRouter.post('/:accountId/r2/:bucket/temp-credentials', async (c) => {
  const { row, auth, cfAccountId } = await requireR2Account(c, c.req.param('accountId'))
  const bucket = c.req.param('bucket')
  assertValidBucketName(bucket)
  const body = await readJson<Record<string, unknown>>(c)
  if (typeof body.parentAccessKeyId !== 'string') throw ApiError.badRequest('parentAccessKeyId is required')
  if (typeof body.permission !== 'string') throw ApiError.badRequest('permission is required')
  const ttlSeconds = Number(body.ttlSeconds)
  if (!Number.isInteger(ttlSeconds)) throw ApiError.badRequest('ttlSeconds must be an integer')
  const prefixes = Array.isArray(body.prefixes)
    ? body.prefixes.filter((prefix): prefix is string => typeof prefix === 'string').slice(0, 100)
    : []
  const objects = Array.isArray(body.objects)
    ? body.objects.filter((object): object is string => typeof object === 'string').slice(0, 100)
    : []
  await assertNotDemo(c.env, c.get('userId'), row.id)
  const credential = await createR2TempCredential(auth, cfAccountId, {
    bucket,
    parentAccessKeyId: body.parentAccessKeyId,
    permission: body.permission,
    ttlSeconds,
    ...(prefixes.length > 0 ? { prefixes } : {}),
    ...(objects.length > 0 ? { objects } : {}),
  })
  await audit(c, row.id, 'create_r2_temp_credentials', bucket, `permission=${body.permission} ttl=${ttlSeconds}s`)
  return c.json(credential, 201)
})

// ---------------------------------------------------------------------------------------------
// R2 Data Catalog and R2 SQL
// ---------------------------------------------------------------------------------------------

const R2_SQL_MAX_QUERY = 4_000
const R2_SQL_READ_VERBS = new Set(['SELECT', 'SHOW', 'DESCRIBE', 'DESC', 'EXPLAIN', 'WITH'])

storageRouter.get('/:accountId/r2-catalog', async (c) => {
  const { auth, cfAccountId } = await requireR2Account(c, c.req.param('accountId'))
  return c.json({ catalogs: await listR2Catalogs(auth, cfAccountId) })
})

storageRouter.get('/:accountId/r2-catalog/:bucket/namespaces', async (c) => {
  const { auth, cfAccountId } = await requireR2Account(c, c.req.param('accountId'))
  const bucket = c.req.param('bucket')
  assertValidBucketName(bucket)
  return c.json({ namespaces: await listR2CatalogNamespaces(auth, cfAccountId, bucket) })
})

storageRouter.get('/:accountId/r2-catalog/:bucket/tables', async (c) => {
  const { auth, cfAccountId } = await requireR2Account(c, c.req.param('accountId'))
  const bucket = c.req.param('bucket')
  assertValidBucketName(bucket)
  const namespace = (c.req.query('namespace') ?? '').split('\u001f').map((part) => part.trim()).filter(Boolean)
  if (namespace.length === 0) throw ApiError.badRequest('namespace is required')
  return c.json({ tables: await listR2CatalogTables(auth, cfAccountId, bucket, namespace) })
})

storageRouter.post('/:accountId/r2-sql/query', async (c) => {
  const { auth, cfAccountId } = await requireR2Account(c, c.req.param('accountId'))
  const body = await readJson<Record<string, unknown>>(c, R2_SQL_MAX_QUERY + 64 * 1024)
  const warehouse = typeof body.warehouse === 'string' ? body.warehouse.trim() : ''
  if (!warehouse) throw ApiError.badRequest('warehouse is required')
  assertValidBucketName(warehouse)
  const query = typeof body.query === 'string' ? body.query.trim() : ''
  if (!query) throw ApiError.badRequest('SQL is required')
  if (query.length > R2_SQL_MAX_QUERY) {
    throw ApiError.tooLarge(`An R2 SQL query may contain at most ${R2_SQL_MAX_QUERY} characters`)
  }
  const statements = splitSqlStatements(query)
  if (statements.length !== 1) throw ApiError.badRequest('Run one SQL statement at a time')
  if (isWriteSql(query)) throw ApiError.forbidden('R2 SQL is read-only')
  const verb = statements[0].trim().split(/\s+/, 1)[0]?.toUpperCase() ?? ''
  if (!R2_SQL_READ_VERBS.has(verb)) {
    throw ApiError.badRequest('Only SELECT, SHOW, DESCRIBE and EXPLAIN queries are supported')
  }
  return c.json(await runR2Sql(auth, cfAccountId, warehouse, query))
})
