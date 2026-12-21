import { PROJECT_AUDIT_SCHEMA_STATEMENTS, PROJECT_CALENDAR_LINK_SCHEMA_STATEMENTS, PROJECT_GUEST_SCHEMA_STATEMENTS, PROJECT_NATIVE_INTEGRATION_SCHEMA_STATEMENTS, PROJECT_NOTE_LINK_SCHEMA_STATEMENTS, PROJECT_PRESENCE_SCHEMA_STATEMENTS, PROJECT_VERSION_SCHEMA_STATEMENTS } from './schema-collaboration'

export const PROJECT_CORE_SCHEMA_STATEMENTS: readonly string[] = [
  ...PROJECT_NATIVE_INTEGRATION_SCHEMA_STATEMENTS,
  ...PROJECT_CALENDAR_LINK_SCHEMA_STATEMENTS,
  ...PROJECT_NOTE_LINK_SCHEMA_STATEMENTS,
  ...PROJECT_GUEST_SCHEMA_STATEMENTS,
  ...PROJECT_VERSION_SCHEMA_STATEMENTS,
  ...PROJECT_AUDIT_SCHEMA_STATEMENTS,
  ...PROJECT_PRESENCE_SCHEMA_STATEMENTS,
  `CREATE TABLE IF NOT EXISTS project_boards (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'P' CHECK (type IN ('O','P')),
    minimum_role TEXT NOT NULL DEFAULT '' CHECK (minimum_role IN ('','viewer','commenter','editor','admin')),
    title TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    icon TEXT NOT NULL DEFAULT '',
    show_description INTEGER NOT NULL DEFAULT 0,
    is_template INTEGER NOT NULL DEFAULT 0,
    template_version INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL,
    modified_by TEXT NOT NULL,
    create_at INTEGER NOT NULL,
    update_at INTEGER NOT NULL,
    delete_at INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_boards_owner
     ON project_boards(owner_id, delete_at, update_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_project_boards_template
     ON project_boards(owner_id, is_template, delete_at)`,

  // One role column rather than the reference's four scheme booleans: its own editor assigns them
  // cumulatively, so only four states are reachable and a single ordered column says the same thing.
  `CREATE TABLE IF NOT EXISTS project_board_members (
    board_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('viewer','commenter','editor','admin')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (board_id, user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_members_user
     ON project_board_members(user_id, board_id)`,

  `CREATE TABLE IF NOT EXISTS project_properties (
    board_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    options TEXT NOT NULL DEFAULT '[]',
    position REAL NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (board_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_properties_order
     ON project_properties(board_id, position)`,

  // contentOrder lives on the card because it interleaves content ids with comment ids, and a nested
  // array threads comments under one block — an order a per-row position column cannot express.
  `CREATE TABLE IF NOT EXISTS project_cards (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL,
    parent_id TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    icon TEXT NOT NULL DEFAULT '',
    is_template INTEGER NOT NULL DEFAULT 0,
    content_order TEXT NOT NULL DEFAULT '[]',
    content_order_revision INTEGER NOT NULL DEFAULT 0,
    recurrence TEXT,
    recurrence_source_id TEXT,
    completed_at INTEGER,
    created_by TEXT NOT NULL,
    modified_by TEXT NOT NULL,
    create_at INTEGER NOT NULL,
    update_at INTEGER NOT NULL,
    delete_at INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_cards_board
     ON project_cards(board_id, delete_at, update_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_project_cards_board_create
     ON project_cards(board_id, delete_at, create_at, id)`,
  `CREATE INDEX IF NOT EXISTS idx_project_cards_parent
     ON project_cards(parent_id, delete_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_project_cards_recurrence_source
     ON project_cards(recurrence_source_id) WHERE recurrence_source_id IS NOT NULL AND recurrence_source_id <> ''`,

  `CREATE TABLE IF NOT EXISTS project_card_values (
    card_id TEXT NOT NULL,
    property_id TEXT NOT NULL,
    value TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (card_id, property_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_values_property
     ON project_card_values(property_id, card_id)`,

  `CREATE TABLE IF NOT EXISTS project_views (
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
  `CREATE INDEX IF NOT EXISTS idx_project_views_board
     ON project_views(board_id, delete_at, position)`,
]

export const PROJECT_CONTENT_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS project_card_contents (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL,
    board_id TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('text','checkbox','divider','image','attachment')),
    title TEXT NOT NULL DEFAULT '',
    fields TEXT NOT NULL DEFAULT '{}',
    position REAL NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL,
    modified_by TEXT NOT NULL,
    create_at INTEGER NOT NULL,
    update_at INTEGER NOT NULL,
    delete_at INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_contents_card
     ON project_card_contents(card_id, delete_at, position)`,
  `CREATE INDEX IF NOT EXISTS idx_project_contents_board
     ON project_card_contents(board_id, delete_at, position, id)`,

  `CREATE TABLE IF NOT EXISTS project_comments (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL,
    board_id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    body TEXT NOT NULL,
    create_at INTEGER NOT NULL,
    update_at INTEGER NOT NULL,
    delete_at INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_comments_card
     ON project_comments(card_id, delete_at, create_at)`,
  `CREATE INDEX IF NOT EXISTS idx_project_comments_board
     ON project_comments(board_id, delete_at, create_at, id)`,

  `CREATE TABLE IF NOT EXISTS project_categories (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'custom' CHECK (type IN ('system','custom')),
    collapsed INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    create_at INTEGER NOT NULL,
    update_at INTEGER NOT NULL,
    delete_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_categories_user
     ON project_categories(user_id, delete_at, sort_order)`,

  // No Category.sorting column: the reference declares it but never reads or writes it, so order is
  // carried entirely by project_category_boards.position.
  `CREATE TABLE IF NOT EXISTS project_category_boards (
    user_id TEXT NOT NULL,
    category_id TEXT NOT NULL,
    board_id TEXT NOT NULL,
    hidden INTEGER NOT NULL DEFAULT 0,
    position REAL NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, category_id, board_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_category_boards_board
     ON project_category_boards(board_id, user_id)`,
]
