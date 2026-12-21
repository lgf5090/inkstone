/** Schema migrations, part 6 of the append-only ledger (versions 489–578). */
import { BLOG_NEWSLETTER_INDEX_STATEMENTS, BLOG_NEWSLETTER_TABLE_STATEMENTS, BLOG_POST_SEARCH_SCHEMA_STATEMENTS, BLOG_POST_REVISION_SCHEMA_STATEMENTS, BLOG_VISIT_VISITOR_SCHEMA_STATEMENTS, BLOG_PERFORMANCE_INDEX_STATEMENTS, BLOG_ALIAS_NORMALIZATION_STATEMENTS } from '../blog/schema'
import { CHAT_ATTACHMENT_QUOTA_BYTES, CHAT_ATTACHMENT_QUOTA_COUNT } from '@shared/assistant'
import { DEVELOPMENT_GITHUB_GIST_SEARCH_COLUMN_MIGRATION, DEVELOPMENT_GITHUB_GIST_SEARCH_FTS_MIGRATION } from '../development/github/schema'
import { DEVELOPMENT_XGET_CACHE_SCHEMA_STATEMENTS } from '../development/xget/schema'
import { IMGBED_SHARE_TOKEN_STATEMENTS, IMGBED_ALBUM_STATEMENTS, IMGBED_ALBUM_FILE_STATEMENTS, IMGBED_TAG_SCHEMA_STATEMENTS, IMGBED_GUEST_CLAIM_STATEMENTS, IMGBED_DAV_SCHEMA_STATEMENTS } from '../imgbed/schema'
import { NAV_ICON_DELETION_STATEMENTS } from '../nav/schema'
import { WEBSSH_SECRET_LIFECYCLE_STATEMENTS } from '../webssh/schema'
import type { SchemaMigration } from './schema-types'

