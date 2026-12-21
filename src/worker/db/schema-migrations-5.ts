/** Schema migrations, part 5 of the append-only ledger (versions 395–488). */
import { CLOUDDRIVE_FTS_SCHEMA_STATEMENTS } from '../clouddrive/schema'
import { EMAIL_RAW_MIME_SCHEMA_STATEMENTS } from '../email/schema'
import { PROJECT_RELATION_SCHEMA_STATEMENTS, PROJECT_AUTOMATION_SCHEMA_STATEMENTS, PROJECT_PROPERTY_CONFIG_SCHEMA_STATEMENTS, PROJECT_INTEGRATION_SCHEMA_STATEMENTS, PROJECT_SPRINT_SCHEMA_STATEMENTS, PROJECT_IDEMPOTENCY_SCHEMA_STATEMENTS, PROJECT_REMINDER_SCHEMA_STATEMENTS, PROJECT_REMINDER_BACKFILL_STATEMENT, PROJECT_REMINDER_PENDING_INDEX_STATEMENT, PROJECT_NATIVE_INTEGRATION_SCHEMA_STATEMENTS, PROJECT_CALENDAR_LINK_SCHEMA_STATEMENTS, PROJECT_NOTE_LINK_SCHEMA_STATEMENTS, PROJECT_GUEST_SCHEMA_STATEMENTS, PROJECT_VERSION_SCHEMA_STATEMENTS, PROJECT_AUDIT_SCHEMA_STATEMENTS, PROJECT_PRESENCE_SCHEMA_STATEMENTS, PROJECT_SEARCH_SCHEMA_STATEMENTS, PROJECT_SEARCH_BACKFILL_STATEMENTS } from '../project/schema'
import { READER_STORAGE_DELETION_TABLE, READER_SYNC_VERSION_TABLE, READER_UPLOAD_RESERVATION_TABLE } from './reader-schema'
import { RSS_ARTICLE_STATEMENTS, RSS_ARTICLE_WEBHOOK_TRIGGER, RSS_READING_ENTRY_STATEMENTS, RSS_RULE_STATEMENTS, RSS_USER_DELETE_TRIGGER } from './schema-fragments'
import type { SchemaMigration } from './schema-types'

