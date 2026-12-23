export const DEVELOPMENT_GITHUB_COLLECTIONS_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS development_github_collections (
    user_id     TEXT NOT NULL,
    id          TEXT NOT NULL,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    repo_ids    TEXT NOT NULL DEFAULT '[]',
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_development_github_collections_user_created
     ON development_github_collections(user_id, created_at ASC)`,
]

export const DEVELOPMENT_GITHUB_APPS_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS development_github_tracked_apps (
    user_id             TEXT NOT NULL,
    id                  TEXT NOT NULL,
    repo_id             TEXT NOT NULL,
    full_name           TEXT NOT NULL,
    repo_url            TEXT NOT NULL DEFAULT '',
    owner_avatar_url    TEXT NOT NULL DEFAULT '',
    platform            TEXT NOT NULL,
    asset_pattern       TEXT NOT NULL DEFAULT '',
    installed_tag       TEXT NOT NULL DEFAULT '',
    installed_at        INTEGER NOT NULL DEFAULT 0,
    latest_tag          TEXT NOT NULL DEFAULT '',
    latest_asset_name   TEXT NOT NULL DEFAULT '',
    latest_asset_url    TEXT NOT NULL DEFAULT '',
    latest_published_at TEXT NOT NULL DEFAULT '',
    checked_at          INTEGER NOT NULL DEFAULT 0,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_development_github_apps_user_platform
     ON development_github_tracked_apps(user_id, platform, updated_at DESC)`,
]

export const DEVELOPMENT_GITHUB_COLLECTION_PARENT_MIGRATION: readonly string[] = [
  'ALTER TABLE development_github_collections ADD COLUMN parent_id TEXT',
]

export const DEVELOPMENT_GITHUB_APPS_UPDATE_CHECK_MIGRATION: readonly string[] = [
  'ALTER TABLE development_github_tracked_apps ADD COLUMN update_check_enabled INTEGER NOT NULL DEFAULT 1',
]

export const DEVELOPMENT_GITHUB_APPS_SKIPPED_TAG_MIGRATION: readonly string[] = [
  "ALTER TABLE development_github_tracked_apps ADD COLUMN skipped_tag TEXT NOT NULL DEFAULT ''",
]

export const DEVELOPMENT_GITHUB_APPS_SETTINGS_MIGRATION: readonly string[] = [
  ...DEVELOPMENT_GITHUB_APPS_UPDATE_CHECK_MIGRATION,
  ...DEVELOPMENT_GITHUB_APPS_SKIPPED_TAG_MIGRATION,
]

export const DEVELOPMENT_GITHUB_GIST_SEARCH_COLUMN_MIGRATION: readonly string[] = [
  'ALTER TABLE development_github_gists ADD COLUMN search_text TEXT NOT NULL DEFAULT \'\'',
]

export const DEVELOPMENT_GITHUB_GIST_SEARCH_FTS_MIGRATION: readonly string[] = [
  `CREATE VIRTUAL TABLE IF NOT EXISTS development_github_gists_fts
    USING fts5(id UNINDEXED, search_text, tokenize='unicode61')`,
  `CREATE TRIGGER IF NOT EXISTS development_github_gists_fts_insert
    AFTER INSERT ON development_github_gists BEGIN
      INSERT INTO development_github_gists_fts(rowid, id, search_text)
      VALUES (new.rowid, new.id, new.search_text);
    END`,
  `CREATE TRIGGER IF NOT EXISTS development_github_gists_fts_delete
    AFTER DELETE ON development_github_gists BEGIN
      DELETE FROM development_github_gists_fts WHERE rowid = old.rowid;
    END`,
  `CREATE TRIGGER IF NOT EXISTS development_github_gists_fts_update
    AFTER UPDATE ON development_github_gists BEGIN
      DELETE FROM development_github_gists_fts WHERE rowid = old.rowid;
      INSERT INTO development_github_gists_fts(rowid, id, search_text)
      VALUES (new.rowid, new.id, new.search_text);
    END`,
  `UPDATE development_github_gists SET search_text = description || char(10) || data_json WHERE search_text = ''`,
]

