/** Defines the idempotent final D1 schema initialized by every Worker isolate. */
import { isValidTimeZone } from '@shared/time-zone'
import { localDate } from '@shared/assistant-time'
import type { DatabaseState, Env } from '../env'
import { getMeta, setMeta } from './metadata'
import { storedObject } from '../lib/json'
import { READER_BOOK_INDEX, READER_BOOK_TABLE, READER_SCHEMA_STATEMENTS } from './reader-schema'
import { ASSISTANT_REQUIRED_COLUMNS, ASSISTANT_REQUIRED_INDEXES, ASSISTANT_REQUIRED_TABLES, ASSISTANT_SCHEMA_STATEMENTS } from '../assistant/schema'
import { SUBSCRIPTIONS_REQUIRED_COLUMNS, SUBSCRIPTIONS_REQUIRED_INDEXES, SUBSCRIPTIONS_REQUIRED_TABLES, SUBSCRIPTIONS_SCHEMA_STATEMENTS } from '../subscriptions/schema'
import { TODOS_REQUIRED_COLUMNS, TODOS_REQUIRED_INDEXES, TODOS_REQUIRED_TABLES, TODOS_SCHEMA_STATEMENTS } from '../todos/schema'
import { MEMOS_REQUIRED_COLUMNS, MEMOS_REQUIRED_INDEXES, MEMOS_REQUIRED_TABLES, MEMOS_SCHEMA_STATEMENTS } from '../memos/schema'
import { SHARE_HUB_REQUIRED_COLUMNS, SHARE_HUB_REQUIRED_INDEXES, SHARE_HUB_REQUIRED_TABLES, SHARE_HUB_SCHEMA_STATEMENTS } from '../share/hub-schema'
import { EMAIL_REQUIRED_COLUMNS, EMAIL_REQUIRED_INDEXES, EMAIL_REQUIRED_TABLES, EMAIL_SCHEMA_STATEMENTS } from '../email/schema'
import { MUSIC_REQUIRED_COLUMNS, MUSIC_REQUIRED_INDEXES, MUSIC_REQUIRED_TABLES, MUSIC_SCHEMA_STATEMENTS } from '../music/schema'
import { INKNOTE_REQUIRED_COLUMNS, INKNOTE_REQUIRED_INDEXES, INKNOTE_REQUIRED_TABLES, INKNOTE_SCHEMA_STATEMENTS } from '../inknote/schema'
import { NAV_REQUIRED_COLUMNS, NAV_REQUIRED_INDEXES, NAV_REQUIRED_TABLES, NAV_SCHEMA_STATEMENTS } from '../nav/schema'
import { BLOG_ALL_SCHEMA_STATEMENTS, BLOG_REQUIRED_COLUMNS, BLOG_REQUIRED_INDEXES, BLOG_REQUIRED_TABLES } from '../blog/schema'
import { IMGBED_REQUIRED_COLUMNS, IMGBED_REQUIRED_INDEXES, IMGBED_REQUIRED_TABLES, IMGBED_SCHEMA_STATEMENTS } from '../imgbed/schema'
import { CLOUDFLARE_REQUIRED_COLUMNS, CLOUDFLARE_REQUIRED_INDEXES, CLOUDFLARE_REQUIRED_TABLES, CLOUDFLARE_SCHEMA_STATEMENTS } from '../cloudflare/schema'
import { AI_GATEWAY_PERSISTENCE_SCHEMA_STATEMENTS, AI_GATEWAY_ROUTING_SCHEMA_STATEMENTS, AI_GATEWAY_SCHEMA_STATEMENTS } from '../cloudflare/ai-gateway-schema'
import { YOUTUBE_REQUIRED_COLUMNS, YOUTUBE_REQUIRED_INDEXES, YOUTUBE_REQUIRED_TABLES, YOUTUBE_SCHEMA_STATEMENTS } from '../youtube/schema'
import { CLOUDDRIVE_REQUIRED_COLUMNS, CLOUDDRIVE_REQUIRED_INDEXES, CLOUDDRIVE_REQUIRED_TABLES, CLOUDDRIVE_SCHEMA_STATEMENTS } from '../clouddrive/schema'
import { WEBSSH_REQUIRED_COLUMNS, WEBSSH_REQUIRED_INDEXES, WEBSSH_REQUIRED_TABLES } from '../webssh/schema'
import { TOOLS_PASSWORD_REQUIRED_COLUMNS, TOOLS_PASSWORD_REQUIRED_INDEXES, TOOLS_PASSWORD_REQUIRED_TABLES, TOOLS_PASSWORD_SCHEMA_STATEMENTS } from '../tools/password/schema'
import { TOOLS_QRCODE_REQUIRED_COLUMNS, TOOLS_QRCODE_REQUIRED_INDEXES, TOOLS_QRCODE_REQUIRED_TABLES, TOOLS_QRCODE_SCHEMA_STATEMENTS } from '../tools/qrcode/schema'
import { TOOLS_ADDRESS_REQUIRED_COLUMNS, TOOLS_ADDRESS_REQUIRED_INDEXES, TOOLS_ADDRESS_REQUIRED_TABLES, TOOLS_ADDRESS_SCHEMA_STATEMENTS } from '../tools/address/schema'
import { TOOLS_COLOR_REQUIRED_COLUMNS, TOOLS_COLOR_REQUIRED_INDEXES, TOOLS_COLOR_REQUIRED_TABLES, TOOLS_COLOR_SCHEMA_STATEMENTS } from '../tools/color/schema'
import { TOOLS_ID_PHOTO_ORPHAN_SCHEMA_STATEMENTS, TOOLS_ID_PHOTO_REQUIRED_COLUMNS, TOOLS_ID_PHOTO_REQUIRED_INDEXES, TOOLS_ID_PHOTO_REQUIRED_TABLES, TOOLS_ID_PHOTO_SCHEMA_STATEMENTS } from '../tools/id-photo/schema'
import { TOOLS_SHORTLINKS_REQUIRED_COLUMNS, TOOLS_SHORTLINKS_REQUIRED_INDEXES, TOOLS_SHORTLINKS_REQUIRED_TABLES, TOOLS_SHORTLINKS_SCHEMA_STATEMENTS } from '../tools/shortlinks/schema'
import { TOOLS_COMPARE_REQUIRED_COLUMNS, TOOLS_COMPARE_REQUIRED_INDEXES, TOOLS_COMPARE_REQUIRED_TABLES, TOOLS_COMPARE_SCHEMA_STATEMENTS } from '../tools/compare/schema'
import { CALCULATOR_REQUIRED_COLUMNS, CALCULATOR_REQUIRED_INDEXES, CALCULATOR_REQUIRED_TABLES, CALCULATOR_SCHEMA_STATEMENTS } from '../tools/calculator/schema'
import { TOOLS_NETWORK_PANEL_REQUIRED_COLUMNS, TOOLS_NETWORK_PANEL_REQUIRED_INDEXES, TOOLS_NETWORK_PANEL_REQUIRED_TABLES, TOOLS_NETWORK_PANEL_SCHEMA_STATEMENTS } from '../tools/network-panel/schema'
import { TOOLS_PROMPT_OPTIMIZER_REQUIRED_COLUMNS, TOOLS_PROMPT_OPTIMIZER_REQUIRED_INDEXES, TOOLS_PROMPT_OPTIMIZER_REQUIRED_TABLES, TOOLS_PROMPT_OPTIMIZER_SCHEMA_STATEMENTS } from '../tools/prompt-optimizer/schema'
import { SCRIPTSHUB_REQUIRED_COLUMNS, SCRIPTSHUB_REQUIRED_INDEXES, SCRIPTSHUB_REQUIRED_TABLES, SCRIPTSHUB_SCHEMA_STATEMENTS } from '../scriptshub/schema'
import { DEVELOPMENT_DATABASE_REQUIRED_COLUMNS, DEVELOPMENT_DATABASE_REQUIRED_INDEXES, DEVELOPMENT_DATABASE_REQUIRED_TABLES, DEVELOPMENT_DATABASE_SCHEMA_STATEMENTS } from '../development/database/schema'
import { DEVELOPMENT_XGET_REQUIRED_COLUMNS, DEVELOPMENT_XGET_REQUIRED_INDEXES, DEVELOPMENT_XGET_REQUIRED_TABLES } from '../development/xget/schema'
import { DEVELOPMENT_APITESTER_REQUIRED_COLUMNS, DEVELOPMENT_APITESTER_REQUIRED_INDEXES, DEVELOPMENT_APITESTER_REQUIRED_TABLES, DEVELOPMENT_APITESTER_SCHEMA_STATEMENTS, DEVELOPMENT_APITESTER_WS_SESSION_REQUIRED_INDEXES, DEVELOPMENT_APITESTER_WS_SESSION_REQUIRED_TABLES, DEVELOPMENT_APITESTER_WS_SESSION_SCHEMA_STATEMENTS } from '../development/api-tester/schema'
import { DEVELOPMENT_GITHUB_REQUIRED_COLUMNS, DEVELOPMENT_GITHUB_REQUIRED_INDEXES, DEVELOPMENT_GITHUB_REQUIRED_TABLES, DEVELOPMENT_GITHUB_SCHEMA_STATEMENTS } from '../development/github/schema'
import { DEVELOPMENT_CERTHUB_REQUIRED_COLUMNS, DEVELOPMENT_CERTHUB_REQUIRED_INDEXES, DEVELOPMENT_CERTHUB_REQUIRED_TABLES, DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS } from '../development/certhub/schema'
import { DEVELOPMENT_ICONS_CORE_SCHEMA_STATEMENTS, DEVELOPMENT_ICONS_OUTPUTS_STATEMENTS, DEVELOPMENT_ICONS_REQUIRED_COLUMNS, DEVELOPMENT_ICONS_REQUIRED_INDEXES, DEVELOPMENT_ICONS_REQUIRED_TABLES, DEVELOPMENT_ICONS_SETTINGS_STATEMENTS } from '../development/icons/schema'
import { CALENDAR_REQUIRED_COLUMNS, CALENDAR_REQUIRED_INDEXES, CALENDAR_REQUIRED_TABLES, CALENDAR_SCHEMA_STATEMENTS } from '../calendar/schema'
import { PROJECT_AUX_SCHEMA_STATEMENTS, PROJECT_CONTENT_SCHEMA_STATEMENTS, PROJECT_CORE_SCHEMA_STATEMENTS, PROJECT_ENHANCE_SCHEMA_STATEMENTS, PROJECT_RELATION_SCHEMA_STATEMENTS, PROJECT_AUTOMATION_SCHEMA_STATEMENTS, PROJECT_TIME_SCHEMA_STATEMENTS, PROJECT_PROPERTY_CONFIG_SCHEMA_STATEMENTS, PROJECT_INTEGRATION_SCHEMA_STATEMENTS, PROJECT_SPRINT_SCHEMA_STATEMENTS, PROJECT_IDEMPOTENCY_SCHEMA_STATEMENTS, PROJECT_REMINDER_SCHEMA_STATEMENTS, PROJECT_SEARCH_SCHEMA_STATEMENTS, PROJECT_REQUIRED_COLUMNS, PROJECT_REQUIRED_INDEXES, PROJECT_REQUIRED_TABLES } from '../project/schema'
import { backfillNoteProperties } from './note-properties'
import { backfillNoteTaskReminders } from './note-task-reminders'
import type { SchemaMigration } from './schema-types'
import { SCHEMA_MIGRATIONS_1 } from './schema-migrations-1'
import { SCHEMA_MIGRATIONS_2 } from './schema-migrations-2'
import { SCHEMA_MIGRATIONS_3 } from './schema-migrations-3'
import { SCHEMA_MIGRATIONS_4 } from './schema-migrations-4'
import { SCHEMA_MIGRATIONS_5 } from './schema-migrations-5'
import { SCHEMA_MIGRATIONS_6 } from './schema-migrations-6'
import { BACKUP_ARCHIVES_INDEX, BACKUP_ARCHIVES_TABLE, REWRITE_QUEUE_INDEX, REWRITE_QUEUE_TABLE, RSS_LIBRARY_STATEMENTS } from './schema-fragments'
export { RSS_ARTICLE_WEBHOOK_TRIGGER } from './schema-fragments'
export type { SchemaMigration } from './schema-types'

