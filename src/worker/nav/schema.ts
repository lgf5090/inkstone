export const NAV_ICON_DELETION_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS nav_icon_deletions (
    user_id TEXT NOT NULL,
    object_key TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, object_key)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_nav_icon_deletions_created
     ON nav_icon_deletions(created_at, user_id, object_key)`,
]

export const NAV_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS nav_categories (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT 'folder',
    parent_id TEXT,
    password_hash TEXT,
    use_default_password INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL DEFAULT 'normal',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_nav_categories_user
     ON nav_categories(user_id, parent_id, sort_order, created_at)`,

  `CREATE TABLE IF NOT EXISTS nav_links (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    icon TEXT,
    description TEXT,
    category_id TEXT NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    pinned_order INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    semantic_key TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_nav_links_user_cat
     ON nav_links(user_id, category_id, sort_order, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_nav_links_user_pin
     ON nav_links(user_id, pinned, pinned_order)`,
  // The reader's one hot query is the whole-list read that every write path follows, and it orders by
  // creation, not by category: without this index that ORDER BY runs in a temporary B-tree.
  `CREATE INDEX IF NOT EXISTS idx_nav_links_user_created
     ON nav_links(user_id, created_at, id)`,
  `CREATE INDEX IF NOT EXISTS idx_nav_links_user_semantic
     ON nav_links(user_id, semantic_key)`,
  `CREATE INDEX IF NOT EXISTS idx_nav_links_user_url
     ON nav_links(user_id, url)`,

  `CREATE TABLE IF NOT EXISTS nav_link_visits (
    user_id TEXT NOT NULL,
    link_id TEXT NOT NULL,
    last_visited_at INTEGER NOT NULL,
    visit_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, link_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_nav_visits_user_time
     ON nav_link_visits(user_id, last_visited_at DESC)`,

  `CREATE TABLE IF NOT EXISTS nav_visit_batches (
    user_id TEXT NOT NULL,
    batch_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, batch_id)
  )`,

  `CREATE TABLE IF NOT EXISTS nav_settings (
    user_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, key)
  )`,

  `CREATE TABLE IF NOT EXISTS nav_icons (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    object_key TEXT NOT NULL,
    content_type TEXT NOT NULL,
    byte_size INTEGER NOT NULL,
    width INTEGER,
    height INTEGER,
    source TEXT NOT NULL,
    source_url TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_nav_icons_user
     ON nav_icons(user_id, created_at DESC)`,

  ...NAV_ICON_DELETION_STATEMENTS,

  `CREATE TABLE IF NOT EXISTS nav_favicons (
    user_id TEXT NOT NULL,
    domain TEXT NOT NULL,
    icon TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, domain)
  )`,

  `CREATE TABLE IF NOT EXISTS nav_category_unlocks (
    user_id TEXT NOT NULL,
    category_id TEXT NOT NULL,
    token_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, token_hash)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_nav_unlocks_expiry
     ON nav_category_unlocks(expires_at)`,
  `CREATE INDEX IF NOT EXISTS idx_nav_unlocks_category
     ON nav_category_unlocks(user_id, category_id, expires_at)`,

  `CREATE TABLE IF NOT EXISTS nav_trash (
    user_id TEXT NOT NULL,
    link_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    deleted_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, link_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_nav_trash_user_time
     ON nav_trash(user_id, deleted_at)`,

  `CREATE TABLE IF NOT EXISTS nav_link_tags (
    user_id TEXT NOT NULL,
    link_id TEXT NOT NULL,
    tag TEXT NOT NULL,
    PRIMARY KEY (user_id, link_id, tag)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_nav_link_tags_user_tag
     ON nav_link_tags(user_id, tag, link_id)`,

  `CREATE TABLE IF NOT EXISTS nav_archives (
    user_id TEXT NOT NULL,
    link_id TEXT NOT NULL,
    title TEXT NOT NULL,
    object_key TEXT NOT NULL,
    content_type TEXT NOT NULL,
    content_text TEXT NOT NULL,
    byte_size INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, link_id)
  )`,
  `CREATE TABLE IF NOT EXISTS nav_highlights (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    link_id TEXT NOT NULL,
    quote TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_nav_highlights_link
     ON nav_highlights(user_id, link_id, created_at)`,

  `CREATE VIRTUAL TABLE IF NOT EXISTS nav_archive_fts USING fts5(link_id, user_id, text, tokenize='unicode61')`,

  `CREATE TABLE IF NOT EXISTS nav_collections (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    slug TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    category_id TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id),
    UNIQUE (slug)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_nav_collections_user
     ON nav_collections(user_id, created_at DESC)`,

  `CREATE TABLE IF NOT EXISTS nav_api_tokens (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    scope TEXT NOT NULL DEFAULT 'read',
    expires_at INTEGER,
    PRIMARY KEY (user_id, id),
    UNIQUE (token_hash)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_nav_api_tokens_user
     ON nav_api_tokens(user_id, created_at DESC)`,

  `CREATE TABLE IF NOT EXISTS nav_link_health (
    user_id TEXT NOT NULL,
    link_id TEXT NOT NULL,
    level TEXT NOT NULL,
    status INTEGER,
    error_code TEXT,
    checked_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, link_id)
  )`,
  `CREATE TABLE IF NOT EXISTS nav_health_runs (
    user_id TEXT PRIMARY KEY,
    last_run_at INTEGER NOT NULL,
    cursor TEXT NOT NULL DEFAULT ''
  )`,

  `CREATE TABLE IF NOT EXISTS nav_secrets (
    user_id TEXT NOT NULL,
    key TEXT NOT NULL,
    ciphertext TEXT NOT NULL,
    hint TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, key)
  )`,
]