export const DEVELOPMENT_GITHUB_PREFERENCES_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS development_github_preferences (
    user_id            TEXT PRIMARY KEY,
    auto_check_enabled INTEGER NOT NULL DEFAULT 1,
    updated_at         INTEGER NOT NULL
  )`,
]

export const DEVELOPMENT_GITHUB_EXTRA_MIGRATIONS: readonly string[] = [
  ...DEVELOPMENT_GITHUB_APPS_SETTINGS_MIGRATION,
  ...DEVELOPMENT_GITHUB_COLLECTION_PARENT_MIGRATION,
  ...DEVELOPMENT_GITHUB_GIST_SEARCH_COLUMN_MIGRATION,
  ...DEVELOPMENT_GITHUB_GIST_SEARCH_FTS_MIGRATION,
  ...DEVELOPMENT_GITHUB_PREFERENCES_SCHEMA_STATEMENTS,
]

export const DEVELOPMENT_GITHUB_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS development_github_tags (
    user_id    TEXT NOT NULL,
    id         TEXT NOT NULL,
    name       TEXT NOT NULL,
    color      TEXT NOT NULL DEFAULT '#64748b',
    parent_id  TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_development_github_tags_user_parent
     ON development_github_tags(user_id, parent_id, sort_order, created_at)`,

  `CREATE TABLE IF NOT EXISTS development_github_repos (
    user_id    TEXT NOT NULL,
    id         TEXT NOT NULL,
    full_name  TEXT NOT NULL,
    url        TEXT NOT NULL DEFAULT '',
    data_json  TEXT NOT NULL DEFAULT '{}',
    tag_ids    TEXT NOT NULL DEFAULT '[]',
    pinned     INTEGER NOT NULL DEFAULT 0,
    favorited  INTEGER NOT NULL DEFAULT 0,
    notes      TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_development_github_repos_user_updated
     ON development_github_repos(user_id, updated_at DESC)`,

  `CREATE TABLE IF NOT EXISTS development_github_gist_tags (
    user_id    TEXT NOT NULL,
    id         TEXT NOT NULL,
    name       TEXT NOT NULL,
    color      TEXT NOT NULL DEFAULT '#64748b',
    parent_id  TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_development_github_gist_tags_user_parent
     ON development_github_gist_tags(user_id, parent_id, sort_order, created_at)`,

  `CREATE TABLE IF NOT EXISTS development_github_gists (
    user_id     TEXT NOT NULL,
    id          TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    url         TEXT NOT NULL DEFAULT '',
    data_json   TEXT NOT NULL DEFAULT '{}',
    tag_ids     TEXT NOT NULL DEFAULT '[]',
    pinned      INTEGER NOT NULL DEFAULT 0,
    favorited   INTEGER NOT NULL DEFAULT 0,
    notes       TEXT NOT NULL DEFAULT '',
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_development_github_gists_user_updated
     ON development_github_gists(user_id, updated_at DESC)`,

  `CREATE TABLE IF NOT EXISTS development_github_accounts (
    user_id          TEXT NOT NULL,
    id               TEXT NOT NULL,
    username         TEXT NOT NULL,
    avatar_url       TEXT NOT NULL DEFAULT '',
    token_ciphertext TEXT NOT NULL,
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_development_github_accounts_user_name
     ON development_github_accounts(user_id, username)`,

  `CREATE TABLE IF NOT EXISTS development_github_mirrors (
    user_id    TEXT NOT NULL,
    id         TEXT NOT NULL,
    name       TEXT NOT NULL,
    url        TEXT NOT NULL,
    enabled    INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_development_github_mirrors_user_created
     ON development_github_mirrors(user_id, created_at)`,

  `CREATE TABLE IF NOT EXISTS development_github_exports (
    user_id    TEXT NOT NULL,
    id         TEXT NOT NULL,
    filename   TEXT NOT NULL,
    format     TEXT NOT NULL,
    r2_key     TEXT NOT NULL,
    size       INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_development_github_exports_user_created
     ON development_github_exports(user_id, created_at DESC)`,
  ...DEVELOPMENT_GITHUB_COLLECTIONS_SCHEMA_STATEMENTS,
  ...DEVELOPMENT_GITHUB_APPS_SCHEMA_STATEMENTS,
  ...DEVELOPMENT_GITHUB_PREFERENCES_SCHEMA_STATEMENTS,
]

export const DEVELOPMENT_GITHUB_REQUIRED_TABLES: readonly string[] = [
  'development_github_tags',
  'development_github_repos',
  'development_github_collections',
  'development_github_gist_tags',
  'development_github_gists',
  'development_github_gists_fts',
  'development_github_accounts',
  'development_github_mirrors',
  'development_github_exports',
  'development_github_tracked_apps',
  'development_github_preferences',
]

export const DEVELOPMENT_GITHUB_REQUIRED_INDEXES: readonly string[] = [
  'idx_development_github_tags_user_parent',
  'idx_development_github_repos_user_updated',
  'idx_development_github_collections_user_created',
  'idx_development_github_gist_tags_user_parent',
  'idx_development_github_gists_user_updated',
  'idx_development_github_accounts_user_name',
  'idx_development_github_mirrors_user_created',
  'idx_development_github_exports_user_created',
  'idx_development_github_apps_user_platform',
]

export const DEVELOPMENT_GITHUB_REQUIRED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  development_github_tags: ['user_id', 'id', 'name', 'color', 'parent_id', 'sort_order', 'created_at', 'updated_at'],
  development_github_repos: ['user_id', 'id', 'full_name', 'url', 'data_json', 'tag_ids', 'pinned', 'favorited', 'notes', 'created_at', 'updated_at'],
  development_github_collections: ['user_id', 'id', 'name', 'description', 'parent_id', 'repo_ids', 'created_at', 'updated_at'],
  development_github_gist_tags: ['user_id', 'id', 'name', 'color', 'parent_id', 'sort_order', 'created_at', 'updated_at'],
  development_github_gists: ['user_id', 'id', 'description', 'url', 'data_json', 'search_text', 'tag_ids', 'pinned', 'favorited', 'notes', 'created_at', 'updated_at'],
  development_github_accounts: ['user_id', 'id', 'username', 'avatar_url', 'token_ciphertext', 'created_at', 'updated_at'],
  development_github_mirrors: ['user_id', 'id', 'name', 'url', 'enabled', 'created_at', 'updated_at'],
  development_github_exports: ['user_id', 'id', 'filename', 'format', 'r2_key', 'size', 'created_at'],
  development_github_tracked_apps: ['user_id', 'id', 'repo_id', 'full_name', 'repo_url', 'owner_avatar_url', 'platform', 'asset_pattern', 'installed_tag', 'installed_at', 'update_check_enabled', 'skipped_tag', 'latest_tag', 'latest_asset_name', 'latest_asset_url', 'latest_published_at', 'checked_at', 'created_at', 'updated_at'],
  development_github_preferences: ['user_id', 'auto_check_enabled', 'updated_at'],
}