export const SCHEMA_MIGRATIONS_5: readonly SchemaMigration[] = [
  {
    // Relation targets, formulas and role restrictions live beside the property rather than in four
    // nullable columns that only one property type uses.
    version: 395,
    statements: PROJECT_PROPERTY_CONFIG_SCHEMA_STATEMENTS,
  },
  {
    version: 396,
    statements: ['CREATE INDEX IF NOT EXISTS idx_project_attachments_board ON project_attachments(board_id, created_at DESC)'],
  },
  {
    version: 397,
    statements: PROJECT_RELATION_SCHEMA_STATEMENTS,
  },
  {
    version: 398,
    statements: PROJECT_AUTOMATION_SCHEMA_STATEMENTS,
  },
  {
    version: 399,
    skipIfColumnExists: { table: 'project_cards', column: 'completed_at' },
    statements: ['ALTER TABLE project_cards ADD COLUMN completed_at INTEGER'],
  },
  {
    // The project FTS tables were declared but never written or read: search scans the live rows with
    // LIKE. Removing the declarations leaves old databases carrying two empty tables, so the ledger
    // spends a version dropping them rather than leaving a shape a fresh boot no longer has.
    version: 400,
    statements: [
      'DROP INDEX IF EXISTS idx_project_fts_queue_due',
      'DROP TABLE IF EXISTS project_fts_queue',
      'DROP TABLE IF EXISTS project_fts',
    ],
  },
  {
    version: 401,
    statements: PROJECT_INTEGRATION_SCHEMA_STATEMENTS,
  },
  {
    version: 402,
    statements: PROJECT_SPRINT_SCHEMA_STATEMENTS,
  },
  {
    version: 403,
    statements: PROJECT_IDEMPOTENCY_SCHEMA_STATEMENTS,
  },
  {
    // Where the answer to "does this key still work" lives: one row per key, replaced on every probe.
    // `key_id = ''` is the provider's own credential, which has no row in `chat_provider_keys`.
    version: 404,
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_provider_key_probes (
        user_id TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        key_id TEXT NOT NULL,
        outcome TEXT NOT NULL,
        reason TEXT,
        latency_ms INTEGER,
        probed_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, provider_id, key_id)
      )`,
    ],
  },
  {
    // When a refused key becomes usable again, stored rather than derived from `updated_at`: the row is
    // also touched by renames and switches, and a cooldown that a name change can extend is not a cooldown.
    version: 405,
    skipIfColumnExists: { table: 'chat_provider_keys', column: 'cooling_until' },
    statements: [
      `ALTER TABLE chat_provider_keys ADD COLUMN cooling_until INTEGER`,
    ],
  },
  {
    // A model one key cannot serve is a narrower fact than a broken key, and cooling the whole key for it
    // takes a working credential out of every other turn.
    version: 406,
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_provider_key_model_cooldowns (
        user_id TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        key_id TEXT NOT NULL,
        model TEXT NOT NULL,
        cooling_until INTEGER NOT NULL,
        PRIMARY KEY (user_id, provider_id, key_id, model)
      )`,
    ],
  },
  {
    // One provider can prefer one key for every turn: a vendor keys its prompt cache on the prefix, so
    // rotating keys per turn throws that cache away. Off by default — rotation is what spreads a limit.
    version: 407,
    skipIfColumnExists: { table: 'chat_providers', column: 'sticky' },
    statements: [
      `ALTER TABLE chat_providers ADD COLUMN sticky INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    // Attempt-level detail: the daily rollups answer "how much", never "which attempt failed and why".
    // The request body column stays null unless the reader opts in — a prompt is the reader's own writing.
    version: 408,
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_request_logs (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        at INTEGER NOT NULL,
        provider_id TEXT NOT NULL DEFAULT '',
        provider_label TEXT NOT NULL DEFAULT '',
        key_id TEXT NOT NULL DEFAULT '',
        key_label TEXT NOT NULL DEFAULT '',
        key_hint TEXT NOT NULL DEFAULT '',
        model_label TEXT NOT NULL DEFAULT '',
        operation TEXT NOT NULL DEFAULT 'chat',
        ok INTEGER NOT NULL,
        http_status INTEGER,
        error_kind TEXT,
        error_message TEXT,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cached_input_tokens INTEGER NOT NULL DEFAULT 0,
        latency_ms INTEGER,
        request_body TEXT,
        PRIMARY KEY (user_id, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_chat_request_logs_at ON chat_request_logs(user_id, at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_chat_request_logs_key ON chat_request_logs(user_id, key_id, at DESC)`,
    ],
  },
  {
    version: 409,
    skipIfColumnExists: { table: 'chat_request_logs', column: 'conversation_id' },
    statements: [`ALTER TABLE chat_request_logs ADD COLUMN conversation_id TEXT NOT NULL DEFAULT ''`],
  },
  {
    version: 410,
    skipIfColumnExists: { table: 'chat_request_logs', column: 'model_id' },
    statements: [`ALTER TABLE chat_request_logs ADD COLUMN model_id TEXT NOT NULL DEFAULT ''`],
  },
  {
    version: 411,
    skipIfColumnExists: { table: 'chat_request_logs', column: 'attempt' },
    statements: [`ALTER TABLE chat_request_logs ADD COLUMN attempt INTEGER NOT NULL DEFAULT 1`],
  },
  {
    version: 412,
    skipIfColumnExists: { table: 'chat_request_logs', column: 'note' },
    statements: [`ALTER TABLE chat_request_logs ADD COLUMN note TEXT NOT NULL DEFAULT ''`],
  },
  {
    version: 413,
    skipIfColumnExists: { table: 'chat_request_logs', column: 'starred' },
    statements: [
      `ALTER TABLE chat_request_logs ADD COLUMN starred INTEGER NOT NULL DEFAULT 0`,
      `CREATE INDEX IF NOT EXISTS idx_chat_request_logs_filter ON chat_request_logs(user_id, provider_id, ok, at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_chat_request_logs_conversation ON chat_request_logs(user_id, conversation_id, at DESC)`,
    ],
  },
  {
    // Security events outlive the general activity feed: that feed is capped at a few hundred rows, so
    // ordinary chatter can push a plaintext disclosure out of the account's own history. These rows keep
    // the session, address and agent that asked, and are never pruned by the activity sweep.
    version: 414,
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_security_audit (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        kind TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        session_id TEXT NOT NULL DEFAULT '',
        ip TEXT NOT NULL DEFAULT '',
        user_agent TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_chat_security_audit_user ON chat_security_audit(user_id, created_at DESC)`,
    ],
  },
  {
    // A reveal is redeemed once, within seconds, by the session that asked for it. The rate-limit rows
    // are shared by probe and Worker-level throttles so both read one atomic counter per window.
    version: 415,
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_reveal_tickets (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        key_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        consumed_at INTEGER,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_chat_reveal_tickets_expiry ON chat_reveal_tickets(user_id, expires_at)`,
      `CREATE TABLE IF NOT EXISTS chat_rate_limits (
        user_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        window_start INTEGER NOT NULL,
        count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, scope, window_start)
      )`,
    ],
  },
  {
    // The log table's custom sort columns had no leading index, so every "sort by provider / model /
    // status" paged read sorted the whole account. Each index starts with the tenant key and ends with
    // the default tie-breaker, so the ORDER BY in listRequestLogs can walk the index instead.
    version: 416,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_chat_request_logs_status ON chat_request_logs(user_id, ok, at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_chat_request_logs_model ON chat_request_logs(user_id, model_label, at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_chat_request_logs_key_hint ON chat_request_logs(user_id, key_hint, at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_chat_request_logs_operation ON chat_request_logs(user_id, operation, at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_chat_request_logs_attempt ON chat_request_logs(user_id, attempt, at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_chat_request_logs_latency ON chat_request_logs(user_id, latency_ms, at DESC)`,
    ],
  },
  {
    version: 417,
    statements: [
      `CREATE TABLE IF NOT EXISTS email_account_deletions (
        user_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, account_id)
      )`,
    ],
  },
  {
    version: 418,
    statements: [
      `CREATE TABLE IF NOT EXISTS email_send_budget (
        user_id TEXT NOT NULL,
        bucket TEXT NOT NULL,
        window_start INTEGER NOT NULL,
        count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, bucket)
      )`,
    ],
  },
  {
    version: 419,
    skipIfColumnExists: { table: 'email_scheduled_sends', column: 'snapshot_json' },
    statements: [`ALTER TABLE email_scheduled_sends ADD COLUMN snapshot_json TEXT`],
  },
  {
    version: 420,
    statements: EMAIL_RAW_MIME_SCHEMA_STATEMENTS,
  },
  {
    // EXPLAIN QUERY PLAN on the pre-migration shapes reports a temporary B-tree for every ordering
    // below: the old keys stopped at the timestamp, while the queries tie-break on id. Semantic
    // retrieval pages (indexed_at DESC, note_id ASC); MCP attachments page (created_at DESC, id DESC),
    // globally and within one note. The note list/folder/starred orders likewise end in id ASC.
    // Replacing the keys (rather than adding parallel names) makes the planner's existing choices
    // ordered and covering. Applied migrations above are intentionally left untouched.
    version: 421,
    statements: [
      'DROP INDEX IF EXISTS idx_notes_user_updated',
      `CREATE INDEX idx_notes_user_updated
         ON notes(user_id, deleted_at, is_archived, updated_at DESC, id ASC)`,
      'DROP INDEX IF EXISTS idx_notes_folder',
      `CREATE INDEX idx_notes_folder ON notes(user_id, folder_id, updated_at DESC, id ASC)`,
      'DROP INDEX IF EXISTS idx_notes_starred',
      `CREATE INDEX idx_notes_starred ON notes(user_id, is_starred, updated_at DESC, id ASC)`,
      'DROP INDEX IF EXISTS idx_ai_embeddings_indexed',
      `CREATE INDEX idx_ai_embeddings_indexed
         ON ai_note_embeddings(user_id, indexed_at DESC, note_id ASC)`,
      'DROP INDEX IF EXISTS idx_attachments_user',
      `CREATE INDEX idx_attachments_user ON attachments(user_id, created_at DESC, id DESC)`,
      'DROP INDEX IF EXISTS idx_attachments_note',
      `CREATE INDEX idx_attachments_note ON attachments(note_id, created_at DESC, id DESC)`,
    ],
  },
  {
    version: 422,
    statements: [
      `CREATE TABLE IF NOT EXISTS note_properties (
        user_id TEXT NOT NULL,
        note_id TEXT NOT NULL,
        key TEXT NOT NULL,
        key_key TEXT NOT NULL,
        ordinal INTEGER NOT NULL,
        kind TEXT NOT NULL,
        value_text TEXT,
        value_number REAL,
        value_boolean INTEGER,
        value_date INTEGER,
        PRIMARY KEY (user_id, note_id, key_key, ordinal)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_note_properties_lookup
         ON note_properties(user_id, key_key, value_text)`,
      `CREATE INDEX IF NOT EXISTS idx_note_properties_note ON note_properties(note_id)`,
    ],
  },
  {
    version: 423,
    skipIfColumnExists: { table: 'note_properties', column: 'is_array' },
    statements: [`ALTER TABLE note_properties ADD COLUMN is_array INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 424,
    statements: [
      `CREATE TABLE IF NOT EXISTS note_webhooks (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        title TEXT NOT NULL,
        url TEXT NOT NULL,
        secret_ciphertext TEXT NOT NULL,
        events TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id),
        UNIQUE(id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_note_webhooks_user ON note_webhooks(user_id, enabled)`,
      `CREATE TABLE IF NOT EXISTS note_webhook_deliveries (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        webhook_id TEXT NOT NULL,
        event TEXT NOT NULL,
        payload TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','delivered','failed')),
        last_error TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id),
        UNIQUE(id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_note_webhook_deliveries_due
         ON note_webhook_deliveries(status, next_attempt_at)`,
      `CREATE TRIGGER IF NOT EXISTS trg_note_webhook_insert AFTER INSERT ON notes
       WHEN NEW.deleted_at IS NULL
       BEGIN
         INSERT INTO note_webhook_deliveries
           (id, webhook_id, user_id, event, payload, attempts, next_attempt_at, status, last_error, created_at)
         SELECT 'nwd_' || lower(hex(randomblob(16))), w.id, w.user_id, 'note.created',
                json_object('id', NEW.id, 'event', 'note.created',
                  'note', json_object('id', NEW.id, 'title', NEW.title, 'folderId', NEW.folder_id,
                    'rev', NEW.rev, 'deletedAt', NEW.deleted_at),
                  'at', CAST(unixepoch() * 1000 AS INTEGER)),
                0, CAST(unixepoch() * 1000 AS INTEGER), 'pending', '', CAST(unixepoch() * 1000 AS INTEGER)
           FROM note_webhooks w
          WHERE w.user_id = NEW.user_id AND w.enabled = 1
            AND (w.events = '["*"]' OR instr(w.events, '"note.created"') > 0);
       END`,
      `CREATE TRIGGER IF NOT EXISTS trg_note_webhook_update AFTER UPDATE OF rev, deleted_at ON notes
       BEGIN
         INSERT INTO note_webhook_deliveries
           (id, webhook_id, user_id, event, payload, attempts, next_attempt_at, status, last_error, created_at)
         SELECT 'nwd_' || lower(hex(randomblob(16))), w.id, w.user_id, 'note.deleted',
                json_object('id', NEW.id, 'event', 'note.deleted',
                  'note', json_object('id', NEW.id, 'title', NEW.title, 'folderId', NEW.folder_id,
                    'rev', NEW.rev, 'deletedAt', NEW.deleted_at),
                  'at', CAST(unixepoch() * 1000 AS INTEGER)),
                0, CAST(unixepoch() * 1000 AS INTEGER), 'pending', '', CAST(unixepoch() * 1000 AS INTEGER)
           FROM note_webhooks w
          WHERE w.user_id = NEW.user_id AND w.enabled = 1
            AND OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
            AND (w.events = '["*"]' OR instr(w.events, '"note.deleted"') > 0);
         INSERT INTO note_webhook_deliveries
           (id, webhook_id, user_id, event, payload, attempts, next_attempt_at, status, last_error, created_at)
         SELECT 'nwd_' || lower(hex(randomblob(16))), w.id, w.user_id, 'note.updated',
                json_object('id', NEW.id, 'event', 'note.updated',
                  'note', json_object('id', NEW.id, 'title', NEW.title, 'folderId', NEW.folder_id,
                    'rev', NEW.rev, 'deletedAt', NEW.deleted_at),
                  'at', CAST(unixepoch() * 1000 AS INTEGER)),
                0, CAST(unixepoch() * 1000 AS INTEGER), 'pending', '', CAST(unixepoch() * 1000 AS INTEGER)
           FROM note_webhooks w
          WHERE w.user_id = NEW.user_id AND w.enabled = 1
            AND NEW.deleted_at IS NULL AND (OLD.rev <> NEW.rev OR OLD.deleted_at IS NOT NULL)
            AND (w.events = '["*"]' OR instr(w.events, '"note.updated"') > 0);
       END`,
    ],
  },
  {
    version: 425,
    statements: [
      `CREATE TABLE IF NOT EXISTS note_task_reminders (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        note_id TEXT NOT NULL,
        line_number INTEGER NOT NULL,
        title TEXT NOT NULL,
        due_day TEXT NOT NULL,
        completed INTEGER NOT NULL DEFAULT 0,
        fired_at INTEGER,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id),
        UNIQUE(id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_note_task_reminders_due
         ON note_task_reminders(user_id, fired_at, due_day)`,
    ],
  },
  {
    version: 426,
    skipIfColumnExists: { table: 'attachments', column: 'encryption' },
    statements: [
      `ALTER TABLE attachments ADD COLUMN encryption TEXT NOT NULL DEFAULT 'none'`,
    ],
  },
  {
    version: 427,
    skipIfColumnExists: { table: 'attachments', column: 'plaintext_size' },
    statements: [
      `ALTER TABLE attachments ADD COLUMN plaintext_size INTEGER`,
    ],
  },
  {
    // Before roles existed every grant could comment; preserve that capability for old rows.
    version: 428,
    skipIfColumnExists: { table: 'CloudDrive_acl', column: 'role' },
    statements: [`ALTER TABLE CloudDrive_acl ADD COLUMN role TEXT NOT NULL DEFAULT 'commenter'`],
  },
  {
    version: 429,
    skipIfColumnExists: { table: 'CloudDrive_acl', column: 'expires_at' },
    statements: [`ALTER TABLE CloudDrive_acl ADD COLUMN expires_at INTEGER`],
  },
  {
    version: 430,
    statements: [`CREATE INDEX IF NOT EXISTS idx_clouddrive_acl_expiry ON CloudDrive_acl(owner_id, expires_at)`],
  },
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
  },
]
