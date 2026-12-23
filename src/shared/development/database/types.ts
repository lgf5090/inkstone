export const DATABASE_CONNECTION_TYPES = ['d1', 'turso'] as const
export type DatabaseConnectionType = (typeof DATABASE_CONNECTION_TYPES)[number]
export type DatabaseDriverType = DatabaseConnectionType | 'sqlite'

export interface DatabaseCapabilityFlags {
  readonly canCancelQuery: boolean
  readonly supportsSchemaRebuild: boolean
  readonly supportsForeignKeyToggle: boolean
}

export type DatabaseCapabilityFlag = keyof DatabaseCapabilityFlags

export interface DatabaseCapabilities extends DatabaseCapabilityFlags {
  readonly maxSqlBytes: number
  readonly maxParameters: number
  readonly maxResultBytes: number
  readonly maxResultRows: number
  readonly unavailableCapabilities: readonly DatabaseCapabilityFlag[]
}

export const HISTORY_LIMIT_MIN = 5
export const HISTORY_LIMIT_MAX = 500
export const HISTORY_LIMIT_DEFAULT = 30
export const MAX_SAVED_QUERIES = 200
export const MAX_CONNECTIONS = 200
export const MAX_SQL_LENGTH = 500_000
export const MAX_SAVED_SQL_LENGTH = 100_000
export const MAX_HISTORY_SQL_LENGTH = 5_000
export const MAX_DATABASE_PREFERENCES = 500
export const MAX_DATABASE_PREFERENCE_VALUE_BYTES = 32 * 1024
export const MAX_DATABASE_PREFERENCES_BYTES = 256 * 1024
export const MAX_SCHEDULED_TASKS = 50
export const SCHEDULED_TASK_RUN_HISTORY_LIMIT = 20
export const MAX_QUERY_ROWS = 2_000
export const MAX_QUERY_BYTES = 8 * 1024 * 1024
export const MAX_TOOL_ROWS = 200
export const MAX_TOOL_CELL_CHARS = 500
export const MAX_EXPORT_BYTES = 8 * 1024 * 1024
export const EXPORT_TTL_MS = 24 * 60 * 60 * 1_000
export const EXPORT_FORMATS = ['txt', 'csv', 'json', 'sql'] as const
export type ExportFormat = (typeof EXPORT_FORMATS)[number]
export const MAX_AI_MESSAGES = 20
export const MAX_AI_MESSAGE_CHARS = 20_000
export const MAX_AI_OUTPUT_TOKENS = 2_048
export const MAX_TRANSACTION_STATEMENTS = 500

export interface DatabaseConnectionView {
  id: string
  name: string
  type: DatabaseConnectionType
  d1AccountId: string
  d1DatabaseId: string
  d1DatabaseName: string
  tursoUrl: string
  hasSecret: boolean
  sort: number
  isFavorite: boolean
  isPinned: boolean
  readOnly: boolean
  production: boolean
  unlockedUntil: number
  createdAt: number
  updatedAt: number
}

export interface DatabaseConnectionInput {
  name: string
  type: DatabaseConnectionType
  d1AccountId?: string
  d1DatabaseId?: string
  d1DatabaseName?: string
  tursoUrl?: string
  secret?: string
}

export interface DatabaseConnectionPatch {
  name?: string
  d1AccountId?: string
  d1DatabaseId?: string
  d1DatabaseName?: string
  tursoUrl?: string
  secret?: string
}

export const INKSTONE_BLOB_KEY = '__inkstone_blob__'
export const INKSTONE_INT64_KEY = '__inkstone_int64__'

export interface InkstoneBlob {
  [INKSTONE_BLOB_KEY]: string
}

export interface InkstoneInt64 {
  [INKSTONE_INT64_KEY]: string
}

export type DatabaseParam = null | string | number | boolean | bigint | Uint8Array
export type DatabaseParamInput = DatabaseParam | InkstoneBlob | InkstoneInt64 | undefined
export type EncodedDatabaseParam = null | string | number | boolean | InkstoneBlob | InkstoneInt64

export const D1_MAX_BOUND_PARAMETERS = 100
export const D1_MAX_SQL_BYTES = 100 * 1024
export const SQLITE_INT64_MIN = -9223372036854775808n
export const SQLITE_INT64_MAX = 9223372036854775807n

