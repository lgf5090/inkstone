/** Assistant database schema statements (shard 1; order must not change). */
export const ASSISTANT_SCHEMA_STATEMENTS_1: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS chat_settings (
    user_id TEXT PRIMARY KEY,
    config TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL
  )`,


  `CREATE TABLE IF NOT EXISTS chat_providers (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    label TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT '',
    protocol TEXT NOT NULL,
    base_url TEXT NOT NULL,
    endpoints TEXT NOT NULL DEFAULT '{}',
    reasoning_dialect TEXT,
    key_ciphertext TEXT NOT NULL DEFAULT '',
    -- The last four characters of the stored key, so the settings row can prove which key it holds
    -- without the ciphertext ever being decrypted for a listing. Empty when no key is stored.
    key_hint TEXT NOT NULL DEFAULT '',
    key_last_used_at INTEGER,
    sticky INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_providers_user
     ON chat_providers(user_id, created_at)`,


  // The extra keys a provider may rotate through, beside the one on the provider's own row. A reader
  // with two accounts at one vendor gets both rate limits, and a key that starts failing can be switched
  // off without losing it. The ciphertext is the same vault material the provider's own key is.
  `CREATE TABLE IF NOT EXISTS chat_provider_keys (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    key_ciphertext TEXT NOT NULL DEFAULT '',
    key_hint TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    last_used_at INTEGER,
    error_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    cooling_until INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_provider_keys_provider
     ON chat_provider_keys(user_id, provider_id, created_at)`,


  /**
   * One line per attempt at the provider, because "which key, which model, how did it go" is a question
   * the daily rollups cannot answer: they keep totals per day, and a reader debugging a key needs the
   * individual attempts — including the ones that never produced a token count.
   *
   * The request body is not here unless the reader turned that on in settings. A prompt is the reader's
   * own writing and this table is the one place it would outlive the conversation, so the column stays
   * null by default rather than being written and hidden.
   */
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
    conversation_id TEXT NOT NULL DEFAULT '',
    model_id TEXT NOT NULL DEFAULT '',
    attempt INTEGER NOT NULL DEFAULT 1,
    note TEXT NOT NULL DEFAULT '',
    starred INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_request_logs_at ON chat_request_logs(user_id, at DESC)`,

  `CREATE INDEX IF NOT EXISTS idx_chat_request_logs_key ON chat_request_logs(user_id, key_id, at DESC)`,

  `CREATE INDEX IF NOT EXISTS idx_chat_request_logs_filter ON chat_request_logs(user_id, provider_id, ok, at DESC)`,

  `CREATE INDEX IF NOT EXISTS idx_chat_request_logs_conversation ON chat_request_logs(user_id, conversation_id, at DESC)`,

  `CREATE INDEX IF NOT EXISTS idx_chat_request_logs_status ON chat_request_logs(user_id, ok, at DESC)`,

  `CREATE INDEX IF NOT EXISTS idx_chat_request_logs_model ON chat_request_logs(user_id, model_label, at DESC)`,

  `CREATE INDEX IF NOT EXISTS idx_chat_request_logs_key_hint ON chat_request_logs(user_id, key_hint, at DESC)`,

  `CREATE INDEX IF NOT EXISTS idx_chat_request_logs_operation ON chat_request_logs(user_id, operation, at DESC)`,

  `CREATE INDEX IF NOT EXISTS idx_chat_request_logs_attempt ON chat_request_logs(user_id, attempt, at DESC)`,

  `CREATE INDEX IF NOT EXISTS idx_chat_request_logs_latency ON chat_request_logs(user_id, latency_ms, at DESC)`,


  /**
   * Security events are deliberately separate from `chat_activity`: that feed keeps only its newest
   * rows, so an ordinary turn could quietly evict the record of a plaintext key disclosure. These rows
   * carry which session and address asked, and are never trimmed by the activity sweep.
   */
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


  /**
   * A reveal ticket is redeemed once by the session that asked for it, seconds after it is issued.
   * Keeping it in D1 makes redemption atomic across isolates; the plaintext itself is never stored here.
   */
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


  /** One atomic counter per account, scope and fixed window, shared by probe and Worker throttles. */
  `CREATE TABLE IF NOT EXISTS chat_rate_limits (
    user_id TEXT NOT NULL,
    scope TEXT NOT NULL,
    window_start INTEGER NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, scope, window_start)
  )`,


  /**
   * A model one key could not serve, asked apart from the key's own health.
   *
   * Keys on the same provider can carry different entitlements, so "this key has no access to that model"
   * is not the same fact as "this key is broken" — cooling the whole key for a model it was never allowed
   * to reach takes a working credential out of every other turn. One row per key and model, expiring on
   * its own.
   */
  `CREATE TABLE IF NOT EXISTS chat_provider_key_model_cooldowns (
    user_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    key_id TEXT NOT NULL,
    model TEXT NOT NULL,
    cooling_until INTEGER NOT NULL,
    PRIMARY KEY (user_id, provider_id, key_id, model)
  )`,


  /**
   * The last time one stored key was asked whether it still works.
   *
   * Its own table rather than four more columns on two tables, because the subject is "one key of one
   * provider" and that already has a key shape: the provider's own credential has no row in
   * `chat_provider_keys`, so `key_id = ''` names it here without inventing a second column set. One row
   * per key, replaced on every probe — a history of probe results would be a log nobody reads, and the
   * usage tables already answer "which key did the work".
   */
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


  /**
   * The key the reader stores for one hosted web-search engine.
   *
   * It is its own table rather than a settings field because `chat_settings` is a plaintext JSON blob and a
   * search key is a credential: a settings row is read by every surface, written by a patch, and copied into
   * a backup file. Here the only thing that ever leaves is `key_hint`, the last four characters, which is the
   * same bargain `chat_provider_keys` makes — and this table is not in the backup's column list at all, so a
   * restored account has to type its key again rather than receive one it never sent.
   *
   * Keyed by `(user_id, engine)` instead of an id, because there is exactly one key per engine per reader:
   * a second one is not a second credential the vendor would honour, it is the same account, and replacing
   * it is an update on the row the engine names.
   */
  `CREATE TABLE IF NOT EXISTS chat_search_keys (
    user_id TEXT NOT NULL,
    engine TEXT NOT NULL,
    key_ciphertext TEXT NOT NULL DEFAULT '',
    -- The last four characters of the stored key, so the settings screen can say which key it holds without
    -- the ciphertext ever being decrypted for a listing. Empty when no key is stored.
    key_hint TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, engine)
  )`,


  /**
   * The reader's own saved skills, the library behind the composer's `/` and ➕ entries.
   *
   * The table keeps the name it shipped under (`chat_prompts`, migration 48). A skill is what the row
   * always meant — the words plus the arrangement around them — so the product surface was renamed and
   * the storage name was not: renaming a table is not one of the two statements the migration ledger can
   * replay (`CREATE ... IF NOT EXISTS` and `ADD COLUMN`), and the boot creates the new name before the
   * ledger runs, so a rename migration could not tell a fresh database from one whose rows it had to
   * carry across. A wrong guess there is silent data loss, which is not worth the tidier noun.
   *
   * `group_name` rather than `group`: the latter is reserved in SQLite's own grammar, and a column that
   * needs quoting in every hand-written statement is a tax paid forever for a name saved once.
   *
   * The three binding columns turn a saved string into a standing arrangement: the words plus the tools
   * it wants, the note folders it reads, and the model that answers. They hold JSON ids rather than a
   * link table because a skill's whole point is to travel with the reader as one small object, and
   * nothing ever queries a skill *by* its tools. `icon` is the emoji it wears in the list, so a reader
   * with a dozen of them can find one by sight rather than by reading every title.
   */
  `CREATE TABLE IF NOT EXISTS chat_prompts (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    group_name TEXT NOT NULL DEFAULT '',
    tools TEXT NOT NULL DEFAULT '[]',
    scopes TEXT NOT NULL DEFAULT '[]',
    model_id TEXT,
    icon TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'prompt',
    description TEXT NOT NULL DEFAULT '',
    load_mode TEXT NOT NULL DEFAULT 'full',
    enabled INTEGER NOT NULL DEFAULT 1,
    source TEXT NOT NULL DEFAULT 'user',
    position REAL NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_prompts_user
     ON chat_prompts(user_id, updated_at)`,


  `CREATE TABLE IF NOT EXISTS chat_models (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    model TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    icon TEXT NOT NULL DEFAULT '',
    temperature REAL,
    max_output_tokens INTEGER,
    reasoning TEXT NOT NULL DEFAULT 'auto',
    context_tokens INTEGER,
    vendor_context_tokens INTEGER,
    vendor_max_output_tokens INTEGER,
    vision INTEGER NOT NULL DEFAULT 1,
    purpose TEXT NOT NULL DEFAULT 'chat',
    kind TEXT NOT NULL DEFAULT 'text',
    supports_tools INTEGER NOT NULL DEFAULT 1,
    no_tools INTEGER NOT NULL DEFAULT 0,
    max_input_tokens INTEGER,
    modalities TEXT NOT NULL DEFAULT '[]',
    top_p REAL,
    custom_params TEXT NOT NULL DEFAULT '[]',
    protocol TEXT,
    fallback_model_id TEXT,
    input_price REAL,
    output_price REAL,
    price_currency TEXT NOT NULL DEFAULT '',
    price_periods TEXT NOT NULL DEFAULT '[]',
    enabled INTEGER NOT NULL DEFAULT 1,
    position REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_models_provider
     ON chat_models(user_id, provider_id, position)`,


  `CREATE TABLE IF NOT EXISTS chat_conversations (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    summary TEXT,
    summary_upto INTEGER,
    pinned INTEGER NOT NULL DEFAULT 0,
    starred INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    ephemeral INTEGER NOT NULL DEFAULT 0,
    parent_id TEXT,
    fork_source_message_id TEXT,
    fork_target_message_id TEXT,
    folder_id TEXT,
    project_id TEXT,
    note_id TEXT,
    settings TEXT NOT NULL DEFAULT '{}',
    origin TEXT NOT NULL DEFAULT 'chat',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_conversations_user
     ON chat_conversations(user_id, updated_at DESC, id)`,

  `CREATE INDEX IF NOT EXISTS idx_chat_conversations_folder
     ON chat_conversations(user_id, folder_id, updated_at DESC)`,

  `CREATE INDEX IF NOT EXISTS idx_chat_conversations_project
     ON chat_conversations(user_id, project_id, updated_at DESC)`,

  `CREATE INDEX IF NOT EXISTS idx_chat_conversations_list
     ON chat_conversations(user_id, pinned DESC, updated_at DESC, id DESC) WHERE ephemeral = 0`,

  `CREATE INDEX IF NOT EXISTS idx_chat_conversations_active
     ON chat_conversations(user_id, pinned DESC, updated_at DESC, id DESC) WHERE ephemeral = 0 AND archived = 0`,


  // The drafts a conversation keeps beside it: a reply the reader pulled into a panel to work on, rather
  // than one they would have had to edit in place and so rewrite the transcript. `note_id` is the note a
  // draft was saved to, written by the panel when the reader files it and cleared when they unlink it;
  // while it is set the two surfaces edit one document, so it is null only for a draft that is still
  // nothing but a draft.
  `CREATE TABLE IF NOT EXISTS chat_artifacts (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    note_id TEXT,
    version INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_artifacts_conversation
     ON chat_artifacts(user_id, conversation_id, updated_at DESC)`,
]