export const NAV_REQUIRED_TABLES = [
  'nav_categories',
  'nav_links',
  'nav_link_visits',
  'nav_visit_batches',
  'nav_settings',
  'nav_icons',
  'nav_icon_deletions',
  'nav_favicons',
  'nav_trash',
  'nav_link_tags',
  'nav_link_health',
  'nav_health_runs',
  'nav_api_tokens',
  'nav_collections',
  'nav_archives',
  'nav_highlights',
  'nav_category_unlocks',
  'nav_secrets',
] as const

export const NAV_REQUIRED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  nav_categories: ['id', 'user_id', 'name', 'icon', 'parent_id', 'password_hash', 'use_default_password', 'sort_order', 'kind', 'created_at', 'updated_at'],
  nav_links: ['id', 'user_id', 'title', 'url', 'icon', 'description', 'category_id', 'pinned', 'pinned_order', 'sort_order', 'semantic_key', 'created_at', 'updated_at'],
  nav_link_visits: ['user_id', 'link_id', 'last_visited_at', 'visit_count'],
  nav_visit_batches: ['user_id', 'batch_id', 'created_at'],
  nav_settings: ['user_id', 'key', 'value', 'updated_at'],
  nav_icons: ['id', 'user_id', 'object_key', 'content_type', 'byte_size', 'width', 'height', 'source', 'source_url', 'created_at'],
  nav_icon_deletions: ['user_id', 'object_key', 'created_at', 'attempts'],
  nav_favicons: ['user_id', 'domain', 'icon', 'updated_at'],
  nav_trash: ['user_id', 'link_id', 'payload', 'deleted_at'],
  nav_link_tags: ['user_id', 'link_id', 'tag'],
  nav_link_health: ['user_id', 'link_id', 'level', 'status', 'error_code', 'checked_at'],
  nav_health_runs: ['user_id', 'last_run_at', 'cursor'],
  nav_api_tokens: ['user_id', 'id', 'name', 'token_hash', 'created_at', 'last_used_at', 'scope', 'expires_at'],
  nav_collections: ['user_id', 'id', 'slug', 'title', 'description', 'category_id', 'enabled', 'created_at', 'updated_at'],
  nav_archives: ['user_id', 'link_id', 'title', 'object_key', 'content_type', 'content_text', 'byte_size', 'created_at'],
  nav_highlights: ['user_id', 'id', 'link_id', 'quote', 'note', 'created_at'],
  nav_category_unlocks: ['user_id', 'category_id', 'token_hash', 'expires_at', 'created_at'],
  nav_secrets: ['user_id', 'key', 'ciphertext', 'hint', 'updated_at'],
}

export const NAV_REQUIRED_INDEXES = [
  'idx_nav_categories_user',
  'idx_nav_links_user_cat',
  'idx_nav_links_user_pin',
  'idx_nav_links_user_created',
  'idx_nav_links_user_semantic',
  'idx_nav_links_user_url',
  'idx_nav_visits_user_time',
  'idx_nav_icons_user',
  'idx_nav_icon_deletions_created',
  'idx_nav_trash_user_time',
  'idx_nav_api_tokens_user',
  'idx_nav_collections_user',
  'idx_nav_highlights_link',
  'idx_nav_link_tags_user_tag',
  'idx_nav_unlocks_expiry',
  'idx_nav_unlocks_category',
] as const
