export const PROJECT_NATIVE_INTEGRATION_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS project_integrations (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL,
    provider TEXT NOT NULL CHECK (provider IN ('slack','github','jira')),
    config_ciphertext TEXT NOT NULL,
    target TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_project_integrations_board_provider
     ON project_integrations(board_id, provider)`,
  `CREATE TABLE IF NOT EXISTS project_external_links (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL,
    board_id TEXT NOT NULL,
    provider TEXT NOT NULL CHECK (provider IN ('github','jira')),
    external_id TEXT NOT NULL,
    external_url TEXT NOT NULL,
    title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('pending','ready')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(card_id, provider)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_external_links_board
     ON project_external_links(board_id, provider)`,
]

export const PROJECT_CALENDAR_LINK_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS project_calendar_links (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    calendar_id TEXT NOT NULL,
    event_id TEXT NOT NULL UNIQUE,
    property_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_calendar_links_card
     ON project_calendar_links(card_id, user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_project_calendar_links_user
     ON project_calendar_links(user_id, event_id)`,
]

export const PROJECT_NOTE_LINK_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS project_card_notes (
    card_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (card_id, note_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_card_notes_note
     ON project_card_notes(note_id, user_id, card_id)`,
  `CREATE INDEX IF NOT EXISTS idx_project_card_notes_user
     ON project_card_notes(user_id, card_id)`,
]

export const PROJECT_GUEST_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS project_intake_grants (
    card_id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL,
    share_slug TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    field_ids TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    revoked_at INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_intake_grants_share
     ON project_intake_grants(share_slug, card_id)`,
  `CREATE INDEX IF NOT EXISTS idx_project_intake_grants_board
     ON project_intake_grants(board_id, created_at DESC)`,
]

export const PROJECT_VERSION_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS project_card_versions (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL,
    board_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    title TEXT NOT NULL,
    payload TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_card_versions_card
     ON project_card_versions(card_id, created_at DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_project_card_versions_board
     ON project_card_versions(board_id, created_at DESC, id DESC)`,
]

export const PROJECT_AUDIT_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS project_activity_changes (
    id TEXT PRIMARY KEY,
    activity_id TEXT NOT NULL,
    board_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('board','card','comment','content','view')),
    entity_id TEXT NOT NULL,
    field_key TEXT NOT NULL,
    old_value TEXT,
    new_value TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_activity_changes_activity
     ON project_activity_changes(activity_id, created_at, id)`,
  `CREATE INDEX IF NOT EXISTS idx_project_activity_changes_board
     ON project_activity_changes(board_id, created_at, id)`,
]

export const PROJECT_PRESENCE_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS project_board_presence (
    board_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    last_seen_at INTEGER NOT NULL,
    PRIMARY KEY (board_id, user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_presence_seen
     ON project_board_presence(last_seen_at)`,
]
