/** Assistant database schema statements (shard 3; order must not change). */
export const ASSISTANT_SCHEMA_STATEMENTS_3: readonly string[] = [
  `CREATE INDEX IF NOT EXISTS idx_chat_automations_due
     ON chat_automations(enabled, next_run)`,

  `CREATE INDEX IF NOT EXISTS idx_chat_automations_user
     ON chat_automations(user_id, enabled, next_run)`,


  `CREATE TABLE IF NOT EXISTS chat_runs (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    automation_id TEXT NOT NULL,
    automation_name TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    status TEXT NOT NULL,
    result TEXT,
    error TEXT,
    note_id TEXT,
    PRIMARY KEY (user_id, id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_runs_started
     ON chat_runs(user_id, started_at DESC)`,


  /**
   * What a routine delivered, and whether any device was ever told about it.
   *
   * `read_at` is the reader's own state and `pushed_at` is a delivery fact, and the two must not be
   * confused: the marker is stamped by `assistant/push-fanout.ts` the first time a push service accepts the
   * nudge for this row, and it is what makes a later cron catch-up fire idempotent. Null means "no device
   * ever accepted one" — including every row written before Web Push existed, which is the honest reading
   * rather than a backfill that would claim a send that never happened.
   *
   * `link` is where the thing the notice is about lives, spelled `<app>:<id>` — `todo:<task id>` today. It
   * is deliberately not a URL: a stored address would let whatever wrote the row point a reader's press at
   * a site this deployment never chose, and the client is the one that knows how to reach a task, what a
   * task it cannot read falls back to, and that the address it opens is same-origin by construction. Null
   * means the notice is only a message — a digest, a finished run — and pressing it expands the row instead
   * of moving the reader.
   */
  `CREATE TABLE IF NOT EXISTS chat_notifications (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    automation_id TEXT,
    link TEXT,
    read_at INTEGER,
    created_at INTEGER NOT NULL,
    pushed_at INTEGER,
    subscription_id TEXT,
    PRIMARY KEY (user_id, id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_notifications_user
     ON chat_notifications(user_id, created_at DESC)`,

  `CREATE INDEX IF NOT EXISTS idx_chat_notifications_unread
     ON chat_notifications(user_id, read_at, created_at)`,

  // The rows a catch-up fire is looking for: never nudged, newest first, one account at a time. Partial on
  // purpose — a deployment keeps every notification it ever delivered, and the ones already marked are not
  // candidates for anything, so they do not belong in the index the cron reads three times an hour.
  `CREATE INDEX IF NOT EXISTS idx_chat_notifications_unpushed
     ON chat_notifications(user_id, created_at) WHERE pushed_at IS NULL`,


  /**
   * The devices a reader has asked to be notified on.
   *
   * A row is a credential, not a preference. `endpoint` plus `p256dh` plus `auth` is everything needed to
   * put a notification on that machine, and whoever holds the triple holds it for as long as the row lives.
   * Three consequences are therefore fixed here and belong to any change to this table:
   *  - it is deliberately absent from `EXPORT_COLUMNS`, from `exportTables()` and from the backup reader, so
   *    no JSON export, share path or off-site snapshot ever carries it: a backup handed to another machine
   *    must not hand over the right to notify this one. A device's subscriptions are re-established by that
   *    device calling `PushManager.subscribe` again, which is the only renewal that is safe to rely on;
   *  - the triple never reaches a log line whole. `last_error` is written by the sender with a redacted
   *    description of the endpoint (origin plus a short digest), not with the endpoint itself;
   *  - the row is scoped and keyed by account like everything else here, and the delete paths are as
   *    careful as the read paths, because dropping another account's row would be denial plus a leak.
   */
  `CREATE TABLE IF NOT EXISTS chat_push_subscriptions (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    failures INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    PRIMARY KEY (user_id, id)
  )`,

  // One endpoint per account, once: a browser that renews its keys calls `subscribe` again at the same URL,
  // and the store upserts against this index rather than stacking a second credential for one device. It
  // leads with the account because every read here is one reader's device list.
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_push_subscriptions_endpoint
     ON chat_push_subscriptions(user_id, endpoint)`,


  `CREATE TABLE IF NOT EXISTS chat_pending_actions (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    tool TEXT NOT NULL,
    target_id TEXT NOT NULL,
    target_label TEXT NOT NULL DEFAULT '',
    args TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'pending',
    error TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    resolved_at INTEGER,
    PRIMARY KEY (user_id, id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_actions_conversation
     ON chat_pending_actions(user_id, conversation_id, created_at)`,

  `CREATE INDEX IF NOT EXISTS idx_chat_actions_pending
     ON chat_pending_actions(user_id, status, expires_at)`,


  `CREATE TABLE IF NOT EXISTS chat_usage_daily (
    user_id TEXT NOT NULL,
    day TEXT NOT NULL,
    requests INTEGER NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cached_input_tokens INTEGER NOT NULL DEFAULT 0,
    tool_calls INTEGER NOT NULL DEFAULT 0,
    scheduled_runs INTEGER NOT NULL DEFAULT 0,
    embeddings INTEGER NOT NULL DEFAULT 0,
    errors INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day)
  )`,


  // The same counters as `chat_usage_daily`, split by the model that answered. A day's total answers
  // "how much did I use"; this answers "which model, and what did it cost", which is the question a
  // reader with two providers and two prices actually has. Label is what the transcript shows and what
  // survives a model row being deleted; `model_id` rides beside it so a rename does not detach the cost
  // history, because a price resolved by id outlives the word the model was filed under. It is null for a
  // row whose label no longer names exactly one model — a guessed id would bill one model for another's.
  `CREATE TABLE IF NOT EXISTS chat_usage_daily_model (
    user_id TEXT NOT NULL,
    day TEXT NOT NULL,
    model_label TEXT NOT NULL,
    model_id TEXT,
    requests INTEGER NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cached_input_tokens INTEGER NOT NULL DEFAULT 0,
    tool_calls INTEGER NOT NULL DEFAULT 0,
    errors INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day, model_label)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_usage_model_user
     ON chat_usage_daily_model(user_id, day DESC)`,


  // The same counters a third time, split by the provider and key that answered as well as the model.
  // The model table cannot answer "which key spent this" — a provider with two keys on one model would
  // collide on its primary key — and the reader who is rotating keys is asking exactly that. The model
  // label rides along so a key-scoped view can still show which models that key paid for. Labels are
  // stored beside ids because a label is what the transcript shows and what survives a row being renamed
  // or deleted; `key_id` stays empty until a provider carries more than one key.
  `CREATE TABLE IF NOT EXISTS chat_usage_daily_key (
    user_id TEXT NOT NULL,
    day TEXT NOT NULL,
    model_label TEXT NOT NULL DEFAULT '',
    provider_id TEXT NOT NULL DEFAULT '',
    provider_label TEXT NOT NULL DEFAULT '',
    key_id TEXT NOT NULL DEFAULT '',
    key_label TEXT NOT NULL DEFAULT '',
    requests INTEGER NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cached_input_tokens INTEGER NOT NULL DEFAULT 0,
    tool_calls INTEGER NOT NULL DEFAULT 0,
    errors INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day, model_label, provider_id, key_id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_usage_key_user
     ON chat_usage_daily_key(user_id, day DESC)`,


  // The tokens a time-of-day price applies to, filed under the window that was in force when the turn
  // was recorded. It is a sidecar rather than a dimension on the two tables above: their primary keys
  // predate pricing windows, and a table with the same day and model split by a window keeps the
  // existing totals — and every quota read — exactly as they were. Tokens written before this table
  // existed, or outside every window, have no row here and are priced at the base rate.
  //
  // The provider and key ride along so the key dimension stays priced too; an empty pair is a turn that
  // never resolved a key, which counts toward its model and toward no key, the same reading the key
  // table itself makes. Labels are absent because the key row already carries them.
  `CREATE TABLE IF NOT EXISTS chat_usage_daily_period (
    user_id TEXT NOT NULL,
    day TEXT NOT NULL,
    model_label TEXT NOT NULL,
    model_id TEXT,
    period_id TEXT NOT NULL,
    provider_id TEXT NOT NULL DEFAULT '',
    key_id TEXT NOT NULL DEFAULT '',
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cached_input_tokens INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day, model_label, period_id, provider_id, key_id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_usage_period_user
     ON chat_usage_daily_period(user_id, day DESC)`,


  // One published conversation behind an unguessable slug. Its own table rather than a row in the notes
  // app's `shares`: that one is keyed by note and joined to `notes` everywhere, and a shared thread has
  // neither a note id nor a note title. The passcode hash, the expiry and the view count mean the same
  // thing in both, which is why the code that reads them is shared and only the table is not.
  //
  // `scope` is what the link publishes: the empty string for the whole thread, otherwise the picked
  // message ids in a canonical order. It is a column rather than a second table because everything else
  // about the link — the slug, the passcode, the expiry, the view count — means the same thing whichever
  // part of the thread it points at, and a reader who narrows a link should not be handed a second set of
  // rules for it. It is part of the key so that one thread can have a link for the whole of it and links
  // for particular exchanges at the same time, without either one overwriting the other.
  `CREATE TABLE IF NOT EXISTS chat_share_links (
    slug TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT '',
    password_hash TEXT,
    expires_at INTEGER,
    views INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,

  `CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_share_links_scope
     ON chat_share_links(user_id, conversation_id, scope)`,


  `CREATE TABLE IF NOT EXISTS chat_activity (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    type TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_activity_user
     ON chat_activity(user_id, created_at DESC)`,


  /**
   * One turn's claim on one conversation, and the words it had written when it last renewed.
   *
   * `lease_until` is the conversation's lock: a second tab is refused while it is in the future, and it is
   * renewed only from inside the running request, so a turn nobody is watching ages out on its own.
   * `started_at` is the token the claim was made under, and the only thing that can tell a turn's own lease
   * from one a second run has taken over.
   *
   * `partial_text` exists because those two facts were not enough on their own. A Worker isolate killed by
   * its CPU limit takes the request with it, and the answer is written to `chat_messages` at the end of a
   * turn, so the half that was already streamed had no row to live on — while this row went on holding the
   * conversation for the rest of `RUN_LEASE_MS`. It is carried here instead, by the renewal the turn already
   * makes, at a length ceiling (`RUN_PARTIAL_MAX_CHARS` in `@shared/assistant`) rather than in full.
   *
   * Nullable on purpose: NULL is a turn that has not written anything yet, which is not the same claim as
   * one that wrote an empty string. It is also not an archive — see the note on `EXPORT_COLUMNS` in
   * `store.ts`, which says why this row and its fragment never reach a backup. Reading it back is scoped by
   * `user_id` like every other query here, because the fragment is the account's own content.
   */
  `CREATE TABLE IF NOT EXISTS chat_active_runs (
    user_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    lease_until INTEGER NOT NULL,
    partial_text TEXT,
    PRIMARY KEY (user_id, conversation_id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_chat_active_runs_user
     ON chat_active_runs(user_id, lease_until)`,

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

  `CREATE TABLE IF NOT EXISTS chat_research_runs (
    user_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id)
  )`,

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
]
