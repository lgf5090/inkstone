/** Schema migrations, part 1 of the append-only ledger (versions 1–87). */
import { READER_GROUP_INDEX, READER_GROUP_TABLE } from './reader-schema'
import { BACKUP_ARCHIVES_INDEX, BACKUP_ARCHIVES_TABLE, REWRITE_QUEUE_INDEX, REWRITE_QUEUE_TABLE, RSS_LIBRARY_STATEMENTS } from './schema-fragments'
import type { SchemaMigration } from './schema-types'

export const SCHEMA_MIGRATIONS_1: readonly SchemaMigration[] = [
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
  },
  {
    // max_input_tokens: one version per column. A version number is an identity, and one entry that adds two
    // columns cannot be retried for the half that failed on an account which already recorded it.
    version: 45,
    skipIfColumnExists: { table: 'chat_models', column: 'max_input_tokens' },
    statements: [
      `ALTER TABLE chat_models ADD COLUMN max_input_tokens INTEGER`,
    ],
  },
  {
    // top_p: one version per column. A version number is an identity, and one entry that adds two
    // columns cannot be retried for the half that failed on an account which already recorded it.
    version: 46,
    skipIfColumnExists: { table: 'chat_models', column: 'top_p' },
    statements: [
      `ALTER TABLE chat_models ADD COLUMN top_p REAL`,
    ],
  },
  // Version 43 is spent: it added `chat_models.streaming`, a switch nothing could read, and it was
  // dropped before release. Do not reuse the number — an account that recorded it would silently skip
  // whatever else claimed it. The next chat migration is 45.
  {
    // custom_params: one version per column. A version number is an identity, and one entry that adds two
    // columns cannot be retried for the half that failed on an account which already recorded it.
    version: 47,
    skipIfColumnExists: { table: 'chat_models', column: 'custom_params' },
    statements: [
      `ALTER TABLE chat_models ADD COLUMN custom_params TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    // The reader's saved prompts. Created here as well as in the table list so an account that has been
    // running since before the prompt library exists gets it on the next boot.
    version: 48,
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_prompts (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    group_name TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
      `CREATE INDEX IF NOT EXISTS idx_chat_prompts_user ON chat_prompts(user_id, updated_at)`,
    ],
  },
  {
    version: 49,
    skipIfColumnExists: { table: 'chat_messages', column: 'duration_ms' },
    statements: [
      `ALTER TABLE chat_messages ADD COLUMN duration_ms INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    // The answers a retry displaced. Created here as well as in the table list so an account that has
    // been running since before answer history exists gets it on the next boot.
    version: 50,
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_answer_versions (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    content TEXT NOT NULL,
    tools TEXT NOT NULL DEFAULT '[]',
    model_label TEXT NOT NULL DEFAULT '',
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
      `CREATE INDEX IF NOT EXISTS idx_chat_answer_versions_message ON chat_answer_versions(user_id, message_id, created_at, id)`,
    ],
  },
  {
    version: 51,
    skipIfColumnExists: { table: 'chat_messages', column: 'model_label' },
    statements: [
      `ALTER TABLE chat_messages ADD COLUMN model_label TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    version: 52,
    skipIfColumnExists: { table: 'chat_models', column: 'modalities' },
    statements: [
      `ALTER TABLE chat_models ADD COLUMN modalities TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    // The reader's own external MCP servers. Created here as well as in the table list so an account that
    // has been running since before this existed gets it on the next boot.
    version: 53,
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_mcp_servers (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    label TEXT NOT NULL,
    url TEXT NOT NULL,
    header_ciphertext TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    transport TEXT NOT NULL DEFAULT 'streamableHttp',
    timeout_seconds INTEGER NOT NULL DEFAULT 30,
    enabled INTEGER NOT NULL DEFAULT 1,
    tool_mode TEXT NOT NULL DEFAULT 'ask',
    disabled_tools TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
      `CREATE INDEX IF NOT EXISTS idx_chat_mcp_servers_user ON chat_mcp_servers(user_id, created_at)`,
    ],
  },
  {
    // An external tool call cannot be replayed from a target id the way deleting a note can: its
    // arguments are the whole proposal, so the approved row has to carry them.
    version: 54,
    skipIfColumnExists: { table: 'chat_pending_actions', column: 'args' },
    statements: [
      `ALTER TABLE chat_pending_actions ADD COLUMN args TEXT NOT NULL DEFAULT '{}'`,
    ],
  },
  {
    // One gateway can answer on more than one wire, so the other addresses belong to the provider.
    version: 55,
    skipIfColumnExists: { table: 'chat_providers', column: 'endpoints' },
    statements: [
      `ALTER TABLE chat_providers ADD COLUMN endpoints TEXT NOT NULL DEFAULT '{}'`,
    ],
  },
  {
    // Which of those wires a model is called on; null keeps following the provider.
    version: 56,
    skipIfColumnExists: { table: 'chat_models', column: 'protocol' },
    statements: [
      `ALTER TABLE chat_models ADD COLUMN protocol TEXT`,
    ],  },
  {
    // An MCP server is one switch for the reader and a dozen switches inside it: a third party's tools are
    // not equally trusted, and hiding a whole server was the only thing the row could say before. The
    // column holds the server's own names for the tools that are off.
    version: 57,
    skipIfColumnExists: { table: 'chat_mcp_servers', column: 'disabled_tools' },
    statements: [
      `ALTER TABLE chat_mcp_servers ADD COLUMN disabled_tools TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    // A server's card said where it lives and nothing about what it is for. A reader with three of them is
    // the one who needs the reminder, and the form's own placeholder is the whole reason it exists.
    version: 58,
    skipIfColumnExists: { table: 'chat_mcp_servers', column: 'description' },
    statements: [
      `ALTER TABLE chat_mcp_servers ADD COLUMN description TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    // Which protocol the address speaks. Stored rather than assumed even though one transport is offered
    // today: a row has to say what it is, or a second one could never be told apart from the first.
    version: 59,
    skipIfColumnExists: { table: 'chat_mcp_servers', column: 'transport' },
    statements: [
      `ALTER TABLE chat_mcp_servers ADD COLUMN transport TEXT NOT NULL DEFAULT 'streamableHttp'`,
    ],
  },
  {
    // How long to wait for one answer. It was a constant in the client, which made a slow third party
    // unfixable from the screen that added it.
    version: 60,
    skipIfColumnExists: { table: 'chat_mcp_servers', column: 'timeout_seconds' },
    statements: [
      `ALTER TABLE chat_mcp_servers ADD COLUMN timeout_seconds INTEGER NOT NULL DEFAULT 30`,
    ],
  },
  {
    // What the model thought before it answered. It only ever lived in the streaming turn, so a thread
    // reopened the next morning showed an answer whose reasoning had never been filed at all.
    version: 61,
    skipIfColumnExists: { table: 'chat_messages', column: 'reasoning' },
    statements: [
      `ALTER TABLE chat_messages ADD COLUMN reasoning TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    // The same trace on a displaced answer, so paging back to an earlier reply shows the thinking that
    // reply was written by rather than the one the reader just replaced it with.
    version: 62,
    skipIfColumnExists: { table: 'chat_answer_versions', column: 'reasoning' },
    statements: [
      `ALTER TABLE chat_answer_versions ADD COLUMN reasoning TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    // Which thinking contract an address speaks, when the reader has to say so: a gateway's hostname and a
    // proxied model name are the two things the inference in `reasoning.ts` cannot read. Null is "no pin",
    // which is how a model's own protocol column already says "follow the provider".
    version: 63,
    skipIfColumnExists: { table: 'chat_providers', column: 'reasoning_dialect' },
    statements: [
      `ALTER TABLE chat_providers ADD COLUMN reasoning_dialect TEXT`,
    ],
  },
  {
    // What the model costs, so the usage screen can answer "what did this cost me" instead of leaving the
    // reader to multiply tokens by a price they looked up elsewhere. One version per column, for the
    // reason the entries above give.
    version: 65,
    skipIfColumnExists: { table: 'chat_models', column: 'input_price' },
    statements: [
      `ALTER TABLE chat_models ADD COLUMN input_price REAL`,
    ],
  },
  {
    version: 66,
    skipIfColumnExists: { table: 'chat_models', column: 'output_price' },
    statements: [
      `ALTER TABLE chat_models ADD COLUMN output_price REAL`,
    ],
  },
  {
    // The currency the two prices are in. Free text because the bill is in whatever the provider bills
    // in, and a closed list would be a list this app has to keep up to date for no gain.
    version: 67,
    skipIfColumnExists: { table: 'chat_models', column: 'price_currency' },
    statements: [
      `ALTER TABLE chat_models ADD COLUMN price_currency TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    // The pages a web search consulted. A JSON array on the row because it is read with the answer and
    // written once: a table of sources would be joined for every message to show a list of links.
    version: 68,
    skipIfColumnExists: { table: 'chat_messages', column: 'sources' },
    statements: [
      `ALTER TABLE chat_messages ADD COLUMN sources TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    // The reader's verdict on one answer: 'up', 'down' or ''. Kept on the message rather than in a table
    // of its own because a turn has at most one verdict and the transcript is what reads it — but it is
    // stored at all so the judgement outlives the scroll, which a chip held in a component would not.
    version: 64,
    skipIfColumnExists: { table: 'chat_messages', column: 'feedback' },
    statements: [
      `ALTER TABLE chat_messages ADD COLUMN feedback TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    // A project's standing instructions: the text every conversation inside it is answered under.
    version: 69,
    skipIfColumnExists: { table: 'chat_projects', column: 'instructions' },
    statements: [
      `ALTER TABLE chat_projects ADD COLUMN instructions TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    // The folders a project reads its knowledge from, as a JSON array of folder ids.
    version: 70,
    skipIfColumnExists: { table: 'chat_projects', column: 'note_scope' },
    statements: [
      `ALTER TABLE chat_projects ADD COLUMN note_scope TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    // The model a project prefers, when the reader has said so.
    version: 71,
    skipIfColumnExists: { table: 'chat_projects', column: 'model_id' },
    statements: [
      `ALTER TABLE chat_projects ADD COLUMN model_id TEXT`,
    ],
  },
  {
    // Which project a conversation belongs to.
    version: 72,
    skipIfColumnExists: { table: 'chat_conversations', column: 'project_id' },
    statements: [
      `ALTER TABLE chat_conversations ADD COLUMN project_id TEXT`,
    ],
  },
  {
    // A saved prompt's tool set: the names the assistant can actually call, as a JSON array.
    version: 73,
    skipIfColumnExists: { table: 'chat_prompts', column: 'tools' },
    statements: [
      `ALTER TABLE chat_prompts ADD COLUMN tools TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    // The note folders and tags a saved prompt reads, in the same shape one turn pins with `#`.
    version: 74,
    skipIfColumnExists: { table: 'chat_prompts', column: 'scopes' },
    statements: [
      `ALTER TABLE chat_prompts ADD COLUMN scopes TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    // The model a saved prompt answers with, when the reader named one.
    version: 75,
    skipIfColumnExists: { table: 'chat_prompts', column: 'model_id' },
    statements: [
      `ALTER TABLE chat_prompts ADD COLUMN model_id TEXT`,
    ],
  },
  {
    // The tokens of an authorized MCP server, vaulted the same way its static headers already are.
    version: 76,
    skipIfColumnExists: { table: 'chat_mcp_servers', column: 'oauth_ciphertext' },
    statements: [
      `ALTER TABLE chat_mcp_servers ADD COLUMN oauth_ciphertext TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    // What the MCP server's own discovery said: endpoints, scopes, client id and when the token dies.
    // Plain on purpose — none of it is a secret, and a settings screen that lists ten servers would pay
    // ten vault round trips to say "authorized until Friday".
    version: 77,
    skipIfColumnExists: { table: 'chat_mcp_servers', column: 'oauth_meta' },
    statements: [
      `ALTER TABLE chat_mcp_servers ADD COLUMN oauth_meta TEXT NOT NULL DEFAULT '{}'`,
    ],
  },
  {
    // The words a document's own bytes carry but the worker cannot pull out — a PDF's text layer, read
    // in the browser where the parser already runs. Stored beside the file so the model is shown the
    // contents on every turn, not only the one that carried the upload.
    version: 78,
    skipIfColumnExists: { table: 'chat_attachments', column: 'extracted_text' },
    statements: [
      `ALTER TABLE chat_attachments ADD COLUMN extracted_text TEXT`,
    ],
  },
  {
    // When the provider's own key last signed a call, so rotation can prefer the least recently used one
    // instead of always starting from the same key. Extra keys carry their own column on their own row.
    version: 79,
    skipIfColumnExists: { table: 'chat_providers', column: 'key_last_used_at' },
    statements: [
      `ALTER TABLE chat_providers ADD COLUMN key_last_used_at INTEGER`,
    ],
  },
  {
    // The model a turn falls back to when this one cannot answer at all. A plain column rather than a
    // table: a spare is one model, not a set, and the chain is followed through the column itself.
    version: 80,
    skipIfColumnExists: { table: 'chat_models', column: 'fallback_model_id' },
    statements: [
      `ALTER TABLE chat_models ADD COLUMN fallback_model_id TEXT`,
    ],
  },
  {
    // The emoji a saved skill wears in the library, so a reader with a dozen of them can find one by
    // sight rather than by reading every title. Empty is a skill that never picked one, which is every
    // row written before this column existed.
    version: 81,
    skipIfColumnExists: { table: 'chat_prompts', column: 'icon' },
    statements: [
      `ALTER TABLE chat_prompts ADD COLUMN icon TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    // The three-way mode moves from the server's own row down to each of its tools: "this server may
    // write" and "this one function may write" are different questions, and only the second one is the
    // reader's real answer. A tool that was switched off is exactly a tool set to 'off', so the old list
    // is converted rather than carried alongside — two fields for one setting is how two answers drift.
    version: 82,
    skipIfColumnExists: { table: 'chat_mcp_servers', column: 'tool_modes' },
    statements: [
      `ALTER TABLE chat_mcp_servers ADD COLUMN tool_modes TEXT NOT NULL DEFAULT '{}'`,
      `UPDATE chat_mcp_servers SET tool_modes = (
         SELECT json_group_object(value, 'off') FROM json_each(chat_mcp_servers.disabled_tools)
       ) WHERE json_valid(disabled_tools) AND json_array_length(disabled_tools) > 0`,
      `ALTER TABLE chat_mcp_servers DROP COLUMN disabled_tools`,
    ],
  },
  {
    // A conversation the reader has put away without deleting: still searchable, still backed up, but out
    // of the everyday list. A flag rather than a second table, because it is one bit of the same row and
    // every listing already reads that row.
    version: 83,
    skipIfColumnExists: { table: 'chat_conversations', column: 'archived' },
    statements: [
      `ALTER TABLE chat_conversations ADD COLUMN archived INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    // The MCP server's own tools the reader has switched off, by the name the server registers them under.
    // The switched-off set rather than the enabled one, so a tool a later build adds arrives usable: a
    // reader who switched two tools off has not thereby switched off the fortieth.
    version: 84,
    skipIfColumnExists: { table: 'mcp_preferences', column: 'disabled_tools' },
    statements: [
      `ALTER TABLE mcp_preferences ADD COLUMN disabled_tools TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    // A conversation the reader asked not to keep. Stored all the same — a thread that vanished on a
    // reload would lose the thought being had — but kept out of every listing, out of search and out of a
    // backup, and swept away once it has gone untouched for the retention window.
    version: 85,
    skipIfColumnExists: { table: 'chat_conversations', column: 'ephemeral' },
    statements: [
      `ALTER TABLE chat_conversations ADD COLUMN ephemeral INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    // What a published link points at: the whole thread, or the exchanges the reader picked. The empty
    // string is the whole conversation, which is what every link made before this column existed meant —
    // so the default is the reading that loses nothing. The key moves to include the scope because one
    // thread may now be published in more than one shape at once, and a reader who narrows a link must
    // not have that overwrite the link they already sent.
    //
    // The old index is dropped here rather than redefined where it was written: `CREATE INDEX IF NOT
    // EXISTS` will not replace an index that already exists, so a database carrying the old one would
    // keep the old key and refuse the second link. The replacement is created by the boot's index pass,
    // which runs after the migrations — after this column exists for it to be keyed on.
    version: 86,
    skipIfColumnExists: { table: 'chat_share_links', column: 'scope' },
    statements: [
      `ALTER TABLE chat_share_links ADD COLUMN scope TEXT NOT NULL DEFAULT ''`,
      `DROP INDEX IF EXISTS idx_chat_share_links_conversation`,
    ],
  },
  {
    // Which project a remembered fact belongs to; null for one that belongs to the account. Nullable
    // rather than defaulted, because the two are different claims: every memory that existed before this
    // column was learned in the account's own context, and "no project" is exactly what that means. A
    // default would say the same thing, but a null says it without pretending a project was chosen.
    version: 87,
    skipIfColumnExists: { table: 'chat_memories', column: 'project_id' },
    statements: [
      `ALTER TABLE chat_memories ADD COLUMN project_id TEXT`,
    ],
  },
]
