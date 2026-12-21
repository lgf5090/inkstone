/** Schema migrations, part 4 of the append-only ledger (versions 231–394). */
import { AI_GATEWAY_PERSISTENCE_SCHEMA_STATEMENTS, AI_GATEWAY_ROUTING_SCHEMA_STATEMENTS, AI_GATEWAY_SCHEMA_STATEMENTS } from '../cloudflare/ai-gateway-schema'
import { BLOG_FAVORITE_SCHEMA_STATEMENTS, BLOG_LIKE_SCHEMA_STATEMENTS, BLOG_NEWSLETTER_INDEX_STATEMENTS, BLOG_NEWSLETTER_TABLE_STATEMENTS } from '../blog/schema'
import { DEVELOPMENT_CERTHUB_ASYNC_SCHEMA_STATEMENTS, DEVELOPMENT_CERTHUB_CORE_SCHEMA_STATEMENTS, DEVELOPMENT_CERTHUB_DNS_SCHEMA_STATEMENTS } from '../development/certhub/schema'
import { DEVELOPMENT_DATABASE_GUARD_SCHEMA_STATEMENTS } from '../development/database/schema'
import { DEVELOPMENT_GITHUB_APPS_SCHEMA_STATEMENTS, DEVELOPMENT_GITHUB_APPS_UPDATE_CHECK_MIGRATION, DEVELOPMENT_GITHUB_APPS_SKIPPED_TAG_MIGRATION, DEVELOPMENT_GITHUB_COLLECTION_PARENT_MIGRATION } from '../development/github/schema'
import { DEVELOPMENT_ICONS_CORE_SCHEMA_STATEMENTS, DEVELOPMENT_ICONS_JOB_EXECUTION_STATEMENTS, DEVELOPMENT_ICONS_OUTPUTS_STATEMENTS, DEVELOPMENT_ICONS_SETTINGS_STATEMENTS } from '../development/icons/schema'
import { DEVELOPMENT_XGET_AUDIT_SCHEMA_STATEMENTS } from '../development/xget/schema'
import { PROJECT_AUX_SCHEMA_STATEMENTS, PROJECT_CONTENT_SCHEMA_STATEMENTS, PROJECT_CORE_SCHEMA_STATEMENTS, PROJECT_ENHANCE_SCHEMA_STATEMENTS, PROJECT_TIME_SCHEMA_STATEMENTS } from '../project/schema'
import { SCRIPTSHUB_SCHEMA_STATEMENTS } from '../scriptshub/schema'
import { TOOLS_COMPARE_SCHEMA_STATEMENTS } from '../tools/compare/schema'
import { TOOLS_NETWORK_PANEL_SCHEMA_STATEMENTS } from '../tools/network-panel/schema'
import { TOOLS_PASSWORD_SCHEMA_STATEMENTS } from '../tools/password/schema'
import { TOOLS_PROMPT_OPTIMIZER_SCHEMA_STATEMENTS } from '../tools/prompt-optimizer/schema'
import { WEBSSH_DASHBOARD_SCHEMA_STATEMENTS, WEBSSH_FORWARD_SCHEMA_STATEMENTS, WEBSSH_HOST_EGRESS_STATEMENTS, WEBSSH_HOST_FILTER_INDEX_STATEMENTS, WEBSSH_HOST_METADATA_STATEMENTS, WEBSSH_PROVIDERS_SCHEMA_STATEMENTS, WEBSSH_AI_SUMMARY_SCHEMA_STATEMENTS, WEBSSH_SESSION_REGION_STATEMENTS, WEBSSH_SCHEMA_STATEMENTS } from '../webssh/schema'
import type { SchemaMigration } from './schema-types'

