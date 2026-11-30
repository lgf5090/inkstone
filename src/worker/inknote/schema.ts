/**
 * The hand-written notebook's tables, declared where every boot can find them.
 *
 * Every new table is `CREATE TABLE IF NOT EXISTS`, so no migration number is spent: an existing
 * database converges through the table/index statements the boot already replays. Columns added to
 * these tables later are the exception and belong in SCHEMA_MIGRATIONS with their own version.
 */

export const INKNOTE_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS inknote_subjects (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    position INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_subjects_order
    ON inknote_subjects(user_id, position, id)`,

  `CREATE TABLE IF NOT EXISTS inknote_notebooks (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    name TEXT NOT NULL,
    cover_color TEXT NOT NULL DEFAULT '',
    emoji TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_notebooks_order
    ON inknote_notebooks(user_id, subject_id, position, id)`,

  `CREATE TABLE IF NOT EXISTS inknote_notes (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    notebook_id TEXT NOT NULL,
    title TEXT NOT NULL,
    title_key TEXT NOT NULL,
    paper_style TEXT NOT NULL,
    paper_color TEXT NOT NULL,
    paper_spacing TEXT NOT NULL DEFAULT 'normal',
    page_width INTEGER NOT NULL,
    page_height INTEGER NOT NULL,
    content_width INTEGER NOT NULL,
    content_height INTEGER NOT NULL,
    color_tag TEXT,
    pinned INTEGER NOT NULL DEFAULT 0,
    page_count INTEGER NOT NULL DEFAULT 0,
    content_bytes INTEGER NOT NULL DEFAULT 0,
    cover_asset_id TEXT,
    encrypted INTEGER NOT NULL DEFAULT 0,
    rev INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_notes_notebook
    ON inknote_notes(user_id, notebook_id, deleted_at, pinned DESC, updated_at DESC, id)`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_notes_recent
    ON inknote_notes(user_id, deleted_at, updated_at DESC, id)`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_notes_trash
    ON inknote_notes(user_id, deleted_at, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_notes_title
    ON inknote_notes(user_id, title_key)`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_notes_id
    ON inknote_notes(id)`,

  `CREATE TABLE IF NOT EXISTS inknote_note_versions (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    label TEXT NOT NULL,
    payload TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_note_versions_note
    ON inknote_note_versions(user_id, note_id, created_at DESC, id)`,

  `CREATE TABLE IF NOT EXISTS inknote_note_links (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    source_note_id TEXT NOT NULL,
    target_note_id TEXT NOT NULL,
    target_page_id TEXT,
    label TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_note_links_source
    ON inknote_note_links(user_id, source_note_id, created_at DESC, id)`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_note_links_target
    ON inknote_note_links(user_id, target_note_id, created_at DESC, id)`,

  `CREATE TABLE IF NOT EXISTS inknote_page_bookmarks (
    user_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    page_id TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, note_id, page_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_page_bookmarks_note
    ON inknote_page_bookmarks(user_id, note_id, created_at DESC, page_id)`,

  `CREATE TABLE IF NOT EXISTS inknote_note_sources (
    user_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    page_count INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, note_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_note_sources_asset
    ON inknote_note_sources(user_id, asset_id)`,

  `CREATE TABLE IF NOT EXISTS inknote_note_shares (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK (role IN ('view','edit')),
    expires_at INTEGER,
    created_at INTEGER NOT NULL,
    revoked_at INTEGER,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_note_shares_note
    ON inknote_note_shares(user_id, note_id, created_at DESC, id)`,

  `CREATE TABLE IF NOT EXISTS inknote_note_locks (
    user_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, note_id)
  )`,
  `CREATE TABLE IF NOT EXISTS inknote_note_lock_assets (
    user_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    PRIMARY KEY (user_id, note_id, asset_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_note_lock_assets_asset
    ON inknote_note_lock_assets(user_id, asset_id)`,

  `CREATE TABLE IF NOT EXISTS inknote_study_cards (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    page_id TEXT NOT NULL,
    front TEXT NOT NULL,
    back TEXT NOT NULL,
    due_at INTEGER NOT NULL,
    interval_days INTEGER NOT NULL,
    ease REAL NOT NULL,
    reviews INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_study_cards_due
    ON inknote_study_cards(user_id, due_at, id)`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_study_cards_note
    ON inknote_study_cards(user_id, note_id, created_at, id)`,

  `CREATE TABLE IF NOT EXISTS inknote_pages (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    content TEXT NOT NULL,
    search_text TEXT NOT NULL DEFAULT '',
    rev INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_pages_note
    ON inknote_pages(user_id, note_id, position, id)`,

  `CREATE TABLE IF NOT EXISTS inknote_page_asset_refs (
    user_id TEXT NOT NULL,
    page_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    PRIMARY KEY (user_id, page_id, asset_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_page_asset_refs_asset
    ON inknote_page_asset_refs(user_id, asset_id, page_id)`,
  `CREATE TRIGGER IF NOT EXISTS trg_inknote_page_asset_refs_insert AFTER INSERT ON inknote_pages BEGIN
    INSERT OR IGNORE INTO inknote_page_asset_refs (user_id, page_id, asset_id)
    SELECT NEW.user_id, NEW.id,
           substr(j.value, instr(j.value, '/api/inknote/assets/') + length('/api/inknote/assets/'), 26)
      FROM json_tree(CASE WHEN json_valid(NEW.content) THEN NEW.content ELSE json_object('raw', NEW.content) END) AS j
     WHERE j.type = 'text' AND instr(j.value, '/api/inknote/assets/') > 0;
  END`,
  `CREATE TRIGGER IF NOT EXISTS trg_inknote_page_asset_refs_update AFTER UPDATE OF content ON inknote_pages BEGIN
    DELETE FROM inknote_page_asset_refs WHERE user_id = OLD.user_id AND page_id = OLD.id;
    INSERT OR IGNORE INTO inknote_page_asset_refs (user_id, page_id, asset_id)
    SELECT NEW.user_id, NEW.id,
           substr(j.value, instr(j.value, '/api/inknote/assets/') + length('/api/inknote/assets/'), 26)
      FROM json_tree(CASE WHEN json_valid(NEW.content) THEN NEW.content ELSE json_object('raw', NEW.content) END) AS j
     WHERE j.type = 'text' AND instr(j.value, '/api/inknote/assets/') > 0;
  END`,
  `CREATE TRIGGER IF NOT EXISTS trg_inknote_page_asset_refs_delete AFTER DELETE ON inknote_pages BEGIN
    DELETE FROM inknote_page_asset_refs WHERE user_id = OLD.user_id AND page_id = OLD.id;
  END`,

  `CREATE TABLE IF NOT EXISTS inknote_assets (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    note_id TEXT,
    page_id TEXT,
    kind TEXT NOT NULL,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    object_key TEXT NOT NULL,
    width INTEGER,
    height INTEGER,
    storage TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_assets_note
    ON inknote_assets(user_id, note_id, created_at, id)`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_assets_page
    ON inknote_assets(user_id, page_id)`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_assets_sha
    ON inknote_assets(user_id, sha256)`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_assets_created
    ON inknote_assets(user_id, created_at, id)`,

  `CREATE TABLE IF NOT EXISTS inknote_recordings (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    title TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    audio_asset_id TEXT NOT NULL,
    timeline_key TEXT NOT NULL,
    peaks TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_recordings_note
    ON inknote_recordings(user_id, note_id, created_at, id)`,

  `CREATE TABLE IF NOT EXISTS inknote_templates (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    paper_style TEXT NOT NULL,
    paper_color TEXT NOT NULL,
    paper_spacing TEXT NOT NULL DEFAULT 'normal',
    bg_asset_id TEXT,
    texts TEXT NOT NULL DEFAULT '[]',
    title TEXT NOT NULL DEFAULT '',
    sub TEXT NOT NULL DEFAULT '',
    title_size INTEGER NOT NULL DEFAULT 32,
    sub_size INTEGER NOT NULL DEFAULT 15,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_templates_created
    ON inknote_templates(user_id, created_at, id)`,

  `CREATE TABLE IF NOT EXISTS inknote_settings (
    user_id TEXT PRIMARY KEY,
    config TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS inknote_snapshots (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    label TEXT NOT NULL,
    note_count INTEGER NOT NULL,
    size INTEGER NOT NULL,
    object_key TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_snapshots_recent
    ON inknote_snapshots(user_id, created_at DESC, id)`,

  `CREATE TABLE IF NOT EXISTS inknote_cleanup (
    user_id TEXT NOT NULL,
    object_key TEXT NOT NULL,
    storage TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, object_key)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_inknote_cleanup_created
    ON inknote_cleanup(user_id, created_at)`,
]

export const INKNOTE_REQUIRED_TABLES = [
  'inknote_subjects',
  'inknote_notebooks',
  'inknote_notes',
  'inknote_note_versions',
  'inknote_note_links',
  'inknote_page_bookmarks',
  'inknote_note_sources',
  'inknote_note_shares',
  'inknote_note_locks',
  'inknote_note_lock_assets',
  'inknote_study_cards',
  'inknote_pages',
  'inknote_page_asset_refs',
  'inknote_assets',
  'inknote_recordings',
  'inknote_templates',
  'inknote_settings',
  'inknote_snapshots',
  'inknote_cleanup',
] as const

export const INKNOTE_REQUIRED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  inknote_subjects: ['user_id', 'id', 'name', 'position', 'created_at', 'updated_at'],
  inknote_notebooks: ['user_id', 'id', 'subject_id', 'name', 'cover_color', 'emoji', 'position', 'created_at', 'updated_at'],
  inknote_notes: ['user_id', 'id', 'notebook_id', 'title', 'title_key', 'paper_style', 'paper_color', 'paper_spacing', 'page_width', 'page_height', 'content_width', 'content_height', 'color_tag', 'pinned', 'page_count', 'content_bytes', 'cover_asset_id', 'encrypted', 'rev', 'created_at', 'updated_at', 'deleted_at'],
  inknote_note_versions: ['user_id', 'id', 'note_id', 'label', 'payload', 'created_at'],
  inknote_note_links: ['user_id', 'id', 'source_note_id', 'target_note_id', 'target_page_id', 'label', 'created_at'],
  inknote_page_bookmarks: ['user_id', 'note_id', 'page_id', 'label', 'created_at'],
  inknote_note_sources: ['user_id', 'note_id', 'kind', 'asset_id', 'page_count', 'created_at'],
  inknote_note_shares: ['id', 'user_id', 'note_id', 'token_hash', 'role', 'expires_at', 'created_at', 'revoked_at'],
  inknote_note_locks: ['user_id', 'note_id', 'payload', 'created_at'],
  inknote_note_lock_assets: ['user_id', 'note_id', 'asset_id'],
  inknote_study_cards: ['id', 'user_id', 'note_id', 'page_id', 'front', 'back', 'due_at', 'interval_days', 'ease', 'reviews', 'created_at'],
  inknote_pages: ['user_id', 'id', 'note_id', 'position', 'content', 'search_text', 'rev', 'created_at', 'updated_at'],
  inknote_page_asset_refs: ['user_id', 'page_id', 'asset_id'],
  inknote_assets: ['user_id', 'id', 'note_id', 'page_id', 'kind', 'filename', 'mime', 'size', 'sha256', 'object_key', 'width', 'height', 'storage', 'created_at'],
  inknote_recordings: ['user_id', 'id', 'note_id', 'title', 'duration_ms', 'audio_asset_id', 'timeline_key', 'peaks', 'created_at'],
  inknote_templates: ['user_id', 'id', 'name', 'paper_style', 'paper_color', 'paper_spacing', 'bg_asset_id', 'texts', 'title', 'sub', 'title_size', 'sub_size', 'created_at', 'updated_at'],
  inknote_settings: ['user_id', 'config', 'updated_at'],
  inknote_snapshots: ['user_id', 'id', 'label', 'note_count', 'size', 'object_key', 'created_at'],
  inknote_cleanup: ['user_id', 'object_key', 'storage', 'created_at'],
}

export const INKNOTE_REQUIRED_INDEXES = [
  'idx_inknote_subjects_order',
  'idx_inknote_notebooks_order',
  'idx_inknote_notes_notebook',
  'idx_inknote_notes_recent',
  'idx_inknote_notes_trash',
  'idx_inknote_notes_title',
  'idx_inknote_notes_id',
  'idx_inknote_note_versions_note',
  'idx_inknote_note_links_source',
  'idx_inknote_note_links_target',
  'idx_inknote_page_bookmarks_note',
  'idx_inknote_note_sources_asset',
  'idx_inknote_note_shares_note',
  'idx_inknote_note_lock_assets_asset',
  'idx_inknote_study_cards_due',
  'idx_inknote_study_cards_note',
  'idx_inknote_pages_note',
  'idx_inknote_page_asset_refs_asset',
  'idx_inknote_assets_note',
  'idx_inknote_assets_page',
  'idx_inknote_assets_sha',
  'idx_inknote_assets_created',
  'idx_inknote_recordings_note',
  'idx_inknote_templates_created',
  'idx_inknote_snapshots_recent',
  'idx_inknote_cleanup_created',
] as const
