import { CLOUDDRIVE_FTS_SCHEMA_STATEMENTS } from '../clouddrive/schema'

import { PROJECT_REMINDER_SCHEMA_STATEMENTS, PROJECT_REMINDER_BACKFILL_STATEMENT, PROJECT_REMINDER_PENDING_INDEX_STATEMENT, PROJECT_NATIVE_INTEGRATION_SCHEMA_STATEMENTS, PROJECT_CALENDAR_LINK_SCHEMA_STATEMENTS, PROJECT_NOTE_LINK_SCHEMA_STATEMENTS, PROJECT_GUEST_SCHEMA_STATEMENTS, PROJECT_VERSION_SCHEMA_STATEMENTS, PROJECT_AUDIT_SCHEMA_STATEMENTS, PROJECT_PRESENCE_SCHEMA_STATEMENTS, PROJECT_SEARCH_SCHEMA_STATEMENTS, PROJECT_SEARCH_BACKFILL_STATEMENTS } from '../project/schema'
import { READER_STORAGE_DELETION_TABLE, READER_SYNC_VERSION_TABLE, READER_UPLOAD_RESERVATION_TABLE } from './reader-schema'
import { RSS_ARTICLE_STATEMENTS, RSS_ARTICLE_WEBHOOK_TRIGGER, RSS_READING_ENTRY_STATEMENTS, RSS_RULE_STATEMENTS, RSS_USER_DELETE_TRIGGER } from './schema-fragments'
import type { SchemaMigration } from './schema-types'

