import { READER_SCHEMA_STATEMENTS } from './reader-schema'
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
import type { SchemaMigration } from './schema-types'
import { SCHEMA_MIGRATIONS_1 } from './schema-migrations-1'
import { SCHEMA_MIGRATIONS_2 } from './schema-migrations-2'
import { SCHEMA_MIGRATIONS_3 } from './schema-migrations-3'
import { SCHEMA_MIGRATIONS_4 } from './schema-migrations-4'
import { SCHEMA_MIGRATIONS_5 } from './schema-migrations-5'
import { SCHEMA_MIGRATIONS_6 } from './schema-migrations-6'
import { BACKUP_ARCHIVES_INDEX, BACKUP_ARCHIVES_TABLE, REWRITE_QUEUE_INDEX, REWRITE_QUEUE_TABLE, RSS_LIBRARY_STATEMENTS } from './schema-fragments'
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

export const FTS_STATEMENT = `CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
  note_id,
  user_id,
  title,
  body,
  tokenize = "unicode61 remove_diacritics 2"
)`

export const DATABASE_STATE_KEY = 'database-state-v1'

export const TABLE_SCHEMA_STATEMENTS = SCHEMA_STATEMENTS.filter((statement) =>
  /^\s*CREATE TABLE IF NOT EXISTS/.test(statement),
)

export const CALENDAR_SEARCH_SCHEMA_STATEMENTS = CALENDAR_SCHEMA_STATEMENTS.filter((statement) =>
  /CREATE VIRTUAL TABLE IF NOT EXISTS calendar_events_fts|CREATE TRIGGER IF NOT EXISTS calendar_events_fts/.test(statement),
)

export const INDEX_SCHEMA_STATEMENTS = SCHEMA_STATEMENTS.filter((statement) =>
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

export const SCHEMA_BATCH_STATEMENTS = 40

export function chunkStatements<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size))
  return out
}

export async function hasColumn(db: D1Database, guard: { table: string; column: string }): Promise<boolean> {
  const { results } = await db.prepare(`PRAGMA table_info(${guard.table})`).all<{ name: string }>()
  return results.some((entry) => entry.name === guard.column)
}
