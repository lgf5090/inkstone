export const DEVELOPMENT_APITESTER_MOCKS_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS development_apitester_mocks (
    id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    name TEXT NOT NULL,
    method TEXT NOT NULL,
    path TEXT NOT NULL,
    status INTEGER NOT NULL DEFAULT 200,
    delay_ms INTEGER NOT NULL DEFAULT 0,
    headers TEXT NOT NULL DEFAULT '[]',
    body TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (workspace_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_development_apitester_mocks_workspace
     ON development_apitester_mocks(workspace_id)`,
  `CREATE TABLE IF NOT EXISTS development_apitester_mock_tokens (
    workspace_id TEXT NOT NULL PRIMARY KEY,
    token TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
]

export const DEVELOPMENT_APITESTER_SCHEMA_STATEMENTS: readonly string[] = [
  ...DEVELOPMENT_APITESTER_MOCKS_SCHEMA_STATEMENTS,
  `CREATE TABLE IF NOT EXISTS development_apitester_workspaces (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT 'blue',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_development_apitester_workspaces_user_sort
     ON development_apitester_workspaces(user_id, sort_order, created_at)`,

  `CREATE TABLE IF NOT EXISTS development_apitester_state (
    user_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    data TEXT NOT NULL,
    rev INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, workspace_id)
  )`,

  `CREATE TABLE IF NOT EXISTS development_apitester_history (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    data TEXT NOT NULL,
    ts INTEGER NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_development_apitester_history_user_ws_ts
     ON development_apitester_history(user_id, workspace_id, ts DESC)`,

  `CREATE TABLE IF NOT EXISTS development_apitester_files (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    r2_key TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_development_apitester_files_user_created
     ON development_apitester_files(user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_development_apitester_files_expires
     ON development_apitester_files(expires_at)`,

  `CREATE TABLE IF NOT EXISTS development_apitester_ws_tickets (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    data TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_development_apitester_ws_tickets_expires
     ON development_apitester_ws_tickets(expires_at)`,
]

export const DEVELOPMENT_APITESTER_REQUIRED_TABLES: readonly string[] = [
  'development_apitester_workspaces',
  'development_apitester_state',
  'development_apitester_history',
  'development_apitester_files',
  'development_apitester_ws_tickets',
  'development_apitester_mocks',
  'development_apitester_mock_tokens',
]

export const DEVELOPMENT_APITESTER_REQUIRED_INDEXES: readonly string[] = [
  'idx_development_apitester_workspaces_user_sort',
  'idx_development_apitester_history_user_ws_ts',
  'idx_development_apitester_files_user_created',
  'idx_development_apitester_files_expires',
  'idx_development_apitester_ws_tickets_expires',
  'idx_development_apitester_mocks_workspace',
]

export const DEVELOPMENT_APITESTER_REQUIRED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  development_apitester_workspaces: [
    'user_id',
    'id',
    'name',
    'color',
    'sort_order',
    'created_at',
    'updated_at',
  ],
  development_apitester_state: ['user_id', 'workspace_id', 'data', 'rev', 'updated_at'],
  development_apitester_history: ['id', 'user_id', 'workspace_id', 'data', 'ts', 'pinned'],
  development_apitester_files: [
    'id',
    'user_id',
    'kind',
    'name',
    'content_type',
    'size',
    'r2_key',
    'created_at',
    'expires_at',
  ],
  development_apitester_ws_tickets: ['id', 'user_id', 'data', 'expires_at'],
  development_apitester_mocks: [
    'id',
    'workspace_id',
    'name',
    'method',
    'path',
    'status',
    'delay_ms',
    'headers',
    'body',
    'enabled',
    'created_at',
    'updated_at',
  ],
  development_apitester_mock_tokens: ['workspace_id', 'token', 'created_at'],
}

/**
 * One row per live relay socket.
 *
 * The row is inserted when the upgrade is accepted and deleted when the pair closes; `expires_at`
 * is the crash safety net (the same idle window the socket itself honours). Counting these rows is
 * how a single account is kept from parking dozens of long-lived Worker connections.
 */
export const DEVELOPMENT_APITESTER_WS_SESSION_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS development_apitester_ws_sessions (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_development_apitester_ws_sessions_user_expires
     ON development_apitester_ws_sessions(user_id, expires_at)`,
]

export const DEVELOPMENT_APITESTER_WS_SESSION_REQUIRED_TABLES: readonly string[] = [
  'development_apitester_ws_sessions',
]

export const DEVELOPMENT_APITESTER_WS_SESSION_REQUIRED_INDEXES: readonly string[] = [
  'idx_development_apitester_ws_sessions_user_expires',
]
