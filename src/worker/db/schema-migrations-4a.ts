

import { SCRIPTSHUB_SCHEMA_STATEMENTS } from '../scriptshub/schema'
import { TOOLS_COMPARE_SCHEMA_STATEMENTS } from '../tools/compare/schema'
import { TOOLS_NETWORK_PANEL_SCHEMA_STATEMENTS } from '../tools/network-panel/schema'

import { TOOLS_PROMPT_OPTIMIZER_SCHEMA_STATEMENTS } from '../tools/prompt-optimizer/schema'

import type { SchemaMigration } from './schema-types'

export const SCHEMA_MIGRATIONS_4_A: readonly SchemaMigration[] = [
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
    // Shared comparisons can now carry an expiry, the same way nullable means "never expires" here.
    version: 602,
    skipIfColumnExists: { table: 'tools_compare_projects', column: 'share_expires_at' },
    statements: [
      `ALTER TABLE tools_compare_projects ADD COLUMN share_expires_at INTEGER`,
    ],
  },
  {
    // Asset lookups during project deletion and the run retention sweep both filter on these.
    version: 603,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_tools_compare_projects_left_asset
         ON tools_compare_projects(user_id, left_asset_id)`,
      `CREATE INDEX IF NOT EXISTS idx_tools_compare_projects_right_asset
         ON tools_compare_projects(user_id, right_asset_id)`,
      `CREATE INDEX IF NOT EXISTS idx_tools_compare_runs_created
         ON tools_compare_runs(created_at)`,
    ],
  },
  {
    // Prompt records now carry provenance (manual save, rewrite, feedback optimization, import) and
    // an optional version label. Guarded for databases that already ran the fresh table shape.
    version: 604,
    skipIfColumnExists: { table: 'tools_PromptOptimizer_records', column: 'source' },
    statements: [
      `ALTER TABLE tools_PromptOptimizer_records ADD COLUMN source TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    version: 605,
    skipIfColumnExists: { table: 'tools_PromptOptimizer_records', column: 'label' },
    statements: [
      `ALTER TABLE tools_PromptOptimizer_records ADD COLUMN label TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    // These three settings columns were superseded by prompt_optimizer_nav_view / workspace selection
    // and are never read or written. Dropping them keeps the settings contract minimal.
    version: 606,
    skipIfColumnMissing: { table: 'tools_PromptOptimizer_settings', column: 'basic_sub_mode' },
    statements: [`ALTER TABLE tools_PromptOptimizer_settings DROP COLUMN basic_sub_mode`],
  },
  {
    version: 607,
    skipIfColumnMissing: { table: 'tools_PromptOptimizer_settings', column: 'pro_sub_mode' },
    statements: [`ALTER TABLE tools_PromptOptimizer_settings DROP COLUMN pro_sub_mode`],
  },
  {
    version: 608,
    skipIfColumnMissing: { table: 'tools_PromptOptimizer_settings', column: 'image_sub_mode' },
    statements: [`ALTER TABLE tools_PromptOptimizer_settings DROP COLUMN image_sub_mode`],
  },
  {
    // Datasets and batch experiments: four tables, all IF NOT EXISTS so fresh databases that already
    // built them from the schema statements just record the version.
    version: 609,
    statements: TOOLS_PROMPT_OPTIMIZER_SCHEMA_STATEMENTS.filter((statement) => (
      statement.includes('tools_PromptOptimizer_datasets')
      || statement.includes('tools_PromptOptimizer_dataset_items')
      || statement.includes('tools_PromptOptimizer_experiments')
      || statement.includes('tools_PromptOptimizer_experiment_runs')
      || statement.includes('idx_tools_PromptOptimizer_datasets_user')
      || statement.includes('idx_tools_PromptOptimizer_dataset_items_dataset')
      || statement.includes('idx_tools_PromptOptimizer_experiments_user')
      || statement.includes('idx_tools_PromptOptimizer_experiment_runs_exp')
    )),
  },
]