export const SCHEMA_MIGRATIONS_6: readonly SchemaMigration[] = [
  {
    version: 489,
    skipIfColumnExists: { table: 'imgbed_files', column: 'sha256' },
    statements: [
      `ALTER TABLE imgbed_files ADD COLUMN sha256 TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_imgbed_files_sha256 ON imgbed_files(sha256, file_size_bytes)`,
    ],
  },
  {
    version: 490,
    skipIfColumnExists: { table: 'imgbed_files', column: 'deleted_at' },
    statements: [
      `ALTER TABLE imgbed_files ADD COLUMN deleted_at INTEGER`,
      `CREATE INDEX IF NOT EXISTS idx_imgbed_files_deleted_at ON imgbed_files(deleted_at, id)`,
    ],
  },
  {
    version: 491,
    skipIfColumnExists: { table: 'imgbed_files', column: 'thumbnail_key' },
    statements: [`ALTER TABLE imgbed_files ADD COLUMN thumbnail_key TEXT NOT NULL DEFAULT ''`],
  },
  {
    version: 492,
    skipIfColumnExists: { table: 'imgbed_files', column: 'view_count' },
    statements: [`ALTER TABLE imgbed_files ADD COLUMN view_count INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 493,
    skipIfColumnExists: { table: 'imgbed_files', column: 'bandwidth_bytes' },
    statements: [`ALTER TABLE imgbed_files ADD COLUMN bandwidth_bytes INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 494,
    statements: IMGBED_SHARE_TOKEN_STATEMENTS,
  },
  {
    version: 495,
    statements: IMGBED_ALBUM_STATEMENTS,
  },
  {
    version: 496,
    statements: IMGBED_ALBUM_FILE_STATEMENTS,
  },
  {
    version: 497,
    statements: [...IMGBED_DAV_SCHEMA_STATEMENTS],
  },
  {
    version: 498,
    skipIfColumnExists: { table: 'scriptshub_publications', column: 'allow_versions' },
    statements: [
      `ALTER TABLE scriptshub_publications ADD COLUMN allow_versions INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 499,
    skipIfColumnExists: { table: 'scriptshub_snippets', column: 'row_version' },
    statements: [
      `ALTER TABLE scriptshub_snippets ADD COLUMN row_version INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 500,
    statements: [
      `CREATE TRIGGER IF NOT EXISTS trg_scriptshub_snippets_save_guard
         BEFORE UPDATE OF row_version ON scriptshub_snippets
         WHEN NEW.row_version < 0
         BEGIN
           SELECT RAISE(ABORT, 'stale_revision');
         END`,
    ],
  },
  {
    version: 501,
    statements: [
      `CREATE TABLE IF NOT EXISTS scriptshub_restore_stage (
         user_id TEXT NOT NULL,
         table_name TEXT NOT NULL,
         position INTEGER NOT NULL,
         row_json TEXT NOT NULL,
         PRIMARY KEY (user_id, table_name, position)
       )`,
    ],
  },
  {
    version: 502,
    statements: [
      `CREATE TABLE IF NOT EXISTS scriptshub_rate_limits (
         user_id TEXT NOT NULL,
         scope TEXT NOT NULL,
         window_start INTEGER NOT NULL,
         count INTEGER NOT NULL DEFAULT 0,
         PRIMARY KEY (user_id, scope, window_start)
       )`,
    ],
  },
  {
    version: 503,
    statements: [
      `CREATE VIRTUAL TABLE IF NOT EXISTS scriptshub_files_fts USING fts5(
         file_id UNINDEXED,
         user_id UNINDEXED,
         snippet_id UNINDEXED,
         name,
         content,
         tokenize = "trigram"
       )`,
      `CREATE TRIGGER IF NOT EXISTS trg_scriptshub_files_fts_insert AFTER INSERT ON scriptshub_files BEGIN
         INSERT INTO scriptshub_files_fts (rowid, file_id, user_id, snippet_id, name, content)
         VALUES (NEW.rowid, NEW.id, NEW.user_id, NEW.snippet_id, NEW.name, NEW.content);
       END`,
      `CREATE TRIGGER IF NOT EXISTS trg_scriptshub_files_fts_delete AFTER DELETE ON scriptshub_files BEGIN
         DELETE FROM scriptshub_files_fts WHERE rowid = OLD.rowid;
       END`,
      `CREATE TRIGGER IF NOT EXISTS trg_scriptshub_files_fts_update AFTER UPDATE ON scriptshub_files BEGIN
         DELETE FROM scriptshub_files_fts WHERE rowid = OLD.rowid;
         INSERT INTO scriptshub_files_fts (rowid, file_id, user_id, snippet_id, name, content)
         VALUES (NEW.rowid, NEW.id, NEW.user_id, NEW.snippet_id, NEW.name, NEW.content);
       END`,
      `INSERT INTO scriptshub_files_fts (rowid, file_id, user_id, snippet_id, name, content)
       SELECT rowid, id, user_id, snippet_id, name, content FROM scriptshub_files`,
    ],
  },
  {
    version: 504,
    skipIfColumnExists: { table: 'scriptshub_snippets', column: 'deleted_at' },
    statements: [
      `ALTER TABLE scriptshub_snippets ADD COLUMN deleted_at INTEGER`,
      `CREATE INDEX IF NOT EXISTS idx_scriptshub_snippets_user_trash
         ON scriptshub_snippets(user_id, deleted_at, updated_at DESC)`,
    ],
  },
  {
    version: 505,
    skipIfColumnExists: { table: 'scriptshub_revisions', column: 'is_protected' },
    statements: [
      `ALTER TABLE scriptshub_revisions ADD COLUMN is_protected INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 506,
    skipIfColumnExists: { table: 'scriptshub_snippets', column: 'content_safe' },
    statements: [
      `ALTER TABLE scriptshub_snippets ADD COLUMN content_safe INTEGER NOT NULL DEFAULT 0`,
      `UPDATE scriptshub_publications SET is_enabled = 0 WHERE is_enabled = 1 AND allow_versions = 1`,
    ],
  },
  {
    version: 507,
    skipIfColumnExists: { table: 'scriptshub_snippets', column: 'history_safe' },
    statements: [
      `ALTER TABLE scriptshub_snippets ADD COLUMN history_safe INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 508,
    skipIfColumnExists: { table: 'scriptshub_snippets', column: 'file_count' },
    statements: [
      `ALTER TABLE scriptshub_snippets ADD COLUMN file_count INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 509,
    skipIfColumnExists: { table: 'scriptshub_snippets', column: 'char_count' },
    statements: [
      `ALTER TABLE scriptshub_snippets ADD COLUMN char_count INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 510,
    skipIfColumnExists: { table: 'scriptshub_snippets', column: 'preview' },
    statements: [
      `ALTER TABLE scriptshub_snippets ADD COLUMN preview TEXT NOT NULL DEFAULT ''`,
      `UPDATE scriptshub_snippets SET
         file_count = (SELECT COUNT(*) FROM scriptshub_files f WHERE f.user_id = scriptshub_snippets.user_id AND f.snippet_id = scriptshub_snippets.id),
         char_count = (SELECT COALESCE(SUM(length(f.content)), 0) FROM scriptshub_files f WHERE f.user_id = scriptshub_snippets.user_id AND f.snippet_id = scriptshub_snippets.id),
         preview = COALESCE((SELECT substr(replace(replace(f.content, char(13), ' '), char(10), ' '), 1, 200)
           FROM scriptshub_files f WHERE f.user_id = scriptshub_snippets.user_id AND f.snippet_id = scriptshub_snippets.id
           ORDER BY f.position, f.created_at LIMIT 1), '')`,
    ],
  },
  {

    // SQLite cannot change a primary key in place. The migration batch is atomic, so the staging table
    // cannot be left behind by a failed attempt; running the completed sequence again copies the current
    // rows through the same rebuild rather than treating the already-migrated table as empty.
    version: 511,
    statements: [
      `CREATE TABLE nav_category_unlocks_multi (
         user_id TEXT NOT NULL,
         category_id TEXT NOT NULL,
         token_hash TEXT NOT NULL,
         expires_at INTEGER NOT NULL,
         created_at INTEGER NOT NULL,
         PRIMARY KEY (user_id, token_hash)
       )`,
      `INSERT INTO nav_category_unlocks_multi (user_id, category_id, token_hash, expires_at, created_at)
       SELECT user_id, category_id, token_hash, expires_at, created_at FROM nav_category_unlocks`,
      `DROP TABLE nav_category_unlocks`,
      `ALTER TABLE nav_category_unlocks_multi RENAME TO nav_category_unlocks`,
      `CREATE INDEX idx_nav_unlocks_expiry ON nav_category_unlocks(expires_at)`,
      `CREATE INDEX idx_nav_unlocks_category ON nav_category_unlocks(user_id, category_id, expires_at)`,
    ],
  },
  {
    version: 512,
    statements: NAV_ICON_DELETION_STATEMENTS,
  },
  {
    version: 513,
    statements: [
      `CREATE TABLE IF NOT EXISTS nav_visit_batches (
        user_id TEXT NOT NULL,
        batch_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, batch_id)
      )`,
    ],
  },
  {
    version: 514,
    statements: [
      `CREATE TABLE IF NOT EXISTS nav_link_tags (
        user_id TEXT NOT NULL,
        link_id TEXT NOT NULL,
        tag TEXT NOT NULL,
        PRIMARY KEY (user_id, link_id, tag)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_nav_link_tags_user_tag
         ON nav_link_tags(user_id, tag, link_id)`,
    ],
  },
  {
    version: 515,
    statements: [
      `CREATE TABLE IF NOT EXISTS nav_trash (
        user_id TEXT NOT NULL,
        link_id TEXT NOT NULL,
        payload TEXT NOT NULL,
        deleted_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, link_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_nav_trash_user_time
         ON nav_trash(user_id, deleted_at)`,
    ],
  },
  {
    version: 516,
    statements: [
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
    ],
  },
  {
    version: 517,
    statements: [
      `CREATE TABLE IF NOT EXISTS nav_api_tokens (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER,
        PRIMARY KEY (user_id, id),
        UNIQUE (token_hash)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_nav_api_tokens_user
         ON nav_api_tokens(user_id, created_at DESC)`,
    ],
  },
  {
    version: 518,
    statements: [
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
    ],
  },
  {
    version: 519,
    statements: [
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
    ],
  },
  {
    version: 520,
    statements: WEBSSH_SECRET_LIFECYCLE_STATEMENTS,
  },
  {
    version: 521,
    statements: [
      `DROP INDEX IF EXISTS idx_music_track_provider`,
      `DROP INDEX IF EXISTS idx_music_lyric_ai_track`,
      `CREATE INDEX IF NOT EXISTS idx_music_track_provider_updated
        ON music_track(user_id, provider, updated_at DESC, id DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_music_playlist_item_track
        ON music_playlist_item(user_id, track_id)`,
      `CREATE INDEX IF NOT EXISTS idx_music_history_track
        ON music_history(user_id, track_id)`,
    ],
  },
  {
    version: 522,
    skipIfColumnExists: { table: 'music_history', column: 'day' },
    statements: [
      `CREATE TABLE IF NOT EXISTS music_play_daily (
        user_id TEXT NOT NULL,
        day TEXT NOT NULL,
        track_id TEXT NOT NULL,
        plays INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, day, track_id)
      )`,
      `ALTER TABLE music_history ADD COLUMN day TEXT NOT NULL DEFAULT ''`,
      `UPDATE music_history SET day = substr(datetime(played_at / 1000, 'unixepoch'), 1, 10)
        WHERE day = ''`,
      `INSERT INTO music_play_daily (user_id, day, track_id, plays, duration_ms)
       SELECT user_id, day, track_id, COUNT(*), SUM(duration_played)
         FROM music_history GROUP BY user_id, day, track_id
       ON CONFLICT(user_id, day, track_id) DO UPDATE SET
         plays = excluded.plays, duration_ms = excluded.duration_ms`,
      `CREATE INDEX IF NOT EXISTS idx_music_play_daily_day
        ON music_play_daily(user_id, day)`,
    ],
  },
  {
    version: 523,
    statements: [
      `CREATE TABLE IF NOT EXISTS music_smart_playlist (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        name TEXT NOT NULL,
        rules_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_music_smart_playlist_user
        ON music_smart_playlist(user_id, updated_at DESC)`,
    ],
  },
  {
    version: 524,
    statements: [
      `CREATE TABLE IF NOT EXISTS music_podcast_progress (
        user_id TEXT NOT NULL,
        program_id TEXT NOT NULL,
        position_ms INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, program_id)
      )`,
    ],
  },
  {
    version: 525,
    statements: [
      `CREATE TABLE IF NOT EXISTS music_playback_state (
        user_id TEXT NOT NULL PRIMARY KEY,
        track_id TEXT NOT NULL,
        position_ms INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      )`,
    ],
  },
  {
    version: 526,
    skipIfColumnExists: { table: 'music_track', column: 'gain_db' },
    statements: [`ALTER TABLE music_track ADD COLUMN gain_db REAL NOT NULL DEFAULT 0`],
  },
  {
    version: 527,
    skipIfColumnExists: { table: 'music_track', column: 'peak' },
    statements: [`ALTER TABLE music_track ADD COLUMN peak REAL NOT NULL DEFAULT 0`],
  },
  {
    version: 528,
    skipIfColumnExists: { table: 'music_track', column: 'loudness_source' },
    statements: [`ALTER TABLE music_track ADD COLUMN loudness_source TEXT NOT NULL DEFAULT ''`],
  },
  {
    version: 529,
    statements: [
      `CREATE TABLE IF NOT EXISTS music_playlist_folder (
         user_id TEXT NOT NULL,
         id TEXT NOT NULL,
         name TEXT NOT NULL,
         sort_order INTEGER NOT NULL DEFAULT 0,
         created_at INTEGER NOT NULL,
         updated_at INTEGER NOT NULL,
         PRIMARY KEY (user_id, id)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_music_playlist_folder_user
         ON music_playlist_folder(user_id, sort_order, created_at)`,
    ],
  },
  {
    version: 530,
    skipIfColumnExists: { table: 'music_playlist', column: 'folder_id' },
    statements: [`ALTER TABLE music_playlist ADD COLUMN folder_id TEXT`],
  },
  {
    version: 531,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_music_playlist_folder
         ON music_playlist(user_id, folder_id, sort_order, created_at)`,
    ],
  },
  {
    version: 532,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_music_playlist_item_track_access
         ON music_playlist_item(track_id, user_id, playlist_id)`,
    ],
  },
  {
    version: 533,
    skipIfColumnExists: { table: 'music_track', column: 'deleted_at' },
    statements: [`ALTER TABLE music_track ADD COLUMN deleted_at INTEGER`],
  },
  {
    version: 534,
    skipIfColumnExists: { table: 'music_object', column: 'deleted_at' },
    statements: [`ALTER TABLE music_object ADD COLUMN deleted_at INTEGER`],
  },
  {
    version: 535,
    skipIfColumnExists: { table: 'development_github_gists', column: 'search_text' },
    statements: DEVELOPMENT_GITHUB_GIST_SEARCH_COLUMN_MIGRATION,
  },
  {
    version: 536,
    statements: DEVELOPMENT_GITHUB_GIST_SEARCH_FTS_MIGRATION,
  },
  {
    version: 537,
    statements: IMGBED_TAG_SCHEMA_STATEMENTS,
  },
  {
    version: 538,
    skipIfColumnExists: { table: 'imgbed_files', column: 'gallery_published' },
    statements: [
      `ALTER TABLE imgbed_files ADD COLUMN gallery_published INTEGER NOT NULL DEFAULT 1`,
      `CREATE INDEX IF NOT EXISTS idx_imgbed_files_gallery_published ON imgbed_files(gallery_published, deleted_at)`,
    ],
  },
  {
    version: 539,
    skipIfColumnExists: { table: 'imgbed_albums', column: 'cover_file_id' },
    statements: [
      `ALTER TABLE imgbed_albums ADD COLUMN cover_file_id TEXT`,
    ],
  },
  {
    version: 540,
    skipIfColumnExists: { table: 'imgbed_album_files', column: 'position' },
    statements: [
      `ALTER TABLE imgbed_album_files ADD COLUMN position INTEGER NOT NULL DEFAULT 0`,
      `CREATE INDEX IF NOT EXISTS idx_imgbed_album_files_position ON imgbed_album_files(album_id, position, created_at)`,
    ],
  },
  {
    version: 541,
    statements: IMGBED_GUEST_CLAIM_STATEMENTS,
  },
  {
    version: 542,
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_import_threads (
         user_id TEXT NOT NULL,
         thread_id TEXT NOT NULL,
         message_count INTEGER NOT NULL DEFAULT 0,
         completed_at INTEGER NOT NULL,
         PRIMARY KEY (user_id, thread_id)
       )`,
      `INSERT OR IGNORE INTO chat_import_threads (user_id, thread_id, message_count, completed_at)
       SELECT user_id, id, 0, updated_at FROM chat_conversations WHERE origin = 'import'`,
    ],
  },
  {
    version: 543,
    skipIfColumnExists: { table: 'chat_answer_versions', column: 'sources' },
    statements: [`ALTER TABLE chat_answer_versions ADD COLUMN sources TEXT NOT NULL DEFAULT '[]'`],
  },
  {
    version: 544,
    skipIfColumnExists: { table: 'chat_answer_versions', column: 'attachments' },
    statements: [`ALTER TABLE chat_answer_versions ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]'`],
  },
  {
    version: 545,
    skipIfColumnExists: { table: 'chat_answer_versions', column: 'suggestions' },
    statements: [`ALTER TABLE chat_answer_versions ADD COLUMN suggestions TEXT NOT NULL DEFAULT '[]'`],
  },
  {
    version: 546,
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_attachment_usage (
         user_id TEXT PRIMARY KEY,
         bytes INTEGER NOT NULL DEFAULT 0,
         file_count INTEGER NOT NULL DEFAULT 0
       )`,
      `CREATE TRIGGER IF NOT EXISTS trg_chat_attachments_quota
         BEFORE INSERT ON chat_attachments
         WHEN NEW.size > ${CHAT_ATTACHMENT_QUOTA_BYTES}
           OR NEW.size + COALESCE((SELECT bytes FROM chat_attachment_usage WHERE user_id = NEW.user_id), 0) > ${CHAT_ATTACHMENT_QUOTA_BYTES}
           OR 1 + COALESCE((SELECT file_count FROM chat_attachment_usage WHERE user_id = NEW.user_id), 0) > ${CHAT_ATTACHMENT_QUOTA_COUNT}
         BEGIN
           SELECT RAISE(ABORT, 'chat_attachment_quota');
         END`,
      `CREATE TRIGGER IF NOT EXISTS trg_chat_attachments_usage_insert
         AFTER INSERT ON chat_attachments
         BEGIN
           INSERT INTO chat_attachment_usage (user_id, bytes, file_count) VALUES (NEW.user_id, NEW.size, 1)
           ON CONFLICT(user_id) DO UPDATE SET
             bytes = bytes + NEW.size,
             file_count = file_count + 1;
         END`,
      `CREATE TRIGGER IF NOT EXISTS trg_chat_attachments_usage_delete
         AFTER DELETE ON chat_attachments
         BEGIN
           UPDATE chat_attachment_usage
              SET bytes = MAX(0, bytes - OLD.size), file_count = MAX(0, file_count - 1)
            WHERE user_id = OLD.user_id;
         END`,
      `INSERT INTO chat_attachment_usage (user_id, bytes, file_count)
       SELECT user_id, COALESCE(SUM(size), 0), COUNT(*) FROM chat_attachments GROUP BY user_id
       ON CONFLICT(user_id) DO UPDATE SET
         bytes = excluded.bytes,
         file_count = excluded.file_count`,
    ],
  },
  {
    version: 547,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_chat_conversations_list
         ON chat_conversations(user_id, pinned DESC, updated_at DESC, id DESC) WHERE ephemeral = 0`,
      `CREATE INDEX IF NOT EXISTS idx_chat_conversations_active
         ON chat_conversations(user_id, pinned DESC, updated_at DESC, id DESC) WHERE ephemeral = 0 AND archived = 0`,
    ],
  },
  {
    version: 548,
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_run_events (
         user_id TEXT NOT NULL,
         conversation_id TEXT NOT NULL,
         run_id INTEGER NOT NULL,
         seq INTEGER NOT NULL,
         event TEXT NOT NULL,
         created_at INTEGER NOT NULL,
         PRIMARY KEY (user_id, run_id, seq)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_chat_run_events_conversation
         ON chat_run_events(user_id, conversation_id, run_id, seq)`,
      `CREATE INDEX IF NOT EXISTS idx_chat_run_events_created_at
         ON chat_run_events(created_at)`,
    ],
  },
  {
    version: 549,
    skipIfColumnExists: { table: 'chat_conversations', column: 'fork_source_message_id' },
    statements: [`ALTER TABLE chat_conversations ADD COLUMN fork_source_message_id TEXT`],
  },
  {
    version: 550,
    skipIfColumnExists: { table: 'chat_conversations', column: 'fork_target_message_id' },
    statements: [`ALTER TABLE chat_conversations ADD COLUMN fork_target_message_id TEXT`],
  },
  {
    version: 551,
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_research_runs (
        user_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        payload TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id)
      )`,
    ],
  },
  {
    version: 552,
    statements: [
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
      `CREATE INDEX IF NOT EXISTS idx_memos_versions_memo
         ON memos_versions(user_id, memo_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_memos_versions_created
         ON memos_versions(created_at)`,
    ],
  },
  {
    version: 553,
    skipIfColumnExists: { table: 'memos_items', column: 'deleted_at' },
    statements: [
      `ALTER TABLE memos_items ADD COLUMN deleted_at INTEGER`,
      `CREATE INDEX IF NOT EXISTS idx_memos_trash
         ON memos_items(user_id, deleted_at DESC, id DESC)`,
    ],
  },
  {
    version: 554,
    skipIfColumnExists: { table: 'memos_attachments', column: 'position' },
    statements: [`ALTER TABLE memos_attachments ADD COLUMN position INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 555,
    skipIfColumnExists: { table: 'memos_items', column: 'source' },
    statements: [`ALTER TABLE memos_items ADD COLUMN source TEXT NOT NULL DEFAULT 'web'`],
  },
  {
    version: 556,
    skipIfColumnExists: { table: 'memos_items', column: 'word_count' },
    statements: [`ALTER TABLE memos_items ADD COLUMN word_count INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 557,
    statements: [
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
      `CREATE INDEX IF NOT EXISTS idx_memos_webhook_deliveries_due
         ON memos_webhook_deliveries(status, next_attempt_at, id)`,
      `CREATE INDEX IF NOT EXISTS idx_memos_webhook_deliveries_webhook
         ON memos_webhook_deliveries(webhook_id, created_at DESC)`,
    ],
  },
  {
    version: 558,
    statements: [
      `ALTER TABLE memos_tokens RENAME TO memos_tokens_read_scope_old`,
      `CREATE TABLE memos_tokens (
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
      `INSERT INTO memos_tokens (
         id, user_id, token_hash, prefix, description, scope, parent_token_id, expires_at, created_at, last_used_at
       ) SELECT id, user_id, token_hash, prefix, description, scope, parent_token_id, expires_at, created_at, last_used_at
         FROM memos_tokens_read_scope_old`,
      `DROP TABLE memos_tokens_read_scope_old`,
      `CREATE INDEX idx_memos_tokens_user ON memos_tokens(user_id)`,
    ],
  },
  {
    version: 559,
    statements: [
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
      `DELETE FROM memos_fts`,
      `INSERT INTO memos_fts(rowid, id, user_id, content)
       SELECT rowid, id, user_id, content FROM memos_items`,
      `CREATE INDEX IF NOT EXISTS idx_memos_relations_related
         ON memos_relations(related_memo_id, memo_id)`,
    ],
  },
  {
    version: 560,
    statements: [
      `CREATE TABLE IF NOT EXISTS memos_file_grants (
         token_hash TEXT PRIMARY KEY,
         user_id TEXT NOT NULL,
         memo_id TEXT NOT NULL,
         attachment_id TEXT NOT NULL,
         expires_at INTEGER NOT NULL,
         created_at INTEGER NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS idx_memos_file_grants_expiry
         ON memos_file_grants(expires_at)`,
    ],
  },
  {
    version: 561,
    skipIfColumnExists: { table: 'memos_import_sessions', column: 'status' },
    statements: [`ALTER TABLE memos_import_sessions ADD COLUMN status TEXT NOT NULL DEFAULT 'uploading'`],
  },
  {
    version: 562,
    skipIfColumnExists: { table: 'memos_import_sessions', column: 'cursor' },
    statements: [`ALTER TABLE memos_import_sessions ADD COLUMN cursor INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 563,
    skipIfColumnExists: { table: 'memos_import_sessions', column: 'state_json' },
    statements: [`ALTER TABLE memos_import_sessions ADD COLUMN state_json TEXT NOT NULL DEFAULT '{}'`],
  },
  {
    version: 564,
    skipIfColumnExists: { table: 'memos_import_sessions', column: 'commit_expires_at' },
    statements: [`ALTER TABLE memos_import_sessions ADD COLUMN commit_expires_at INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 565,
    statements: [
      `INSERT OR IGNORE INTO inknote_page_asset_refs (user_id, page_id, asset_id)
       SELECT p.user_id, p.id,
              substr(j.value, instr(j.value, '/api/inknote/assets/') + length('/api/inknote/assets/'), 26)
         FROM inknote_pages AS p,
              json_tree(CASE WHEN json_valid(p.content) THEN p.content ELSE json_object('raw', p.content) END) AS j
        WHERE j.type = 'text' AND instr(j.value, '/api/inknote/assets/') > 0`,
    ],
  },
  {
    version: 566,
    skipIfColumnExists: { table: 'inknote_notes', column: 'encrypted' },
    statements: [
      `ALTER TABLE inknote_notes ADD COLUMN encrypted INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 567,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_inknote_notes_id ON inknote_notes(id)`,
    ],
  },
  {
    version: 568,
    statements: [...BLOG_POST_SEARCH_SCHEMA_STATEMENTS],
  },
  {
    version: 569,
    statements: [
      ...BLOG_VISIT_VISITOR_SCHEMA_STATEMENTS,
      ...BLOG_PERFORMANCE_INDEX_STATEMENTS,
      ...BLOG_ALIAS_NORMALIZATION_STATEMENTS,
    ],
  },
  {
    version: 570,
    statements: [`DROP TABLE IF EXISTS blog_tasks`],
  },
  {
    version: 571,
    statements: [...BLOG_NEWSLETTER_TABLE_STATEMENTS, ...BLOG_NEWSLETTER_INDEX_STATEMENTS],
  },
  {
    version: 572,
    statements: BLOG_POST_REVISION_SCHEMA_STATEMENTS,
  },
  {
    // The Xget proxy's cache outcomes, kept as three counters a day so the statistics screen can
    // report a hit rate without widening the applied day/platform table.
    version: 573,
    statements: DEVELOPMENT_XGET_CACHE_SCHEMA_STATEMENTS,
  },
  {
    // The plan behind an account decides which daily allowances the quota cards may quote. Empty means
    // the subscription call has not succeeded yet, which the screens show as unknown rather than free.
    version: 574,
    skipIfColumnExists: { table: 'cloudflare_account', column: 'plan' },
    statements: [`ALTER TABLE cloudflare_account ADD COLUMN plan TEXT NOT NULL DEFAULT ''`],
  },
  {
    // The cron claim is a real row, not a read-then-write check: the primary key lets two isolates
    // racing on the same minute agree on exactly one winner.
    version: 575,
    statements: [
      `CREATE TABLE IF NOT EXISTS cloudflare_task_claim (
        user_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        minute_start INTEGER NOT NULL,
        claimed_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, task_id, minute_start)
      )`,
    ],
  },
  {
    // Browser-render cool-downs survive a redeploy and are shared by every isolate.
    version: 576,
    statements: [
      `CREATE TABLE IF NOT EXISTS cloudflare_render_state (
        user_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        last_used_at INTEGER NOT NULL DEFAULT 0,
        cooldown_until INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, account_id)
      )`,
    ],
  },
  {
    // OAuth accounts join the existing token/global-key kinds. SQLite cannot widen a CHECK in place,
    // so the table is rebuilt once; every row keeps its id and the credential file keeps its name.
    version: 577,
    statements: [
      `CREATE TABLE IF NOT EXISTS cloudflare_account_v577 (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        auth_type TEXT NOT NULL CHECK (auth_type IN ('token', 'global_key', 'oauth')),
        email TEXT,
        cf_account_id TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        enabled_features TEXT NOT NULL DEFAULT 'ai,workers,browser_render,dns,storage',
        available_features TEXT NOT NULL DEFAULT '',
        plan TEXT NOT NULL DEFAULT '',
        has_credentials INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      `INSERT OR IGNORE INTO cloudflare_account_v577
        (id, user_id, name, auth_type, email, cf_account_id, is_active, enabled_features,
         available_features, plan, has_credentials, created_at, updated_at)
       SELECT id, user_id, name, auth_type, email, cf_account_id, is_active, enabled_features,
              available_features, plan, has_credentials, created_at, updated_at
         FROM cloudflare_account`,
      `DROP TABLE cloudflare_account`,
      `ALTER TABLE cloudflare_account_v577 RENAME TO cloudflare_account`,
      `CREATE INDEX IF NOT EXISTS idx_cloudflare_account_user
        ON cloudflare_account(user_id, created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS cloudflare_oauth_state (
        user_id TEXT NOT NULL,
        state_hash TEXT NOT NULL,
        verifier_ciphertext TEXT NOT NULL,
        redirect_to TEXT NOT NULL,
        scopes TEXT NOT NULL DEFAULT '',
        expires_at INTEGER NOT NULL,
        used_at INTEGER,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, state_hash)
      )`,
    ],
  },
  {
    // The moment a trashed Cloudflare account may be purged, recorded when the delete happens so the
    // minute cron sweep does not have to recompute it; rows written before this version keep NULL and
    // the purge queries fall back to `deleted_at + grace`.
    version: 578,
    skipIfColumnExists: { table: 'cloudflare_account_trash', column: 'purge_after' },
    statements: [`ALTER TABLE cloudflare_account_trash ADD COLUMN purge_after INTEGER`],
  },
]
