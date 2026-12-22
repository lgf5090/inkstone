
import { EMAIL_RAW_MIME_SCHEMA_STATEMENTS } from '../email/schema'
import { PROJECT_RELATION_SCHEMA_STATEMENTS, PROJECT_AUTOMATION_SCHEMA_STATEMENTS, PROJECT_PROPERTY_CONFIG_SCHEMA_STATEMENTS, PROJECT_INTEGRATION_SCHEMA_STATEMENTS, PROJECT_SPRINT_SCHEMA_STATEMENTS, PROJECT_IDEMPOTENCY_SCHEMA_STATEMENTS } from '../project/schema'

import type { SchemaMigration } from './schema-types'

export const SCHEMA_MIGRATIONS_5_A: readonly SchemaMigration[] = [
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
  }
]
