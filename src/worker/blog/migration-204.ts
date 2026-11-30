/** Frozen migration 204 schema from the original blog introduction. */
export const BLOG_MIGRATION_204_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS blog_settings (
    user_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, key)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_blog_settings_user
     ON blog_settings(user_id)`,

  `CREATE TABLE IF NOT EXISTS blog_posts (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    slug TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    excerpt TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    cover_asset_id TEXT,
    category_id TEXT,
    series_id TEXT,
    series_order INTEGER,
    status TEXT NOT NULL DEFAULT 'draft',
    pinned INTEGER NOT NULL DEFAULT 0,
    comments_enabled INTEGER NOT NULL DEFAULT 1,
    language TEXT NOT NULL DEFAULT '',
    license TEXT NOT NULL DEFAULT '{}',
    encrypted INTEGER NOT NULL DEFAULT 0,
    password_hash TEXT,
    password_hint TEXT NOT NULL DEFAULT '',
    hide_home_content INTEGER NOT NULL DEFAULT 1,
    alias TEXT NOT NULL DEFAULT '',
    permalink TEXT NOT NULL DEFAULT '',
    word_count INTEGER NOT NULL DEFAULT 0,
    reading_minutes INTEGER NOT NULL DEFAULT 0,
    view_count INTEGER NOT NULL DEFAULT 0,
    content_hash TEXT NOT NULL DEFAULT '',
    render_key TEXT,
    render_hash TEXT NOT NULL DEFAULT '',
    renderer_version TEXT NOT NULL DEFAULT '',
    render_status TEXT NOT NULL DEFAULT 'missing',
    render_generated_at INTEGER,
    published_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_blog_posts_user_note
     ON blog_posts(user_id, note_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_blog_posts_user_slug
     ON blog_posts(user_id, slug)`,
  `CREATE INDEX IF NOT EXISTS idx_blog_posts_user_status
     ON blog_posts(user_id, status, published_at DESC, id)`,
  `CREATE INDEX IF NOT EXISTS idx_blog_posts_user_category
     ON blog_posts(user_id, category_id, status, published_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_blog_posts_user_series
     ON blog_posts(user_id, series_id, series_order, published_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_blog_posts_user_pinned
     ON blog_posts(user_id, status, pinned DESC, published_at DESC, id)`,
  `CREATE INDEX IF NOT EXISTS idx_blog_posts_user_render
     ON blog_posts(user_id, render_status, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_blog_posts_user_updated
     ON blog_posts(user_id, updated_at DESC, id)`,

  `CREATE TABLE IF NOT EXISTS blog_categories (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_blog_categories_user_slug
     ON blog_categories(user_id, slug)`,
  `CREATE INDEX IF NOT EXISTS idx_blog_categories_user_position
     ON blog_categories(user_id, position, created_at)`,

  `CREATE TABLE IF NOT EXISTS blog_tags (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    color TEXT,
    position INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_blog_tags_user_slug
     ON blog_tags(user_id, slug)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_blog_tags_user_name
     ON blog_tags(user_id, name)`,
  `CREATE INDEX IF NOT EXISTS idx_blog_tags_user_position
     ON blog_tags(user_id, position, created_at)`,

  `CREATE TABLE IF NOT EXISTS blog_post_tags (
    user_id TEXT NOT NULL,
    post_id TEXT NOT NULL,
    tag_id TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, post_id, tag_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_blog_post_tags_post
     ON blog_post_tags(user_id, post_id, position)`,
  `CREATE INDEX IF NOT EXISTS idx_blog_post_tags_tag
     ON blog_post_tags(user_id, tag_id)`,

  `CREATE TABLE IF NOT EXISTS blog_series (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    slug TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    overview TEXT NOT NULL DEFAULT '',
    cover_asset_id TEXT,
    status TEXT NOT NULL DEFAULT 'ongoing',
    default_category_id TEXT,
    position INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_blog_series_user_slug
     ON blog_series(user_id, slug)`,
  `CREATE INDEX IF NOT EXISTS idx_blog_series_user_position
     ON blog_series(user_id, position, created_at)`,

  `CREATE TABLE IF NOT EXISTS blog_moments (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    pinned INTEGER NOT NULL DEFAULT 0,
    location TEXT NOT NULL DEFAULT '',
    mood TEXT NOT NULL DEFAULT '',
    images TEXT NOT NULL DEFAULT '[]',
    tags TEXT NOT NULL DEFAULT '[]',
    published_at INTEGER NOT NULL,
    draft INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_blog_moments_user_published
     ON blog_moments(user_id, published_at DESC, id)`,
  `CREATE INDEX IF NOT EXISTS idx_blog_moments_user_pinned
     ON blog_moments(user_id, pinned DESC, published_at DESC)`,

  `CREATE TABLE IF NOT EXISTS blog_albums (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    slug TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    cover_asset_id TEXT,
    date TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]',
    layout TEXT NOT NULL DEFAULT 'grid',
    columns INTEGER NOT NULL DEFAULT 3,
    password_hash TEXT,
    password_hint TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0,
    published_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_blog_albums_user_slug
     ON blog_albums(user_id, slug)`,
  `CREATE INDEX IF NOT EXISTS idx_blog_albums_user_position
     ON blog_albums(user_id, position, created_at)`,

  `CREATE TABLE IF NOT EXISTS blog_photos (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    album_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    caption TEXT NOT NULL DEFAULT '',
    alt TEXT NOT NULL DEFAULT '',
    taken_at TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_blog_photos_album
     ON blog_photos(album_id, position)`,
  `CREATE INDEX IF NOT EXISTS idx_blog_photos_user
     ON blog_photos(user_id, album_id)`,

  `CREATE TABLE IF NOT EXISTS blog_friends (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    avatar_asset_id TEXT,
    description TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]',
    position INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_blog_friends_user_position
     ON blog_friends(user_id, position, name)`,

  `CREATE TABLE IF NOT EXISTS blog_projects (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    key TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    phase TEXT NOT NULL DEFAULT '',
    technologies TEXT NOT NULL DEFAULT '[]',
    icon TEXT NOT NULL DEFAULT '',
    cover_asset_id TEXT,
    featured INTEGER NOT NULL DEFAULT 0,
    repository TEXT NOT NULL DEFAULT '',
    year TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_blog_projects_user_key
     ON blog_projects(user_id, key)`,
  `CREATE INDEX IF NOT EXISTS idx_blog_projects_user_position
     ON blog_projects(user_id, position, title)`,

  `CREATE TABLE IF NOT EXISTS blog_skills (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    icon TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    level INTEGER,
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_blog_skills_user_position
     ON blog_skills(user_id, position, name)`,

  `CREATE TABLE IF NOT EXISTS blog_devices (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    brand TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '',
    specs TEXT NOT NULL DEFAULT '[]',
    description TEXT NOT NULL DEFAULT '',
    icon TEXT NOT NULL DEFAULT '',
    featured INTEGER NOT NULL DEFAULT 0,
    year TEXT NOT NULL DEFAULT '',
    link TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_blog_devices_user_position
     ON blog_devices(user_id, position, name)`,

  `CREATE TABLE IF NOT EXISTS blog_games (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    developer TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '',
    cover_asset_id TEXT,
    icon TEXT NOT NULL DEFAULT '',
    rating REAL,
    hours REAL,
    platform TEXT NOT NULL DEFAULT '',
    year TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]',
    description TEXT NOT NULL DEFAULT '',
    link TEXT NOT NULL DEFAULT '',
    featured INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_blog_games_user_position
     ON blog_games(user_id, position, name)`,

  `CREATE TABLE IF NOT EXISTS blog_anime (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    cover_asset_id TEXT,
    cover_url TEXT NOT NULL DEFAULT '',
    link TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '',
    rating REAL,
    watched INTEGER,
    total INTEGER,
    year TEXT NOT NULL DEFAULT '',
    studio TEXT NOT NULL DEFAULT '',
    genres TEXT NOT NULL DEFAULT '[]',
    period_start TEXT NOT NULL DEFAULT '',
    period_end TEXT NOT NULL DEFAULT '',
    identity TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_blog_anime_user_position
     ON blog_anime(user_id, position, title)`,

  `CREATE TABLE IF NOT EXISTS blog_compass_shelves (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    key TEXT NOT NULL,
    name TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT '',
    blurb TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_blog_compass_shelves_user_key
     ON blog_compass_shelves(user_id, key)`,
  `CREATE INDEX IF NOT EXISTS idx_blog_compass_shelves_user_position
     ON blog_compass_shelves(user_id, position, name)`,

  `CREATE TABLE IF NOT EXISTS blog_compass_entries (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    shelf_id TEXT NOT NULL,
    label TEXT NOT NULL,
    href TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    icon TEXT NOT NULL DEFAULT '',
    image TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_blog_compass_entries_shelf
     ON blog_compass_entries(shelf_id, position)`,
  `CREATE INDEX IF NOT EXISTS idx_blog_compass_entries_user
     ON blog_compass_entries(user_id, shelf_id)`,

  `CREATE TABLE IF NOT EXISTS blog_timeline (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    date TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    subtitle TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    highlights TEXT NOT NULL DEFAULT '[]',
    tags TEXT NOT NULL DEFAULT '[]',
    links TEXT NOT NULL DEFAULT '[]',
    icon TEXT NOT NULL DEFAULT '',
    featured INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_blog_timeline_user_position
     ON blog_timeline(user_id, position, date)`,

  `CREATE TABLE IF NOT EXISTS blog_pages (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    slug TEXT NOT NULL,
    title TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'custom',
    body TEXT NOT NULL DEFAULT '',
    note_id TEXT,
    published_at INTEGER,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_blog_pages_user_slug
     ON blog_pages(user_id, slug)`,

  `CREATE TABLE IF NOT EXISTS blog_assets (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    object_key TEXT NOT NULL,
    variants TEXT NOT NULL DEFAULT '[]',
    filename TEXT NOT NULL DEFAULT '',
    mime TEXT NOT NULL DEFAULT 'application/octet-stream',
    size INTEGER NOT NULL DEFAULT 0,
    width INTEGER,
    height INTEGER,
    hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_blog_assets_user_hash
     ON blog_assets(user_id, hash, kind)`,
  `CREATE INDEX IF NOT EXISTS idx_blog_assets_user_created
     ON blog_assets(user_id, created_at DESC, id)`,

  `CREATE TABLE IF NOT EXISTS blog_post_assets (
    user_id TEXT NOT NULL,
    post_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    source_ref TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, post_id, asset_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_blog_post_assets_post
     ON blog_post_assets(user_id, post_id)`,

  `CREATE TABLE IF NOT EXISTS blog_redirects (
    user_id TEXT NOT NULL,
    from_slug TEXT NOT NULL,
    to_slug TEXT NOT NULL,
    status INTEGER NOT NULL DEFAULT 301,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, from_slug)
  )`,

  `CREATE TABLE IF NOT EXISTS blog_preview_tokens (
    token_hash TEXT NOT NULL,
    user_id TEXT NOT NULL,
    post_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, token_hash)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_blog_preview_tokens_expiry
     ON blog_preview_tokens(expires_at)`,

  `CREATE TABLE IF NOT EXISTS blog_tasks (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    type TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    payload TEXT NOT NULL DEFAULT '{}',
    progress INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    created_at INTEGER NOT NULL,
    started_at INTEGER,
    finished_at INTEGER,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_blog_tasks_user_status
     ON blog_tasks(user_id, status, created_at DESC)`,

  `CREATE TABLE IF NOT EXISTS blog_visit_daily (
    user_id TEXT NOT NULL,
    day TEXT NOT NULL,
    views INTEGER NOT NULL DEFAULT 0,
    visitors INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day)
  )`,

  `CREATE TABLE IF NOT EXISTS blog_audit (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    action TEXT NOT NULL,
    entity TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_blog_audit_user_created
     ON blog_audit(user_id, created_at DESC, id)`,
]