export const SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    applied_at INTEGER NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    login TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    avatar_url TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'member',
    settings TEXT NOT NULL DEFAULT '{}',
    template_library TEXT,
    quickadd TEXT,
    rss TEXT,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    parent_id TEXT,
    name TEXT NOT NULL,
    icon TEXT,
    color TEXT,
    position REAL NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_folders_user ON folders(user_id, parent_id, position)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_folders_unique_sibling
     ON folders(user_id, IFNULL(parent_id, ''), lower(name)) WHERE deleted_at IS NULL`,

  `CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    folder_id TEXT,
    title TEXT NOT NULL DEFAULT '',
    title_key TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    excerpt TEXT NOT NULL DEFAULT '',
    rev INTEGER NOT NULL DEFAULT 1,
    word_count INTEGER NOT NULL DEFAULT 0,
    char_count INTEGER NOT NULL DEFAULT 0,
    is_pinned INTEGER NOT NULL DEFAULT 0,
    is_starred INTEGER NOT NULL DEFAULT 0,
    is_archived INTEGER NOT NULL DEFAULT 0,
    is_encrypted INTEGER NOT NULL DEFAULT 0,
    position REAL NOT NULL DEFAULT 0,
    content_hash TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_notes_user_updated
     ON notes(user_id, deleted_at, is_archived, updated_at DESC, id ASC)`,
  `CREATE INDEX IF NOT EXISTS idx_notes_user_pinned_updated
     ON notes(user_id, deleted_at, is_archived, is_pinned DESC, updated_at DESC, id)`,
  `CREATE INDEX IF NOT EXISTS idx_notes_folder ON notes(user_id, folder_id, updated_at DESC, id ASC)`,
  `CREATE INDEX IF NOT EXISTS idx_notes_starred ON notes(user_id, is_starred, updated_at DESC, id ASC)`,
  `CREATE INDEX IF NOT EXISTS idx_notes_trash ON notes(user_id, deleted_at)`,
  `CREATE INDEX IF NOT EXISTS idx_notes_title_key
     ON notes(user_id, title_key, deleted_at, created_at, id)`,
  `CREATE INDEX IF NOT EXISTS idx_notes_user_id ON notes(user_id, id)`,

  `CREATE TABLE IF NOT EXISTS tags (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    color TEXT,
    is_manual INTEGER NOT NULL DEFAULT 0,
    is_pinned INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_tags_unique ON tags(user_id, name)`,
  `CREATE INDEX IF NOT EXISTS idx_tags_name_nocase ON tags(user_id, name COLLATE NOCASE)`,

  `CREATE TABLE IF NOT EXISTS note_tags (
    note_id TEXT NOT NULL,
    tag_id TEXT NOT NULL,
    PRIMARY KEY (note_id, tag_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_note_tags_tag ON note_tags(tag_id)`,

  `CREATE TABLE IF NOT EXISTS note_properties (
    user_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    key TEXT NOT NULL,
    key_key TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    kind TEXT NOT NULL,
    is_array INTEGER NOT NULL DEFAULT 0,
    value_text TEXT,
    value_number REAL,
    value_boolean INTEGER,
    value_date INTEGER,
    PRIMARY KEY (user_id, note_id, key_key, ordinal)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_note_properties_lookup
     ON note_properties(user_id, key_key, value_text)`,
  `CREATE INDEX IF NOT EXISTS idx_note_properties_note ON note_properties(note_id)`,

  `CREATE TABLE IF NOT EXISTS links (
    source_note_id TEXT NOT NULL,
    target_key TEXT NOT NULL,
    target_title TEXT NOT NULL,
    target_note_id TEXT,
    user_id TEXT NOT NULL,
    PRIMARY KEY (source_note_id, target_key)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_links_target ON links(user_id, target_key)`,
  `CREATE INDEX IF NOT EXISTS idx_links_target_note ON links(target_note_id)`,
  `CREATE INDEX IF NOT EXISTS idx_links_user_target ON links(user_id, target_note_id)`,

  `CREATE TABLE IF NOT EXISTS note_versions (
    id TEXT PRIMARY KEY,
    note_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_versions_note ON note_versions(note_id, created_at DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_versions_user ON note_versions(user_id)`,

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

  `CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'notes',
    note_id TEXT,
    folder_id TEXT,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    object_key TEXT,
    width INTEGER,
    height INTEGER,
    is_starred INTEGER NOT NULL DEFAULT 0,
    is_pinned INTEGER NOT NULL DEFAULT 0,
    tags TEXT NOT NULL DEFAULT '[]',
    storage TEXT NOT NULL CHECK (storage IN ('r2', 'kv')),
    encryption TEXT NOT NULL DEFAULT 'none',
    plaintext_size INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_attachments_user ON attachments(user_id, created_at DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_attachments_user_sha ON attachments(user_id, sha256)`,
  `CREATE INDEX IF NOT EXISTS idx_attachments_note ON attachments(note_id, created_at DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_attachments_user_scope ON attachments(user_id, scope, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_attachments_user_folder ON attachments(user_id, folder_id)`,

  // The hub's own organiser stacks. Folders and tags are per scope rather than global because a
  // "Screenshots" folder in notes and one in chat are unrelated things that happen to share a name,
  // and the sidebar that draws them is the same component opened on two scopes.
  //
  // Both lead their key with user_id, which is the shape the tenancy guard asks for: an id that
  // comes from the client cannot address a row belonging to somebody else.
  `CREATE TABLE IF NOT EXISTS attachment_folders (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    scope TEXT NOT NULL,
    parent_id TEXT,
    name TEXT NOT NULL,
    icon TEXT,
    color TEXT,
    position INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_attachment_folders_user
     ON attachment_folders(user_id, scope, position)`,

  `CREATE TABLE IF NOT EXISTS attachment_tags (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    scope TEXT NOT NULL,
    name TEXT NOT NULL,
    color TEXT,
    is_pinned INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id),
    UNIQUE (user_id, scope, name)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_attachment_tags_user
     ON attachment_tags(user_id, scope, name)`,

  `CREATE TABLE IF NOT EXISTS attachment_cleanup (
    object_key TEXT PRIMARY KEY CHECK (object_key GLOB 'r2:?*' OR object_key GLOB 'kv:?*'),
    user_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_attachment_cleanup_created
     ON attachment_cleanup(created_at, object_key)`,
  `CREATE INDEX IF NOT EXISTS idx_attachment_cleanup_user
     ON attachment_cleanup(user_id, created_at, object_key)`,

  `CREATE TABLE IF NOT EXISTS import_mappings (
    user_id TEXT NOT NULL,
    entity TEXT NOT NULL CHECK (entity IN ('note', 'attachment')),
    source_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, entity, source_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_import_mappings_target
     ON import_mappings(user_id, entity, target_id)`,

  `CREATE TABLE IF NOT EXISTS backup_targets (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    type TEXT NOT NULL,
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    config TEXT NOT NULL DEFAULT '{}',
    secret TEXT,
    last_run_at INTEGER,
    last_status TEXT,
    last_error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_targets_user ON backup_targets(user_id, created_at)`,
  BACKUP_ARCHIVES_TABLE,
  BACKUP_ARCHIVES_INDEX,

  `CREATE TABLE IF NOT EXISTS backup_runs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    trigger TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    note_count INTEGER NOT NULL DEFAULT 0,
    file_count INTEGER NOT NULL DEFAULT 0,
    bytes INTEGER NOT NULL DEFAULT 0,
    detail TEXT NOT NULL DEFAULT '[]'
  )`,
  `CREATE INDEX IF NOT EXISTS idx_runs_user ON backup_runs(user_id, started_at DESC, id DESC)`,

  `CREATE TABLE IF NOT EXISTS shares (
    slug TEXT PRIMARY KEY,
    note_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    folder_id TEXT,
    tags TEXT NOT NULL DEFAULT '[]',
    password_hash TEXT,
    expires_at INTEGER,
    views INTEGER NOT NULL DEFAULT 0,
    is_enabled INTEGER NOT NULL DEFAULT 1,
    last_viewed_at INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_shares_note ON shares(note_id)`,
  `CREATE INDEX IF NOT EXISTS idx_shares_user_created ON shares(user_id, created_at DESC, slug DESC)`,
  // The hub's list is always one account's shares narrowed by a status and, from the sidebar, by a
  // folder — so the two columns every query filters on lead the index, with the listing's own order
  // last so a plain "all my links, newest first" walk needs no sort.
  `CREATE INDEX IF NOT EXISTS idx_shares_user_enabled_folder
     ON shares(user_id, is_enabled, folder_id, created_at DESC, slug DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_shares_user_expires
     ON shares(user_id, expires_at)`,

  `CREATE TABLE IF NOT EXISTS share_asset_sessions (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_share_asset_sessions_slug
     ON share_asset_sessions(slug)`,
  `CREATE INDEX IF NOT EXISTS idx_share_asset_sessions_expires
     ON share_asset_sessions(expires_at)`,

  // One row per shared note currently being presented to an audience. Keyed by slug because that is
  // all a viewer knows, and one row per share is the decision that "a share has one show at a time"
  // enforced by the schema rather than by convention. The token is stored hashed for the same reason
  // session tokens are: this row is the capability that lets a stranger read where a talk is, and a
  // leaked row must not be a leaked link. Nothing else lives here — no viewer identifiers, no per-page
  // history, no counts — and the lease in `expires_at` is what stops a forgotten show from answering
  // forever.
  `CREATE TABLE IF NOT EXISTS share_presence (
    slug TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    token_hash TEXT NOT NULL,
    slide INTEGER NOT NULL DEFAULT 0,
    page INTEGER NOT NULL DEFAULT 0,
    step INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_share_presence_user ON share_presence(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_share_presence_expiry ON share_presence(expires_at)`,

  ...SHARE_HUB_SCHEMA_STATEMENTS,


  `CREATE TABLE IF NOT EXISTS changes (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    entity TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    op TEXT NOT NULL,
    at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_changes_user ON changes(user_id, seq)`,

  `CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at)`,

  `CREATE TABLE IF NOT EXISTS login_attempts (
    key TEXT PRIMARY KEY,
    fails INTEGER NOT NULL DEFAULT 0,
    last_fail_at INTEGER NOT NULL,
    locked_until INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_login_attempts_last_fail ON login_attempts(last_fail_at)`,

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

  `CREATE TABLE IF NOT EXISTS mcp_preferences (
    user_id TEXT PRIMARY KEY,
    write_enabled INTEGER NOT NULL DEFAULT 1 CHECK (write_enabled IN (0, 1)),
    trash_enabled INTEGER NOT NULL DEFAULT 0 CHECK (trash_enabled IN (0, 1)),
    todo_read_enabled INTEGER NOT NULL DEFAULT 1,
    email_enabled INTEGER NOT NULL DEFAULT 0,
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
  `CREATE INDEX IF NOT EXISTS idx_mcp_api_keys_revoked
     ON mcp_api_keys(revoked_at)`,

  `CREATE TABLE IF NOT EXISTS ai_note_embeddings (
    user_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    model TEXT NOT NULL,
    vector BLOB NOT NULL,
    indexed_at INTEGER NOT NULL,
    norm REAL,
    PRIMARY KEY (user_id, note_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_ai_embeddings_indexed
     ON ai_note_embeddings(user_id, indexed_at DESC, note_id ASC)`,

  `CREATE TABLE IF NOT EXISTS ai_index_queue (
    user_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('embed', 'delete')),
    created_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_retry_at INTEGER,
    PRIMARY KEY (user_id, note_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_ai_index_queue_due
     ON ai_index_queue(user_id, created_at, note_id)`,

  `CREATE TABLE IF NOT EXISTS fts_index_queue (
    user_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('upsert', 'delete')),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, note_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_fts_index_queue_due
     ON fts_index_queue(user_id, created_at, note_id)`,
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

  // The rewrite queue is also migration 22 and 24, but a database whose ledger already holds those
  // numbers for other work would never get them: a required table cannot depend on a version number.
  REWRITE_QUEUE_TABLE,
  REWRITE_QUEUE_INDEX,
  ...READER_SCHEMA_STATEMENTS,

  ...RSS_LIBRARY_STATEMENTS,
  ...ASSISTANT_SCHEMA_STATEMENTS,
  ...TODOS_SCHEMA_STATEMENTS,
  ...SUBSCRIPTIONS_SCHEMA_STATEMENTS,
  ...MEMOS_SCHEMA_STATEMENTS,
  ...EMAIL_SCHEMA_STATEMENTS,
  ...MUSIC_SCHEMA_STATEMENTS,
  ...INKNOTE_SCHEMA_STATEMENTS,
  ...IMGBED_SCHEMA_STATEMENTS,
  ...NAV_SCHEMA_STATEMENTS,
  ...BLOG_ALL_SCHEMA_STATEMENTS,
  ...TOOLS_PASSWORD_SCHEMA_STATEMENTS,
  ...TOOLS_QRCODE_SCHEMA_STATEMENTS,
  ...TOOLS_ADDRESS_SCHEMA_STATEMENTS,
  ...TOOLS_COLOR_SCHEMA_STATEMENTS,
  ...TOOLS_ID_PHOTO_SCHEMA_STATEMENTS,
  ...TOOLS_ID_PHOTO_ORPHAN_SCHEMA_STATEMENTS,
  ...TOOLS_SHORTLINKS_SCHEMA_STATEMENTS,
  ...TOOLS_COMPARE_SCHEMA_STATEMENTS,
  ...TOOLS_NETWORK_PANEL_SCHEMA_STATEMENTS,
  ...TOOLS_PROMPT_OPTIMIZER_SCHEMA_STATEMENTS,
  ...CALCULATOR_SCHEMA_STATEMENTS,
  ...DEVELOPMENT_DATABASE_SCHEMA_STATEMENTS,
  ...DEVELOPMENT_APITESTER_SCHEMA_STATEMENTS,
  ...DEVELOPMENT_APITESTER_WS_SESSION_SCHEMA_STATEMENTS,
  ...DEVELOPMENT_GITHUB_SCHEMA_STATEMENTS,
  ...DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS,
  ...DEVELOPMENT_ICONS_CORE_SCHEMA_STATEMENTS,
  ...DEVELOPMENT_ICONS_SETTINGS_STATEMENTS,
  ...DEVELOPMENT_ICONS_OUTPUTS_STATEMENTS,
  ...CALENDAR_SCHEMA_STATEMENTS,
  ...CLOUDFLARE_SCHEMA_STATEMENTS,
  ...AI_GATEWAY_SCHEMA_STATEMENTS,
  ...AI_GATEWAY_PERSISTENCE_SCHEMA_STATEMENTS,
  ...AI_GATEWAY_ROUTING_SCHEMA_STATEMENTS,
  ...YOUTUBE_SCHEMA_STATEMENTS,
  ...CLOUDDRIVE_SCHEMA_STATEMENTS,
  ...SCRIPTSHUB_SCHEMA_STATEMENTS,
  ...PROJECT_CORE_SCHEMA_STATEMENTS,
  ...PROJECT_CONTENT_SCHEMA_STATEMENTS,
  ...PROJECT_AUX_SCHEMA_STATEMENTS,
  ...PROJECT_ENHANCE_SCHEMA_STATEMENTS,
  ...PROJECT_RELATION_SCHEMA_STATEMENTS,
  ...PROJECT_AUTOMATION_SCHEMA_STATEMENTS,
  ...PROJECT_TIME_SCHEMA_STATEMENTS,
  ...PROJECT_PROPERTY_CONFIG_SCHEMA_STATEMENTS,
  ...PROJECT_INTEGRATION_SCHEMA_STATEMENTS,
  ...PROJECT_SPRINT_SCHEMA_STATEMENTS,
  ...PROJECT_IDEMPOTENCY_SCHEMA_STATEMENTS,
  ...PROJECT_REMINDER_SCHEMA_STATEMENTS,
  ...PROJECT_SEARCH_SCHEMA_STATEMENTS,]

export const SCHEMA_MIGRATIONS: readonly SchemaMigration[] = [
  ...SCHEMA_MIGRATIONS_1,
  ...SCHEMA_MIGRATIONS_2,
  ...SCHEMA_MIGRATIONS_3,
  ...SCHEMA_MIGRATIONS_4,
  ...SCHEMA_MIGRATIONS_5,
  ...SCHEMA_MIGRATIONS_6,
]

const FTS_STATEMENT = `CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
  note_id,
  user_id,
  title,
  body,
  tokenize = "unicode61 remove_diacritics 2"
)`

const DATABASE_STATE_KEY = 'database-state-v1'

const TABLE_SCHEMA_STATEMENTS = SCHEMA_STATEMENTS.filter((statement) =>
  /^\s*CREATE TABLE IF NOT EXISTS/.test(statement),
)
const CALENDAR_SEARCH_SCHEMA_STATEMENTS = CALENDAR_SCHEMA_STATEMENTS.filter((statement) =>
  /CREATE VIRTUAL TABLE IF NOT EXISTS calendar_events_fts|CREATE TRIGGER IF NOT EXISTS calendar_events_fts/.test(statement),
)
const INDEX_SCHEMA_STATEMENTS = SCHEMA_STATEMENTS.filter((statement) =>
  /^\s*CREATE (?:UNIQUE )?INDEX IF NOT EXISTS/.test(statement),
)

export const REQUIRED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  app_meta: ['key', 'value'],
  schema_migrations: ['version', 'applied_at'],
  users: ['id', 'username', 'password_hash', 'login', 'name', 'avatar_url', 'role', 'settings', 'template_library', 'quickadd', 'rss', 'created_at', 'last_seen_at'],
  folders: ['id', 'user_id', 'parent_id', 'name', 'icon', 'color', 'position', 'created_at', 'updated_at', 'deleted_at'],
  notes: ['id', 'user_id', 'folder_id', 'title', 'title_key', 'content', 'excerpt', 'rev', 'word_count', 'char_count', 'is_pinned', 'is_starred', 'is_archived', 'is_encrypted', 'position', 'content_hash', 'created_at', 'updated_at', 'deleted_at'],
  tags: ['id', 'user_id', 'name', 'color', 'is_manual', 'created_at'],
  note_tags: ['note_id', 'tag_id'],
  note_properties: ['user_id', 'note_id', 'key', 'key_key', 'ordinal', 'kind', 'is_array', 'value_text', 'value_number', 'value_boolean', 'value_date'],
  links: ['source_note_id', 'target_key', 'target_title', 'target_note_id', 'user_id'],
  note_versions: ['id', 'note_id', 'user_id', 'title', 'content', 'size', 'created_at'],
  note_webhooks: ['id', 'user_id', 'title', 'url', 'secret_ciphertext', 'events', 'enabled', 'created_at', 'updated_at'],
  note_webhook_deliveries: ['id', 'webhook_id', 'user_id', 'event', 'payload', 'attempts', 'next_attempt_at', 'status', 'last_error', 'created_at'],
  note_task_reminders: ['id', 'user_id', 'note_id', 'line_number', 'title', 'due_day', 'completed', 'fired_at', 'updated_at'],
  attachments: ['id', 'user_id', 'scope', 'note_id', 'folder_id', 'filename', 'mime', 'size', 'sha256', 'object_key', 'width', 'height', 'is_starred', 'is_pinned', 'tags', 'storage', 'encryption', 'plaintext_size', 'created_at'],
  attachment_folders: ['user_id', 'id', 'scope', 'parent_id', 'name', 'icon', 'color', 'position', 'created_at', 'updated_at'],
  attachment_tags: ['user_id', 'id', 'scope', 'name', 'color', 'is_pinned', 'created_at'],
  attachment_cleanup: ['object_key', 'user_id', 'created_at'],
  import_mappings: ['user_id', 'entity', 'source_id', 'target_id', 'updated_at'],
  backup_targets: ['id', 'user_id', 'type', 'name', 'enabled', 'config', 'secret', 'last_run_at', 'last_status', 'last_error', 'created_at', 'updated_at'],
  backup_archives: ['user_id', 'target_id', 'destination', 'archive_path', 'created_at'],
  backup_runs: ['id', 'user_id', 'trigger', 'status', 'started_at', 'finished_at', 'note_count', 'file_count', 'bytes', 'detail'],
  shares: ['slug', 'note_id', 'user_id', 'folder_id', 'tags', 'password_hash', 'expires_at', 'views', 'is_enabled', 'last_viewed_at', 'created_at'],
  share_asset_sessions: ['id', 'slug', 'password_hash', 'expires_at', 'created_at'],
  changes: ['seq', 'user_id', 'entity', 'entity_id', 'op', 'at'],
  sessions: ['id', 'user_id', 'expires_at', 'created_at'],
  login_attempts: ['key', 'fails', 'last_fail_at', 'locked_until'],
  totp_credentials: ['user_id', 'secret_ciphertext', 'enabled_at', 'pending_token_hash', 'pending_session_id', 'pending_expires_at', 'recovery_generation', 'last_used_step', 'last_used_by', 'created_at', 'updated_at'],
  totp_recovery_codes: ['user_id', 'code_hash', 'generation', 'created_at', 'used_at', 'used_by'],
  totp_login_challenges: ['id', 'user_id', 'expires_at', 'claimed_by', 'created_at'],
  mcp_preferences: ['user_id', 'write_enabled', 'trash_enabled', 'todo_read_enabled', 'email_enabled', 'disabled_tools', 'updated_at'],
  mcp_operations: ['user_id', 'operation_id', 'tool', 'request_hash', 'response_json', 'created_at'],
  mcp_api_keys: ['id', 'user_id', 'name', 'key_hash', 'scopes', 'created_at', 'last_used_at', 'revoked_at'],
  ai_note_embeddings: ['user_id', 'note_id', 'model', 'vector', 'indexed_at', 'norm'],
  ai_index_queue: ['user_id', 'note_id', 'kind', 'created_at', 'attempts', 'next_retry_at'],
  fts_index_queue: ['user_id', 'note_id', 'kind', 'created_at'],
  rewrite_queue: ['user_id', 'kind', 'source_id', 'old_value', 'new_value', 'created_at', 'attempts', 'claimed_at'],
  community_templates: ['id', 'author_id', 'author_name', 'name', 'description', 'content', 'tags', 'category', 'uses', 'created_at'],
  rss_feed: ['user_id', 'id', 'url', 'title', 'site_url', 'image_url', 'group_id', 'position', 'updated_at', 'last_attempt_at', 'error', 'error_count', 'last_error_at', 'etag', 'last_modified', 'paused', 'pinned', 'title_locked', 'read_before'],
  rss_feed_tag: ['user_id', 'feed_id', 'tag'],
  rss_group: ['user_id', 'id', 'parent_id', 'name', 'position', 'collapsed', 'icon', 'color', 'created_at', 'updated_at'],
  rss_mark: ['user_id', 'kind', 'entry_id', 'value', 'at'],
  rss_state: ['user_id', 'last_channel', 'saved_at'],
  rss_article: ['user_id', 'feed_id', 'entry_id', 'title', 'link', 'author', 'published_ts', 'summary', 'content', 'content_released', 'image_url', 'audio_url', 'duration', 'episode', 'season', 'fetched_at'],
  rss_rule: ['user_id', 'id', 'feed_id', 'keyword', 'enabled', 'created_at'],
  ...ASSISTANT_REQUIRED_COLUMNS,
  ...DEVELOPMENT_CERTHUB_REQUIRED_COLUMNS,
  ...TODOS_REQUIRED_COLUMNS,
  ...SUBSCRIPTIONS_REQUIRED_COLUMNS,
  ...MEMOS_REQUIRED_COLUMNS,
  ...SHARE_HUB_REQUIRED_COLUMNS,
  ...EMAIL_REQUIRED_COLUMNS,
  ...MUSIC_REQUIRED_COLUMNS,
  ...INKNOTE_REQUIRED_COLUMNS,
  ...IMGBED_REQUIRED_COLUMNS,
  ...NAV_REQUIRED_COLUMNS,
  ...BLOG_REQUIRED_COLUMNS,
  ...TOOLS_PASSWORD_REQUIRED_COLUMNS,
  ...TOOLS_QRCODE_REQUIRED_COLUMNS,
  ...TOOLS_ADDRESS_REQUIRED_COLUMNS,
  ...TOOLS_COLOR_REQUIRED_COLUMNS,
  ...TOOLS_ID_PHOTO_REQUIRED_COLUMNS,
  ...TOOLS_SHORTLINKS_REQUIRED_COLUMNS,
  ...TOOLS_COMPARE_REQUIRED_COLUMNS,
  ...TOOLS_NETWORK_PANEL_REQUIRED_COLUMNS,
  ...TOOLS_PROMPT_OPTIMIZER_REQUIRED_COLUMNS,
  ...CALCULATOR_REQUIRED_COLUMNS,
  ...DEVELOPMENT_DATABASE_REQUIRED_COLUMNS,
  ...DEVELOPMENT_XGET_REQUIRED_COLUMNS,
  ...DEVELOPMENT_APITESTER_REQUIRED_COLUMNS,
  ...DEVELOPMENT_GITHUB_REQUIRED_COLUMNS,
  ...DEVELOPMENT_ICONS_REQUIRED_COLUMNS,
  ...CALENDAR_REQUIRED_COLUMNS,
  ...CLOUDFLARE_REQUIRED_COLUMNS,
  ...YOUTUBE_REQUIRED_COLUMNS,
  ...CLOUDDRIVE_REQUIRED_COLUMNS,
  ...WEBSSH_REQUIRED_COLUMNS,
  ...SCRIPTSHUB_REQUIRED_COLUMNS,
  ...PROJECT_REQUIRED_COLUMNS,} as const

export const REQUIRED_TABLES = [
  'app_meta',
  'schema_migrations',
  'users',
  'folders',
  'notes',
  'tags',
  'note_tags',
  'note_properties',
  'links',
  'note_versions',
  'note_webhooks',
  'note_webhook_deliveries',
  'note_task_reminders',
  'attachments',
  'attachment_folders',
  'attachment_tags',
  'attachment_cleanup',
  'import_mappings',
  'backup_targets',
  'backup_archives',
  'backup_runs',
  'shares',
  'share_asset_sessions',
  'share_presence',
  'changes',
  'sessions',
  'login_attempts',
  'totp_credentials',
  'totp_recovery_codes',
  'totp_login_challenges',
  'mcp_preferences',
  'mcp_operations',
  'mcp_api_keys',
  'ai_note_embeddings',
  'ai_index_queue',
  'fts_index_queue',
  'rewrite_queue',
  'community_templates',
  'reader_books',
  'reader_groups',
  'reader_progress',
  'reader_highlights',
  'reader_marks',
  'reader_stats',
  'reader_notes',
  'reader_meta',
  'rss_feed',
  'rss_feed_tag',
  'rss_group',
  'rss_mark',
  'rss_state',
  'rss_article',
  'rss_rule',
  ...ASSISTANT_REQUIRED_TABLES,
  ...TODOS_REQUIRED_TABLES,
  ...SUBSCRIPTIONS_REQUIRED_TABLES,
  ...MEMOS_REQUIRED_TABLES,
  ...SHARE_HUB_REQUIRED_TABLES,
  ...EMAIL_REQUIRED_TABLES,
  ...MUSIC_REQUIRED_TABLES,
  ...INKNOTE_REQUIRED_TABLES,
  ...IMGBED_REQUIRED_TABLES,
  ...NAV_REQUIRED_TABLES,
  ...BLOG_REQUIRED_TABLES,
  ...TOOLS_PASSWORD_REQUIRED_TABLES,
  ...TOOLS_QRCODE_REQUIRED_TABLES,
  ...TOOLS_ADDRESS_REQUIRED_TABLES,
  ...TOOLS_COLOR_REQUIRED_TABLES,
  ...TOOLS_ID_PHOTO_REQUIRED_TABLES,
  ...TOOLS_SHORTLINKS_REQUIRED_TABLES,
  ...TOOLS_COMPARE_REQUIRED_TABLES,
  ...TOOLS_NETWORK_PANEL_REQUIRED_TABLES,
  ...TOOLS_PROMPT_OPTIMIZER_REQUIRED_TABLES,
  ...CALCULATOR_REQUIRED_TABLES,
  ...DEVELOPMENT_DATABASE_REQUIRED_TABLES,
  ...DEVELOPMENT_XGET_REQUIRED_TABLES,
  ...DEVELOPMENT_APITESTER_REQUIRED_TABLES,
  ...DEVELOPMENT_APITESTER_WS_SESSION_REQUIRED_TABLES,
  ...DEVELOPMENT_GITHUB_REQUIRED_TABLES,
  ...DEVELOPMENT_CERTHUB_REQUIRED_TABLES,
  ...DEVELOPMENT_ICONS_REQUIRED_TABLES,
  ...CALENDAR_REQUIRED_TABLES,
  ...CLOUDFLARE_REQUIRED_TABLES,
  ...YOUTUBE_REQUIRED_TABLES,
  ...CLOUDDRIVE_REQUIRED_TABLES,
  ...WEBSSH_REQUIRED_TABLES,
  ...SCRIPTSHUB_REQUIRED_TABLES,
  ...PROJECT_REQUIRED_TABLES,] as const

export const REQUIRED_INDEXES = [
  'idx_folders_user',
  'idx_folders_unique_sibling',
  'idx_notes_user_updated',
  'idx_notes_user_pinned_updated',
  'idx_notes_folder',
  'idx_notes_starred',
  'idx_notes_trash',
  'idx_notes_title_key',
  'idx_notes_user_id',
  'idx_tags_unique',
  'idx_tags_name_nocase',
  'idx_note_tags_tag',
  'idx_note_properties_lookup',
  'idx_note_properties_note',
  'idx_links_target',
  'idx_links_target_note',
  'idx_links_user_target',
  'idx_links_user_source',
  'idx_versions_note',
  'idx_versions_user',
  'idx_note_webhooks_user',
  'idx_note_webhook_deliveries_due',
  'idx_note_task_reminders_due',
  'idx_attachments_user',
  'idx_attachments_user_sha',
  'idx_attachments_note',
  'idx_attachments_user_scope',
  'idx_attachments_user_folder',
  'idx_attachment_folders_user',
  'idx_attachment_tags_user',
  'idx_attachment_cleanup_created',
  'idx_attachment_cleanup_user',
  'idx_import_mappings_target',
  'idx_targets_user',
  'idx_reader_books_user',
  'idx_reader_groups_user',
  'idx_reader_highlights_book',
  'idx_reader_marks_book',
  'idx_backup_archives_retention',
  'idx_runs_user',
  'idx_shares_note',
  'idx_shares_user_created',
  'idx_shares_user_enabled_folder',
  'idx_shares_user_expires',
  'idx_share_asset_sessions_slug',
  'idx_share_asset_sessions_expires',
  'idx_changes_user',
  'idx_sessions_user',
  'idx_sessions_expires',
  'idx_login_attempts_last_fail',
  'idx_totp_recovery_codes_user',
  'idx_totp_challenges_user',
  'idx_totp_challenges_expires',
  'idx_mcp_operations_created',
  'idx_mcp_api_keys_user',
  'idx_mcp_api_keys_revoked',
  'idx_ai_embeddings_indexed',
  'idx_ai_index_queue_due',
  'idx_fts_index_queue_due',
  'idx_rewrite_queue_due',
  'idx_notes_user_pinned_created',
  'idx_notes_user_pinned_title',
  'idx_attachments_user_size',
  'idx_community_templates_created',
  'idx_community_templates_author',
  'idx_rss_feed_shelf',
  'idx_rss_mark_recent',
  'idx_rss_article_feed',
  'idx_rss_article_recent',
  'idx_rss_rule_feed',
  ...ASSISTANT_REQUIRED_INDEXES,
  ...TODOS_REQUIRED_INDEXES,
  ...SUBSCRIPTIONS_REQUIRED_INDEXES,
  ...MEMOS_REQUIRED_INDEXES,
  ...SHARE_HUB_REQUIRED_INDEXES,
  ...EMAIL_REQUIRED_INDEXES,
  ...MUSIC_REQUIRED_INDEXES,
  ...INKNOTE_REQUIRED_INDEXES,
  ...IMGBED_REQUIRED_INDEXES,
  ...NAV_REQUIRED_INDEXES,
  ...BLOG_REQUIRED_INDEXES,
  ...TOOLS_PASSWORD_REQUIRED_INDEXES,
  ...TOOLS_QRCODE_REQUIRED_INDEXES,
  ...TOOLS_ADDRESS_REQUIRED_INDEXES,
  ...TOOLS_COLOR_REQUIRED_INDEXES,
  ...TOOLS_ID_PHOTO_REQUIRED_INDEXES,
  ...TOOLS_SHORTLINKS_REQUIRED_INDEXES,
  ...TOOLS_COMPARE_REQUIRED_INDEXES,
  ...TOOLS_NETWORK_PANEL_REQUIRED_INDEXES,
  ...TOOLS_PROMPT_OPTIMIZER_REQUIRED_INDEXES,
  ...CALCULATOR_REQUIRED_INDEXES,
  ...DEVELOPMENT_DATABASE_REQUIRED_INDEXES,
  ...DEVELOPMENT_XGET_REQUIRED_INDEXES,
  ...DEVELOPMENT_APITESTER_REQUIRED_INDEXES,
  ...DEVELOPMENT_APITESTER_WS_SESSION_REQUIRED_INDEXES,
  ...DEVELOPMENT_GITHUB_REQUIRED_INDEXES,
  ...DEVELOPMENT_CERTHUB_REQUIRED_INDEXES,
  ...DEVELOPMENT_ICONS_REQUIRED_INDEXES,
  ...CALENDAR_REQUIRED_INDEXES,
  ...CLOUDFLARE_REQUIRED_INDEXES,
  ...YOUTUBE_REQUIRED_INDEXES,
  ...CLOUDDRIVE_REQUIRED_INDEXES,
  ...WEBSSH_REQUIRED_INDEXES,
  ...SCRIPTSHUB_REQUIRED_INDEXES,
  ...PROJECT_REQUIRED_INDEXES,] as const


const initializationCache = new WeakMap<D1Database, Promise<DatabaseState>>()

/**
 * D1 refuses a batch of more than about a hundred statements, and the schema list is now well past
 * that with the assistant's tables. Local doubles accept any size, so the ceiling only shows up on a
 * real deployment — which is why the chunking lives here rather than at each call site, and why the
 * `schema batching` block in `tests/assistant-rules.test.ts` counts the calls instead of trusting the
 * outcome.
 */
const SCHEMA_BATCH_STATEMENTS = 40

export function chunkStatements<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size))
  return out
}

async function runStatements(db: D1Database, statements: readonly string[]): Promise<void> {
  for (const group of chunkStatements(statements, SCHEMA_BATCH_STATEMENTS)) {
    await db.batch(group.map((statement) => db.prepare(statement)))
  }
}

export function initializeDatabase(env: Env): Promise<DatabaseState> {
  const existing = initializationCache.get(env.DB)
  if (existing) return existing

  const pending = createSchema(env.DB).catch((error) => {
    initializationCache.delete(env.DB)
    throw error
  })
  initializationCache.set(env.DB, pending)
  return pending
}

async function createSchema(db: D1Database): Promise<DatabaseState> {
  const stored = await readStoredDatabaseState(db)
  if (stored) return stored

  const initialized = await db
    .prepare(`SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'users'`)
    .first<{ present: number }>()
  if (!initialized) {
    await runStatements(db, SCHEMA_STATEMENTS)
  } else {
    // Existing installations must converge additively. CREATE IF NOT EXISTS
    // never rewrites user data; running table creation before indexes also
    // lets a partially initialized database recover missing feature tables.
    await runStatements(db, TABLE_SCHEMA_STATEMENTS)
    await runStatements(db, CALENDAR_SEARCH_SCHEMA_STATEMENTS)
  }
  // Ahead of the migrations, and that order is load-bearing: migration 155 drops the two columns this
  // reads, so a boot that ran the migrations first would delete a pending reminder out of the only place
  // an older account had ever written one. Nothing here needs a migration's output — `todos_reminders` is
  // a declared table created by the statements just above, and the pair it empties has been on the task
  // table since before any version number was spent on it.
  await migrateTaskReminders(db)
  await applyMigrations(db)
  await dropMemosSearchCopyColumn(db)
  await backfillNoteProperties(db)
  await backfillNoteTaskReminders(db)
  await repairReaderBookTenantKey(db)
  await migrateTaskTable(db)
  await migrateTodoDayColumns(db)
  // The event backfill asks "does this task have a birth/completion yet" once per task, and without
  // `idx_todos_task_events_task` each answer walks the whole history. On a shelf of ten thousand
  // rows that turns the boot into minutes, so the indexes have to be in place before the probe, not
  // after it. Nothing here is reordered across the tables and migrations it reads: this is still
  // after `applyMigrations`, and the repair functions above never need an index they create.
  if (initialized) {
    await runStatements(db, INDEX_SCHEMA_STATEMENTS)
  }
  await migrateTaskEvents(db)
  await assertFinalSchema(db)

  let state: DatabaseState
  try {
    await db.prepare(FTS_STATEMENT).run()
    await upgradeFtsIdentifiers(db)
    state = { ftsEnabled: true }
  } catch (error) {
    console.warn(
      '[inkstone] Full-text index initialization or upgrade failed; search will use LIKE:',
      error instanceof Error ? error.message : error,
    )
    state = { ftsEnabled: false }
  }
  await setMeta(db, DATABASE_STATE_KEY, JSON.stringify({
    schema: schemaFingerprint(),
    ftsEnabled: state.ftsEnabled,
  }))
  return state
}

async function dropMemosSearchCopyColumn(db: D1Database): Promise<void> {
  const { results } = await db.prepare('PRAGMA table_info(memos_items)').all<{ name: string }>()
  if (results.some((column) => column.name === 'content_search')) {
    await db.prepare('ALTER TABLE memos_items DROP COLUMN content_search').run()
  }
}

async function upgradeFtsIdentifiers(db: D1Database): Promise<void> {
  await rebuildFtsIfLegacyShape(db, /note_id\s+UNINDEXED/i, 'notes_fts_identifiers')
  await rebuildFtsIfLegacyShape(db, /user_id\s+UNINDEXED/i, 'notes_fts_tenant')
}

async function rebuildFtsIfLegacyShape(
  db: D1Database,
  legacyPattern: RegExp,
  tempName: string,
): Promise<void> {
  const table = await db.prepare(
    `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notes_fts'`,
  ).first<{ sql: string }>()
  if (!table || !legacyPattern.test(table.sql)) return
  // Keep the existing indexed text and rowids. The batch either replaces the
  // complete index or rolls back, including when an old installation retries.
  await db.batch([
    db.prepare(FTS_STATEMENT.replace('notes_fts', tempName)),
    db.prepare(`INSERT INTO ${tempName} (rowid, note_id, user_id, title, body)
      SELECT rowid, note_id, user_id, title, body FROM notes_fts`),
    db.prepare(`DROP TABLE notes_fts`),
    db.prepare(`ALTER TABLE ${tempName} RENAME TO notes_fts`),
  ])
}

/**
 * Put the reader's shelf rows under their own account's key.
 *
 * `reader_books` used to make the book id the whole primary key, while the id itself is minted by the
 * client from the file's name and size — so two accounts that added the same file held the same key and
 * a push from one replaced the other's row away. SQLite cannot alter a primary key, so the table is
 * rebuilt in place the way the full-text index is: copy, drop, rename, in one batch that either lands
 * whole or leaves the old table alone. Only the legacy shape is rebuilt, so a converged database pays
 * one read of `sqlite_master` and nothing else.
 */
async function repairReaderBookTenantKey(db: D1Database): Promise<void> {
  const table = await db.prepare(
    `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'reader_books'`,
  ).first<{ sql: string }>()
  if (!table || !/\bid\s+TEXT\s+PRIMARY\s+KEY\b/i.test(table.sql)) return
  // The columns are named on both sides of the copy on purpose: a database whose ledger lied about a
  // reader column would then fail the insert loudly instead of shifting every value one slot right.
  const columns = 'id, user_id, title, author, format, filename, language, publisher, size, unit_count, r2_key, has_cover, toc, added_at, updated_at, has_blob, cover_key, cover_size'
  await db.batch([
    db.prepare(READER_BOOK_TABLE.replace('IF NOT EXISTS reader_books', 'reader_books_tenant_key')),
    db.prepare(`INSERT INTO reader_books_tenant_key (${columns}) SELECT ${columns} FROM reader_books`),
    db.prepare('DROP TABLE reader_books'),
    db.prepare('ALTER TABLE reader_books_tenant_key RENAME TO reader_books'),
    // Dropping the table dropped its index with it; the shelf is read one account at a time, so it
    // has to be back before the boot checks the required indexes.
    db.prepare(READER_BOOK_INDEX),
  ])
  console.warn('[inkstone] Schema repair: rebuilt reader_books on a per-account primary key')
}

/**
 * Moves an older database's tasks into the table the to-do app owns.
 *
 * The task list began as `chat_tasks` inside the assistant schema. Renaming it is not a migration:
 * a migration would have to be written against a table name that either exists or does not, and the
 * ledger cannot express "only when the old table is still here". A repair step can — and, more
 * importantly, it can refuse to drop anything until every row has landed in the new table. A copy
 * that silently lost a row would be worse than a boot that stops and says so.
 */
async function migrateTaskTable(db: D1Database): Promise<void> {
  const legacy = await db
    .prepare(`SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'chat_tasks'`)
    .first<{ present: number }>()
  if (!legacy) return
  const columns = 'user_id, id, title, description, status, priority, due_at, project_id, created_at, updated_at, completed_at'
  const before = await db.prepare(`SELECT COUNT(*) AS n FROM chat_tasks`).first<{ n: number }>()
  await db
    .prepare(`INSERT OR IGNORE INTO todos_tasks (${columns}) SELECT ${columns} FROM chat_tasks`)
    .run()
  const after = await db.prepare(`SELECT COUNT(*) AS n FROM todos_tasks`).first<{ n: number }>()
  const copied = after?.n ?? 0
  const original = before?.n ?? 0
  if (copied < original) {
    throw new Error(
      `The task table could not be moved: ${copied} of ${original} rows reached todos_tasks. ` +
      'chat_tasks has been left untouched, so no task was lost; the boot stops here rather than dropping it.',
    )
  }
  await db.prepare(`DROP TABLE chat_tasks`).run()
  console.warn('[inkstone] Schema repair: moved chat_tasks into todos_tasks')
}

/**
 * How many rows one day-column update carries.
 *
 * The backfill used to prepare one `UPDATE` per row. A few hundred rows made that a few hundred D1
 * statements inside the first request, and a shelf of ten thousand held the boot for minutes — the
 * app appeared down because every API request waits for this. One statement per hundred rows writes
 * the same values in a handful of statements; the row count is the batch, not the statement.
 */
const DAY_BACKFILL_ROWS_PER_STATEMENT = 100

/**
 * Files every task that predates the day columns under its account's calendar day.
 *
 * `created_on` / `completed_on` (versions 131 and 132) hold the day the reader wrote or finished a
 * task, because a day derived at query time drifts across DST and files work under the wrong date.
 * Rows that existed before the columns did have no day, so this one-shot repair computes one from
 * `created_at` / `completed_at` in the account's stored zone — the same `chat_settings` value every
 * due date and every "today" is already read in — falling back to UTC when the row or the zone is
 * missing or unrecognised. `isValidTimeZone` is the check rather than a hand-written parser.
 *
 * Two properties make it safe to run on every boot:
 *  - it only fills columns that are NULL (`COALESCE`), so a reader who changes zones later never has
 *    yesterday's task re-filed, and a second boot has nothing left to do;
 *  - every day is computed before the first write, and the filled counts are compared with what was
 *    missing afterwards. A row that cannot be dated, or a write that did not land, stops the boot
 *    with the reason instead of leaving a table whose statistics would silently undercount.
 */
async function migrateTodoDayColumns(db: D1Database): Promise<void> {
  const before = await todoDayCounts(db)
  if (!before.createdMissing && !before.completedMissing) return

  const { results: accounts } = await db.prepare(
    `SELECT DISTINCT user_id FROM todos_tasks
      WHERE created_on IS NULL OR (completed_on IS NULL AND completed_at IS NOT NULL)`,
  ).all<{ user_id: string }>()

  // Computed first, written afterwards: a row whose timestamp is not a date has to stop the boot
  // before any account's days have landed, or the table would be half filled.
  const updates: D1PreparedStatement[] = []
  for (const account of accounts ?? []) {
    const zone = await accountTimeZone(db, account.user_id)
    const { results: rows } = await db.prepare(
      `SELECT id, created_at, completed_at FROM todos_tasks
        WHERE user_id = ?1 AND (created_on IS NULL OR (completed_on IS NULL AND completed_at IS NOT NULL))`,
    ).bind(account.user_id).all<{ id: string; created_at: number; completed_at: number | null }>()
    const filed: { id: string; createdOn: string; completedOn: string | null }[] = []
    for (const row of rows ?? []) {
      let createdOn: string
      let completedOn: string | null
      try {
        createdOn = todoDayColumn(row.created_at, zone)
        completedOn = row.completed_at === null ? null : todoDayColumn(row.completed_at, zone)
      } catch (cause) {
        throw new Error(
          `The task day columns could not be filled: task ${row.id} of account ${account.user_id} ` +
          `has a timestamp that is not a date (${String(row.created_at)} / ${String(row.completed_at)}). ` +
          'No day was written, and the boot stops here rather than leaving a half-filled table.',
          { cause },
        )
      }
      filed.push({ id: row.id, createdOn, completedOn })
    }
    for (const chunk of chunkStatements(filed, DAY_BACKFILL_ROWS_PER_STATEMENT)) {
      // `COALESCE` keeps the values a previous boot already wrote, and the `WHERE` guard keeps this
      // statement's rows to the ones the count above found missing. The chunk travels as one bound
      // JSON document rather than a parameter per value: a hundred rows carry two hundred values,
      // past D1's bound-parameter ceiling, and the document also keeps every id out of the SQL text.
      const entries = chunk.map((row) => ({ id: row.id, created: row.createdOn, completed: row.completedOn }))
      updates.push(db.prepare(
        `UPDATE todos_tasks
            SET created_on = COALESCE(created_on, (
                  SELECT json_extract(entry.value, '$.created') FROM json_each(?2) AS entry
                   WHERE json_extract(entry.value, '$.id') = todos_tasks.id)),
                completed_on = COALESCE(completed_on, (
                  SELECT json_extract(entry.value, '$.completed') FROM json_each(?2) AS entry
                   WHERE json_extract(entry.value, '$.id') = todos_tasks.id))
          WHERE user_id = ?1
            AND id IN (SELECT json_extract(entry.value, '$.id') FROM json_each(?2) AS entry)
            AND (created_on IS NULL OR (completed_on IS NULL AND completed_at IS NOT NULL))`,
      ).bind(account.user_id, JSON.stringify(entries)))
    }
  }

  for (const group of chunkStatements(updates, SCHEMA_BATCH_STATEMENTS)) await db.batch(group)

  const after = await todoDayCounts(db)
  const createdFilled = after.createdFilled - before.createdFilled
  const completedFilled = after.completedFilled - before.completedFilled
  if (createdFilled !== before.createdMissing || completedFilled !== before.completedMissing) {
    throw new Error(
      `The task day columns could not be filled: ${createdFilled} of ${before.createdMissing} created ` +
      `days and ${completedFilled} of ${before.completedMissing} completed days landed. The columns are ` +
      'left as they are, and the boot stops here rather than serving statistics that would undercount.',
    )
  }
  console.warn(
    `[inkstone] Schema repair: filed ${createdFilled} created and ${completedFilled} completed task day(s)`,
  )
}

/** The day counts the backfill compares before and after its writes: what is missing and what is filled. */
async function todoDayCounts(db: D1Database): Promise<{
  createdMissing: number
  createdFilled: number
  completedMissing: number
  completedFilled: number
}> {
  const row = await db.prepare(
    `SELECT
       COALESCE(SUM(CASE WHEN created_on IS NULL THEN 1 ELSE 0 END), 0) AS created_missing,
       COALESCE(SUM(CASE WHEN created_on IS NOT NULL THEN 1 ELSE 0 END), 0) AS created_filled,
       COALESCE(SUM(CASE WHEN completed_on IS NULL AND completed_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS completed_missing,
       COALESCE(SUM(CASE WHEN completed_on IS NOT NULL THEN 1 ELSE 0 END), 0) AS completed_filled
     FROM todos_tasks`,
  ).first<{
    created_missing: number
    created_filled: number
    completed_missing: number
    completed_filled: number
  }>()
  return {
    createdMissing: Number(row?.created_missing ?? 0),
    createdFilled: Number(row?.created_filled ?? 0),
    completedMissing: Number(row?.completed_missing ?? 0),
    completedFilled: Number(row?.completed_filled ?? 0),
  }
}

/**
 * Moves the old single reminder into `todos_reminders`.
 *
 * `todos_tasks.remind_at` / `reminded_at` held one instant and its delivery fact. The table is now the
 * only place a reminder lives, so a database that predates it has to hand its rows over exactly once:
 * each `remind_at` becomes a row, and a non-null `reminded_at` becomes its `fired_at` — a reminder the
 * reader was already told about must not be announced a second time by a deployment upgrade.
 *
 * Four properties make it safe to run on every boot:
 *  - it starts by asking whether the table still has the column at all. Migration 155 drops the pair
 *    behind this repair, and a database that has been through it holds nothing to move and no column for
 *    the statements below to name;
 *  - it only looks at rows whose `remind_at` is not null, and the same batch clears that column, so a
 *    converged database pays one count and nothing else;
 *  - the insert and the clear are one `db.batch`, which D1 runs as a transaction: a failure (a locked
 *    table, a trigger, a restored backup with a conflicting id) leaves the old columns exactly as they
 *    were, so no reminder is lost and the next boot tries again;
 *  - the counts the batch answers with are compared with what was asked for. A mismatch stops the boot
 *    with the numbers instead of serving a database whose reminders quietly differ from its tasks.
 *
 * The ids are `lower(hex(randomblob(13)))`: 26 hex characters, which is exactly the shape `isValidId`
 * accepts and the alphabet `newId()` draws from — minted in SQL because the rows are copied in one
 * statement rather than read into memory and written back one at a time.
 */
async function migrateTaskReminders(db: D1Database): Promise<void> {
  if (!await hasColumn(db, { table: 'todos_tasks', column: 'remind_at' })) return
  const legacy = await db.prepare(
    `SELECT COUNT(*) AS n FROM todos_tasks WHERE remind_at IS NOT NULL`,
  ).first<{ n: number | null }>()
  const expected = Number(legacy?.n ?? 0)
  if (!expected) return

  const results = await db.batch([
    db.prepare(
      `INSERT INTO todos_reminders (user_id, id, task_id, remind_at, fired_at, created_at)
       SELECT user_id, lower(hex(randomblob(13))), id, remind_at, reminded_at, created_at
         FROM todos_tasks WHERE remind_at IS NOT NULL`,
    ),
    db.prepare(
      `UPDATE todos_tasks SET remind_at = NULL, reminded_at = NULL WHERE remind_at IS NOT NULL`,
    ),
  ])
  const inserted = Number(results[0]?.meta?.changes ?? 0)
  const cleared = Number(results[1]?.meta?.changes ?? 0)
  if (inserted !== expected || cleared !== expected) {
    throw new Error(
      `The single task reminders could not be moved: ${inserted} of ${expected} rows reached ` +
      `todos_reminders and ${cleared} were cleared. The move is one transaction, so the old columns are ` +
      'either untouched or fully handed over; the boot stops here rather than serving reminders that ' +
      'disagree with their tasks.',
    )
  }
  console.warn(`[inkstone] Schema repair: moved ${inserted} single task reminder(s) into todos_reminders`)
}

/**
 * Seeds an older database's task history from the rows it already holds.
 *
 * `todos_task_events` records every status change from the day the table existed; a database that
 * predates it holds tasks with no history at all, and the cumulative flow would open on an empty
 * range. Two kinds of row can still be told from the task table alone, and both are filed here: a
 * `born` for every task (at `created_at`, under `created_on`) and a completion for every task that
 * is done now (at `completed_at`, under `completed_on`). The day columns already carry the
 * account's zone, so no row is dated a second time. What cannot be told is left alone: a task
 * that was started and reopened before this table existed moved through states nothing recorded,
 * so a completion's `from_status` is the documented approximation `'todo'`, and the flow's
 * `trackedSince` line marks where the real record begins. A birth is always filed as `'todo'` for
 * the same reason: a task born and finished long ago has no start event to replay, and filing its
 * birth under `done` would add it to the finished band a second time when the completion beside it
 * is replayed.
 *
 * Three properties make it safe to run on every boot, the ones `migrateTaskReminders` set:
 *  - each insert only fills the rows its `NOT EXISTS` guard says are missing, so a converged
 *    database pays two counts and nothing else, and a second boot has nothing left to write;
 *  - the two inserts are one `db.batch`, which D1 runs as a transaction: a failure (a locked
 *    table, a restored backup with a conflicting id) leaves the events exactly as they were, so no
 *    history is lost and the next boot tries again;
 *  - the rows the batch answers with are compared with what was missing. A mismatch stops the boot
 *    with the numbers instead of serving a flow that quietly disagrees with its tasks.
 *
 * The ids are `lower(hex(randomblob(13)))` for the reason the reminder move gives: 26 hex
 * characters, the shape `isValidId` accepts, minted in SQL because the rows are copied in one
 * statement rather than read into memory and written back one at a time.
 */
async function migrateTaskEvents(db: D1Database): Promise<void> {
  const gaps = await taskEventGaps(db)
  if (!gaps.born && !gaps.done) return

  const results = await db.batch([
    db.prepare(
      `INSERT INTO todos_task_events (id, user_id, task_id, at, on_day, kind, from_status, to_status)
       SELECT lower(hex(randomblob(13))), user_id, id, created_at, created_on, 'born', NULL, 'todo'
         FROM todos_tasks t
        WHERE NOT EXISTS (SELECT 1 FROM todos_task_events e WHERE e.task_id = t.id AND e.kind = 'born')`,
    ),
    db.prepare(
      `INSERT INTO todos_task_events (id, user_id, task_id, at, on_day, kind, from_status, to_status)
       SELECT lower(hex(randomblob(13))), user_id, id, completed_at, completed_on, 'status', 'todo', 'done'
         FROM todos_tasks t
        WHERE t.completed_at IS NOT NULL AND t.status = 'done'
          AND NOT EXISTS (SELECT 1 FROM todos_task_events e
                           WHERE e.task_id = t.id AND e.kind = 'status' AND e.at = t.completed_at
                             AND e.to_status = 'done')`,
    ),
  ])
  const bornFilled = Number(results[0]?.meta?.changes ?? 0)
  const doneFilled = Number(results[1]?.meta?.changes ?? 0)
  if (bornFilled !== gaps.born || doneFilled !== gaps.done) {
    throw new Error(
      `The task history could not be backfilled: ${bornFilled} of ${gaps.born} born event(s) and ` +
      `${doneFilled} of ${gaps.done} completion event(s) landed. The two inserts are one transaction, ` +
      'so the events are either untouched or fully written; the boot stops here rather than serving a ' +
      'cumulative flow that disagrees with its tasks.',
    )
  }
  console.warn(
    `[inkstone] Schema repair: backfilled ${bornFilled} born and ${doneFilled} completion task event(s)`,
  )
}

/** The rows the backfill still owes, counted under the same guards its two inserts carry. */
async function taskEventGaps(db: D1Database): Promise<{ born: number; done: number }> {
  const row = await db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM todos_tasks t
          WHERE NOT EXISTS (SELECT 1 FROM todos_task_events e WHERE e.task_id = t.id AND e.kind = 'born')) AS born,
       (SELECT COUNT(*) FROM todos_tasks t
          WHERE t.completed_at IS NOT NULL AND t.status = 'done'
            AND NOT EXISTS (SELECT 1 FROM todos_task_events e
                             WHERE e.task_id = t.id AND e.kind = 'status' AND e.at = t.completed_at
                               AND e.to_status = 'done')) AS done`,
  ).first<{ born: number | null; done: number | null }>()
  return { born: Number(row?.born ?? 0), done: Number(row?.done ?? 0) }
}

/** The account's scheduling zone: the one `getSettings()` reads, or UTC when absent or unrecognised. */
async function accountTimeZone(db: D1Database, userId: string): Promise<string> {
  const row = await db.prepare(`SELECT config FROM chat_settings WHERE user_id = ?1`)
    .bind(userId).first<{ config: string }>()
  const stored = storedObject(row?.config ?? '{}').timezone
  return typeof stored === 'string' && isValidTimeZone(stored) ? stored : 'UTC'
}

/** A stored instant as the account's `YYYY-MM-DD`, refusing text or an out-of-range number. */
function todoDayColumn(instant: number, zone: string): string {
  if (typeof instant !== 'number' || !Number.isFinite(instant) || Number.isNaN(new Date(instant).getTime())) {
    throw new TypeError(`${String(instant)} is not a millisecond timestamp`)
  }
  return localDate(instant, zone)
}

export function assertUniqueSchemaMigrations(
  migrations: readonly { version: number }[] = SCHEMA_MIGRATIONS,
): void {
  const declared = new Set<number>()
  for (const migration of migrations) {
    if (declared.has(migration.version)) throw new Error(`Duplicate schema migration version ${migration.version}`)
    declared.add(migration.version)
  }
}

async function applyMigrations(db: D1Database): Promise<void> {
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       version INTEGER PRIMARY KEY,
       applied_at INTEGER NOT NULL
     )`,
  ).run()
  const { results } = await db.prepare(`SELECT version FROM schema_migrations`).all<{ version: number }>()
  const applied = new Set(results.map((row) => row.version))
  assertUniqueSchemaMigrations()

  for (const migration of SCHEMA_MIGRATIONS) {
    // A database whose ledger says a version ran, but which does not have the shape that version
    // adds, was written by something else: another branch that spent the same numbers on other
    // work, or a restore from before it. The shape is the fact and the number is only a note about
    // it, so the note is corrected afterwards by `repairMissingColumns` rather than trusted here.
    if (applied.has(migration.version)) continue
    let migrationStatements = migration.statements
    // Either guard means the shape this version exists to produce is already the shape of the database:
    // an `ADD` whose column is here, or a `DROP` whose column is not. The statements are skipped and the
    // number is written all the same, which is what keeps a version from being asked twice per boot.
    if (migration.skipIfColumnExists && await hasColumn(db, migration.skipIfColumnExists)) {
      migrationStatements = []
    }
    if (migration.skipIfColumnMissing && !await hasColumn(db, migration.skipIfColumnMissing)) {
      migrationStatements = []
    }
    const statements = migrationStatements.map((statement) => db.prepare(statement))
    statements.push(
      db.prepare(`INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?1, ?2)`)
        .bind(migration.version, Date.now()),
    )
    await db.batch(statements)
  }
  await repairMissingColumns(db, applied)
}

/** Whether a table already carries the column a migration guards itself on. */
async function hasColumn(db: D1Database, guard: { table: string; column: string }): Promise<boolean> {
  const { results } = await db.prepare(`PRAGMA table_info(${guard.table})`).all<{ name: string }>()
  return results.some((entry) => entry.name === guard.column)
}

/**
 * Add the required columns that the ledger claims already arrived.
 *
 * Only two kinds of statement can be replayed safely: `CREATE ... IF NOT EXISTS`, and
 * `ALTER TABLE ... ADD COLUMN`, which is what every column this schema has ever gained came in
 * through. Anything else is left alone — replaying an `UPDATE` or an `INSERT` would repeat work the
 * database has already counted. A column no migration adds stays a gap, and the boot then refuses
 * the schema out loud rather than serving a half-built database.
 */
async function repairMissingColumns(db: D1Database, applied: Set<number>): Promise<void> {
  const gaps = await missingColumns(db)
  if (!gaps.size) return
  const replayable = replayableAdditions(applied)
  let repaired = 0
  for (const [table, missing] of [...gaps]) {
    for (const column of missing) {
      const definition = replayable.get(`${table}.${column}`) ?? declaredColumn(table, column)
      if (!definition) continue
      // Each gap is one column and is visited once, so nothing here can add the same column twice:
      // a failure is a real schema problem and belongs in the face of whoever deployed.
      await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${definition}`).run()
      repaired++
    }
  }
  if (repaired) {
    console.warn(`[inkstone] Schema repair: added ${repaired} column(s) the migration ledger claimed were there`)
  }
}

/**
 * The `ADD COLUMN` statements this schema's own migrations used, keyed by `table.column`.
 *
 * A column that arrived later carries the default its migration chose, which is not always what the
 * `CREATE TABLE` says — so the migration wins when there is one, and the table definition is the
 * fallback for columns a branch never numbered at all.
 */
function replayableAdditions(applied: Set<number>): Map<string, string> {
  const out = new Map<string, string>()
  for (const migration of SCHEMA_MIGRATIONS) {
    if (!applied.has(migration.version)) continue
    for (const statement of migration.statements) {
      const added = /^ALTER\s+TABLE\s+(\w+)\s+ADD\s+COLUMN\s+(\w+)\s+(.*)$/is.exec(statement.trim())
      if (!added) continue
      const key = `${added[1]}.${added[2]}`
      if (!out.has(key)) out.set(key, `${added[2]} ${added[3]}`.trim())
    }
  }
  return out
}

/** The column as the `CREATE TABLE` for it declares it, or nothing a safe `ADD COLUMN` can build. */
function declaredColumn(table: string, column: string): string | null {
  const statement = TABLE_SCHEMA_STATEMENTS.find((text) => text.includes(`IF NOT EXISTS ${table} (`))
  if (!statement) return null
  const body = statement.slice(statement.indexOf('(', statement.indexOf(table)) + 1, statement.lastIndexOf(')'))
  for (const line of body.split('\n')) {
    const trimmed = line.trim().replace(/,$/, '')
    const declared = new RegExp(`^${column}\\s+(.*)$`, 'i').exec(trimmed)
    if (!declared) continue
    const definition = declared[1]!.trim()
    // A primary or unique key cannot be added to a table that already has rows.
    if (/\b(PRIMARY|UNIQUE)\b/i.test(definition)) return null
    return definition ? `${column} ${definition}` : `${column}`
  }
  return null
}

async function readStoredDatabaseState(db: D1Database): Promise<DatabaseState | null> {
  try {
    const raw = await getMeta(db, DATABASE_STATE_KEY)
    if (!raw) return null
    const value = JSON.parse(raw) as { schema?: unknown; ftsEnabled?: unknown }
    if (value.schema !== schemaFingerprint() || typeof value.ftsEnabled !== 'boolean') return null
    return { ftsEnabled: value.ftsEnabled }
  } catch {
    return null
  }
}

function schemaFingerprint(): string {
  const migrationSource = SCHEMA_MIGRATIONS.map((migration) => JSON.stringify({
    version: migration.version,
    statements: migration.statements,
    skipIfColumnExists: migration.skipIfColumnExists ?? null,
  }))
  const source = [...SCHEMA_STATEMENTS, FTS_STATEMENT, ...migrationSource].join('\n')
  let hash = 0x811c9dc5
  for (let index = 0; index < source.length; index++) {
    hash = Math.imul(hash ^ source.charCodeAt(index), 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** The required columns that an existing table does not have, by table. */
async function missingColumns(db: D1Database): Promise<Map<string, Set<string>>> {
  const tableEntries = Object.entries(REQUIRED_COLUMNS)
  const pragmaStatements = tableEntries.map(([table]) => db.prepare(`PRAGMA table_info(${table})`))
  const batchResults = await db.batch<{ name: string }>(pragmaStatements)
  const gaps = new Map<string, Set<string>>()
  for (let index = 0; index < tableEntries.length; index++) {
    const [table, required] = tableEntries[index]!
    const columns = new Set((batchResults[index]!.results ?? []).map((row) => row.name))
    if (!columns.size) continue
    const missing = required.filter((column) => !columns.has(column))
    if (missing.length) gaps.set(table, new Set(missing))
  }
  return gaps
}

async function assertFinalSchema(db: D1Database): Promise<void> {
  const { results: tableRows } = await db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
    .all<{ name: string }>()
  const tables = new Set(tableRows.map((row) => row.name))
  const missingTables = REQUIRED_TABLES.filter((table) => !tables.has(table))
  if (missingTables.length) {
    throw new Error(
      `The database migration did not produce the required tables: ${missingTables.join(', ')}`,
    )
  }

  const { results: indexRows } = await db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'index'`)
    .all<{ name: string }>()
  const indexes = new Set(indexRows.map((row) => row.name))
  const missingIndexes = REQUIRED_INDEXES.filter((index) => !indexes.has(index))
  if (missingIndexes.length) {
    throw new Error(
      `The database migration did not produce the required indexes: ${missingIndexes.join(', ')}`,
    )
  }

  const gaps = await missingColumns(db)
  if (gaps.size) {
    const first = gaps.entries().next().value as [string, Set<string>]
    throw new Error(
      `The database schema is incompatible (${first[0]} is missing ${[...first[1]].join(', ')})`,
    )
  }
}
