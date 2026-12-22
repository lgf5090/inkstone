export const PROJECT_AUX_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS project_attachments (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    board_id TEXT NOT NULL,
    card_id TEXT,
    folder_id TEXT,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    storage TEXT NOT NULL DEFAULT 'r2' CHECK (storage IN ('r2','kv')),
    object_key TEXT NOT NULL,
    width INTEGER,
    height INTEGER,
    thumbnail_key TEXT,
    is_starred INTEGER NOT NULL DEFAULT 0,
    is_pinned INTEGER NOT NULL DEFAULT 0,
    tags TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_attachments_card
     ON project_attachments(card_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_project_attachments_user
     ON project_attachments(user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_project_attachments_board
     ON project_attachments(board_id, created_at DESC)`,

  // No subscriber type column: the reference's `channel` subscribers have no counterpart here.
  `CREATE TABLE IF NOT EXISTS project_subscriptions (
    block_type TEXT NOT NULL CHECK (block_type IN ('board','card')),
    block_id TEXT NOT NULL,
    subscriber_id TEXT NOT NULL,
    notified_at INTEGER NOT NULL DEFAULT 0,
    create_at INTEGER NOT NULL,
    delete_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (block_id, subscriber_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_subscriptions_subscriber
     ON project_subscriptions(subscriber_id, delete_at)`,
  `CREATE INDEX IF NOT EXISTS idx_project_subscriptions_block
     ON project_subscriptions(block_type, block_id, delete_at)`,

  `CREATE TABLE IF NOT EXISTS project_shares (
    slug TEXT PRIMARY KEY,
    board_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    password_hash TEXT,
    expires_at INTEGER,
    views INTEGER NOT NULL DEFAULT 0,
    show_comments INTEGER NOT NULL DEFAULT 0,
    intake_config TEXT NOT NULL DEFAULT '{"enabled":false,"editable":false,"title":"","propertyIds":[],"requiredPropertyIds":[]}',
    created_at INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_project_shares_board
     ON project_shares(user_id, board_id)`,

  `CREATE TABLE IF NOT EXISTS project_settings (
    user_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, key)
  )`,
]

/**
 * Per-property settings that are not part of the column list: which board a relation points at, a
 * formula, or which roles may read and edit the property. Kept beside `project_properties` so the
 * hot property table's shape does not change for every new capability.
 */
export const PROJECT_PROPERTY_CONFIG_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS project_property_configs (
    board_id TEXT NOT NULL,
    property_id TEXT NOT NULL,
    config TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (board_id, property_id)
  )`,
]

/** One row per worked interval on a card; `ended_at` null means the timer is still running. */
export const PROJECT_TIME_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS project_time_entries (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL,
    card_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_time_card
     ON project_time_entries(card_id, started_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_project_time_user
     ON project_time_entries(user_id, ended_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_project_time_running
     ON project_time_entries(card_id, user_id) WHERE ended_at IS NULL`,
]

export const PROJECT_ENHANCE_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS project_activity (
    board_id TEXT NOT NULL,
    id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    type TEXT NOT NULL,
    target_id TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (board_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_activity_board
     ON project_activity(board_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_project_activity_created
     ON project_activity(created_at)`,

  `CREATE TABLE IF NOT EXISTS project_card_links (
    from_card_id TEXT NOT NULL,
    to_card_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('blocks','parent')),
    board_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (from_card_id, to_card_id, kind)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_card_links_to
     ON project_card_links(to_card_id, kind)`,
  `CREATE INDEX IF NOT EXISTS idx_project_card_links_board
     ON project_card_links(board_id)`,

  `CREATE TABLE IF NOT EXISTS project_todo_links (
    card_id TEXT NOT NULL,
    todo_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (card_id, todo_id)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_project_todo_links_todo
     ON project_todo_links(todo_id)`,
]

export const PROJECT_RELATION_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS project_card_relations (
    board_id TEXT NOT NULL,
    from_card_id TEXT NOT NULL,
    to_card_id TEXT NOT NULL,
    property_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (from_card_id, property_id, to_card_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_card_relations_to
     ON project_card_relations(to_card_id)`,
  `CREATE INDEX IF NOT EXISTS idx_project_card_relations_board
     ON project_card_relations(board_id)`,
]

export const PROJECT_AUTOMATION_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS project_automations (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL,
    trigger TEXT NOT NULL,
    condition TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_automations_board
     ON project_automations(board_id, enabled)`,
]

/** Machine credentials and outbound deliveries. Token bytes are never stored; only their SHA-256. */
export const PROJECT_INTEGRATION_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS project_api_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    board_id TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL DEFAULT '',
    scope TEXT NOT NULL CHECK (scope IN ('read','write')),
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER,
    created_at INTEGER NOT NULL,
    revoked_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_api_tokens_user
     ON project_api_tokens(user_id, revoked_at)`,

  `CREATE TABLE IF NOT EXISTS project_webhooks (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL,
    url TEXT NOT NULL,
    secret TEXT NOT NULL,
    events TEXT NOT NULL DEFAULT '["*"]',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_webhooks_board
     ON project_webhooks(board_id, enabled)`,

  `CREATE TABLE IF NOT EXISTS project_webhook_deliveries (
    id TEXT PRIMARY KEY,
    webhook_id TEXT NOT NULL,
    board_id TEXT NOT NULL,
    event TEXT NOT NULL,
    payload TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','delivered','failed')),
    last_error TEXT NOT NULL DEFAULT '',
    message_id TEXT NOT NULL DEFAULT '',
    claim_token TEXT NOT NULL DEFAULT '',
    lease_until INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_webhook_deliveries_due
     ON project_webhook_deliveries(status, next_attempt_at)`,
]

/** Iterations own cards through an edge table, so a card can move between sprints without an ALTER. */
export const PROJECT_SPRINT_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS project_sprints (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL,
    name TEXT NOT NULL,
    goal TEXT NOT NULL DEFAULT '',
    start_at INTEGER NOT NULL,
    end_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('planned','active','completed')),
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    delete_at INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_sprints_board
     ON project_sprints(board_id, delete_at, start_at)`,

  `CREATE TABLE IF NOT EXISTS project_sprint_cards (
    card_id TEXT PRIMARY KEY,
    sprint_id TEXT NOT NULL,
    board_id TEXT NOT NULL,
    added_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_sprint_cards_sprint
     ON project_sprint_cards(sprint_id, board_id)`,
]

/** A replayed offline write must not create a second card. The receipt is scoped to the account. */
export const PROJECT_IDEMPOTENCY_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS project_write_receipts (
    user_id TEXT NOT NULL,
    key TEXT NOT NULL,
    status INTEGER NOT NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, key)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_write_receipts_created
     ON project_write_receipts(created_at)`,
]
