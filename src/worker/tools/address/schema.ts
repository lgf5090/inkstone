export const TOOLS_ADDRESS_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS tools_address_t_records (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    tags_json TEXT NOT NULL DEFAULT '[]',
    country TEXT NOT NULL,
    region_code TEXT NOT NULL DEFAULT '',
    display_mode TEXT NOT NULL DEFAULT 'ui',
    data_json TEXT NOT NULL,
    search_text TEXT NOT NULL DEFAULT '',
    is_pinned INTEGER NOT NULL DEFAULT 0,
    pinned_at INTEGER NOT NULL DEFAULT 0,
    last_used_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_tools_address_t_records_user
     ON tools_address_t_records(user_id, is_pinned DESC, pinned_at DESC, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_tools_address_t_records_country
     ON tools_address_t_records(user_id, country, created_at DESC)`,

  `CREATE TABLE IF NOT EXISTS tools_address_t_history (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    country TEXT NOT NULL,
    region_code TEXT NOT NULL DEFAULT '',
    display_mode TEXT NOT NULL DEFAULT 'ui',
    data_json TEXT NOT NULL,
    search_text TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_tools_address_t_history_user
     ON tools_address_t_history(user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_tools_address_t_history_country
     ON tools_address_t_history(user_id, country, created_at DESC)`,

  `CREATE TABLE IF NOT EXISTS tools_address_t_shares (
    user_id TEXT NOT NULL,
    token TEXT NOT NULL,
    record_id TEXT NOT NULL,
    snapshot_json TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    revoked_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, token)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_tools_address_t_shares_token
     ON tools_address_t_shares(token)`,
  `CREATE INDEX IF NOT EXISTS idx_tools_address_t_shares_record
     ON tools_address_t_shares(user_id, record_id, created_at DESC)`,

  `CREATE TABLE IF NOT EXISTS tools_address_t_exports (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    country TEXT NOT NULL,
    region_code TEXT NOT NULL DEFAULT '',
    format TEXT NOT NULL,
    count INTEGER NOT NULL,
    field_keys_json TEXT NOT NULL,
    r2_key TEXT NOT NULL,
    file_size INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_tools_address_t_exports_user
     ON tools_address_t_exports(user_id, created_at DESC)`,

  `CREATE TABLE IF NOT EXISTS tools_address_t_settings (
    user_id TEXT NOT NULL,
    default_country TEXT NOT NULL DEFAULT 'us',
    default_region TEXT NOT NULL DEFAULT '',
    display_mode TEXT NOT NULL DEFAULT 'ui',
    field_keys_json TEXT NOT NULL DEFAULT '[]',
    auto_save_history INTEGER NOT NULL DEFAULT 1,
    history_retention_days INTEGER NOT NULL DEFAULT 30,
    share_expiry_days INTEGER NOT NULL DEFAULT 7,
    default_export_format TEXT NOT NULL DEFAULT 'csv',
    include_sensitive INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id)
  )`,
]

export const TOOLS_ADDRESS_REQUIRED_TABLES: readonly string[] = [
  'tools_address_t_records',
  'tools_address_t_history',
  'tools_address_t_shares',
  'tools_address_t_exports',
  'tools_address_t_settings',
]

export const TOOLS_ADDRESS_REQUIRED_INDEXES: readonly string[] = [
  'idx_tools_address_t_records_user',
  'idx_tools_address_t_records_country',
  'idx_tools_address_t_history_user',
  'idx_tools_address_t_history_country',
  'idx_tools_address_t_shares_token',
  'idx_tools_address_t_shares_record',
  'idx_tools_address_t_exports_user',
]

export const TOOLS_ADDRESS_REQUIRED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  tools_address_t_records: [
    'user_id',
    'id',
    'label',
    'note',
    'category',
    'tags_json',
    'country',
    'region_code',
    'display_mode',
    'data_json',
    'search_text',
    'is_pinned',
    'pinned_at',
    'last_used_at',
    'created_at',
    'updated_at',
  ],
  tools_address_t_history: [
    'user_id',
    'id',
    'country',
    'region_code',
    'display_mode',
    'data_json',
    'search_text',
    'created_at',
  ],
  tools_address_t_shares: [
    'user_id',
    'token',
    'record_id',
    'snapshot_json',
    'expires_at',
    'revoked_at',
    'created_at',
  ],
  tools_address_t_exports: [
    'user_id',
    'id',
    'country',
    'region_code',
    'format',
    'count',
    'field_keys_json',
    'r2_key',
    'file_size',
    'created_at',
  ],
  tools_address_t_settings: [
    'user_id',
    'default_country',
    'default_region',
    'display_mode',
    'field_keys_json',
    'auto_save_history',
    'history_retention_days',
    'share_expiry_days',
    'default_export_format',
    'include_sensitive',
    'updated_at',
  ],
}
