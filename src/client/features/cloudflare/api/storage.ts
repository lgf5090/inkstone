/**
 * The storage screen's calls.
 *
 * Every path segment a reader can name — an account, a namespace, a key, a bucket — is encoded here,
 * so a key full of slashes stays one segment. Downloads go through `cfDownload`, which keeps the bytes
 * and the filename the route chose.
 */
import { cfDownload, cfRequest, cfUpload, type CloudflareDownload } from './client'

export interface KvNamespace {
  id: string
  title: string
}

export interface KvKey {
  name: string
  expiration?: number
  metadata?: unknown
}

export interface KvKeysPage {
  keys: KvKey[]
  cursor: string | null
}

export interface D1Database {
  id: string
  name: string
  created_at?: string
}

export interface D1Table {
  name: string
  rows: number
}

export interface D1Column {
  cid: number
  name: string
  type: string
  notnull: number
  dflt_value: string | null
  pk: number
}

export interface D1QueryMeta {
  duration: number
  rows_read?: number
  rows_written?: number
  changes?: number
}

export interface D1QueryResult {
  results: Record<string, unknown>[]
  meta: D1QueryMeta
}

export interface R2Bucket {
  name: string
  creation_date?: string
  location?: string
}

export interface R2ObjectInfo {
  key: string
  size: number
  etag: string
  last_modified: string
  content_type: string
}

export interface R2ListPage {
  objects: R2ObjectInfo[]
  delimited_prefixes: string[]
  cursor: string | null
}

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

interface DeletedResponse {
  deleted: number | true
}

const segment = encodeURIComponent

function queryString(params: Record<string, string | number | undefined>): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') query.set(key, String(value))
  }
  const text = query.toString()
  return text ? `?${text}` : ''
}

function accountPath(accountId: string): string {
  return `/storage/${segment(accountId)}`
}

function kvPath(accountId: string, namespaceId?: string): string {
  return `${accountPath(accountId)}/kv${namespaceId ? `/${segment(namespaceId)}` : ''}`
}

function d1Path(accountId: string, databaseId?: string): string {
  return `${accountPath(accountId)}/d1${databaseId ? `/${segment(databaseId)}` : ''}`
}

function r2Path(accountId: string, bucket?: string): string {
  return `${accountPath(accountId)}/r2${bucket ? `/${segment(bucket)}` : ''}`
}

function r2CatalogPath(accountId: string, bucket?: string): string {
  return `${accountPath(accountId)}/r2-catalog${bucket ? `/${segment(bucket)}` : ''}`
}

export interface D1RowsPage {
  columns: string[]
  primaryKey: string[]
  rows: Record<string, unknown>[]
  total: number
  limit: number
  offset: number
}

export interface R2CorsRule {
  id?: string
  allowed?: { methods?: string[]; origins?: string[]; headers?: string[]; [key: string]: unknown }
  exposeHeaders?: string[]
  maxAgeSeconds?: number
  [key: string]: unknown
}

export interface R2LifecycleRule {
  id?: string
  enabled: boolean
  conditions?: { prefix?: string }
  deleteObjectsTransition?: { condition?: { type: string; maxAge?: number; date?: string } }
  [key: string]: unknown
}

export interface R2CustomDomain {
  domain: string
  enabled: boolean
  status: { ownership: string; ssl: string }
  zoneId?: string
  zoneName?: string
  minTLS?: string
}

export interface R2BucketSettings {
  cors: R2CorsRule[]
  managed_domain: { domain: string; enabled: boolean }
  custom_domains: R2CustomDomain[]
  lifecycle: R2LifecycleRule[]
}

export interface KvBulkEntry {
  key: string
  value: string
  expiration?: number
  expiration_ttl?: number
  metadata?: unknown
  base64?: boolean
}

export interface KvBulkPutResult {
  successful: number
  unsuccessful: string[]
}

export interface D1Bookmark {
  bookmark: string
}

export interface D1RestoreResult {
  bookmark: string
  previousBookmark: string
  message: string
}

