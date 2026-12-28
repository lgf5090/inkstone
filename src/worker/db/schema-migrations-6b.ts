import { BLOG_NEWSLETTER_INDEX_STATEMENTS, BLOG_NEWSLETTER_TABLE_STATEMENTS, BLOG_POST_SEARCH_SCHEMA_STATEMENTS, BLOG_POST_REVISION_SCHEMA_STATEMENTS, BLOG_VISIT_VISITOR_SCHEMA_STATEMENTS, BLOG_PERFORMANCE_INDEX_STATEMENTS, BLOG_ALIAS_NORMALIZATION_STATEMENTS } from '../blog/schema'
import { CHAT_ATTACHMENT_QUOTA_BYTES, CHAT_ATTACHMENT_QUOTA_COUNT } from '@shared/assistant'
import { DEVELOPMENT_GITHUB_GIST_SEARCH_COLUMN_MIGRATION, DEVELOPMENT_GITHUB_GIST_SEARCH_FTS_MIGRATION } from '../development/github/schema'
import { DEVELOPMENT_XGET_CACHE_SCHEMA_STATEMENTS, DEVELOPMENT_XGET_CACHE_CATEGORY_SCHEMA_STATEMENTS } from '../development/xget/schema'
import { IMGBED_TAG_SCHEMA_STATEMENTS, IMGBED_GUEST_CLAIM_STATEMENTS } from '../imgbed/schema'
import { SCRIPTSHUB_PUBLICATION_PATH_NOCASE_MIGRATION } from '../scriptshub/schema'
import { DEVELOPMENT_APITESTER_MOCKS_SCHEMA_STATEMENTS } from '../development/api-tester/schema'
import { NOTE_BOOKMARK_STATEMENTS, NOTE_VIEW_STATEMENTS, NOTE_WEBHOOK_INSERT_TRIGGER, NOTE_WEBHOOK_UPDATE_TRIGGER } from './schema-fragments'
import { mcpOperationNoteIdSql } from './writes'

import type { SchemaMigration } from './schema-types'

