

import type { SchemaMigration } from './schema-types'

export const SCHEMA_MIGRATIONS_1_B: readonly SchemaMigration[] = [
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
  }
]
