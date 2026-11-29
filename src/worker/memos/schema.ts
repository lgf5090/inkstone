export const MEMOS_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS memos_spaces (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    icon TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS memos_items (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    space_id TEXT,
    parent_id TEXT,
    content TEXT NOT NULL DEFAULT '',
    content_search TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    snippet TEXT NOT NULL DEFAULT '',
    visibility TEXT NOT NULL DEFAULT 'private'
      CHECK (visibility IN ('private','protected','public')),
    state TEXT NOT NULL DEFAULT 'normal'
      CHECK (state IN ('normal','archived')),
    pinned INTEGER NOT NULL DEFAULT 0,
    has_link INTEGER NOT NULL DEFAULT 0,
    has_code INTEGER NOT NULL DEFAULT 0,
    has_task_list INTEGER NOT NULL DEFAULT 0,
    has_incomplete_tasks INTEGER NOT NULL DEFAULT 0,
    has_location INTEGER NOT NULL DEFAULT 0,
    location_placeholder TEXT,
    latitude REAL,
    longitude REAL,
    encrypted INTEGER NOT NULL DEFAULT 0,
    content_cipher TEXT NOT NULL DEFAULT '',
    rev INTEGER NOT NULL DEFAULT 1,
    source TEXT NOT NULL DEFAULT 'web'
      CHECK (source IN ('web','share','api','import','assistant')),
    word_count INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
  )`,

  `CREATE VIRTUAL TABLE IF NOT EXISTS memos_fts USING fts5(
    id UNINDEXED,
    user_id UNINDEXED,
    content,
    tokenize = 'trigram'
  )`,

  `CREATE TRIGGER IF NOT EXISTS memos_items_fts_insert AFTER INSERT ON memos_items BEGIN
    INSERT INTO memos_fts(rowid, id, user_id, content)
    VALUES (new.rowid, new.id, new.user_id, new.content);
  END`,

  `CREATE TRIGGER IF NOT EXISTS memos_items_fts_delete AFTER DELETE ON memos_items BEGIN
    DELETE FROM memos_fts WHERE rowid = old.rowid;
  END`,

  `CREATE TRIGGER IF NOT EXISTS memos_items_fts_update AFTER UPDATE OF content ON memos_items BEGIN
    DELETE FROM memos_fts WHERE rowid = old.rowid;
    INSERT INTO memos_fts(rowid, id, user_id, content)
    VALUES (new.rowid, new.id, new.user_id, new.content);
  END`,

  `CREATE TABLE IF NOT EXISTS memos_versions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    memo_id TEXT NOT NULL,
    rev INTEGER NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    content_cipher TEXT NOT NULL DEFAULT '',
    encrypted INTEGER NOT NULL DEFAULT 0,
    tags_json TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS memos_tags (
    memo_id TEXT NOT NULL,
    tag TEXT NOT NULL,
    PRIMARY KEY (memo_id, tag)
  )`,

  `CREATE TABLE IF NOT EXISTS memos_relations (
    memo_id TEXT NOT NULL,
    related_memo_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (memo_id, related_memo_id)
  )`,

  `CREATE TABLE IF NOT EXISTS memos_reactions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    memo_id TEXT NOT NULL,
    type TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (user_id, memo_id, type)
  )`,

  `CREATE TABLE IF NOT EXISTS memos_attachments (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    memo_id TEXT,
    folder_id TEXT,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    storage TEXT NOT NULL CHECK (storage IN ('r2','kv')),
    storage_key TEXT NOT NULL,
    width INTEGER,
    height INTEGER,
    thumbnail_key TEXT,
    media_metadata TEXT,
    motion_group_id TEXT,
    motion_role TEXT,
    position INTEGER NOT NULL DEFAULT 0,
    is_starred INTEGER NOT NULL DEFAULT 0,
    is_pinned INTEGER NOT NULL DEFAULT 0,
    tags TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS memos_shares (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    memo_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER,
    created_at INTEGER NOT NULL,
    revoked_at INTEGER
  )`,

  `CREATE TABLE IF NOT EXISTS memos_views (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    filter TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS memos_preferences (
    user_id TEXT PRIMARY KEY,
    json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS memos_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    prefix TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    scope TEXT NOT NULL DEFAULT 'read' CHECK (scope IN ('read','memos','owner')),
    parent_token_id TEXT,
    expires_at INTEGER,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
  )`,

  `CREATE TABLE IF NOT EXISTS memos_webhooks (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    secret_ciphertext TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS memos_webhook_deliveries (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    webhook_id TEXT NOT NULL,
    activity_type TEXT NOT NULL,
    payload TEXT NOT NULL,
    message_id TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending','delivered','failed')),
    last_error TEXT NOT NULL DEFAULT '',
    claim_token TEXT NOT NULL DEFAULT '',
    lease_until INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS memos_file_grants (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    memo_id TEXT NOT NULL,
    attachment_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS memos_link_metadata (
    url_hash TEXT PRIMARY KEY,
    url TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    image TEXT NOT NULL DEFAULT '',
    fetched_at INTEGER NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS memos_changes (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    memo_id TEXT,
    at INTEGER NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS memos_import_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    filename TEXT NOT NULL,
    total_size INTEGER NOT NULL,
    received INTEGER NOT NULL DEFAULT 0,
    storage_key TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'uploading',
    cursor INTEGER NOT NULL DEFAULT 0,
    state_json TEXT NOT NULL DEFAULT '{}',
    commit_expires_at INTEGER NOT NULL DEFAULT 0
  )`,

  `CREATE INDEX IF NOT EXISTS idx_memos_user_created
    ON memos_items(user_id, state, pinned DESC, created_at DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_memos_user_updated
    ON memos_items(user_id, state, updated_at DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_memos_user_space
    ON memos_items(user_id, space_id, state, created_at DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_memos_parent
    ON memos_items(parent_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_memos_public
    ON memos_items(visibility, state, created_at DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_memos_trash
    ON memos_items(user_id, deleted_at DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_memos_versions_memo
    ON memos_versions(user_id, memo_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_memos_versions_created
    ON memos_versions(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_memos_tags_tag
    ON memos_tags(tag, memo_id)`,
  `CREATE INDEX IF NOT EXISTS idx_memos_attachments_user
    ON memos_attachments(user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_memos_attachments_memo
    ON memos_attachments(memo_id)`,
  `CREATE INDEX IF NOT EXISTS idx_memos_attachments_motion
    ON memos_attachments(motion_group_id)`,
  `CREATE INDEX IF NOT EXISTS idx_memos_relations_related
    ON memos_relations(related_memo_id, memo_id)`,
  `CREATE INDEX IF NOT EXISTS idx_memos_reactions_memo
    ON memos_reactions(memo_id)`,
  `CREATE INDEX IF NOT EXISTS idx_memos_shares_memo
    ON memos_shares(memo_id)`,
  `CREATE INDEX IF NOT EXISTS idx_memos_tokens_user
    ON memos_tokens(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_memos_webhooks_user
    ON memos_webhooks(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_memos_webhook_deliveries_due
    ON memos_webhook_deliveries(status, next_attempt_at, id)`,
  `CREATE INDEX IF NOT EXISTS idx_memos_webhook_deliveries_webhook
    ON memos_webhook_deliveries(webhook_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_memos_file_grants_expiry
    ON memos_file_grants(expires_at)`,
  `CREATE INDEX IF NOT EXISTS idx_memos_changes_user
    ON memos_changes(user_id, seq)`,
  `CREATE INDEX IF NOT EXISTS idx_memos_import_sessions_user
    ON memos_import_sessions(user_id, expires_at)`,
]

export const MEMOS_REQUIRED_TABLES: readonly string[] = [
  'memos_items',
  'memos_fts',
  'memos_versions',
  'memos_spaces',
  'memos_tags',
  'memos_relations',
  'memos_reactions',
  'memos_attachments',
  'memos_shares',
  'memos_views',
  'memos_preferences',
  'memos_tokens',
  'memos_webhooks',
  'memos_webhook_deliveries',
  'memos_file_grants',
  'memos_link_metadata',
  'memos_changes',
  'memos_import_sessions',
]

export const MEMOS_REQUIRED_INDEXES: readonly string[] = [
  'idx_memos_user_created',
  'idx_memos_user_updated',
  'idx_memos_user_space',
  'idx_memos_parent',
  'idx_memos_public',
  'idx_memos_trash',
  'idx_memos_versions_memo',
  'idx_memos_versions_created',
  'idx_memos_tags_tag',
  'idx_memos_relations_related',
  'idx_memos_attachments_user',
  'idx_memos_attachments_memo',
  'idx_memos_attachments_motion',
  'idx_memos_reactions_memo',
  'idx_memos_shares_memo',
  'idx_memos_tokens_user',
  'idx_memos_webhooks_user',
  'idx_memos_webhook_deliveries_due',
  'idx_memos_webhook_deliveries_webhook',
  'idx_memos_file_grants_expiry',
  'idx_memos_changes_user',
  'idx_memos_import_sessions_user',
]

export const MEMOS_REQUIRED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  memos_spaces: ['id', 'user_id', 'title', 'description', 'icon', 'created_at', 'updated_at'],
  memos_items: [
    'id', 'user_id', 'space_id', 'parent_id', 'content', 'title', 'snippet',
    'visibility', 'state', 'pinned', 'has_link', 'has_code', 'has_task_list', 'has_incomplete_tasks',
    'has_location', 'location_placeholder', 'latitude', 'longitude', 'encrypted', 'content_cipher',
    'rev', 'source', 'word_count', 'created_at', 'updated_at', 'deleted_at',
  ],
  memos_versions: [
    'id', 'user_id', 'memo_id', 'rev', 'content', 'content_cipher', 'encrypted', 'tags_json', 'created_at',
  ],
  memos_fts: ['id', 'user_id', 'content'],
  memos_file_grants: ['token_hash', 'user_id', 'memo_id', 'attachment_id', 'expires_at', 'created_at'],
  memos_tags: ['memo_id', 'tag'],
  memos_relations: ['memo_id', 'related_memo_id', 'created_at'],
  memos_reactions: ['id', 'user_id', 'memo_id', 'type', 'created_at'],
  memos_attachments: [
    'id', 'user_id', 'memo_id', 'folder_id', 'filename', 'mime', 'size', 'storage', 'storage_key', 'width',
    'height', 'thumbnail_key', 'media_metadata', 'motion_group_id', 'motion_role', 'position', 'is_starred', 'is_pinned',
    'tags', 'created_at', 'updated_at',
  ],
  memos_shares: ['id', 'user_id', 'memo_id', 'token_hash', 'expires_at', 'created_at', 'revoked_at'],
  memos_views: ['id', 'user_id', 'title', 'filter', 'icon', 'created_at', 'updated_at'],
  memos_preferences: ['user_id', 'json', 'updated_at'],
  memos_tokens: ['id', 'user_id', 'token_hash', 'prefix', 'description', 'scope', 'parent_token_id', 'expires_at', 'created_at', 'last_used_at'],
  memos_webhooks: ['id', 'user_id', 'title', 'url', 'secret_ciphertext', 'created_at', 'updated_at'],
  memos_webhook_deliveries: [
    'id', 'user_id', 'webhook_id', 'activity_type', 'payload', 'message_id', 'attempts',
    'next_attempt_at', 'status', 'last_error', 'claim_token', 'lease_until', 'created_at',
  ],
  memos_link_metadata: ['url_hash', 'url', 'title', 'description', 'image', 'fetched_at'],
  memos_changes: ['seq', 'user_id', 'kind', 'memo_id', 'at'],
  memos_import_sessions: [
    'id', 'user_id', 'filename', 'total_size', 'received', 'storage_key', 'created_at', 'expires_at',
    'status', 'cursor', 'state_json', 'commit_expires_at',
  ],
}