export const SCHEMA_MIGRATIONS_4: readonly SchemaMigration[] = [
  {
    version: 231,
    skipIfColumnExists: { table: 'chat_projects', column: 'tools_limited' },
    statements: [`ALTER TABLE chat_projects ADD COLUMN tools_limited INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 232,
    skipIfColumnExists: { table: 'chat_projects', column: 'tool_overrides' },
    statements: [`ALTER TABLE chat_projects ADD COLUMN tool_overrides TEXT NOT NULL DEFAULT '{}'`],
  },
  {
    version: 233,
    skipIfColumnExists: { table: 'chat_projects', column: 'skill_ids' },
    statements: [`ALTER TABLE chat_projects ADD COLUMN skill_ids TEXT NOT NULL DEFAULT '[]'`],
  },
  {
    version: 234,
    skipIfColumnExists: { table: 'chat_projects', column: 'focus_sync' },
    statements: [`ALTER TABLE chat_projects ADD COLUMN focus_sync INTEGER NOT NULL DEFAULT 1`],
  },
  {
    version: 235,
    skipIfColumnExists: { table: 'chat_projects', column: 'time_aware' },
    statements: [`ALTER TABLE chat_projects ADD COLUMN time_aware INTEGER NOT NULL DEFAULT 1`],
  },
  {
    version: 236,
    skipIfColumnExists: { table: 'chat_projects', column: 'read_project_instructions' },
    statements: [`ALTER TABLE chat_projects ADD COLUMN read_project_instructions INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 237,
    skipIfColumnExists: { table: 'chat_projects', column: 'position' },
    statements: [`ALTER TABLE chat_projects ADD COLUMN position REAL NOT NULL DEFAULT 0`],
  },
  {
    version: 238,
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_knowledge_bases (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        include_scope TEXT NOT NULL DEFAULT '[]',
        exclude_scope TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_knowledge_bases_unique
         ON chat_knowledge_bases(user_id, lower(name))`,
      `CREATE INDEX IF NOT EXISTS idx_chat_knowledge_bases_user
         ON chat_knowledge_bases(user_id, updated_at DESC)`,
    ],
  },
  {
    version: 239,
    skipIfColumnExists: { table: 'chat_conversations', column: 'settings' },
    statements: [`ALTER TABLE chat_conversations ADD COLUMN settings TEXT NOT NULL DEFAULT '{}'`],
  },
  {
    version: 240,
    skipIfColumnExists: { table: 'chat_conversations', column: 'origin' },
    statements: [`ALTER TABLE chat_conversations ADD COLUMN origin TEXT NOT NULL DEFAULT 'chat'`],
  },
  {
    version: 241,
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_questions (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        call_id TEXT NOT NULL,
        questions TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        answers TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        answered_at INTEGER,
        PRIMARY KEY (user_id, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_chat_questions_conversation
         ON chat_questions(user_id, conversation_id, status, created_at DESC)`,
    ],
  },
  {
    version: 242,
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_cursor_commands (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        label TEXT NOT NULL,
        instruction TEXT NOT NULL,
        execution TEXT NOT NULL DEFAULT 'quick-ask-ask',
        enabled INTEGER NOT NULL DEFAULT 1,
        position REAL NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_chat_cursor_commands_user
         ON chat_cursor_commands(user_id, position, created_at)`,
    ],
  },
  {
    version: 243,
    skipIfColumnExists: { table: 'chat_prompts', column: 'kind' },
    statements: [`ALTER TABLE chat_prompts ADD COLUMN kind TEXT NOT NULL DEFAULT 'prompt'`],
  },
  {
    version: 244,
    skipIfColumnExists: { table: 'chat_prompts', column: 'description' },
    statements: [`ALTER TABLE chat_prompts ADD COLUMN description TEXT NOT NULL DEFAULT ''`],
  },
  {
    version: 245,
    skipIfColumnExists: { table: 'chat_prompts', column: 'load_mode' },
    statements: [`ALTER TABLE chat_prompts ADD COLUMN load_mode TEXT NOT NULL DEFAULT 'full'`],
  },
  {
    version: 246,
    skipIfColumnExists: { table: 'chat_prompts', column: 'enabled' },
    statements: [`ALTER TABLE chat_prompts ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1`],
  },
  {
    version: 247,
    skipIfColumnExists: { table: 'chat_prompts', column: 'source' },
    statements: [`ALTER TABLE chat_prompts ADD COLUMN source TEXT NOT NULL DEFAULT 'user'`],
  },
  {
    version: 248,
    skipIfColumnExists: { table: 'chat_prompts', column: 'position' },
    statements: [`ALTER TABLE chat_prompts ADD COLUMN position REAL NOT NULL DEFAULT 0`],
  },
  {
    version: 249,
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_subagent_tasks (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        parent_conversation_id TEXT NOT NULL,
        parent_message_id TEXT,
        call_id TEXT,
        description TEXT NOT NULL,
        prompt TEXT NOT NULL,
        model_id TEXT,
        status TEXT NOT NULL DEFAULT 'running',
        result TEXT,
        error TEXT,
        tool_calls INTEGER NOT NULL DEFAULT 0,
        tokens INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        finished_at INTEGER,
        PRIMARY KEY (user_id, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_chat_subagent_tasks_parent
         ON chat_subagent_tasks(user_id, parent_conversation_id, created_at DESC)`,
    ],
  },
  {
    version: 250,
    skipIfColumnExists: { table: 'chat_messages', column: 'cached_input_tokens' },
    statements: [`ALTER TABLE chat_messages ADD COLUMN cached_input_tokens INTEGER`],
  },
  {
    version: 251,
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_reader_embeddings (
        user_id TEXT NOT NULL,
        book_id TEXT NOT NULL,
        page INTEGER NOT NULL,
        chunk INTEGER NOT NULL,
        title TEXT NOT NULL,
        text TEXT NOT NULL,
        vector BLOB NOT NULL,
        norm REAL NOT NULL,
        indexed_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, book_id, page, chunk)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_chat_reader_embeddings_user
         ON chat_reader_embeddings(user_id, indexed_at DESC)`,
    ],
  },
  {
    version: 252,
    skipIfColumnExists: { table: 'chat_projects', column: 'group_name' },
    statements: [`ALTER TABLE chat_projects ADD COLUMN group_name TEXT NOT NULL DEFAULT ''`],
  },
  {
    version: 253,
    skipIfColumnExists: { table: 'chat_projects', column: 'settings_json' },
    statements: [`ALTER TABLE chat_projects ADD COLUMN settings_json TEXT NOT NULL DEFAULT '{}'`],
  },
  {
    version: 254,
    skipIfColumnExists: { table: 'chat_projects', column: 'knowledge_base_ids' },
    statements: [`ALTER TABLE chat_projects ADD COLUMN knowledge_base_ids TEXT NOT NULL DEFAULT '[]'`],
  },
  {
    version: 255,
    statements: [
      `CREATE TABLE IF NOT EXISTS rss_reading (
         user_id TEXT PRIMARY KEY,
         snapshot TEXT NOT NULL DEFAULT '',
         captured_at INTEGER NOT NULL DEFAULT 0
       )`,
    ],
  },
  // The cached share of a prompt, filed beside the input it came out of. It lived only on
  // `chat_messages` until now, so the day's counters — the ones the cost screen reads — could not say how
  // much of a prompt a vendor served from its cache. Four tables, four migrations: each ALTER is guarded
  // by its own column so a database that already has one is not skipped along with the rest.
  {
    version: 256,
    skipIfColumnExists: { table: 'chat_usage_daily', column: 'cached_input_tokens' },
    statements: [`ALTER TABLE chat_usage_daily ADD COLUMN cached_input_tokens INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 257,
    skipIfColumnExists: { table: 'chat_usage_daily_model', column: 'cached_input_tokens' },
    statements: [`ALTER TABLE chat_usage_daily_model ADD COLUMN cached_input_tokens INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 258,
    skipIfColumnExists: { table: 'chat_usage_daily_key', column: 'cached_input_tokens' },
    statements: [`ALTER TABLE chat_usage_daily_key ADD COLUMN cached_input_tokens INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 259,
    skipIfColumnExists: { table: 'chat_usage_daily_period', column: 'cached_input_tokens' },
    statements: [`ALTER TABLE chat_usage_daily_period ADD COLUMN cached_input_tokens INTEGER NOT NULL DEFAULT 0`],
  },
  {
    // A Memos token is no longer a session: `scope` says what it may reach. The parent link follows in
    // the next version, because the ledger spends one version per added column.
    version: 260,
    skipIfColumnExists: { table: 'memos_tokens', column: 'scope' },
    statements: [
      `ALTER TABLE memos_tokens ADD COLUMN scope TEXT NOT NULL DEFAULT 'memos'`,
    ],
  },
  {
    // `parent_token_id` remembers which token minted this one so revoking the parent takes its children
    // with it; a row written before this version has no parent. Accounts that already ran the old
    // combined 260 have the column, so the guard satisfies this version without re-adding it.
    version: 261,
    skipIfColumnExists: { table: 'memos_tokens', column: 'parent_token_id' },
    statements: [
      `ALTER TABLE memos_tokens ADD COLUMN parent_token_id TEXT`,
    ],
  },
  {
    // ScriptsHub is a wholly new surface, so this version creates tables rather than changes one.
    // The tables are also in `SCHEMA_STATEMENTS` for a fresh database; `IF NOT EXISTS` makes running
    // them here harmless on a database whose first boot already built them.
    version: 262,
    statements: SCRIPTSHUB_SCHEMA_STATEMENTS,
  },
  {
    // The compare tool's three tables arrive together because none of them can stand alone: an asset
    // without a project is an upload nobody kept, a project without assets names bytes that are not
    // there, and a run is the ledger that counts both. `skipIfColumnExists` is not used — this version
    // creates tables rather than adds columns to ones an older database already has.
    version: 263,
    statements: TOOLS_COMPARE_SCHEMA_STATEMENTS,
  },
  {
    // A revision's line counts are written when it is created, so the history panel can say +x/−y
    // without re-reading every snapshot on ordinary opens. Stored as JSON (`{"added":n,"removed":m}`)
    // because the line diff is a pair of numbers, not a second row per file.
    version: 264,
    skipIfColumnExists: { table: 'scriptshub_revisions', column: 'diff_stat' },
    statements: [
      `ALTER TABLE scriptshub_revisions ADD COLUMN diff_stat TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    // A sealed memo keeps its body in `content_cipher` and leaves `content` empty, so the server
    // never receives plaintext. The flag and the column arrive one version apart because the ledger
    // spends one version per added column; both are guarded so a database that already has them
    // simply records the numbers.
    version: 265,
    skipIfColumnExists: { table: 'memos_items', column: 'encrypted' },
    statements: [
      `ALTER TABLE memos_items ADD COLUMN encrypted INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 266,
    skipIfColumnExists: { table: 'memos_items', column: 'content_cipher' },
    statements: [
      `ALTER TABLE memos_items ADD COLUMN content_cipher TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    // A distribution is now one file's own address, not one per snippet. Rows already name a file;
    // this version re-points any row whose file has since disappeared at that snippet's first file
    // (the file the old single-card UI always published), drops rows whose snippet has no file left,
    // keeps the newest row when a file somehow has two, and only then declares the key. All of it is
    // `IF NOT EXISTS`/idempotent SQL, so a re-run on a repaired database changes nothing.
    version: 267,
    statements: [
      `UPDATE scriptshub_publications AS p
          SET file_id = (
            SELECT f.id FROM scriptshub_files f
             WHERE f.user_id = p.user_id AND f.snippet_id = p.snippet_id
             ORDER BY f.position, f.created_at LIMIT 1
          )
        WHERE NOT EXISTS (
          SELECT 1 FROM scriptshub_files f
           WHERE f.user_id = p.user_id AND f.snippet_id = p.snippet_id AND f.id = p.file_id
        )
          AND EXISTS (
            SELECT 1 FROM scriptshub_files f
             WHERE f.user_id = p.user_id AND f.snippet_id = p.snippet_id
          )`,
      `DELETE FROM scriptshub_publications AS p
        WHERE NOT EXISTS (
          SELECT 1 FROM scriptshub_files f
           WHERE f.user_id = p.user_id AND f.snippet_id = p.snippet_id
        )`,
      `DELETE FROM scriptshub_publications
        WHERE rowid NOT IN (
          SELECT MAX(rowid) FROM scriptshub_publications GROUP BY user_id, snippet_id, file_id
        )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_scriptshub_publications_file
         ON scriptshub_publications(user_id, snippet_id, file_id)`,
    ],
  },
  {
    // The notes lock column originally shipped as 266 in this branch, before Memos merged and took
    // 266 for `memos_items.content_cipher`. A database that already ran the old number has 266 in
    // its ledger, so the Memos entry is skipped and its column can be missing. Deleting 266 would
    // leave the ledger permanently short — the boot fingerprint caches the migration pass, so no
    // later boot revisits it. Instead this version makes 266's recorded effect true by adding the
    // column it names; from then on 266 is a legitimate Memos row in every ledger that has it.
    version: 268,
    skipIfColumnExists: { table: 'memos_items', column: 'content_cipher' },
    statements: [
      `ALTER TABLE memos_items ADD COLUMN content_cipher TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    // The lock marker itself: one column, one number, guarded so an old-number database (whose
    // column is already present) and a fresh install both record the number without re-adding it.
    version: 269,
    skipIfColumnExists: { table: 'notes', column: 'is_encrypted' },
    statements: [
      `ALTER TABLE notes ADD COLUMN is_encrypted INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    // The media library asks "is this asset still used?" by `asset_id`; the only index on the join
    // table is by post, so that question scanned every link row. One number, one index, guarded like
    // every other schema statement: a fresh install already has it from BLOG_ALL_SCHEMA_STATEMENTS.
    version: 270,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_blog_post_assets_asset
         ON blog_post_assets(user_id, asset_id)`,
    ],
  },
  {
    // The focus history's table and its two indexes. The table is also declared beside the other
    // `todos_*` tables, which are built before the ledger; this version is what records the work for
    // databases whose ledger was already past the number, and every statement is idempotent.
    version: 273,
    statements: [
      `CREATE TABLE IF NOT EXISTS todos_focus_runs (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        task_id TEXT,
        kind TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        ended_at INTEGER NOT NULL,
        planned_ms INTEGER NOT NULL,
        actual_ms INTEGER NOT NULL,
        completed INTEGER NOT NULL DEFAULT 0,
        day TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_todos_focus_day
         ON todos_focus_runs(user_id, day)`,
      `CREATE INDEX IF NOT EXISTS idx_todos_focus_task
         ON todos_focus_runs(user_id, task_id, started_at)`,
    ],
  },
  {
    // The importance half of the Eisenhower matrix, NULL while the matrix derives it. The column is
    // nullable on purpose: "not classified" and "classified not important" are different answers.
    version: 274,
    skipIfColumnExists: { table: 'todos_tasks', column: 'matrix_important' },
    statements: [
      `ALTER TABLE todos_tasks ADD COLUMN matrix_important INTEGER`,
    ],
  },
  {
    // The urgency half of the same pair, with the same tri-state.
    version: 275,
    skipIfColumnExists: { table: 'todos_tasks', column: 'matrix_urgent' },
    statements: [
      `ALTER TABLE todos_tasks ADD COLUMN matrix_urgent INTEGER`,
    ],
  },
  {
    // The network panel is a new surface: three tables, none of them changing a table an older
    // database already has, so this version states them as they are. They are also in
    // `SCHEMA_STATEMENTS` for a fresh database, where `IF NOT EXISTS` makes running them here harmless.
    version: 276,
    statements: TOOLS_NETWORK_PANEL_SCHEMA_STATEMENTS,
  },
  {
    // The prompt optimizer's own tables. Nothing here alters a table an older database has, and every
    // statement is idempotent, so a fresh install and a database already past this number agree.
    version: 277,
    statements: TOOLS_PROMPT_OPTIMIZER_SCHEMA_STATEMENTS,
  },
  {
    // Preview links need to be listed newest first, so the row records when it was minted. The column
    // is declared on the table above too; an existing database gets it here, guarded so a fresh one
    // records the version without re-adding it.
    version: 278,
    skipIfColumnExists: { table: 'blog_preview_tokens', column: 'created_at' },
    statements: [
      `ALTER TABLE blog_preview_tokens ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    // A preview link that has been opened at least once is shown as used in the admin, which is what
    // tells the owner the link reached a reader before it expired. NULL means never opened.
    version: 279,
    skipIfColumnExists: { table: 'blog_preview_tokens', column: 'used_at' },
    statements: [
      `ALTER TABLE blog_preview_tokens ADD COLUMN used_at INTEGER`,
    ],
  },
  {
    // Revoking a link stamps the row instead of deleting it, so the admin can still say the link
    // existed and was withdrawn before it ran out.
    version: 280,
    skipIfColumnExists: { table: 'blog_preview_tokens', column: 'revoked_at' },
    statements: [
      `ALTER TABLE blog_preview_tokens ADD COLUMN revoked_at INTEGER`,
    ],
  },
  {
    // A preview read arrives with the token and nothing else, so the lookup has to find the row by
    // its hash. The primary key starts with the owner, which would make that lookup a scan.
    version: 281,
    statements: [
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_blog_preview_tokens_hash
         ON blog_preview_tokens(token_hash)`,
    ],
  },
  {
    version: 282,
    statements: BLOG_NEWSLETTER_TABLE_STATEMENTS,
  },
  {
    version: 283,
    statements: BLOG_NEWSLETTER_INDEX_STATEMENTS,
  },
  {
    version: 284,
    statements: BLOG_LIKE_SCHEMA_STATEMENTS,
  },
  {
    version: 285,
    statements: BLOG_FAVORITE_SCHEMA_STATEMENTS,
  },
  {
    version: 286,
    statements: [
      `UPDATE blog_settings
       SET value = json_set(blog_settings.value, '$.items[' || entry.key || '].column', 'primary')
       FROM json_each(json_extract(blog_settings.value, '$.items')) AS entry
       WHERE blog_settings.key = 'widgets'
         AND json_extract(entry.value, '$.type') = 'stats'
         AND json_array_length(json_extract(blog_settings.value, '$.items')) = (
           SELECT COUNT(*) FROM json_each(json_extract(blog_settings.value, '$.items')) AS known
           WHERE json_extract(known.value, '$.type')
             IN ('profile', 'categories', 'series', 'tags', 'stats', 'calendar', 'announcement')
         )
         AND (
           SELECT COUNT(*) FROM json_each(json_extract(blog_settings.value, '$.items')) AS statsof
           WHERE json_extract(statsof.value, '$.type') = 'stats'
             AND json_extract(statsof.value, '$.column') = 'secondary'
         ) = 1
         AND (
           SELECT COUNT(*) FROM json_each(json_extract(blog_settings.value, '$.items')) AS calof
           WHERE json_extract(calof.value, '$.type') = 'calendar'
             AND json_extract(calof.value, '$.column') = 'secondary'
         ) = 1`,
    ],
  },
  {
    // The self-hosted AI gateway keeps its own quota ledger, key table and request evidence. Cloudflare's
    // GraphQL total reconciles it, but the gate must be local or concurrent requests would overshoot.
    // 287 starts here: 277–286 are already claimed on `test` (286 by the blog layout fix).
    version: 287,
    statements: AI_GATEWAY_SCHEMA_STATEMENTS,
  },
  {
    // Responses persistence (`previous_response_id`) and the retention ledger for generated images.
    // 288 follows 287; nothing above is touched.
    version: 288,
    statements: AI_GATEWAY_PERSISTENCE_SCHEMA_STATEMENTS,
  },
  {
    // Shortlinks analytics rollup: one row per link per UTC day. Kept beside the raw click ledger,
    // which stays the precise source for drills and custom ranges.
    version: 289,
    statements: [
      `CREATE TABLE IF NOT EXISTS tools_shortlinks_clicks_daily (
         user_id TEXT NOT NULL,
         link_id INTEGER NOT NULL,
         day TEXT NOT NULL,
         clicks INTEGER NOT NULL DEFAULT 0,
         last_updated INTEGER NOT NULL,
         PRIMARY KEY (user_id, link_id, day)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_tools_shortlinks_clicks_daily_user
         ON tools_shortlinks_clicks_daily(user_id, day)`,
    ],
  },
  {
    version: 290,
    statements: [
      `CREATE TABLE IF NOT EXISTS tools_shortlinks_breakdown_daily (
         user_id TEXT NOT NULL,
         link_id INTEGER NOT NULL,
         day TEXT NOT NULL,
         dimension TEXT NOT NULL,
         name TEXT NOT NULL,
         count INTEGER NOT NULL DEFAULT 0,
         last_updated INTEGER NOT NULL,
         PRIMARY KEY (user_id, link_id, day, dimension, name)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_tools_shortlinks_breakdown_daily_user
         ON tools_shortlinks_breakdown_daily(user_id, dimension, day)`,
    ],
  },
  {
    version: 291,
    skipIfColumnExists: { table: 'tools_shortlinks_links', column: 'last_clicked_at' },
    statements: [
      `ALTER TABLE tools_shortlinks_links ADD COLUMN last_clicked_at INTEGER`,
      `CREATE INDEX IF NOT EXISTS idx_tools_shortlinks_links_last_click
         ON tools_shortlinks_links(user_id, last_clicked_at DESC)`,
    ],
  },
  {
    version: 292,
    skipIfColumnExists: { table: 'tools_shortlinks_settings', column: 'stats_rollup_enabled' },
    statements: [
      `ALTER TABLE tools_shortlinks_settings ADD COLUMN stats_rollup_enabled INTEGER NOT NULL DEFAULT 1`,
    ],
  },
  {
    version: 293,
    skipIfColumnExists: { table: 'tools_shortlinks_links', column: 'lifecycle_state' },
    statements: [
      `ALTER TABLE tools_shortlinks_links ADD COLUMN lifecycle_state TEXT NOT NULL DEFAULT 'active'`,
      `CREATE INDEX IF NOT EXISTS idx_tools_shortlinks_links_lifecycle
         ON tools_shortlinks_links(user_id, lifecycle_state)`,
    ],
  },
  {
    version: 294,
    skipIfColumnExists: { table: 'tools_shortlinks_links', column: 'normalized_url' },
    statements: [
      `ALTER TABLE tools_shortlinks_links ADD COLUMN normalized_url TEXT`,
      `UPDATE tools_shortlinks_links SET normalized_url = lower(trim(url)) WHERE normalized_url IS NULL`,
      `UPDATE tools_shortlinks_links SET normalized_url = NULL
        WHERE id NOT IN (SELECT MIN(id) FROM tools_shortlinks_links GROUP BY user_id, normalized_url)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_tools_shortlinks_links_normalized_url
         ON tools_shortlinks_links(user_id, normalized_url) WHERE normalized_url IS NOT NULL`,
      `UPDATE tools_shortlinks_bundles SET name = name || ' #' || id
        WHERE id NOT IN (SELECT MIN(id) FROM tools_shortlinks_bundles GROUP BY user_id, name)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_tools_shortlinks_bundles_name
         ON tools_shortlinks_bundles(user_id, name)`,
    ],
  },
  {
    version: 295,
    skipIfColumnExists: { table: 'tools_shortlinks_links', column: 'edge_flags' },
    statements: [
      `ALTER TABLE tools_shortlinks_links ADD COLUMN edge_flags INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 296,
    statements: [
      `CREATE TABLE IF NOT EXISTS tools_shortlinks_tags (
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, name)
      )`,
      `CREATE TABLE IF NOT EXISTS tools_shortlinks_link_tags (
        user_id TEXT NOT NULL,
        link_id INTEGER NOT NULL,
        tag_name TEXT NOT NULL,
        PRIMARY KEY (user_id, link_id, tag_name)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_tools_shortlinks_link_tags_tag
         ON tools_shortlinks_link_tags(user_id, tag_name)`,
    ],
  },
  {
    version: 297,
    skipIfColumnExists: { table: 'tools_shortlinks_links', column: 'routing_rules' },
    statements: [
      `ALTER TABLE tools_shortlinks_links ADD COLUMN routing_rules TEXT`,
    ],
  },
  {
    version: 298,
    statements: WEBSSH_SCHEMA_STATEMENTS,
  },
  {
    // Per-account switches for routing relay traffic through an AI Gateway. 299 is the first number
    // free above the short-link batch (289–297), and WebSSH spent 298 on its own branch.
    // A fresh database also gets the table from `SCHEMA_STATEMENTS`, where `IF NOT EXISTS` applies.
    version: 299,
    statements: AI_GATEWAY_ROUTING_SCHEMA_STATEMENTS,
  },
  {
    version: 301,
    statements: WEBSSH_DASHBOARD_SCHEMA_STATEMENTS,
  },
  {
    version: 304,
    statements: WEBSSH_FORWARD_SCHEMA_STATEMENTS,
  },
  {
    // The WebSSH AI handoff note. 313 is the first free number above the other WebSSH lanes
    // (301 monitoring, 304 files/forwarding); every statement is `IF NOT EXISTS`, so a fresh
    // database and one already past this number agree.
    version: 313,
    statements: WEBSSH_AI_SUMMARY_SCHEMA_STATEMENTS,
  },
  {
    // Open Graph preview payloads for social crawlers. 314 is the first free short-link number:
    // 300–313 belong to other branches (301 monitoring, 304 files/forwarding, 307+ terminal,
    // 310–312 host list UI, 313 WebSSH-AI).
    version: 314,
    skipIfColumnExists: { table: 'tools_shortlinks_links', column: 'og_preview' },
    statements: [
      `ALTER TABLE tools_shortlinks_links ADD COLUMN og_preview TEXT`,
    ],
  },
  {
    version: 315,
    statements: WEBSSH_HOST_METADATA_STATEMENTS,
  },
  {
    version: 316,
    statements: WEBSSH_PROVIDERS_SCHEMA_STATEMENTS,
  },
  {
    version: 317,
    statements: WEBSSH_HOST_FILTER_INDEX_STATEMENTS,
  },
  {
    version: 318,
    skipIfColumnExists: { table: 'webssh_hosts', column: 'egress' },
    statements: WEBSSH_HOST_EGRESS_STATEMENTS,
  },
  {
    version: 319,
    skipIfColumnExists: { table: 'webssh_sessions', column: 'region' },
    statements: WEBSSH_SESSION_REGION_STATEMENTS,
  },
  {
    version: 322,
    statements: DEVELOPMENT_CERTHUB_CORE_SCHEMA_STATEMENTS,
  },
  {
    version: 323,
    statements: DEVELOPMENT_CERTHUB_ASYNC_SCHEMA_STATEMENTS,
  },
  {
    version: 324,
    statements: DEVELOPMENT_CERTHUB_DNS_SCHEMA_STATEMENTS,
  },
  {
    version: 320,
    statements: DEVELOPMENT_ICONS_CORE_SCHEMA_STATEMENTS,
  },
  {
    version: 321,
    statements: DEVELOPMENT_ICONS_SETTINGS_STATEMENTS,
  },
  {
    // The password vault's old `recovery_hint` column held the first three characters of the master
    // password under a key shipped in the bundle; nothing has read it since 170, but the bytes stayed
    // in D1. 325 is the first number free above the reserved WebSSH/icon lanes (318–321) and the
    // certhub lane (322–324). A fresh database never has the column, so `skipIfColumnMissing` makes
    // the version a no-op there and the ledger still records that the question was asked.
    version: 325,
    skipIfColumnMissing: { table: 'tools_password_vault', column: 'recovery_hint' },
    statements: [
      `ALTER TABLE tools_password_vault DROP COLUMN recovery_hint`,
    ],
  },
  {
    // The password module's security log: unlock, re-auth, reset, wipe, restore, backup and refused
    // confirmations, queryable from the UI. Idempotent through `IF NOT EXISTS`, and 326 sits beside
    // 325 above the same reserved lanes.
    version: 326,
    statements: TOOLS_PASSWORD_SCHEMA_STATEMENTS,
  },
  {
    version: 327,
    statements: DEVELOPMENT_ICONS_OUTPUTS_STATEMENTS,
  },
  {
    version: 328,
    statements: DEVELOPMENT_ICONS_JOB_EXECUTION_STATEMENTS,
    skipIfColumnExists: { table: 'development_icons_jobs', column: 'execution' },
  },
  {
    // The reader's own choice of verifier cost (low/standard/high) plus the verify times this
    // deployment measured for the tiers it has actually run. 329 is the first number free above the
    // reserved 318–321 (WebSSH/icons), 322–324 (certhub) and 327–328 (other lanes); `skipIfColumnExists`
    // makes this a no-op on a database whose settings table already carries the column, and on a
    // fresh database the statements above already created it.
    version: 329,
    skipIfColumnExists: { table: 'tools_password_settings', column: 'verifier_cost' },
    statements: [
      `ALTER TABLE tools_password_settings ADD COLUMN verifier_cost INTEGER NOT NULL DEFAULT 10`,
      `ALTER TABLE tools_password_settings ADD COLUMN verifier_samples TEXT NOT NULL DEFAULT '{}'`,
      `ALTER TABLE tools_password_settings ADD COLUMN verifier_measured_at INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 340,
    statements: DEVELOPMENT_DATABASE_GUARD_SCHEMA_STATEMENTS,
  },
  {
    version: 350,
    statements: DEVELOPMENT_XGET_AUDIT_SCHEMA_STATEMENTS,
  },
  {
    // The missing-provider audit line is read by "was this reported in the last hour?" on every
    // queue wake; without (order, kind, created_at) the read walks the order's whole event history.
    // 360 starts a fresh lane above the reservations for the api-client (330), database-studio (340)
    // and xget (350) branches.
    version: 360,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_certhub_events_user_order_kind
         ON development_certhub_events(user_id, order_id, kind, created_at DESC)`,
    ],
  },
  {
    // Auto-binding a stored order walks the account's providers once per waiting order; the zone
    // name is the column that decides the match, so it gets the index rather than a full table scan.
    // 340/350/360 belong to the database-studio, xget and earlier certhub lanes, so this starts at 380.
    version: 380,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_certhub_dns_user_zone
         ON development_certhub_dns_providers(user_id, zone_name)`,
    ],
  },
  {
    version: 381,
    statements: DEVELOPMENT_GITHUB_APPS_SCHEMA_STATEMENTS,
  },
  {
    version: 382,
    statements: DEVELOPMENT_GITHUB_APPS_UPDATE_CHECK_MIGRATION,
  },
  {
    version: 383,
    statements: DEVELOPMENT_GITHUB_APPS_SKIPPED_TAG_MIGRATION,
  },
  {
    version: 384,
    statements: DEVELOPMENT_GITHUB_COLLECTION_PARENT_MIGRATION,
  },
  {
    // The project tables were numbered 287+ on their own branch; `test` had already spent
    // 287–384, so they follow it here rather than reusing a version the ledger already holds.
    version: 385,
    statements: PROJECT_CORE_SCHEMA_STATEMENTS,
  },
  {
    version: 386,
    statements: PROJECT_CONTENT_SCHEMA_STATEMENTS,
  },
  {
    version: 387,
    statements: PROJECT_AUX_SCHEMA_STATEMENTS,
  },
  {
    version: 388,
    statements: PROJECT_ENHANCE_SCHEMA_STATEMENTS,
  },
  {
    // The view type list lives in PROJECT_VIEW_TYPES and is enforced by ProjectViewTypeSchema at the
    // API boundary. The table used to repeat it as a CHECK, which a new view type could not get past:
    // CREATE TABLE IF NOT EXISTS leaves an existing constraint alone, so adding 'dashboard' to the
    // enum made the write fail with a 500 on every database created before it. Rebuild without the
    // duplicate list, carrying every row across unchanged.
    version: 390,
    statements: [
      `CREATE TABLE IF NOT EXISTS project_views_rebuild (
         id TEXT PRIMARY KEY,
         board_id TEXT NOT NULL,
         title TEXT NOT NULL DEFAULT '',
         view_type TEXT NOT NULL,
         fields TEXT NOT NULL DEFAULT '{}',
         position REAL NOT NULL DEFAULT 0,
         created_by TEXT NOT NULL,
         modified_by TEXT NOT NULL,
         create_at INTEGER NOT NULL,
         update_at INTEGER NOT NULL,
         delete_at INTEGER NOT NULL DEFAULT 0
       )`,
      `INSERT INTO project_views_rebuild
         (id, board_id, title, view_type, fields, position, created_by, modified_by, create_at, update_at, delete_at)
         SELECT id, board_id, title, view_type, fields, position, created_by, modified_by, create_at, update_at, delete_at
         FROM project_views`,
      'DROP TABLE project_views',
      'ALTER TABLE project_views_rebuild RENAME TO project_views',
      `CREATE INDEX IF NOT EXISTS idx_project_views_board
         ON project_views(board_id, delete_at, position)`,
    ],
  },
  {
    // Archiving a board hides it from the live list without deleting it; the column defaults to 0 so
    // every existing board stays live. Guarded so a fresh database (whose CREATE TABLE already carries
    // the column) records the version without re-adding it.
    version: 391,
    skipIfColumnExists: { table: 'project_boards', column: 'archived' },
    statements: ['ALTER TABLE project_boards ADD COLUMN archived INTEGER NOT NULL DEFAULT 0'],
  },
  {
    // A repeating card stores its rule as JSON; null is an ordinary card. Guarded so a fresh database
    // (whose CREATE TABLE already carries the column) records the version without re-adding it.
    version: 392,
    skipIfColumnExists: { table: 'project_cards', column: 'recurrence' },
    statements: ['ALTER TABLE project_cards ADD COLUMN recurrence TEXT'],
  },
  {
    // Public links expose comments only after the owner opts in; the default keeps existing shares
    // private. Guarded so a fresh database, whose CREATE TABLE already carries the column, records
    // the version without re-adding it.
    version: 393,
    skipIfColumnExists: { table: 'project_shares', column: 'show_comments' },
    statements: ['ALTER TABLE project_shares ADD COLUMN show_comments INTEGER NOT NULL DEFAULT 0'],
  },
  {
    // Time tracking writes its own intervals rather than a running total, so a correction is a row
    // edit and two people timing the same card cannot overwrite each other.
    version: 394,
    statements: PROJECT_TIME_SCHEMA_STATEMENTS,
  },
]
