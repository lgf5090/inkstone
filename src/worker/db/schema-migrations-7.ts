import type { SchemaMigration } from './schema-types'

export const SCHEMA_MIGRATIONS_7: readonly SchemaMigration[] = [
  {
    version: 643,
    statements: [
      "INSERT OR IGNORE INTO music_track_lyric (user_id, track_id, lrc, tlyric, yrc, roma, source, synced, embedded_backup_json, locked, revision, updated_at)\nSELECT t.user_id, t.id, ml.lrc, ml.tlyric, ml.yrc, ml.roma, ml.source, 1,\n  CASE WHEN ml.source = 'embedded' AND (ml.lrc <> '' OR ml.tlyric <> '') THEN json_object('lrc', ml.lrc, 'tlyric', ml.tlyric, 'yrc', ml.yrc, 'roma', ml.roma) ELSE '{}' END,\n  CASE WHEN ml.source = 'manual' THEN 1 ELSE 0 END,\n  1, ml.fetched_at\nFROM music_lyric ml\nJOIN music_track t ON t.user_id = ml.user_id AND (ml.track_key = t.provider || ':' || t.provider_id OR (t.provider = 'upload' AND ml.track_key = 'upload:' || t.id))\nWHERE ml.source IN ('manual', 'embedded')",
    ],
  },
  {
    version: 644,
    statements: [
      "ALTER TABLE music_playlist ADD COLUMN share_expires_at INTEGER",
    ],
    skipIfColumnExists: { table: "music_playlist", column: "share_expires_at" },
  },
  {
    version: 645,
    statements: [
      "ALTER TABLE music_playlist ADD COLUMN share_version INTEGER NOT NULL DEFAULT 1",
    ],
    skipIfColumnExists: { table: "music_playlist", column: "share_version" },
  },
  {
    version: 646,
    statements: [
      "ALTER TABLE music_track ADD COLUMN album_artist TEXT NOT NULL DEFAULT ''",
    ],
    skipIfColumnExists: { table: "music_track", column: "album_artist" },
  },
  {
    version: 647,
    statements: [
      "ALTER TABLE music_playback_session ADD COLUMN instance_id TEXT NOT NULL DEFAULT ''",
    ],
    skipIfColumnExists: { table: "music_playback_session", column: "instance_id" },
  },
  {
    version: 648,
    statements: [
      "CREATE INDEX IF NOT EXISTS idx_music_object_list_created ON music_object(user_id, deleted_at, created_at, r2_key)",
      "CREATE INDEX IF NOT EXISTS idx_music_object_list_size ON music_object(user_id, deleted_at, size, r2_key)",
    ],
  },
  {
    version: 649,
    statements: [
      "ALTER TABLE music_track ADD COLUMN metadata_scanned_at INTEGER",
    ],
    skipIfColumnExists: { table: "music_track", column: "metadata_scanned_at" },
  },
  {
    version: 650,
    statements: [
      "ALTER TABLE music_track ADD COLUMN metadata_scan_error TEXT NOT NULL DEFAULT ''",
    ],
    skipIfColumnExists: { table: "music_track", column: "metadata_scan_error" },
  },
  {
    version: 651,
    statements: [
      "ALTER TABLE music_track ADD COLUMN genre TEXT NOT NULL DEFAULT ''",
    ],
    skipIfColumnExists: { table: "music_track", column: "genre" },
  },
  {
    version: 652,
    statements: [
      "ALTER TABLE music_track ADD COLUMN year INTEGER",
    ],
    skipIfColumnExists: { table: "music_track", column: "year" },
  },
  {
    version: 653,
    statements: [
      "ALTER TABLE music_history ADD COLUMN timezone_offset INTEGER NOT NULL DEFAULT 0",
    ],
    skipIfColumnExists: { table: "music_history", column: "timezone_offset" },
  },
  {
    version: 654,
    statements: [
      "ALTER TABLE music_upload ADD COLUMN sha256 TEXT NOT NULL DEFAULT ''",
    ],
    skipIfColumnExists: { table: "music_upload", column: "sha256" },
  },
  {
    version: 655,
    statements: [
      "ALTER TABLE music_track ADD COLUMN disc_no INTEGER",
    ],
    skipIfColumnExists: { table: "music_track", column: "disc_no" },
  },
  {
    version: 656,
    statements: [
      "ALTER TABLE music_track ADD COLUMN track_no INTEGER",
    ],
    skipIfColumnExists: { table: "music_track", column: "track_no" },
  },
  {
    version: 657,
    statements: [
      "ALTER TABLE music_track ADD COLUMN composer TEXT NOT NULL DEFAULT ''",
    ],
    skipIfColumnExists: { table: "music_track", column: "composer" },
  },
  {
    version: 658,
    statements: [
      "ALTER TABLE music_track ADD COLUMN rating INTEGER",
    ],
    skipIfColumnExists: { table: "music_track", column: "rating" },
  },
  {
    version: 659,
    statements: [
      "ALTER TABLE music_playlist ADD COLUMN tags TEXT NOT NULL DEFAULT ''",
    ],
    skipIfColumnExists: { table: "music_playlist", column: "tags" },
  },
  {
    version: 660,
    statements: [
      "ALTER TABLE music_playback_session ADD COLUMN takeover_by_instance_id TEXT NOT NULL DEFAULT ''",
    ],
    skipIfColumnExists: { table: "music_playback_session", column: "takeover_by_instance_id" },
  },
  {
    version: 661,
    statements: [
      "CREATE TABLE IF NOT EXISTS music_track_variant (user_id TEXT NOT NULL, track_id TEXT NOT NULL, kind TEXT NOT NULL, quality TEXT NOT NULL DEFAULT '', target_track_id TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'ready', format TEXT NOT NULL DEFAULT '', r2_key TEXT NOT NULL DEFAULT '', size INTEGER, error TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (user_id, track_id, kind, quality))",
      "CREATE INDEX IF NOT EXISTS idx_music_track_variant_user ON music_track_variant(user_id, track_id)",
    ],
  },
  {
    version: 662,
    statements: [
      "ALTER TABLE music_playlist ADD COLUMN share_mode TEXT NOT NULL DEFAULT 'catalog'",
    ],
    skipIfColumnExists: { table: "music_playlist", column: "share_mode" },
  },
  {
    version: 663,
    statements: [
      "ALTER TABLE music_track ADD COLUMN search_pinyin TEXT NOT NULL DEFAULT ''",
      "CREATE INDEX IF NOT EXISTS idx_music_track_search_pinyin ON music_track(user_id, search_pinyin)",
    ],
    skipIfColumnExists: { table: "music_track", column: "search_pinyin" },
  },
  {
    version: 664,
    statements: [
      "ALTER TABLE music_podcast_progress ADD COLUMN track_snapshot TEXT NOT NULL DEFAULT ''",
    ],
    skipIfColumnExists: { table: "music_podcast_progress", column: "track_snapshot" },
  },
  {
    version: 665,
    statements: [
      "CREATE TABLE IF NOT EXISTS music_podcast_later (user_id TEXT NOT NULL, program_id TEXT NOT NULL, track_snapshot TEXT NOT NULL, added_at INTEGER NOT NULL, PRIMARY KEY (user_id, program_id))",
      "CREATE INDEX IF NOT EXISTS idx_music_podcast_later_added ON music_podcast_later(user_id, added_at DESC)",
    ],
  },
  {
    version: 666,
    statements: [
      "CREATE TABLE IF NOT EXISTS music_subsonic_token (user_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, secret_ciphertext TEXT NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, id))",
      "CREATE TABLE IF NOT EXISTS music_subsonic_play_queue (user_id TEXT NOT NULL, current_track_id TEXT, position_ms INTEGER NOT NULL DEFAULT 0, entry_ids_json TEXT NOT NULL DEFAULT '[]', changed_at INTEGER NOT NULL, PRIMARY KEY (user_id))",
    ],
  },
  {
    version: 667,
    statements: [
      "ALTER TABLE music_upload ADD COLUMN client_token TEXT NOT NULL DEFAULT ''",
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_music_upload_client_token ON music_upload(user_id, client_token) WHERE client_token <> ''",
    ],
    skipIfColumnExists: { table: "music_upload", column: "client_token" },
  },
  {
    version: 668,
    statements: [
      "ALTER TABLE music_playback_session ADD COLUMN takeover_at INTEGER NOT NULL DEFAULT 0",
    ],
    skipIfColumnExists: { table: "music_playback_session", column: "takeover_at" },
  },
  {
    version: 669,
    statements: [
      "ALTER TABLE music_playlist ADD COLUMN share_password_hash TEXT NOT NULL DEFAULT ''",
    ],
    skipIfColumnExists: { table: "music_playlist", column: "share_password_hash" },
  },
  {
    version: 670,
    statements: [
      "ALTER TABLE music_track ADD COLUMN search_initials TEXT NOT NULL DEFAULT ''",
      "CREATE INDEX IF NOT EXISTS idx_music_track_search_initials ON music_track(user_id, search_initials)",
    ],
    skipIfColumnExists: { table: "music_track", column: "search_initials" },
  },
]