export interface QueryResult {
  columns: string[]
  rows: unknown[][]
  rowsAffected?: number
  durationMs: number
  meta?: Record<string, unknown>
  truncated?: boolean
}

export interface QueryStatement {
  sql: string
  params?: unknown[]
}

export interface SavedQuery {
  id: string
  connectionId: string
  name: string
  sql: string
  namespace: string
  updatedAt: number
  parameters?: Record<string, string>
  isFavorite?: boolean
}

export interface QueryHistoryEntry {
  id: string
  connectionId: string
  query: string
  executedAt: number
  durationMs: number
  error: string | null
  rows?: number | null
  bytes?: number | null
}

export interface DatabaseSettings {
  historyLimit: number
}

export interface DatabasePreferences {
  preferences: Record<string, string>
  revision: number
  updatedAt: number
}

export interface ScheduledDatabaseTask {
  id: string
  connectionId: string
  name: string
  sql: string
  schedule: string
  enabled: boolean
  allowWrite: boolean
  lastRunAt: number | null
  lastStatus: 'success' | 'error' | null
  lastError: string | null
  lastDurationMs: number | null
  nextRunAt: number | null
  createdAt: number
  updatedAt: number
}

export interface D1DatabaseInfo {
  uuid: string
  name: string
}

export interface D1DatabasePagination {
  page: number
  perPage: number
  totalCount?: number
  totalPages?: number
}

export interface D1DatabasePage {
  databases: D1DatabaseInfo[]
  pagination: D1DatabasePagination
}

export interface D1TimeTravelInfo {
  supported: boolean
  reason?: string
  databaseVersion?: string
  bookmark?: string
  retention: { freeDays: number; paidDays: number }
}

export interface D1RestoreResult {
  bookmark: string
  previousBookmark?: string
  message?: string
}

export interface D1TransferResult {
  status: 'pending' | 'complete' | 'error'
  currentBookmark?: string
  messages: string[]
  error?: string
  filename?: string
  signedUrl?: string
  finalBookmark?: string
  numQueries?: number
}

export interface D1SqlExportResult {
  filename: string
  signedUrl: string
  expiresInSeconds: number
}

export interface D1SqlImportResult {
  finalBookmark?: string
  numQueries?: number
}

export const D1_NATIVE_IMPORT_MAX_BYTES = MAX_EXPORT_BYTES
export const D1_TIME_TRAVEL_RETENTION = { freeDays: 7, paidDays: 30 } as const
export const D1_PLATFORM_LABEL = 'D1 platform & Time Travel'

export interface D1PlatformCapabilities {
  readonly listDatabases: boolean
  readonly createDatabase: boolean
  readonly deleteDatabase: boolean
  readonly renameDatabase: boolean
  readonly timeTravel: boolean
  readonly nativeSqlExport: boolean
  readonly nativeSqlImport: boolean
  readonly maxImportBytes: number
  readonly unavailableReasons: Readonly<Partial<Record<
    'listDatabases' | 'createDatabase' | 'deleteDatabase' | 'renameDatabase' | 'timeTravel' | 'nativeSqlExport' | 'nativeSqlImport',
    string
  >>>
}

export const D1_PLATFORM_CAPABILITIES = {
  listDatabases: true,
  createDatabase: true,
  deleteDatabase: true,
  renameDatabase: false,
  timeTravel: true,
  nativeSqlExport: true,
  nativeSqlImport: true,
  maxImportBytes: D1_NATIVE_IMPORT_MAX_BYTES,
  unavailableReasons: {
    renameDatabase: 'Cloudflare’s documented D1 REST API updates read replication only; database rename is not exposed.',
    timeTravel: 'Time Travel requires a production D1 database; legacy alpha databases only support the retired snapshot backup API.',
  },
} as const satisfies D1PlatformCapabilities

export interface DatabaseExportFile {
  id: string
  filename: string
  format: ExportFormat
  size: number
  url: string
  createdAt: number
}

export const TURSO_PLATFORM_CAPABILITIES = {
  databaseManagement: true,
  branching: true,
  pointInTimeRecovery: true,
  apiTokenManagement: true,
  databaseTokenCreation: true,
} as const

