import { READER_GROUP_INDEX, READER_GROUP_TABLE } from './reader-schema'
import { BACKUP_ARCHIVES_INDEX, BACKUP_ARCHIVES_TABLE, REWRITE_QUEUE_INDEX, REWRITE_QUEUE_TABLE, RSS_LIBRARY_STATEMENTS } from './schema-fragments'
import type { SchemaMigration } from './schema-types'

export const SCHEMA_MIGRATIONS_1_A: readonly SchemaMigration[] = [
{
    // Explicit whitelist (not a regex over SCHEMA_STATEMENTS) so later
    // additions like mcp_api_keys can never be picked up accidentally.
    version: 1,
    statements: [
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         version INTEGER PRIMARY KEY,
         applied_at INTEGER NOT NULL
       )`,
      `CREATE TABLE IF NOT EXISTS mcp_preferences (
         user_id TEXT PRIMARY KEY,
         write_enabled INTEGER NOT NULL DEFAULT 1 CHECK (write_enabled IN (0, 1)),
         trash_enabled INTEGER NOT NULL DEFAULT 0 CHECK (trash_enabled IN (0, 1)),
         disabled_tools TEXT NOT NULL DEFAULT '[]',
         updated_at INTEGER NOT NULL
       )`,
      `CREATE TABLE IF NOT EXISTS mcp_operations (
         user_id TEXT NOT NULL,
         operation_id TEXT NOT NULL,
         tool TEXT NOT NULL,
         request_hash TEXT NOT NULL,
         response_json TEXT NOT NULL,
         created_at INTEGER NOT NULL,
         PRIMARY KEY (user_id, operation_id)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_mcp_operations_created
         ON mcp_operations(created_at)`,
    ],
  },
  {
    // Only CREATE TABLE / INDEX statements: D1 does not reliably support
    // ALTER TABLE ADD COLUMN with constraints, so the AI search preference
    // lives in app_meta (key `ai-search-enabled:<userId>`) instead of a
    // new column on the pre-existing mcp_preferences table.
    version: 2,
    statements: [
      `CREATE TABLE IF NOT EXISTS mcp_api_keys (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        scopes TEXT NOT NULL DEFAULT 'notes:read',
        created_at INTEGER NOT NULL,
        last_used_at INTEGER,
        revoked_at INTEGER
      )`,
      `CREATE INDEX IF NOT EXISTS idx_mcp_api_keys_user
         ON mcp_api_keys(user_id, revoked_at)`,
      `CREATE TABLE IF NOT EXISTS ai_note_embeddings (
        user_id TEXT NOT NULL,
        note_id TEXT NOT NULL,
        model TEXT NOT NULL,
        vector BLOB NOT NULL,
        indexed_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, note_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ai_embeddings_indexed
         ON ai_note_embeddings(user_id, indexed_at)`,
      `CREATE TABLE IF NOT EXISTS ai_index_queue (
        user_id TEXT NOT NULL,
        note_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('embed', 'delete')),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, note_id)
      )`,
    ],
  },
  {
    version: 3,
    statements: [
      `CREATE TABLE IF NOT EXISTS fts_index_queue (
        user_id TEXT NOT NULL,
        note_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('upsert', 'delete')),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, note_id)
      )`,
    ],
  },
  {
    version: 4,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_fts_index_queue_due
         ON fts_index_queue(user_id, created_at, note_id)`,
    ],
  },
  {
    version: 5,
    skipIfColumnExists: { table: 'folders', column: 'color' },
    statements: [
      `ALTER TABLE folders ADD COLUMN color TEXT`,
    ],
  },
  {
    version: 6,
    skipIfColumnExists: { table: 'tags', column: 'is_manual' },
    statements: [
      `ALTER TABLE tags ADD COLUMN is_manual INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 7,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_attachments_user_sha ON attachments(user_id, sha256)`,
    ],
  },
  {
    version: 8,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_ai_index_queue_due
         ON ai_index_queue(user_id, created_at, note_id)`,
    ],
  },
  {
    version: 9,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_attachment_cleanup_user
         ON attachment_cleanup(user_id, created_at, object_key)`,
    ],
  },
  {
    version: 10,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_mcp_api_keys_revoked
         ON mcp_api_keys(revoked_at)`,
    ],
  },
  {
    version: 11,
    statements: [
      `CREATE TABLE IF NOT EXISTS totp_credentials (
        user_id TEXT PRIMARY KEY,
        secret_ciphertext TEXT NOT NULL,
        enabled_at INTEGER,
        pending_token_hash TEXT,
        pending_session_id TEXT,
        pending_expires_at INTEGER,
        recovery_generation TEXT NOT NULL DEFAULT '',
        last_used_step INTEGER,
        last_used_by TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS totp_recovery_codes (
        user_id TEXT NOT NULL,
        code_hash TEXT NOT NULL,
        generation TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        used_at INTEGER,
        used_by TEXT,
        PRIMARY KEY (user_id, code_hash)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_totp_recovery_codes_user
         ON totp_recovery_codes(user_id, generation, used_at)`,
      `CREATE TABLE IF NOT EXISTS totp_login_challenges (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        claimed_by TEXT,
        created_at INTEGER NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_totp_challenges_user
         ON totp_login_challenges(user_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_totp_challenges_expires
         ON totp_login_challenges(expires_at)`,
    ],
  },
  {
    version: 12,
    statements: [
      `DROP INDEX IF EXISTS idx_versions_note`,
      `CREATE INDEX idx_versions_note ON note_versions(note_id, created_at DESC, id DESC)`,
      `DROP INDEX IF EXISTS idx_runs_user`,
      `CREATE INDEX idx_runs_user ON backup_runs(user_id, started_at DESC, id DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_notes_user_id ON notes(user_id, id)`,
      `CREATE INDEX IF NOT EXISTS idx_tags_name_nocase ON tags(user_id, name COLLATE NOCASE)`,
      `CREATE INDEX IF NOT EXISTS idx_versions_user ON note_versions(user_id)`,
    ],
  },
  {
    version: 13,
    statements: [BACKUP_ARCHIVES_TABLE, BACKUP_ARCHIVES_INDEX],
  },
  {
    version: 14,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_links_user_target ON links(user_id, target_note_id)`,
    ],
  },
  {
    version: 15,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_notes_user_pinned_updated
         ON notes(user_id, deleted_at, is_archived, is_pinned DESC, updated_at DESC, id)`,
    ],
  },
  {
    version: 16,
    statements: [`ALTER TABLE ai_note_embeddings ADD COLUMN norm REAL`],
    skipIfColumnExists: { table: 'ai_note_embeddings', column: 'norm' },
  },
  {
    version: 17,
    statements: [REWRITE_QUEUE_TABLE],
  },
  {
    version: 18,
    statements: [
      `ALTER TABLE ai_index_queue ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0`,
    ],
    skipIfColumnExists: { table: 'ai_index_queue', column: 'attempts' },
  },
  {
    version: 19,
    statements: [
      `ALTER TABLE ai_index_queue ADD COLUMN next_retry_at INTEGER`,
    ],
    skipIfColumnExists: { table: 'ai_index_queue', column: 'next_retry_at' },
  },
  {
    version: 20,
    statements: [REWRITE_QUEUE_INDEX],
  },
  {
    version: 21,
    statements: [`ALTER TABLE rewrite_queue ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0`],
    skipIfColumnExists: { table: 'rewrite_queue', column: 'attempts' },
  },
  {
    version: 22,
    statements: [`ALTER TABLE rewrite_queue ADD COLUMN claimed_at INTEGER`],
    skipIfColumnExists: { table: 'rewrite_queue', column: 'claimed_at' },
  },
  {
    // The list endpoint can order by created_at or title as well; without a matching
    // compound index SQLite sorts every visible row (up to notesMaxPerUser) per page.
    // EXPLAIN on a 5k-row replica: created/title orderings report
    // "USE TEMP B-TREE FOR ORDER BY" until these exist.
    version: 23,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_notes_user_pinned_created
         ON notes(user_id, deleted_at, is_archived, is_pinned DESC, created_at DESC, id)`,
      `CREATE INDEX IF NOT EXISTS idx_notes_user_pinned_title
         ON notes(user_id, deleted_at, is_archived, is_pinned DESC, title COLLATE NOCASE DESC, id)`,
      `CREATE INDEX IF NOT EXISTS idx_attachments_user_size ON attachments(user_id, size)`,
    ],
  },
  {
    // EXPLAIN on a 594-link replica: /api/graph's edge fetch moves from
    // "USING INDEX idx_links_user_target (user_id=?)" — a scan of every link the
    // user owns — to "(user_id=? AND source_note_id=?)". The two OR-shaped
    // predicates (includeOrphans, local BFS) keep their old plans: one index
    // cannot serve an OR across two columns.
    version: 24,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_links_user_source ON links(user_id, source_note_id)`,
    ],
  },
  {
    // The shared template directory: one row per published template, listed newest first.
    version: 26,
    statements: [
      `CREATE TABLE IF NOT EXISTS community_templates (
         id TEXT PRIMARY KEY,
         author_id TEXT NOT NULL,
         author_name TEXT NOT NULL,
         name TEXT NOT NULL,
         description TEXT NOT NULL DEFAULT '',
         content TEXT NOT NULL,
         tags TEXT NOT NULL DEFAULT '[]',
         category TEXT NOT NULL DEFAULT '',
         uses INTEGER NOT NULL DEFAULT 0,
         created_at INTEGER NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS idx_community_templates_created
         ON community_templates(created_at DESC, id)`,
      `CREATE INDEX IF NOT EXISTS idx_community_templates_author
         ON community_templates(author_id)`,
    ],
  },
  {
    // The account's own template library, so it survives a cleared browser and travels
    // between devices the way `settings` does. `skipIfColumnExists` because a fresh
    // database already gets the column from SCHEMA_STATEMENTS.
    version: 27,
    skipIfColumnExists: { table: 'users', column: 'template_library' },
    statements: [
      `ALTER TABLE users ADD COLUMN template_library TEXT`,
    ],
  },
  {
    // How many accounts adopted each published template. `skipIfColumnExists` because a
    // fresh database already gets the column from SCHEMA_STATEMENTS and from version 26.
    version: 28,
    skipIfColumnExists: { table: 'community_templates', column: 'uses' },
    statements: [
      `ALTER TABLE community_templates ADD COLUMN uses INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    // The account's reading library: subscriptions, groups and what has been read. Beside
    // `quickadd` for the same reason as that column — a cleared browser and another device must
    // both find it — and as its own column rather than inside `settings`, because a few hundred
    // feeds would crowd out every preference the account has.
    version: 30,
    skipIfColumnExists: { table: 'users', column: 'rss' },
    statements: [
      `ALTER TABLE users ADD COLUMN rss TEXT`,
    ],
  },
  {
    // The flag saying a book's file is in R2, so a shelf that predates the sync can be filled in.
    version: 31,
    skipIfColumnExists: { table: 'reader_books', column: 'has_blob' },
    statements: [
      `ALTER TABLE reader_books ADD COLUMN has_blob INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    // The cover as its own object, so a second device can paint the shelf without pulling 40 MB of book.
    version: 32,
    skipIfColumnExists: { table: 'reader_books', column: 'cover_key' },
    statements: [
      `ALTER TABLE reader_books ADD COLUMN cover_key TEXT`,
      `ALTER TABLE reader_books ADD COLUMN cover_size INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    // The reader's own groupings of the shelf. `IF NOT EXISTS` because a fresh database already gets
    // them from SCHEMA_STATEMENTS.
    version: 33,
    statements: [READER_GROUP_TABLE, READER_GROUP_INDEX],
  },
  {
    // The reading library as rows instead of one JSON column: one row per feed, per tag, per
    // folder, per mark. Article text is deliberately absent — only the decisions travel.
    version: 34,
    statements: RSS_LIBRARY_STATEMENTS,
  },
  {
    // The chat app's three later additions. Each is already in the table definition above, so only a
    // database created before the round that added it needs the ALTER; `skipIfColumnExists` makes that
    // a no-op on a fresh install, where the CREATE already carried the column.
    version: 35,
    skipIfColumnExists: { table: 'chat_conversations', column: 'folder_id' },
    statements: [
      `ALTER TABLE chat_conversations ADD COLUMN folder_id TEXT`,
    ],
  },
  {
    version: 36,
    skipIfColumnExists: { table: 'chat_usage_daily', column: 'embeddings' },
    statements: [
      `ALTER TABLE chat_usage_daily ADD COLUMN embeddings INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 37,
    skipIfColumnExists: { table: 'chat_conversations', column: 'starred' },
    statements: [
      `ALTER TABLE chat_conversations ADD COLUMN starred INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    // The composer's two per-model capabilities: how much the model is asked to think, and how much
    // context it is fed. Both were added together, so one database missing either is one from before both.
    version: 38,
    skipIfColumnExists: { table: 'chat_models', column: 'reasoning' },
    statements: [
      `ALTER TABLE chat_models ADD COLUMN reasoning TEXT NOT NULL DEFAULT 'auto'`,
    ],
  },
  {
    version: 39,
    skipIfColumnExists: { table: 'chat_models', column: 'context_tokens' },
    statements: [
      `ALTER TABLE chat_models ADD COLUMN context_tokens INTEGER`,
    ],
  },
  {
    // Whether the model may be shown an image at all. Measured against a live endpoint, not assumed:
    // a text-only model that is sent a picture answers with an error the reader did not cause.
    version: 40,
    skipIfColumnExists: { table: 'chat_models', column: 'vision' },
    statements: [
      `ALTER TABLE chat_models ADD COLUMN vision INTEGER NOT NULL DEFAULT 1`,
    ],
  },
  {
    // A message's own attachment ids, so a picture or a file stays with the turn that used it.
    //
    // Appended as 37 rather than slotted in beside the other chat columns: a version number is an
    // identity, and an account that already recorded 35 as applied would never run a second meaning
    // of it. That is exactly how a missing column survived every restart here.
    version: 41,
    skipIfColumnExists: { table: 'chat_messages', column: 'attachments' },
    statements: [
      `ALTER TABLE chat_messages ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    // purpose: one version per column. A version number is an identity, and one entry that adds two
    // columns cannot be retried for the half that failed on an account which already recorded it.
    version: 42,
    skipIfColumnExists: { table: 'chat_models', column: 'purpose' },
    statements: [
      `ALTER TABLE chat_models ADD COLUMN purpose TEXT NOT NULL DEFAULT 'chat'`,
    ],
  },
  {
    // kind: one version per column. A version number is an identity, and one entry that adds two
    // columns cannot be retried for the half that failed on an account which already recorded it.
    version: 43,
    skipIfColumnExists: { table: 'chat_models', column: 'kind' },
    statements: [
      `ALTER TABLE chat_models ADD COLUMN kind TEXT NOT NULL DEFAULT 'text'`,
    ],
  },
  {
    // supports_tools: one version per column. A version number is an identity, and one entry that adds two
    // columns cannot be retried for the half that failed on an account which already recorded it.
    version: 44,
    skipIfColumnExists: { table: 'chat_models', column: 'supports_tools' },
    statements: [
      `ALTER TABLE chat_models ADD COLUMN supports_tools INTEGER NOT NULL DEFAULT 1`,
    ],
  }
]