export const SCHEMA_MIGRATIONS_6_B: readonly SchemaMigration[] = [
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
  {
    // Existing tokens keep full access so a migration never silently disables automation that already
    // runs; tokens created from now on pick their scope explicitly and default to read-only.
    version: 579,
    skipIfColumnExists: { table: 'nav_api_tokens', column: 'scope' },
    statements: [
      `ALTER TABLE nav_api_tokens ADD COLUMN scope TEXT NOT NULL DEFAULT 'read_write'`,
    ],
  },
  {
// Active-session counts filter by (user_id, status); the existing user index still has to walk
    // every session a long-lived account ever opened.
    version: 580,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_webssh_sessions_user_status
         ON webssh_sessions(user_id, status)`,
    ],
  },
  {
    // Durable per-minute budgets replace isolate-local counters so rate limits hold across PoPs and
    // isolate restarts.
    version: 581,
    statements: [
      `CREATE TABLE IF NOT EXISTS webssh_rate_limits (
        key TEXT PRIMARY KEY,
        window_start INTEGER NOT NULL,
        count INTEGER NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_webssh_rate_limits_window
         ON webssh_rate_limits(window_start)`,
    ],
  },
  {
    // Staged-upload quota accounting no longer lists R2 on each upload; declared transfer sizes live
    // in D1 until the transfer completes, is cancelled, or ages out with the staging window.
    version: 582,
    statements: [
      `CREATE TABLE IF NOT EXISTS webssh_upload_transfers (
        user_id TEXT NOT NULL,
        transfer_id TEXT NOT NULL,
        size INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, transfer_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_webssh_upload_transfers_user
         ON webssh_upload_transfers(user_id, created_at)`,
    ],
  },
  {
    version: 583,
    statements: [`DROP INDEX IF EXISTS idx_youtube_videos_user_channel`],
  },
  {
    version: 584,
    skipIfColumnExists: { table: 'nav_api_tokens', column: 'expires_at' },
    statements: [`ALTER TABLE nav_api_tokens ADD COLUMN expires_at INTEGER`],
  },
  {
    version: 585,
    statements: [`DROP INDEX IF EXISTS idx_imgbed_files_type`],
  },
  {
    // The store checks publication paths with `lower(path)` while the original unique index was
    // case-sensitive, letting two rows that differ only in case coexist. Rebuild the index with
    // COLLATE NOCASE so the database enforces the same rule the store already promises.
    version: 586,
    statements: SCRIPTSHUB_PUBLICATION_PATH_NOCASE_MIGRATION,
  },
  {
    // A test now stops itself after a chosen duration; SQLite cannot alter a CHECK constraint, so the
    // runs table is rebuilt once with the widened reason list. New measurement columns arrive under
    // their own versions below, after this rebuild, so a fresh database (whose CREATE TABLE already
    // carries them) has them re-added instead of losing them here.
    version: 587,
    statements: [
      `ALTER TABLE tools_NetworkPanel_runs RENAME TO tools_NetworkPanel_runs_v587_old`,
      `CREATE TABLE tools_NetworkPanel_runs (
        id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        node_label TEXT NOT NULL,
        node_url TEXT NOT NULL,
        bytes_used INTEGER NOT NULL DEFAULT 0,
        avg_speed_bps REAL NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        threads INTEGER NOT NULL DEFAULT 1,
        stop_reason TEXT NOT NULL CHECK (stop_reason IN ('manual','data_cap','hidden','duration','failed')),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      )`,
      `INSERT INTO tools_NetworkPanel_runs
         (id, user_id, node_label, node_url, bytes_used, avg_speed_bps, duration_ms, threads, stop_reason, created_at)
       SELECT id, user_id, node_label, node_url, bytes_used, avg_speed_bps, duration_ms, threads, stop_reason, created_at
         FROM tools_NetworkPanel_runs_v587_old`,
      `DROP TABLE tools_NetworkPanel_runs_v587_old`,
      `CREATE INDEX IF NOT EXISTS idx_tools_NetworkPanel_runs_user_time
         ON tools_NetworkPanel_runs(user_id, created_at DESC, id DESC)`,
    ],
  },
  {
    // The default test length becomes a stored account preference; 15 seconds keeps a run bounded on
    // a metered connection while still long enough to reach a steady reading.
    version: 588,
    skipIfColumnExists: { table: 'tools_NetworkPanel_settings', column: 'duration_sec' },
    statements: [`ALTER TABLE tools_NetworkPanel_settings ADD COLUMN duration_sec INTEGER NOT NULL DEFAULT 15`],
  },
  {
    version: 589,
    skipIfColumnExists: { table: 'tools_NetworkPanel_settings', column: 'direction' },
    statements: [`ALTER TABLE tools_NetworkPanel_settings ADD COLUMN direction TEXT NOT NULL DEFAULT 'download'`],
  },
  {
    version: 590,
    skipIfColumnExists: { table: 'tools_NetworkPanel_runs', column: 'direction' },
    statements: [`ALTER TABLE tools_NetworkPanel_runs ADD COLUMN direction TEXT NOT NULL DEFAULT 'download'`],
  },
  {
    version: 591,
    skipIfColumnExists: { table: 'tools_NetworkPanel_runs', column: 'latency_ms' },
    statements: [`ALTER TABLE tools_NetworkPanel_runs ADD COLUMN latency_ms REAL NOT NULL DEFAULT 0`],
  },
  {
    version: 592,
    skipIfColumnExists: { table: 'tools_NetworkPanel_runs', column: 'jitter_ms' },
    statements: [`ALTER TABLE tools_NetworkPanel_runs ADD COLUMN jitter_ms REAL NOT NULL DEFAULT 0`],
  },
  {
    version: 593,
    skipIfColumnExists: { table: 'tools_NetworkPanel_runs', column: 'loaded_latency_ms' },
    statements: [`ALTER TABLE tools_NetworkPanel_runs ADD COLUMN loaded_latency_ms REAL NOT NULL DEFAULT 0`],
  },
  {
    version: 594,
    skipIfColumnExists: { table: 'tools_NetworkPanel_runs', column: 'quality_score' },
    statements: [`ALTER TABLE tools_NetworkPanel_runs ADD COLUMN quality_score INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 595,
    skipIfColumnExists: { table: 'tools_address_t_settings', column: 'include_sensitive' },
    statements: [
      `ALTER TABLE tools_address_t_settings ADD COLUMN include_sensitive INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 601,
    skipIfColumnExists: { table: 'calculator_settings', column: 'graph_trig_mode' },
    statements: [`ALTER TABLE calculator_settings ADD COLUMN graph_trig_mode TEXT NOT NULL DEFAULT 'rad'`],
  },
  {
    version: 629,
    statements: DEVELOPMENT_XGET_CACHE_CATEGORY_SCHEMA_STATEMENTS,
  },
  {
    version: 630,
    skipIfColumnExists: { table: 'development_apitester_history', column: 'pinned' },
    statements: [
      `ALTER TABLE development_apitester_history ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    // Online mock server routes and the per-workspace public token that guards them.
    version: 631,
    statements: DEVELOPMENT_APITESTER_MOCKS_SCHEMA_STATEMENTS,
  },
  {
    // Normalized URL key so duplicate checks and import dedup can seek an index instead of scanning the list.
    version: 632,
    skipIfColumnExists: { table: 'nav_links', column: 'semantic_key' },
    statements: [
      `ALTER TABLE nav_links ADD COLUMN semantic_key TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_nav_links_user_semantic ON nav_links(user_id, semantic_key)`,
      `CREATE INDEX IF NOT EXISTS idx_nav_links_user_url ON nav_links(user_id, url)`,
    ],
  },
  {
    version: 616,
    statements: [
      `CREATE TABLE IF NOT EXISTS development_database_preferences (
        user_id TEXT NOT NULL,
        preferences_json TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id)
      )`,
    ],
  },
  {
    version: 617,
    statements: [
      `CREATE TABLE IF NOT EXISTS development_database_scheduled_tasks (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        connection_id TEXT NOT NULL,
        name TEXT NOT NULL,
        sql TEXT NOT NULL,
        schedule TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        allow_write INTEGER NOT NULL DEFAULT 0 CHECK (allow_write IN (0, 1)),
        last_run_at INTEGER,
        last_status TEXT,
        last_error TEXT,
        last_duration_ms INTEGER,
        next_run_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_development_database_scheduled_tasks_due
         ON development_database_scheduled_tasks(enabled, next_run_at)`,
      `CREATE INDEX IF NOT EXISTS idx_development_database_scheduled_tasks_user
         ON development_database_scheduled_tasks(user_id, created_at DESC)`,
    ],
  },
  {
    version: 618,
    skipIfColumnExists: { table: 'development_database_query_history', column: 'rows' },
    statements: [`ALTER TABLE development_database_query_history ADD COLUMN rows INTEGER`],
  },
  {
    version: 619,
    skipIfColumnExists: { table: 'development_database_query_history', column: 'bytes' },
    statements: [`ALTER TABLE development_database_query_history ADD COLUMN bytes INTEGER`],
  },
  {
    version: 620,
    skipIfColumnExists: { table: 'music_track', column: 'fee' },
    statements: [`ALTER TABLE music_track ADD COLUMN fee INTEGER`],
  },
  {
    version: 621,
    skipIfColumnExists: { table: 'music_track', column: 'provider_meta' },
    statements: [`ALTER TABLE music_track ADD COLUMN provider_meta TEXT NOT NULL DEFAULT '{}'`],
  },
  {
    version: 633,
    statements: [
      `DROP TRIGGER IF EXISTS trg_note_webhook_insert`,
      NOTE_WEBHOOK_INSERT_TRIGGER,
      `DROP TRIGGER IF EXISTS trg_note_webhook_update`,
      NOTE_WEBHOOK_UPDATE_TRIGGER,
      `CREATE INDEX IF NOT EXISTS idx_note_webhook_deliveries_created
         ON note_webhook_deliveries(created_at)`,
    ],
  },
  {
    version: 634,
    skipIfColumnExists: { table: 'mcp_operations', column: 'note_id' },
    statements: [`ALTER TABLE mcp_operations ADD COLUMN note_id TEXT`],
  },
  {
    version: 635,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_mcp_operations_user_note
         ON mcp_operations(user_id, note_id)`,
      `CREATE INDEX IF NOT EXISTS idx_mcp_operations_user_created
         ON mcp_operations(user_id, created_at)`,
    ],
  },
  {
    version: 636,
    statements: [...NOTE_BOOKMARK_STATEMENTS],
  },
  {
    version: 637,
    statements: [...NOTE_VIEW_STATEMENTS],
  },
  {
    version: 638,
    statements: [
      `UPDATE mcp_operations SET note_id = ${mcpOperationNoteIdSql('response_json')} WHERE note_id IS NULL`,
      `DELETE FROM mcp_operations WHERE note_id IS NULL`,
      `DELETE FROM mcp_operations
        WHERE note_id IS NOT NULL AND (
          NOT EXISTS (SELECT 1 FROM notes n
            WHERE n.id = mcp_operations.note_id AND n.user_id = mcp_operations.user_id)
          OR EXISTS (SELECT 1 FROM notes n
            WHERE n.id = mcp_operations.note_id AND n.user_id = mcp_operations.user_id AND n.is_encrypted = 1)
        )`,
    ],
  },
  {
    // Logical folder and display name for cloud files; the physical R2 key stays unchanged so
    // playback URLs never break after a rename or move.
    version: 639,
    skipIfColumnExists: { table: 'music_object', column: 'display_name' },
    statements: [`ALTER TABLE music_object ADD COLUMN display_name TEXT`],
  },
  {
    version: 640,
    skipIfColumnExists: { table: 'music_object', column: 'folder_path' },
    statements: [
      `ALTER TABLE music_object ADD COLUMN folder_path TEXT NOT NULL DEFAULT ''`,
      `CREATE INDEX IF NOT EXISTS idx_music_object_folder ON music_object(user_id, folder_path, created_at DESC)`,
    ],
  },
  {
    version: 641,
    statements: [
      `CREATE TABLE IF NOT EXISTS music_r2_folder (
        user_id TEXT NOT NULL,
        path TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, path)
      )`,
    ],
  },
  {
    version: 642,
    statements: [
      'ALTER TABLE music_lyric ADD COLUMN roma TEXT NOT NULL DEFAULT \'\'',
    ],
    skipIfColumnExists: { table: 'music_lyric', column: 'roma' },
  },
]