export interface D1ExportState {
  status: string
  error: string
  messages: string[]
  bookmark: string
  filename: string
  signedUrl: string
}

export interface R2EventRule {
  queueId: string
  queueName: string
  ruleId: string
  actions: string[]
  prefix: string
  suffix: string
  description: string
  createdAt: string
}

export interface R2EventNotification {
  queueId: string
  queueName: string
  rules: R2EventRule[]
}

export interface R2EventRuleInput {
  actions: string[]
  prefix?: string
  suffix?: string
  description?: string
}

export interface R2TempCredential {
  accessKeyId: string
  secretAccessKey: string
  sessionToken: string
}

export const storageApi = {
  listKvNamespaces: (accountId: string) =>
    cfRequest<{ namespaces: KvNamespace[] }>(kvPath(accountId)),

  createKvNamespace: (accountId: string, title: string) =>
    cfRequest<KvNamespace>(kvPath(accountId), { method: 'POST', body: { title } }),

  deleteKvNamespace: (accountId: string, namespaceId: string) =>
    cfRequest<DeletedResponse>(kvPath(accountId, namespaceId), { method: 'DELETE' }),

  listKvKeys: (
    accountId: string,
    namespaceId: string,
    params: { prefix?: string; cursor?: string; limit?: number } = {},
  ) => cfRequest<KvKeysPage>(`${kvPath(accountId, namespaceId)}/keys${queryString(params)}`),

  getKvValue: (accountId: string, namespaceId: string, key: string) =>
    cfRequest<{ value: string }>(
      `${kvPath(accountId, namespaceId)}/values/${segment(key)}`,
    ),

  putKvValue: (
    accountId: string,
    namespaceId: string,
    key: string,
    value: string,
    options: { expiration?: number; expiration_ttl?: number; metadata?: unknown } = {},
  ) => cfRequest<{ saved: boolean }>(
    `${kvPath(accountId, namespaceId)}/values/${segment(key)}`,
    { method: 'PUT', body: { value, ...options }, timeoutMs: 60_000 },
  ),

  deleteKvKey: (accountId: string, namespaceId: string, key: string) =>
    cfRequest<DeletedResponse>(
      `${kvPath(accountId, namespaceId)}/values/${segment(key)}`,
      { method: 'DELETE' },
    ),

  bulkDeleteKvKeys: (accountId: string, namespaceId: string, keys: string[]) =>
    cfRequest<DeletedResponse>(`${kvPath(accountId, namespaceId)}/bulk-delete`, {
      method: 'POST',
      body: { keys },
    }),

  bulkPutKvValues: (accountId: string, namespaceId: string, entries: KvBulkEntry[]) =>
    cfRequest<KvBulkPutResult>(`${kvPath(accountId, namespaceId)}/bulk`, {
      method: 'POST',
      body: { entries },
      timeoutMs: 150_000,
    }),

  listD1Databases: (accountId: string) =>
    cfRequest<{ databases: D1Database[] }>(d1Path(accountId)),

  createD1Database: (accountId: string, name: string) =>
    cfRequest<D1Database>(d1Path(accountId), { method: 'POST', body: { name } }),

  deleteD1Database: (accountId: string, databaseId: string) =>
    cfRequest<DeletedResponse>(d1Path(accountId, databaseId), { method: 'DELETE' }),

  listD1Tables: (accountId: string, databaseId: string, options: { counts?: boolean } = {}) =>
    cfRequest<{ tables: D1Table[] }>(`${d1Path(accountId, databaseId)}/tables${options.counts ? '?counts=1' : ''}`),

  getD1TableSchema: (accountId: string, databaseId: string, tableName: string) =>
    cfRequest<{ schema: D1Column[] }>(
      `${d1Path(accountId, databaseId)}/tables/${segment(tableName)}/schema`,
    ),

  listD1Rows: (
    accountId: string,
    databaseId: string,
    tableName: string,
    options: { limit?: number; offset?: number; search?: string } = {},
  ) => {
    const query = new URLSearchParams({ limit: String(options.limit ?? 50), offset: String(options.offset ?? 0) })
    if (options.search?.trim()) query.set('search', options.search.trim())
    return cfRequest<D1RowsPage>(
      `${d1Path(accountId, databaseId)}/tables/${segment(tableName)}/rows?${query.toString()}`,
    )
  },

  updateD1Row: (
    accountId: string,
    databaseId: string,
    tableName: string,
    key: Record<string, string | number | null>,
    values: Record<string, string | number | null>,
  ) => cfRequest<{ changes: number }>(
    `${d1Path(accountId, databaseId)}/tables/${segment(tableName)}/rows`,
    { method: 'PATCH', body: { key, values, allowWrite: true } },
  ),

  deleteD1Row: (
    accountId: string,
    databaseId: string,
    tableName: string,
    key: Record<string, string | number | null>,
  ) => cfRequest<{ changes: number }>(
    `${d1Path(accountId, databaseId)}/tables/${segment(tableName)}/rows`,
    { method: 'DELETE', body: { key, allowWrite: true } },
  ),

  executeD1Query: (accountId: string, databaseId: string, sql: string, allowWrite = false, confirmDestructive = false) =>
    cfRequest<D1QueryResult>(`${d1Path(accountId, databaseId)}/query`, {
      method: 'POST',
      body: { sql, allowWrite, confirmDestructive },
      timeoutMs: 60_000,
    }),

  getD1Bookmark: (accountId: string, databaseId: string, timestamp?: string) =>
    cfRequest<D1Bookmark>(
      `${d1Path(accountId, databaseId)}/time-travel${timestamp ? `?timestamp=${encodeURIComponent(timestamp)}` : ''}`,
    ),
  restoreD1: (accountId: string, databaseId: string, input: { bookmark?: string; timestamp?: string }) =>
    cfRequest<D1RestoreResult>(`${d1Path(accountId, databaseId)}/time-travel/restore`, {
      method: 'POST',
      body: input,
      timeoutMs: 120_000,
    }),
  exportD1: (
    accountId: string,
    databaseId: string,
    input: { currentBookmark?: string; noData?: boolean; noSchema?: boolean; tables?: string[] } = {},
  ) =>
    cfRequest<D1ExportState>(`${d1Path(accountId, databaseId)}/export`, {
      method: 'POST',
      body: input,
      timeoutMs: 90_000,
    }),

  listR2Buckets: (accountId: string) =>
    cfRequest<{ buckets: R2Bucket[] }>(r2Path(accountId)),

  createR2Bucket: (accountId: string, name: string) =>
    cfRequest<R2Bucket>(r2Path(accountId), { method: 'POST', body: { name } }),

  deleteR2Bucket: (accountId: string, bucket: string) =>
    cfRequest<DeletedResponse>(r2Path(accountId, bucket), { method: 'DELETE' }),

  listR2Objects: (
    accountId: string,
    bucket: string,
    params: { prefix?: string; delimiter?: string; cursor?: string; limit?: number } = {},
  ) => cfRequest<R2ListPage>(
    `${r2Path(accountId, bucket)}/objects${queryString(params)}`,
  ),

  downloadR2Object: async (accountId: string, bucket: string, key: string): Promise<CloudflareDownload> => {
    const download = await cfDownload(
      `${r2Path(accountId, bucket)}/download?key=${segment(key)}`,
      key.split('/').pop() || 'download',
    )
    // The route's ASCII fallback is for HTTP clients; the object's own name is the useful one here.
    return { ...download, filename: key.split('/').pop() || download.filename }
  },

  uploadR2Object: (
    accountId: string,
    bucket: string,
    key: string,
    file: File,
    onProgress?: (sent: number, total: number) => void,
  ) => {
    const form = new FormData()
    form.append('key', key)
    form.append('file', file)
    return cfUpload<{ uploaded: boolean; key: string; size: number }>(
      `${r2Path(accountId, bucket)}/upload`,
      form,
      onProgress,
    )
  },

  deleteR2Object: (accountId: string, bucket: string, key: string) =>
    cfRequest<DeletedResponse>(
      `${r2Path(accountId, bucket)}/objects?key=${segment(key)}`,
      { method: 'DELETE' },
    ),

  bulkDeleteR2Objects: (accountId: string, bucket: string, keys: string[]) =>
    cfRequest<DeletedResponse>(`${r2Path(accountId, bucket)}/bulk-delete`, {
      method: 'POST',
      body: { keys },
    }),

  getR2BucketSettings: (accountId: string, bucket: string) =>
    cfRequest<R2BucketSettings>(`${r2Path(accountId, bucket)}/settings`),

  saveR2CorsRules: (accountId: string, bucket: string, rules: R2CorsRule[]) =>
    cfRequest<{ saved: boolean }>(`${r2Path(accountId, bucket)}/cors`, {
      method: 'PUT',
      body: { rules },
    }),

  saveR2LifecycleRules: (accountId: string, bucket: string, rules: R2LifecycleRule[]) =>
    cfRequest<{ saved: boolean }>(`${r2Path(accountId, bucket)}/lifecycle`, {
      method: 'PUT',
      body: { rules },
    }),

  setR2ManagedDomain: (accountId: string, bucket: string, enabled: boolean) =>
    cfRequest<{ saved: boolean }>(`${r2Path(accountId, bucket)}/domains/managed`, {
      method: 'PUT',
      body: { enabled },
    }),

  attachR2CustomDomain: (
    accountId: string,
    bucket: string,
    input: { domain: string; zoneId: string; minTLS?: string },
  ) =>
    cfRequest<{ saved: boolean }>(`${r2Path(accountId, bucket)}/domains/custom`, {
      method: 'POST',
      body: input,
    }),

  detachR2CustomDomain: (accountId: string, bucket: string, domain: string) =>
    cfRequest<DeletedResponse>(
      `${r2Path(accountId, bucket)}/domains/custom/${segment(domain)}`,
      { method: 'DELETE' },
    ),

  listR2EventNotifications: (accountId: string, bucket: string) =>
    cfRequest<{ queues: R2EventNotification[] }>(`${r2Path(accountId, bucket)}/event-notifications`),
  putR2EventNotification: (accountId: string, bucket: string, queueId: string, rules: R2EventRuleInput[]) =>
    cfRequest<{ saved: boolean }>(
      `${r2Path(accountId, bucket)}/event-notifications/${segment(queueId)}`,
      { method: 'PUT', body: { rules } },
    ),
  deleteR2EventNotification: (accountId: string, bucket: string, queueId: string, ruleIds: string[]) =>
    cfRequest<DeletedResponse>(
      `${r2Path(accountId, bucket)}/event-notifications/${segment(queueId)}`,
      { method: 'DELETE', body: { ruleIds } },
    ),
  createR2TempCredential: (accountId: string, bucket: string, input: {
    parentAccessKeyId: string
    permission: string
    ttlSeconds: number
    prefixes?: string[]
    objects?: string[]
  }) => cfRequest<R2TempCredential>(`${r2Path(accountId, bucket)}/temp-credentials`, {
    method: 'POST',
    body: input,
  }),

  listR2Catalogs: (accountId: string) =>
    cfRequest<{ catalogs: R2CatalogInfo[] }>(r2CatalogPath(accountId)),

  listR2CatalogNamespaces: (accountId: string, bucket: string) =>
    cfRequest<{ namespaces: R2CatalogNamespace[] }>(`${r2CatalogPath(accountId, bucket)}/namespaces`),

  listR2CatalogTables: (accountId: string, bucket: string, namespace: string[]) =>
    cfRequest<{ tables: R2CatalogTable[] }>(
      `${r2CatalogPath(accountId, bucket)}/tables${queryString({ namespace: namespace.join('\u001f') })}`,
    ),

  runR2Sql: (accountId: string, input: { warehouse: string; query: string }) =>
    cfRequest<R2SqlResult>(`${accountPath(accountId)}/r2-sql/query`, {
      method: 'POST',
      body: input,
    }),
}
