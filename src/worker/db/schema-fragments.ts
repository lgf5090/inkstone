/** Schema fragments shared by the schema definition and its append-only migration chunks. */


export const BACKUP_ARCHIVES_TABLE = `CREATE TABLE IF NOT EXISTS backup_archives (
  user_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  destination TEXT NOT NULL,
  archive_path TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, target_id, destination, archive_path)
)`

export const BACKUP_ARCHIVES_INDEX = `CREATE INDEX IF NOT EXISTS idx_backup_archives_retention
  ON backup_archives(user_id, target_id, destination, created_at DESC, archive_path DESC)`

/**
 * The reader's library, one row per thing the account decides about.
 *
 * Article text is not here: a feed's entries are rebuilt from the network and live on the device
 * that fetched them, so what this schema keeps is the subscriptions, the folders, the tags, and the
 * marks a reader made — read, starred, later, hidden, opened, and the note an article became.
 */
export const REWRITE_QUEUE_TABLE = `CREATE TABLE IF NOT EXISTS rewrite_queue (
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  old_value TEXT NOT NULL,
  new_value TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  claimed_at INTEGER,
  PRIMARY KEY (user_id, kind, source_id)
)`

/** Cron claims one account's oldest due row, so the queue is indexed per account. */
export const REWRITE_QUEUE_INDEX = `CREATE INDEX IF NOT EXISTS idx_rewrite_queue_due
  ON rewrite_queue(user_id, created_at)`