export interface TursoPlatformDatabase {
  name: string
  id: string
  hostname: string
  group: string
  primaryRegion: string
  deleteProtection: boolean
  blockReads: boolean
  blockWrites: boolean
  parent: { id: string; name: string; branchedAt: string } | null
}

export interface TursoPlatformQuota {
  plan: string | null
  used: number
  limit: number | null
  limitKnown: boolean
}

export interface TursoPlatformRetention {
  pitr: string
  deletedDatabase: string
}

export interface TursoPlatformOverview {
  organization: string
  databases: TursoPlatformDatabase[]
  quota: TursoPlatformQuota
  quotaWarning?: string
  retention: TursoPlatformRetention
  requiresNewDatabaseToken: true
  capabilities: typeof TURSO_PLATFORM_CAPABILITIES
}

export interface TursoPlatformToken {
  id: string
  name: string
  organization: string
  group?: string
  scopes: string[]
  owner?: { username: string }
  createdAt: string
}

export interface TursoPlatformAccessInput {
  connectionId?: string
  organization?: string
  platformToken?: string
  /** Set only after the user confirmed a destructive platform action on a production connection. */
  confirmProduction?: boolean
}

export interface TursoDatabaseCreateInput extends TursoPlatformAccessInput {
  name: string
  group: string
  sourceDatabaseName?: string
  timestamp?: string
}

export interface TursoPlatformCreateResult {
  database: TursoPlatformDatabase
  operation: 'create' | 'branch' | 'pitr'
  requiresNewDatabaseToken: true
}

export interface TursoPlatformTokenCreateInput extends TursoPlatformAccessInput {
  name: string
  group?: string
  scopes: string[]
}

export interface TursoPlatformTokenCreateResult {
  token: string
  tokenInfo: TursoPlatformToken
}

export type DatabaseErrorKind =
  | 'syntax'
  | 'no_table'
  | 'no_column'
  | 'unique'
  | 'foreign_key'
  | 'not_null'
  | 'check'
  | 'constraint'
  | 'type_mismatch'
  | 'busy'
  | 'readonly'
  | 'rate_limit'
  | 'timeout'
  | 'permission'
  | 'confirmation_required'
  | 'unknown'

export interface RawSchemaObject {
  type: 'table' | 'view' | 'index' | 'trigger' | string
  name: string
  tbl_name: string
  sql: string | null
}

export interface ParsedReference {
  table: string
  column?: string
  onUpdate?: string
  onDelete?: string
}

export interface ParsedColumn {
  name: string
  type: string
  notNull: boolean
  pk: boolean
  pkPosition: number
  default: string | null
  unique: boolean
  references?: ParsedReference
  check?: string | null
  collate?: string | null
  generated?: string | null
  autoIncrement: boolean
}

export interface ParsedTable {
  name: string
  sql: string
  columns: ParsedColumn[]
  tableConstraints: string[]
  withoutRowid: boolean
  strict: boolean
  /** The DDL text could not be parsed; columns came from SQLite pragmas and edits stay read-only. */
  unparsed?: boolean
}

export interface TableIndexInfo {
  name: string
  unique: boolean
  columns: string[]
  origin: string
  sql: string | null
  table?: string
}

export interface TableFkInfo {
  id: number
  seq: number
  table: string
  from: string
  to: string | null
  onUpdate: string
  onDelete: string
  match: string
}

export interface SchemaModel {
  tables: ParsedTable[]
  views: { name: string; sql: string; table?: string }[]
  triggers: { name: string; sql: string; table?: string }[]
  indexes: TableIndexInfo[]
  truncated?: boolean
  /** Tables whose DDL could not be parsed; their columns were read from pragmas. */
  unparsedTables?: string[]
}

export interface TableSortRule {
  column: string
  dir: 'ASC' | 'DESC'
}

export interface TableDataOptions {
  limit: number
  offset: number
  sort?: TableSortRule[]
  whereSql?: string
  whereParams?: unknown[]
}

export const DATABASE_AI_TOOL_NAMES = [
  'list_connections',
  'list_tables',
  'search_tables',
  'get_table_schema',
  'get_table_ddl',
  'list_indexes',
  'get_table_foreign_keys',
  'preview_table',
  'get_table_row_count',
  'run_query',
  'explain_query',
] as const

export type DatabaseAiToolName = (typeof DATABASE_AI_TOOL_NAMES)[number]