export const SCHEMA_MIGRATIONS_5_B: readonly SchemaMigration[] = [
{
    // Backfill once; later isolate boots create the table and triggers without rebuilding the index.
    version: 431,
    statements: [
      ...CLOUDDRIVE_FTS_SCHEMA_STATEMENTS,
      `INSERT INTO CloudDrive_files_fts(CloudDrive_files_fts) VALUES('rebuild')`,
    ],
  },
  {
    version: 432,
    skipIfColumnExists: { table: 'CloudDrive_upload_sessions', column: 'sha256' },
    statements: [`ALTER TABLE CloudDrive_upload_sessions ADD COLUMN sha256 TEXT`],
  },
  {
    version: 433,
    skipIfColumnExists: { table: 'CloudDrive_meta', column: 'vault' },
    statements: [`ALTER TABLE CloudDrive_meta ADD COLUMN vault INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 434,
    skipIfColumnExists: { table: 'todos_tasks', column: 'due_all_day' },
    statements: [
      `ALTER TABLE todos_tasks ADD COLUMN due_all_day INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 435,
    skipIfColumnExists: { table: 'todos_tasks', column: 'due_on' },
    statements: [
      `ALTER TABLE todos_tasks ADD COLUMN due_on TEXT`,
    ],
  },
  {
    version: 436,
    skipIfColumnExists: { table: 'calendar_reminder_snoozes', column: 'occurrence_start_ms' },
    statements: [
      `ALTER TABLE calendar_reminder_snoozes ADD COLUMN occurrence_start_ms INTEGER`,
    ],
  },
  {
    version: 437,
    statements: [
      `INSERT INTO calendar_events_fts(calendar_events_fts) VALUES ('rebuild')`,
    ],
  },
  {
    // Provider delta cursors belong to the mapped calendar, not event metadata. Existing rows start
    // with a full sync; fresh databases already carry the column and skip the ALTER.
    version: 438,
    skipIfColumnExists: { table: 'calendar_provider_calendars', column: 'sync_token' },
    statements: [`ALTER TABLE calendar_provider_calendars ADD COLUMN sync_token TEXT`],
  },
  {
    // The attendee table is authoritative. Backfill only rows that never had table guests, then
    // remove the legacy JSON copy. The marker makes an intentionally empty guest list permanent if a
    // database is restored without this migration's ledger entry.
    version: 439,
    statements: [
      `INSERT OR IGNORE INTO calendar_event_attendees (user_id, event_id, email, name, status, created_at)
       SELECT user_id, event_id, email, name, status, created_at FROM (
         SELECT e.user_id, e.id AS event_id,
                lower(trim(json_extract(guest.value, '$.email'))) AS email,
                substr(trim(COALESCE(json_extract(guest.value, '$.name'), '')), 1, 120) AS name,
                CASE WHEN lower(trim(json_extract(guest.value, '$.status')))
                       IN ('needs-action', 'accepted', 'tentative', 'declined')
                     THEN lower(trim(json_extract(guest.value, '$.status')))
                     ELSE 'needs-action' END AS status,
                e.created_at + guest.key AS created_at,
                ROW_NUMBER() OVER (
                  PARTITION BY e.user_id, e.id, lower(trim(json_extract(guest.value, '$.email')))
                  ORDER BY guest.key
                ) AS duplicate_rank
           FROM calendar_events e
           JOIN json_each(CASE WHEN json_valid(e.meta_json) THEN e.meta_json ELSE '{}' END, '$.attendees') guest
          WHERE json_type(CASE WHEN json_valid(e.meta_json) THEN e.meta_json ELSE '{}' END, '$.attendees') = 'array'
            AND NOT EXISTS (SELECT 1 FROM app_meta WHERE key = 'calendar-attendees-v1')
            AND NOT EXISTS (
              SELECT 1 FROM calendar_event_attendees a WHERE a.user_id = e.user_id AND a.event_id = e.id
            )
       ) normalized
        WHERE duplicate_rank = 1 AND length(email) BETWEEN 3 AND 254
          AND length(email) - length(replace(email, '@', '')) = 1
          AND instr(email, '@') > 1
          AND instr(substr(email, instr(email, '@') + 1), '.') > 1
          AND instr(email, ' ') = 0 AND instr(email, ',') = 0 AND instr(email, ';') = 0`,
      `UPDATE calendar_events
          SET meta_json = json_remove(meta_json, '$.attendees')
        WHERE json_valid(meta_json) AND json_type(meta_json, '$.attendees') IS NOT NULL`,
      `INSERT OR IGNORE INTO app_meta (key, value) VALUES ('calendar-attendees-v1', '1')`,
    ],
  },
  {
    version: 440,
    skipIfColumnExists: { table: 'sub_payment', column: 'period_count' },
    statements: [`ALTER TABLE sub_payment ADD COLUMN period_count INTEGER NOT NULL DEFAULT 1`],
  },
  {
    version: 441,
    statements: [
      `CREATE TABLE IF NOT EXISTS sub_restore_stage (
        user_id TEXT NOT NULL,
        restore_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        id TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, restore_id, kind, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sub_restore_stage_cleanup ON sub_restore_stage(created_at)`,
    ],
  },
  {
    version: 442,
    skipIfColumnExists: { table: 'sub_settings', column: 'calendar_token_hash' },
    statements: [`ALTER TABLE sub_settings ADD COLUMN calendar_token_hash TEXT NOT NULL DEFAULT ''`],
  },
  {
    version: 443,
    skipIfColumnExists: { table: 'sub_settings', column: 'calendar_token_hint' },
    statements: [`ALTER TABLE sub_settings ADD COLUMN calendar_token_hint TEXT NOT NULL DEFAULT ''`],
  },
  {
    version: 444,
    statements: [`CREATE INDEX IF NOT EXISTS idx_sub_rule_due ON sub_reminder_rule(user_id, subscription_id, enabled, kind, value, unit)`],
  },
  {
    version: 445,
    skipIfColumnExists: { table: 'sub_item', column: 'payment_method' },
    statements: [`ALTER TABLE sub_item ADD COLUMN payment_method TEXT NOT NULL DEFAULT ''`],
  },
  {
    version: 446,
    skipIfColumnExists: { table: 'sub_item', column: 'management_url' },
    statements: [`ALTER TABLE sub_item ADD COLUMN management_url TEXT NOT NULL DEFAULT ''`],
  },
  {
    version: 447,
    skipIfColumnExists: { table: 'sub_item', column: 'paused_until' },
    statements: [`ALTER TABLE sub_item ADD COLUMN paused_until INTEGER`],
  },
  {
    version: 448,
    skipIfColumnExists: { table: 'sub_item', column: 'fixed_term' },
    statements: [`ALTER TABLE sub_item ADD COLUMN fixed_term INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 449,
    skipIfColumnExists: { table: 'sub_item', column: 'intro_price' },
    statements: [`ALTER TABLE sub_item ADD COLUMN intro_price REAL`],
  },
  {
    version: 450,
    skipIfColumnExists: { table: 'sub_settings', column: 'digest' },
    statements: [`ALTER TABLE sub_settings ADD COLUMN digest TEXT NOT NULL DEFAULT 'off'`],
  },
  {
    version: 451,
    skipIfColumnExists: { table: 'sub_settings', column: 'digest_hour' },
    statements: [`ALTER TABLE sub_settings ADD COLUMN digest_hour INTEGER NOT NULL DEFAULT 8`],
  },
  {
    version: 452,
    skipIfColumnExists: { table: 'sub_settings', column: 'next_digest_at' },
    statements: [`ALTER TABLE sub_settings ADD COLUMN next_digest_at INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 453,
    statements: [`CREATE INDEX IF NOT EXISTS idx_sub_settings_digest_due ON sub_settings(digest, next_digest_at)`],
  },
  {
    version: 454,
    statements: [...PROJECT_REMINDER_SCHEMA_STATEMENTS, PROJECT_REMINDER_BACKFILL_STATEMENT],
  },
  {
    version: 455,
    skipIfColumnExists: { table: 'project_cards', column: 'recurrence_source_id' },
    statements: [
      'ALTER TABLE project_cards ADD COLUMN recurrence_source_id TEXT',
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_project_cards_recurrence_source
         ON project_cards(recurrence_source_id) WHERE recurrence_source_id IS NOT NULL AND recurrence_source_id <> ''`,
    ],
  },
  {
    version: 456,
    statements: [
      `UPDATE project_time_entries SET ended_at = started_at
       WHERE ended_at IS NULL AND id NOT IN (
         SELECT id FROM (
           SELECT id, ROW_NUMBER() OVER (PARTITION BY card_id, user_id ORDER BY started_at DESC, id DESC) AS position
           FROM project_time_entries WHERE ended_at IS NULL
         ) WHERE position = 1
       )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_project_time_running
         ON project_time_entries(card_id, user_id) WHERE ended_at IS NULL`,
    ],
  },
  {
    version: 457,
    skipIfColumnExists: { table: 'project_cards', column: 'content_order_revision' },
    statements: ['ALTER TABLE project_cards ADD COLUMN content_order_revision INTEGER NOT NULL DEFAULT 0'],
  },
  {
    version: 458,
    skipIfColumnExists: { table: 'project_webhook_deliveries', column: 'message_id' },
    statements: ['ALTER TABLE project_webhook_deliveries ADD COLUMN message_id TEXT NOT NULL DEFAULT \'\''],
  },
  {
    version: 459,
    skipIfColumnExists: { table: 'project_webhook_deliveries', column: 'claim_token' },
    statements: ['ALTER TABLE project_webhook_deliveries ADD COLUMN claim_token TEXT NOT NULL DEFAULT \'\''],
  },
  {
    version: 460,
    skipIfColumnExists: { table: 'project_webhook_deliveries', column: 'lease_until' },
    statements: ['ALTER TABLE project_webhook_deliveries ADD COLUMN lease_until INTEGER NOT NULL DEFAULT 0'],
  },
  {
    version: 461,
    statements: [PROJECT_REMINDER_PENDING_INDEX_STATEMENT],
  },
  {
    version: 462,
    statements: [...PROJECT_SEARCH_SCHEMA_STATEMENTS, ...PROJECT_SEARCH_BACKFILL_STATEMENTS],
  },
  {
    version: 463,
    statements: [...PROJECT_PRESENCE_SCHEMA_STATEMENTS],
  },
  {
    version: 464,
    statements: [...PROJECT_AUDIT_SCHEMA_STATEMENTS],
  },
  {
    version: 465,
    statements: [...PROJECT_VERSION_SCHEMA_STATEMENTS],
  },
  {
    version: 466,
    skipIfColumnExists: { table: 'project_shares', column: 'intake_config' },
    statements: [`ALTER TABLE project_shares ADD COLUMN intake_config TEXT NOT NULL DEFAULT '{"enabled":false,"title":"","propertyIds":[],"requiredPropertyIds":[]}'`],
  },
  {
    version: 467,
    statements: [...PROJECT_GUEST_SCHEMA_STATEMENTS],
  },
  {
    version: 468,
    statements: [...PROJECT_NOTE_LINK_SCHEMA_STATEMENTS],
  },
  {
    version: 469,
    statements: [...PROJECT_CALENDAR_LINK_SCHEMA_STATEMENTS],
  },
  {
    version: 470,
    statements: [...PROJECT_NATIVE_INTEGRATION_SCHEMA_STATEMENTS],
  },
  {
    version: 471,
    skipIfColumnExists: { table: 'rss_feed', column: 'title_locked' },
    statements: [`ALTER TABLE rss_feed ADD COLUMN title_locked INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 472,
    statements: [
      ...RSS_READING_ENTRY_STATEMENTS,
      `INSERT OR IGNORE INTO rss_reading_entry
         (user_id, feed_id, entry_id, title, link, author, content, summary, published_ts, image_url, audio_url, captured_at)
       SELECT r.user_id, feed.key,
              json_extract(entry.value, '$.id'),
              COALESCE(json_extract(entry.value, '$.title'), ''),
              COALESCE(json_extract(entry.value, '$.link'), ''),
              COALESCE(json_extract(entry.value, '$.author'), ''),
              COALESCE(json_extract(entry.value, '$.content'), ''),
              COALESCE(json_extract(entry.value, '$.summary'), ''),
              json_extract(entry.value, '$.publishedTs'),
              COALESCE(json_extract(entry.value, '$.imageUrl'), ''),
              COALESCE(json_extract(entry.value, '$.audioUrl'), ''),
              COALESCE(json_extract(feed.value, '$.capturedAt'), r.captured_at)
         FROM rss_reading r
         JOIN json_each(CASE WHEN json_valid(r.snapshot) THEN r.snapshot ELSE '{}' END, '$.feeds') feed
         JOIN json_each(CASE WHEN json_valid(feed.value) THEN feed.value ELSE '{}' END, '$.entries') entry
        WHERE length(COALESCE(json_extract(entry.value, '$.id'), '')) > 0`,
      `DELETE FROM rss_reading_entry
        WHERE rowid IN (
          SELECT rowid FROM (
            SELECT rowid,
                   ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY published_ts DESC, captured_at DESC, entry_id) AS rank,
                   SUM(length(content) + length(summary) + length(title)) OVER
                     (PARTITION BY user_id ORDER BY published_ts DESC, captured_at DESC, entry_id ROWS UNBOUNDED PRECEDING) AS chars
              FROM rss_reading_entry
          ) WHERE rank > 180 OR chars > 600000
        )`,
      `DROP TABLE IF EXISTS rss_reading`,
    ],
  },
  {
    version: 473,
    skipIfColumnExists: { table: 'rss_feed', column: 'read_before' },
    statements: [`ALTER TABLE rss_feed ADD COLUMN read_before INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 474,
    statements: [RSS_USER_DELETE_TRIGGER],
  },
  {
    version: 475,
    statements: RSS_ARTICLE_STATEMENTS,
  },
  {
    version: 476,
    statements: RSS_RULE_STATEMENTS,
  },
  {
    version: 477,
    statements: [RSS_ARTICLE_WEBHOOK_TRIGGER],
  },
  {
    version: 478,
    statements: [
      `DROP TRIGGER IF EXISTS rss_article_webhook`,
      `DROP TRIGGER IF EXISTS rss_feed_user_delete`,
      `INSERT OR IGNORE INTO rss_article
         (user_id, feed_id, entry_id, title, link, author, published_ts, summary, content, image_url, audio_url, fetched_at)
       SELECT r.user_id, r.feed_id, r.entry_id, r.title, r.link, r.author, r.published_ts,
              r.summary, r.content, r.image_url, r.audio_url, r.captured_at
         FROM rss_reading_entry r
         JOIN rss_feed f ON f.user_id = r.user_id AND f.id = r.feed_id`,
      `DROP TABLE IF EXISTS rss_reading_entry`,
      RSS_ARTICLE_WEBHOOK_TRIGGER,
      RSS_USER_DELETE_TRIGGER,
    ],
  },
  {
    version: 479,
    skipIfColumnExists: { table: 'rss_article', column: 'content_released' },
    statements: [`ALTER TABLE rss_article ADD COLUMN content_released INTEGER NOT NULL DEFAULT 0`],
  },
  {
    // Reader sync merges by entity version and carries explicit deletion tombstones.
    version: 480,
    statements: [READER_SYNC_VERSION_TABLE],
  },
  {
    // Upload reservations and deletion outboxes keep R2 bytes inside the account budget until the
    // matching D1 transition has completed. Both tables are idempotent for fresh and existing databases.
    version: 481,
    statements: [READER_UPLOAD_RESERVATION_TABLE, READER_STORAGE_DELETION_TABLE],
  },
  {
    version: 482,
    skipIfColumnExists: { table: 'reader_books', column: 'content_hash' },
    statements: [`ALTER TABLE reader_books ADD COLUMN content_hash TEXT NOT NULL DEFAULT ''`],
  },
  {
    version: 483,
    skipIfColumnExists: { table: 'reader_books', column: 'metadata' },
    statements: [`ALTER TABLE reader_books ADD COLUMN metadata TEXT NOT NULL DEFAULT '{}'`],
  },
  {
    version: 484,
    skipIfColumnExists: { table: 'imgbed_files', column: 'channel_id' },
    statements: [
      `ALTER TABLE imgbed_files ADD COLUMN channel_id TEXT NOT NULL DEFAULT ''`,
      `UPDATE imgbed_files
         SET channel_id = CASE
           WHEN source = 'external' THEN 'external'
           WHEN source = 'cfr2' AND channel_name = 'R2_env' THEN 'env_cfr2_00000000000000000000'
           WHEN source = 'telegram' AND channel_name = 'Telegram_env' THEN 'env_telegram_0000000000000000'
           WHEN source = 's3' AND channel_name = 'S3_env' THEN 'env_s3_0000000000000000000000'
           WHEN source = 'discord' AND channel_name = 'Discord_env' THEN 'env_discord_00000000000000000'
           WHEN source = 'huggingface' AND channel_name = 'HuggingFace_env' THEN 'env_huggingface_00000000000'
           WHEN source = 'webdav' AND channel_name = 'WebDAV_env' THEN 'env_webdav_00000000000000000'
           ELSE COALESCE((SELECT c.id FROM imgbed_channels c WHERE c.type = imgbed_files.source AND c.name = imgbed_files.channel_name LIMIT 1), '')
         END
       WHERE channel_id = ''`,
      `CREATE INDEX IF NOT EXISTS idx_imgbed_files_channel_id ON imgbed_files(channel_id, created_at DESC)`,
    ],
  },
  {
    version: 485,
    skipIfColumnExists: { table: 'imgbed_upload_sessions', column: 'channel_id' },
    statements: [
      `ALTER TABLE imgbed_upload_sessions ADD COLUMN channel_id TEXT NOT NULL DEFAULT ''`,
      `UPDATE imgbed_upload_sessions
         SET channel_id = CASE
           WHEN channel = 'cfr2' AND channel_name = 'R2_env' THEN 'env_cfr2_00000000000000000000'
           WHEN channel = 'telegram' AND channel_name = 'Telegram_env' THEN 'env_telegram_0000000000000000'
           WHEN channel = 's3' AND channel_name = 'S3_env' THEN 'env_s3_0000000000000000000000'
           WHEN channel = 'discord' AND channel_name = 'Discord_env' THEN 'env_discord_00000000000000000'
           WHEN channel = 'huggingface' AND channel_name = 'HuggingFace_env' THEN 'env_huggingface_00000000000'
           WHEN channel = 'webdav' AND channel_name = 'WebDAV_env' THEN 'env_webdav_00000000000000000'
           ELSE COALESCE((SELECT c.id FROM imgbed_channels c WHERE c.type = imgbed_upload_sessions.channel AND c.name = imgbed_upload_sessions.channel_name LIMIT 1), '')
         END
       WHERE channel_id = ''`,
    ],
  },
  {
    version: 486,
    skipIfColumnExists: { table: 'imgbed_upload_sessions', column: 'declared_size' },
    statements: [`ALTER TABLE imgbed_upload_sessions ADD COLUMN declared_size INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 487,
    skipIfColumnExists: { table: 'imgbed_files', column: 'category' },
    statements: [
      `ALTER TABLE imgbed_files ADD COLUMN category TEXT NOT NULL DEFAULT 'other'`,
      `UPDATE imgbed_files
         SET category = CASE
           WHEN file_type LIKE 'image/%' OR lower(file_name) GLOB '*.png' OR lower(file_name) GLOB '*.jpg' OR lower(file_name) GLOB '*.jpeg' OR lower(file_name) GLOB '*.gif' OR lower(file_name) GLOB '*.webp' OR lower(file_name) GLOB '*.avif' OR lower(file_name) GLOB '*.svg' OR lower(file_name) GLOB '*.bmp' OR lower(file_name) GLOB '*.ico' OR lower(file_name) GLOB '*.tif' OR lower(file_name) GLOB '*.tiff' OR lower(file_name) GLOB '*.heic' THEN 'images'
           WHEN file_type LIKE 'video/%' OR lower(file_name) GLOB '*.mp4' OR lower(file_name) GLOB '*.webm' OR lower(file_name) GLOB '*.mov' OR lower(file_name) GLOB '*.m4v' OR lower(file_name) GLOB '*.mkv' OR lower(file_name) GLOB '*.avi' OR lower(file_name) GLOB '*.3gp' OR lower(file_name) GLOB '*.mpeg' OR lower(file_name) GLOB '*.mpg' OR lower(file_name) GLOB '*.ts' OR lower(file_name) GLOB '*.flv' OR lower(file_name) GLOB '*.wmv' OR lower(file_name) GLOB '*.rmvb' THEN 'videos'
           WHEN file_type LIKE 'audio/%' OR lower(file_name) GLOB '*.mp3' OR lower(file_name) GLOB '*.wav' OR lower(file_name) GLOB '*.flac' OR lower(file_name) GLOB '*.aac' OR lower(file_name) GLOB '*.m4a' OR lower(file_name) GLOB '*.ogg' OR lower(file_name) GLOB '*.opus' OR lower(file_name) GLOB '*.wma' OR lower(file_name) GLOB '*.ape' THEN 'audios'
           WHEN file_type LIKE 'text/%' OR lower(file_name) GLOB '*.txt' OR lower(file_name) GLOB '*.md' OR lower(file_name) GLOB '*.markdown' OR lower(file_name) GLOB '*.json' OR lower(file_name) GLOB '*.xml' OR lower(file_name) GLOB '*.yaml' OR lower(file_name) GLOB '*.yml' OR lower(file_name) GLOB '*.csv' OR lower(file_name) GLOB '*.tsv' OR lower(file_name) GLOB '*.log' OR lower(file_name) GLOB '*.ini' OR lower(file_name) GLOB '*.conf' OR lower(file_name) GLOB '*.html' OR lower(file_name) GLOB '*.htm' OR lower(file_name) GLOB '*.css' OR lower(file_name) GLOB '*.js' OR lower(file_name) GLOB '*.mjs' OR lower(file_name) GLOB '*.ts' OR lower(file_name) GLOB '*.sh' OR lower(file_name) GLOB '*.py' OR lower(file_name) GLOB '*.sql' THEN 'txt'
           WHEN lower(file_name) GLOB '*.pdf' OR lower(file_name) GLOB '*.doc' OR lower(file_name) GLOB '*.docx' OR lower(file_name) GLOB '*.odt' OR lower(file_name) GLOB '*.rtf' OR lower(file_name) GLOB '*.xls' OR lower(file_name) GLOB '*.xlsx' OR lower(file_name) GLOB '*.ods' OR lower(file_name) GLOB '*.ppt' OR lower(file_name) GLOB '*.pptx' OR lower(file_name) GLOB '*.odp' THEN 'documents'
           WHEN lower(file_name) GLOB '*.zip' OR lower(file_name) GLOB '*.rar' OR lower(file_name) GLOB '*.7z' OR lower(file_name) GLOB '*.tar' OR lower(file_name) GLOB '*.gz' OR lower(file_name) GLOB '*.tgz' OR lower(file_name) GLOB '*.bz2' OR lower(file_name) GLOB '*.xz' THEN 'archives'
           ELSE 'other'
         END
       WHERE category = 'other'`,
      `CREATE INDEX IF NOT EXISTS idx_imgbed_files_category ON imgbed_files(category, created_at DESC)`,
    ],
  },
  {
    version: 488,
    skipIfColumnMissing: { table: 'imgbed_upload_sessions', column: 'parts' },
    statements: [`ALTER TABLE imgbed_upload_sessions DROP COLUMN parts`],
  }
]