export const RSS_READING_ENTRY_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS rss_reading_entry (
    user_id TEXT NOT NULL,
    feed_id TEXT NOT NULL,
    entry_id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    link TEXT NOT NULL DEFAULT '',
    author TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    published_ts INTEGER,
    image_url TEXT NOT NULL DEFAULT '',
    audio_url TEXT NOT NULL DEFAULT '',
    captured_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, entry_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_rss_reading_entry_feed ON rss_reading_entry(user_id, feed_id, captured_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_rss_reading_entry_recent ON rss_reading_entry(user_id, published_ts DESC, captured_at DESC, entry_id)`,
]

export const RSS_RULE_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS rss_rule (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    feed_id TEXT NOT NULL DEFAULT '',
    keyword TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_rss_rule_feed ON rss_rule(user_id, feed_id, enabled)`,
]

export const RSS_ARTICLE_WEBHOOK_TRIGGER = `CREATE TRIGGER IF NOT EXISTS rss_article_webhook AFTER INSERT ON rss_article
BEGIN
  INSERT INTO note_webhook_deliveries
    (id, webhook_id, user_id, event, payload, attempts, next_attempt_at, status, last_error, created_at)
  SELECT 'rwd_' || lower(hex(randomblob(16))), w.id, NEW.user_id, 'rss.article.new',
         json_object('id', NEW.entry_id, 'event', 'rss.article.new',
           'article', json_object('id', NEW.entry_id, 'feedId', NEW.feed_id, 'title', NEW.title,
             'link', NEW.link, 'publishedTs', NEW.published_ts, 'summary', NEW.summary),
           'at', NEW.fetched_at),
         0, NEW.fetched_at, 'pending', '', NEW.fetched_at
    FROM note_webhooks w
   WHERE w.user_id = NEW.user_id AND w.enabled = 1
     AND EXISTS (SELECT 1 FROM json_each(w.events) WHERE value = '*' OR value = 'rss.article.new');
END`

/**
 * Note webhook triggers skip encrypted rows: a seal writes the ciphertext envelope as the title
 * and flips `is_encrypted`, and neither that transition nor an opening may enqueue plaintext
 * metadata for an external receiver. Both definitions are shared with the migration that
 * recreates them on databases created before the encrypted-row guard existed.
 */
export const NOTE_WEBHOOK_INSERT_TRIGGER = `CREATE TRIGGER IF NOT EXISTS trg_note_webhook_insert AFTER INSERT ON notes
   WHEN NEW.deleted_at IS NULL AND NEW.is_encrypted = 0
   BEGIN
     INSERT INTO note_webhook_deliveries
       (id, webhook_id, user_id, event, payload, attempts, next_attempt_at, status, last_error, created_at)
     SELECT 'nwd_' || lower(hex(randomblob(16))), w.id, w.user_id, 'note.created',
            json_object('id', NEW.id, 'event', 'note.created',
              'note', json_object('id', NEW.id, 'title', NEW.title, 'folderId', NEW.folder_id,
                'rev', NEW.rev, 'deletedAt', NEW.deleted_at),
              'at', CAST(unixepoch() * 1000 AS INTEGER)),
            0, CAST(unixepoch() * 1000 AS INTEGER), 'pending', '', CAST(unixepoch() * 1000 AS INTEGER)
       FROM note_webhooks w
      WHERE w.user_id = NEW.user_id AND w.enabled = 1
        AND (w.events = '["*"]' OR instr(w.events, '"note.created"') > 0);
   END`

export const NOTE_WEBHOOK_UPDATE_TRIGGER = `CREATE TRIGGER IF NOT EXISTS trg_note_webhook_update AFTER UPDATE OF rev, deleted_at ON notes
   BEGIN
     INSERT INTO note_webhook_deliveries
       (id, webhook_id, user_id, event, payload, attempts, next_attempt_at, status, last_error, created_at)
     SELECT 'nwd_' || lower(hex(randomblob(16))), w.id, w.user_id, 'note.deleted',
            json_object('id', NEW.id, 'event', 'note.deleted',
              'note', json_object('id', NEW.id, 'title', NEW.title, 'folderId', NEW.folder_id,
                'rev', NEW.rev, 'deletedAt', NEW.deleted_at),
              'at', CAST(unixepoch() * 1000 AS INTEGER)),
            0, CAST(unixepoch() * 1000 AS INTEGER), 'pending', '', CAST(unixepoch() * 1000 AS INTEGER)
       FROM note_webhooks w
      WHERE w.user_id = NEW.user_id AND w.enabled = 1 AND NEW.is_encrypted = 0
        AND OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
        AND (w.events = '["*"]' OR instr(w.events, '"note.deleted"') > 0);
     INSERT INTO note_webhook_deliveries
       (id, webhook_id, user_id, event, payload, attempts, next_attempt_at, status, last_error, created_at)
     SELECT 'nwd_' || lower(hex(randomblob(16))), w.id, w.user_id, 'note.updated',
            json_object('id', NEW.id, 'event', 'note.updated',
              'note', json_object('id', NEW.id, 'title', NEW.title, 'folderId', NEW.folder_id,
                'rev', NEW.rev, 'deletedAt', NEW.deleted_at),
              'at', CAST(unixepoch() * 1000 AS INTEGER)),
            0, CAST(unixepoch() * 1000 AS INTEGER), 'pending', '', CAST(unixepoch() * 1000 AS INTEGER)
       FROM note_webhooks w
      WHERE w.user_id = NEW.user_id AND w.enabled = 1 AND NEW.is_encrypted = 0
        AND NEW.deleted_at IS NULL AND (OLD.rev <> NEW.rev OR OLD.deleted_at IS NOT NULL)
        AND (w.events = '["*"]' OR instr(w.events, '"note.updated"') > 0);
   END`

export const RSS_ARTICLE_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS rss_article (
    user_id TEXT NOT NULL,
    feed_id TEXT NOT NULL,
    entry_id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    link TEXT NOT NULL DEFAULT '',
    author TEXT NOT NULL DEFAULT '',
    published_ts INTEGER,
    summary TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    content_released INTEGER NOT NULL DEFAULT 0,
    image_url TEXT NOT NULL DEFAULT '',
    audio_url TEXT NOT NULL DEFAULT '',
    duration INTEGER,
    episode INTEGER,
    season INTEGER,
    fetched_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, entry_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_rss_article_feed ON rss_article(user_id, feed_id, published_ts DESC, fetched_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_rss_article_recent ON rss_article(user_id, published_ts DESC, entry_id)`,
  RSS_ARTICLE_WEBHOOK_TRIGGER,
]

export const RSS_USER_DELETE_TRIGGER = `CREATE TRIGGER IF NOT EXISTS rss_feed_user_delete AFTER DELETE ON users BEGIN
  DELETE FROM rss_feed_tag WHERE user_id = OLD.id;
  DELETE FROM rss_article WHERE user_id = OLD.id;
  DELETE FROM rss_rule WHERE user_id = OLD.id;
  DELETE FROM rss_mark WHERE user_id = OLD.id;
  DELETE FROM rss_feed WHERE user_id = OLD.id;
  DELETE FROM rss_group WHERE user_id = OLD.id;
  DELETE FROM rss_state WHERE user_id = OLD.id;
END`

export const RSS_LIBRARY_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS rss_feed (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    url TEXT NOT NULL,
    title TEXT NOT NULL,
    site_url TEXT NOT NULL DEFAULT '',
    image_url TEXT NOT NULL DEFAULT '',
    group_id TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0,
    last_attempt_at INTEGER NOT NULL DEFAULT 0,
    error TEXT NOT NULL DEFAULT '',
    error_count INTEGER NOT NULL DEFAULT 0,
    last_error_at INTEGER NOT NULL DEFAULT 0,
    etag TEXT NOT NULL DEFAULT '',
    last_modified TEXT NOT NULL DEFAULT '',
    paused INTEGER NOT NULL DEFAULT 0,
    pinned INTEGER NOT NULL DEFAULT 0,
    title_locked INTEGER NOT NULL DEFAULT 0,
    read_before INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_rss_feed_shelf ON rss_feed(user_id, group_id, position)`,

  `CREATE TABLE IF NOT EXISTS rss_feed_tag (
    user_id TEXT NOT NULL,
    feed_id TEXT NOT NULL,
    tag TEXT NOT NULL,
    PRIMARY KEY (user_id, feed_id, tag)
  )`,

  `CREATE TABLE IF NOT EXISTS rss_group (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    parent_id TEXT,
    name TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    collapsed INTEGER NOT NULL DEFAULT 0,
    icon TEXT,
    color TEXT,
    created_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
  )`,

  /**
   * One row per (kind, article): the marks that used to be six arrays in a JSON blob.
   *
   * `value` carries what the mark points at — the note id for `note`/`copy` — and `at` when it was
   * made, which is what `opened` is and what lets a trimmed list keep its newest entries.
   */
  `CREATE TABLE IF NOT EXISTS rss_mark (
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    entry_id TEXT NOT NULL,
    value TEXT NOT NULL DEFAULT '',
    at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, kind, entry_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_rss_mark_recent ON rss_mark(user_id, kind, at DESC)`,

  /** The one row per account that is not a list: where the reader was, and when the row set last moved. */
  `CREATE TABLE IF NOT EXISTS rss_state (
    user_id TEXT PRIMARY KEY,
    last_channel TEXT NOT NULL DEFAULT '',
    saved_at INTEGER NOT NULL DEFAULT 0
  )`,
  ...RSS_ARTICLE_STATEMENTS,
  ...RSS_RULE_STATEMENTS,
  RSS_USER_DELETE_TRIGGER,
]

export const NOTE_BOOKMARK_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS note_bookmarks (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    ref TEXT NOT NULL,
    title TEXT NOT NULL,
    group_name TEXT NOT NULL DEFAULT '',
    order_key TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(user_id, kind, ref),
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_note_bookmarks_user ON note_bookmarks(user_id, group_name, order_key)`,
  `CREATE INDEX IF NOT EXISTS idx_note_bookmarks_ref ON note_bookmarks(user_id, kind, ref)`,
]

export const NOTE_VIEW_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS note_views (
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    config_json TEXT NOT NULL,
    order_key TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_note_views_user ON note_views(user_id, order_key, created_at)`,
  `CREATE TABLE IF NOT EXISTS note_property_prefs (
    user_id TEXT NOT NULL,
    key TEXT NOT NULL,
    hidden INTEGER NOT NULL DEFAULT 0,
    alias TEXT NOT NULL DEFAULT '',
    order_key TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (user_id, key)
  )`,
]
