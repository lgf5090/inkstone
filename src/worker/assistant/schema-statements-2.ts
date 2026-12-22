import { CHAT_ATTACHMENT_QUOTA_BYTES, CHAT_ATTACHMENT_QUOTA_COUNT } from '@shared/assistant'

/** Assistant database schema statements (shard 2; order must not change). */
export const ASSISTANT_SCHEMA_STATEMENTS_2: readonly string[] = [

  // The versions a draft has been through.
  //
  // The artifact row is the head: its title and content are exactly the version its `version` number
  // names. A version row is immutable except for a manual edit, which updates the head version in place;
  // an assistant write and a restore both append a new version, so the history is never rewritten. That
  // is what makes it safe for a model to edit a draft: the previous text is always one row away.
  //
  // `source` says how the version came to exist, not what the reader later typed into it. `message_id`
  // points at the assistant turn that produced an assistant version so the history can say where it came
  // from; it is null for user edits, imports and restores.
  `CREATE TABLE IF NOT EXISTS chat_artifact_versions (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    artifact_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('user','assistant','restore','import')),
    message_id TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,

  `CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_artifact_versions_unique
     ON chat_artifact_versions(user_id, artifact_id, version)`,

  `CREATE INDEX IF NOT EXISTS idx_chat_artifact_versions_conversation
     ON chat_artifact_versions(user_id, conversation_id, version DESC)`,


  // Which conversations have written which notes.
  //
  // The notebook's own backlink panel is built from `[[links]]` in note text, so a note the assistant
  // wrote has no backlinks at all — nothing points at it, because a conversation is not a note. This is
  // the other half of that panel: the notes a thread wrote, so the note can say where it came from and
  // the reader can go back to the exchange that produced it.
  //
  // One row per (note, conversation) rather than per write: a thread that appends to a note three times
  // is still one origin, and the panel is a list of threads, not of edits.
  `CREATE TABLE IF NOT EXISTS chat_note_writes (
    user_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, note_id, conversation_id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_note_writes_note
     ON chat_note_writes(user_id, note_id, created_at DESC)`,


  // The chat's own uploads: a pasted picture or a dropped document that feeds one turn. The key column
  // is the R2 object path, so deleting the row and deleting the object are the same operation.
  `CREATE TABLE IF NOT EXISTS chat_attachments (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    kind TEXT NOT NULL,
    folder_id TEXT,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL DEFAULT '',
    size INTEGER NOT NULL,
    key TEXT NOT NULL,
    extracted_text TEXT,
    is_starred INTEGER NOT NULL DEFAULT 0,
    is_pinned INTEGER NOT NULL DEFAULT 0,
    tags TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_attachments_user
     ON chat_attachments(user_id, created_at)`,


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


  // The join table mirrors note_tags: one row in tags, shared by whatever it labels.
  `CREATE TABLE IF NOT EXISTS chat_conversation_tags (
    user_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    tag_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, conversation_id, tag_id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_conversation_tags_tag
     ON chat_conversation_tags(user_id, tag_id)`,


  `CREATE TABLE IF NOT EXISTS chat_messages (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user','assistant')),
    content TEXT NOT NULL DEFAULT '',
    reasoning TEXT NOT NULL DEFAULT '',
    tools TEXT NOT NULL DEFAULT '[]',
    attachments TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'complete',
    error TEXT,
    source TEXT NOT NULL DEFAULT 'chat',
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cached_input_tokens INTEGER,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    model_label TEXT NOT NULL DEFAULT '',
    feedback TEXT NOT NULL DEFAULT '',
    sources TEXT NOT NULL DEFAULT '[]',
    scopes TEXT NOT NULL DEFAULT '[]',
    -- The follow-up chips a naming pass volunteered for this answer, kept on the answer itself. A JSON array
    -- of at most three trimmed strings, [] when there are none — the same shape sources and scopes carry.
    -- NOT NULL with a default so a restore's INSERT OR IGNORE never drops a whole message over a missing
    -- key, exactly as every other array column here already does, and so a row written before the column and a
    -- row that got no suggestions read back identically.
    suggestions TEXT NOT NULL DEFAULT '[]',
    -- The answer the reader kept. Nullable rather than a flag with a default, because the state the column
    -- describes is "kept since when": the moment is what the saved list orders by and what a reader who
    -- comes back next month wants to see, and a flag would have to be joined to a timestamp anyway. NULL is
    -- every turn nobody kept, including every row that predates the column — the reading that loses nothing.
    saved_at INTEGER,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_messages_conversation
     ON chat_messages(user_id, conversation_id, created_at, id)`,

  `CREATE INDEX IF NOT EXISTS idx_chat_messages_user
     ON chat_messages(user_id, created_at)`,

  // The kept answers, newest kept first. Without this the list walks every turn the account has ever
  // stored to find the few dozen a reader pressed ⭐ on, and the account column leads so the walk starts
  // inside one tenant rather than across the table.
  `CREATE INDEX IF NOT EXISTS idx_chat_messages_saved
     ON chat_messages(user_id, saved_at DESC, id)`,


  `CREATE TABLE IF NOT EXISTS chat_import_threads (
    user_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    message_count INTEGER NOT NULL DEFAULT 0,
    completed_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, thread_id)
  )`,


  /**
   * The answers a retry displaced, one row each.
   *
   * The turn itself keeps a single `chat_messages` row and the reader pages through these. Storing the
   * model as text rather than as an id is deliberate: a version the reader can still open must survive
   * the model that produced it being deleted.
   */
  `CREATE TABLE IF NOT EXISTS chat_answer_versions (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    content TEXT NOT NULL,
    reasoning TEXT NOT NULL DEFAULT '',
    tools TEXT NOT NULL DEFAULT '[]',
    sources TEXT NOT NULL DEFAULT '[]',
    attachments TEXT NOT NULL DEFAULT '[]',
    suggestions TEXT NOT NULL DEFAULT '[]',
    model_label TEXT NOT NULL DEFAULT '',
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_answer_versions_message
     ON chat_answer_versions(user_id, message_id, created_at, id)`,


  /**
   * External MCP servers the reader added.
   *
   * The bearer header is stored encrypted, and only its length is ever selected: a listing that returned
   * the ciphertext would let a stolen backup be replayed against the third party.
   *
   * The two `oauth_` columns are the outbound half of the MCP authorization spec, split because the two
   * halves have different secrecy. The token, the client secret and the PKCE verifier go through the vault;
   * the discovered endpoints, the granted scopes and the expiry are plain, because the settings screen has
   * to say "authorized until Friday" for a whole list of servers without paying one decrypt per row.
   */
  `CREATE TABLE IF NOT EXISTS chat_mcp_servers (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    label TEXT NOT NULL,
    url TEXT NOT NULL,
    header_ciphertext TEXT NOT NULL DEFAULT '',
    oauth_ciphertext TEXT NOT NULL DEFAULT '',
    oauth_meta TEXT NOT NULL DEFAULT '{}',
    description TEXT NOT NULL DEFAULT '',
    transport TEXT NOT NULL DEFAULT 'streamableHttp',
    timeout_seconds INTEGER NOT NULL DEFAULT 30,
    enabled INTEGER NOT NULL DEFAULT 1,
    tool_mode TEXT NOT NULL DEFAULT 'ask',
    tool_modes TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_mcp_servers_user
     ON chat_mcp_servers(user_id, created_at)`,


  `CREATE TABLE IF NOT EXISTS chat_memories (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    content TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'other',
    source TEXT NOT NULL DEFAULT 'manual',
    status TEXT NOT NULL DEFAULT 'active',
    superseded_by TEXT,
    valid_from TEXT,
    valid_until TEXT,
    project_id TEXT,
    note_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_memories_user_updated
     ON chat_memories(user_id, updated_at DESC)`,

  `CREATE INDEX IF NOT EXISTS idx_chat_memories_status
     ON chat_memories(user_id, status, updated_at)`,

  `CREATE INDEX IF NOT EXISTS idx_chat_memories_superseded
     ON chat_memories(user_id, superseded_by)`,

  // Which facts were written out of which page. The note's own backlink panel asks this — "what does the
  // assistant remember about this page?" — and it is the only memory read that does not arrive through a
  // project, a status or the account's whole list, so without this index the answer is a walk over every
  // fact the reader has saved.
  `CREATE INDEX IF NOT EXISTS idx_chat_memories_note
     ON chat_memories(user_id, note_id, updated_at DESC)`,


  // One embedding per memory, in the same blob layout as ai_note_embeddings so the app's own
  // encoder and cosine helpers are the only implementation of either.
  `CREATE TABLE IF NOT EXISTS chat_memory_embeddings (
    user_id TEXT NOT NULL,
    memory_id TEXT NOT NULL,
    model TEXT NOT NULL,
    vector BLOB NOT NULL,
    norm REAL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, memory_id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_memory_embeddings_user
     ON chat_memory_embeddings(user_id, updated_at)`,


  `CREATE TABLE IF NOT EXISTS chat_memory_reviews (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    memory_id TEXT NOT NULL,
    other_id TEXT NOT NULL,
    relationship TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_reviews_memory
     ON chat_memory_reviews(user_id, memory_id)`,

  `CREATE INDEX IF NOT EXISTS idx_chat_reviews_other
     ON chat_memory_reviews(user_id, other_id)`,


  // The task list lives in `todos_tasks` (see `../todos/schema.ts`). It began here, when the chat was
  // the only surface that could create one; the to-do app now owns the table, and `migrateTaskTable`
  // moves an older database's rows across once.

  `CREATE TABLE IF NOT EXISTS chat_projects (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    icon TEXT NOT NULL DEFAULT '',
    instructions TEXT NOT NULL DEFAULT '',
    note_scope TEXT NOT NULL DEFAULT '[]',
    exclude_scope TEXT NOT NULL DEFAULT '[]',
    note_ids TEXT NOT NULL DEFAULT '[]',
    model_id TEXT,
    tools TEXT NOT NULL DEFAULT '[]',
    tools_limited INTEGER NOT NULL DEFAULT 0,
    tool_overrides TEXT NOT NULL DEFAULT '{}',
    skill_ids TEXT NOT NULL DEFAULT '[]',
    group_name TEXT NOT NULL DEFAULT '',
    settings_json TEXT NOT NULL DEFAULT '{}',
    knowledge_base_ids TEXT NOT NULL DEFAULT '[]',
    focus_sync INTEGER NOT NULL DEFAULT 1,
    time_aware INTEGER NOT NULL DEFAULT 1,
    read_project_instructions INTEGER NOT NULL DEFAULT 0,
    position REAL NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,

  `CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_projects_unique
     ON chat_projects(user_id, lower(name))`,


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


  `CREATE TABLE IF NOT EXISTS chat_automations (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    message TEXT NOT NULL DEFAULT '',
    schedule TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'scheduled',
    next_run INTEGER,
    last_run INTEGER,
    last_result TEXT,
    last_error TEXT,
    run_count INTEGER NOT NULL DEFAULT 0,
    claimed_at INTEGER,
    target_folder_id TEXT,
    target_note_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
]
