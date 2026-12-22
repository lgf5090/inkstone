

import { IMGBED_SHARE_TOKEN_STATEMENTS, IMGBED_DAV_SCHEMA_STATEMENTS } from '../imgbed/schema'
import { NAV_ICON_DELETION_STATEMENTS } from '../nav/schema'
import { WEBSSH_SECRET_LIFECYCLE_STATEMENTS } from '../webssh/schema'
import type { SchemaMigration } from './schema-types'

// Frozen 6a migration shape; current album tables are created by IMGBED_ALBUM_SCHEMA_STATEMENTS.
const IMGBED_ALBUM_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS imgbed_albums (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    share_token_hash TEXT UNIQUE,
    share_password_hash TEXT NOT NULL DEFAULT '',
    share_expires_at INTEGER,
    share_revoked_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_imgbed_albums_updated
     ON imgbed_albums(updated_at DESC, id)`,
]
const IMGBED_ALBUM_FILE_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS imgbed_album_files (
    album_id TEXT NOT NULL REFERENCES imgbed_albums(id) ON DELETE CASCADE,
    file_id TEXT NOT NULL REFERENCES imgbed_files(id) ON DELETE CASCADE ON UPDATE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (album_id, file_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_imgbed_album_files_file
     ON imgbed_album_files(file_id, album_id)`,
]

export const SCHEMA_MIGRATIONS_6_A: readonly SchemaMigration[] = [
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
  }
]
