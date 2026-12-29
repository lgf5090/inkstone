/**
 * The music library's tables, declared where the boot can find them.
 *
 * Tables that no older shape ever occupied are created here rather than numbered into the migration
 * ledger: every boot re-runs these statements, so a database built by a branch that spent the same
 * number for other work still gets the shape. Columns added to a table already deployed are the
 * exception and belong in `SCHEMA_MIGRATIONS` with their own version.
 *
 * Every table that holds one account's rows leads its primary key with `user_id`. `music_cleanup` is
 * the deliberate exception: its key is the R2 object key, which already embeds the owner, and the
 * queue is a list of objects rather than a list of an account's records.
 */

export const MUSIC_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS music_track (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    provider TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'song',
    title TEXT NOT NULL,
    artists TEXT NOT NULL DEFAULT '[]',
    album TEXT NOT NULL DEFAULT '',
    album_id TEXT NOT NULL DEFAULT '',
    album_artist TEXT NOT NULL DEFAULT '',
    cover_url TEXT NOT NULL DEFAULT '',
    cover_key TEXT NOT NULL DEFAULT '',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    format TEXT NOT NULL DEFAULT '',
    bitrate INTEGER,
    size INTEGER,
    sha256 TEXT NOT NULL DEFAULT '',
    r2_key TEXT,
    source TEXT NOT NULL DEFAULT '',
    source_quality TEXT NOT NULL DEFAULT '',
    fee INTEGER,
    provider_meta TEXT NOT NULL DEFAULT '{}',
    gain_db REAL NOT NULL DEFAULT 0,
    peak REAL NOT NULL DEFAULT 0,
    loudness_source TEXT NOT NULL DEFAULT '',
    program_id TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    metadata_scanned_at INTEGER,
    metadata_scan_error TEXT NOT NULL DEFAULT '',
    genre TEXT NOT NULL DEFAULT '',
    year INTEGER,
    disc_no INTEGER,
    track_no INTEGER,
    composer TEXT NOT NULL DEFAULT '',
    rating INTEGER,
    search_pinyin TEXT NOT NULL DEFAULT '',
    search_initials TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (user_id, id),
    UNIQUE (user_id, provider, provider_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_music_track_provider_updated
    ON music_track(user_id, provider, updated_at DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_music_track_sha ON music_track(user_id, sha256)`,
  `CREATE INDEX IF NOT EXISTS idx_music_track_size ON music_track(user_id, size)`,
  `CREATE INDEX IF NOT EXISTS idx_music_track_r2_key ON music_track(user_id, r2_key)`,
  `CREATE INDEX IF NOT EXISTS idx_music_track_cover_key ON music_track(user_id, cover_key)`,
  `CREATE INDEX IF NOT EXISTS idx_music_track_trash ON music_track(user_id, deleted_at)`,
  `CREATE INDEX IF NOT EXISTS idx_music_track_genre ON music_track(user_id, deleted_at, genre)`,
  `CREATE INDEX IF NOT EXISTS idx_music_track_year ON music_track(user_id, deleted_at, year)`,
  `CREATE INDEX IF NOT EXISTS idx_music_track_rating ON music_track(user_id, deleted_at, rating)`,
  `CREATE INDEX IF NOT EXISTS idx_music_track_album_order ON music_track(user_id, deleted_at, album, disc_no, track_no)`,
  `CREATE INDEX IF NOT EXISTS idx_music_track_search_pinyin ON music_track(user_id, search_pinyin)`,
  `CREATE INDEX IF NOT EXISTS idx_music_track_search_initials ON music_track(user_id, search_initials)`,

  `CREATE TABLE IF NOT EXISTS music_playlist_folder (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_music_playlist_folder_user
    ON music_playlist_folder(user_id, sort_order, created_at)`,

  `CREATE TABLE IF NOT EXISTS music_playlist (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    cover_url TEXT NOT NULL DEFAULT '',
    cover_key TEXT NOT NULL DEFAULT '',
    provider TEXT NOT NULL DEFAULT 'local',
    provider_id TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'manual',
    folder_id TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    pinned_at INTEGER,
    share_slug TEXT,
    share_expires_at INTEGER,
    share_version INTEGER NOT NULL DEFAULT 1,
    share_mode TEXT NOT NULL DEFAULT 'catalog',
    share_password_hash TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_music_playlist_folder
    ON music_playlist(user_id, folder_id, sort_order, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_music_playlist_user
    ON music_playlist(user_id, sort_order, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_music_playlist_pinned
    ON music_playlist(user_id, pinned_at DESC)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_music_playlist_share
    ON music_playlist(share_slug) WHERE share_slug IS NOT NULL`,

  `CREATE TABLE IF NOT EXISTS music_playlist_member (
    user_id TEXT NOT NULL,
    owner_user_id TEXT NOT NULL,
    playlist_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'editor',
    status TEXT NOT NULL DEFAULT 'pending',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, owner_user_id, playlist_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_music_playlist_member_invites
    ON music_playlist_member(user_id, status, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_music_playlist_member_owner
    ON music_playlist_member(owner_user_id, playlist_id, status)`,

  `CREATE TABLE IF NOT EXISTS music_listening_room (
    user_id TEXT NOT NULL,
    playlist_id TEXT NOT NULL,
    current_track_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('playing', 'paused')),
    position_ms INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL,
    host_seen_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, playlist_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_music_listening_room_expiry
    ON music_listening_room(expires_at)`,

  `CREATE TABLE IF NOT EXISTS music_playlist_item (
    user_id TEXT NOT NULL,
    playlist_id TEXT NOT NULL,
    track_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, playlist_id, track_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_music_playlist_item_order
    ON music_playlist_item(user_id, playlist_id, position)`,
  `CREATE INDEX IF NOT EXISTS idx_music_playlist_item_track
    ON music_playlist_item(user_id, track_id)`,
  `CREATE INDEX IF NOT EXISTS idx_music_playlist_item_track_access
    ON music_playlist_item(track_id, user_id, playlist_id)`,

  `CREATE TABLE IF NOT EXISTS music_favorite (
    user_id TEXT NOT NULL,
    track_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    pinned_at INTEGER,
    PRIMARY KEY (user_id, track_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_music_favorite_recent
    ON music_favorite(user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_music_favorite_pinned
    ON music_favorite(user_id, pinned_at DESC)`,

  `CREATE TABLE IF NOT EXISTS music_play_daily (
    user_id TEXT NOT NULL,
    day TEXT NOT NULL,
    track_id TEXT NOT NULL,
    plays INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day, track_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_music_play_daily_day
    ON music_play_daily(user_id, day)`,

  `CREATE TABLE IF NOT EXISTS music_history (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    track_id TEXT NOT NULL,
    played_at INTEGER NOT NULL,
    day TEXT NOT NULL DEFAULT '',
    duration_played INTEGER NOT NULL DEFAULT 0,
    completed INTEGER NOT NULL DEFAULT 0,
    context_type TEXT NOT NULL DEFAULT '',
    context_id TEXT NOT NULL DEFAULT '',
    timezone_offset INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_music_history_recent
    ON music_history(user_id, played_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_music_history_track
    ON music_history(user_id, track_id)`,

  `CREATE TABLE IF NOT EXISTS music_recent (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    kind TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    name TEXT NOT NULL,
    cover_url TEXT NOT NULL DEFAULT '',
    last_played_at INTEGER NOT NULL,
    play_count INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (user_id, id),
    UNIQUE (user_id, kind, provider_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_music_recent_time
    ON music_recent(user_id, last_played_at DESC)`,

  `CREATE TABLE IF NOT EXISTS music_download (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    track_id TEXT NOT NULL,
    quality TEXT NOT NULL,
    format TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    progress INTEGER NOT NULL DEFAULT 0,
    size INTEGER,
    r2_key TEXT,
    error TEXT NOT NULL DEFAULT '',
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    completed_at INTEGER,
    PRIMARY KEY (user_id, id),
    UNIQUE (user_id, track_id, quality, format)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_music_download_queue
    ON music_download(user_id, status, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_music_download_key ON music_download(user_id, r2_key)`,

  `CREATE TABLE IF NOT EXISTS music_object (
    user_id TEXT NOT NULL,
    r2_key TEXT NOT NULL,
    track_id TEXT,
    format TEXT NOT NULL,
    quality TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha256 TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    deleted_at INTEGER,
    display_name TEXT,
    folder_path TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (user_id, r2_key)
  )`,
  `CREATE TABLE IF NOT EXISTS music_r2_folder (
    user_id TEXT NOT NULL,
    path TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, path)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_music_object_sha ON music_object(user_id, sha256)`,
  `CREATE INDEX IF NOT EXISTS idx_music_object_track ON music_object(user_id, track_id)`,
  `CREATE INDEX IF NOT EXISTS idx_music_object_trash ON music_object(user_id, deleted_at)`,
  `CREATE INDEX IF NOT EXISTS idx_music_object_list_created ON music_object(user_id, deleted_at, created_at, r2_key)`,
  `CREATE INDEX IF NOT EXISTS idx_music_object_list_size ON music_object(user_id, deleted_at, size, r2_key)`,

  `CREATE TABLE IF NOT EXISTS music_upload (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    format TEXT NOT NULL,
    sha256 TEXT NOT NULL DEFAULT '',
    client_token TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'uploading',
    r2_key TEXT,
    track_id TEXT,
    cover_key TEXT,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    upload_id TEXT,
    parts_json TEXT NOT NULL DEFAULT '[]',
    error TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_music_upload_status
    ON music_upload(user_id, status, created_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_music_upload_client_token
    ON music_upload(user_id, client_token) WHERE client_token <> ''`,
  `CREATE TABLE IF NOT EXISTS music_upload_part (
    user_id TEXT NOT NULL,
    upload_id TEXT NOT NULL,
    part_number INTEGER NOT NULL,
    etag TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, upload_id, part_number)
  )`,

  `CREATE TABLE IF NOT EXISTS music_lyric (
    user_id TEXT NOT NULL,
    track_key TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'netease',
    lrc TEXT NOT NULL DEFAULT '',
    tlyric TEXT NOT NULL DEFAULT '',
    yrc TEXT NOT NULL DEFAULT '',
    roma TEXT NOT NULL DEFAULT '',
    fetched_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, track_key)
  )`,
  `CREATE TABLE IF NOT EXISTS music_track_lyric (
    user_id TEXT NOT NULL,
    track_id TEXT NOT NULL,
    lrc TEXT NOT NULL DEFAULT '',
    tlyric TEXT NOT NULL DEFAULT '',
    yrc TEXT NOT NULL DEFAULT '',
    roma TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'embedded',
    synced INTEGER NOT NULL DEFAULT 1,
    embedded_backup_json TEXT NOT NULL DEFAULT '{}',
    locked INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, track_id)
  )`,

  `CREATE TABLE IF NOT EXISTS music_blocklist (
    user_id TEXT NOT NULL,
    scope TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT '',
    provider_id TEXT NOT NULL DEFAULT '',
    artist_key TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, scope, provider, provider_id, artist_key)
  )`,

  `CREATE TABLE IF NOT EXISTS music_playback_session (
    user_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    instance_id TEXT NOT NULL DEFAULT '',
    device_label TEXT NOT NULL DEFAULT '',
    track_json TEXT NOT NULL DEFAULT '{}',
    queue_json TEXT NOT NULL DEFAULT '[]',
    position_ms INTEGER NOT NULL DEFAULT 0,
    playing INTEGER NOT NULL DEFAULT 0,
    version INTEGER NOT NULL DEFAULT 1,
    takeover_by_instance_id TEXT NOT NULL DEFAULT '',
    takeover_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, device_id)
  )`,

  `CREATE TABLE IF NOT EXISTS music_lyric_ai (
    user_id TEXT NOT NULL,
    track_key TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'translation',
    lang TEXT NOT NULL,
    source_hash TEXT NOT NULL,
    payload TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, track_key, kind, lang)
  )`,

  `CREATE TABLE IF NOT EXISTS music_account (
    user_id TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'netease',
    account_id TEXT NOT NULL DEFAULT '',
    nickname TEXT NOT NULL DEFAULT '',
    avatar_url TEXT NOT NULL DEFAULT '',
    cookie_ciphertext TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'connected',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, provider)
  )`,

  `CREATE TABLE IF NOT EXISTS music_scrobble_account (
    user_id TEXT NOT NULL PRIMARY KEY,
    provider TEXT NOT NULL CHECK (provider IN ('lastfm', 'listenbrainz')),
    token_ciphertext TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS music_scrobble (
    user_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    track_id TEXT NOT NULL,
    provider TEXT NOT NULL CHECK (provider IN ('lastfm', 'listenbrainz')),
    kind TEXT NOT NULL CHECK (kind IN ('now-playing', 'scrobble')),
    played_at INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'sent', 'failed', 'auth_failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    next_retry_at INTEGER,
    last_error TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, event_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_music_scrobble_due
    ON music_scrobble(status, next_retry_at, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_music_scrobble_user_track
    ON music_scrobble(user_id, track_id, played_at DESC)`,

  `CREATE TABLE IF NOT EXISTS music_mount (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'alist',
    name TEXT NOT NULL,
    base_url TEXT NOT NULL,
    root_path TEXT NOT NULL DEFAULT '/',
    secret TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_music_mount_user
    ON music_mount(user_id, created_at, id)`,

  `CREATE TABLE IF NOT EXISTS music_setting (
    user_id TEXT NOT NULL,
    settings TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id)
  )`,

  `CREATE TABLE IF NOT EXISTS music_source_override (
    user_id TEXT NOT NULL,
    track_key TEXT NOT NULL,
    source TEXT NOT NULL,
    config TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, track_key)
  )`,

  `CREATE TABLE IF NOT EXISTS music_subscription (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    kind TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    name TEXT NOT NULL,
    cover_url TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id),
    UNIQUE (user_id, kind, provider_id)
  )`,

  `CREATE TABLE IF NOT EXISTS music_podcast_watch (
    user_id TEXT NOT NULL,
    subscription_id TEXT NOT NULL,
    notify_enabled INTEGER NOT NULL DEFAULT 0 CHECK (notify_enabled IN (0, 1)),
    auto_cache INTEGER NOT NULL DEFAULT 0 CHECK (auto_cache IN (0, 1)),
    next_check_at INTEGER NOT NULL DEFAULT 0,
    last_checked_at INTEGER,
    last_error TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, subscription_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_music_podcast_watch_due
    ON music_podcast_watch(next_check_at, user_id)`,
  `CREATE TABLE IF NOT EXISTS music_podcast_episode (
    user_id TEXT NOT NULL,
    program_id TEXT NOT NULL,
    episode_id TEXT NOT NULL,
    track_id TEXT NOT NULL,
    notified_at INTEGER,
    cache_state TEXT NOT NULL DEFAULT 'skipped'
      CHECK (cache_state IN ('skipped', 'pending', 'queued', 'cached', 'failed')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, program_id, episode_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_music_podcast_episode_program
    ON music_podcast_episode(user_id, program_id, created_at DESC)`,

  `CREATE TABLE IF NOT EXISTS music_playback_state (
    user_id TEXT NOT NULL PRIMARY KEY,
    track_id TEXT NOT NULL,
    position_ms INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS music_podcast_progress (
    user_id TEXT NOT NULL,
    program_id TEXT NOT NULL,
    position_ms INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    track_snapshot TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, program_id)
  )`,
  `CREATE TABLE IF NOT EXISTS music_podcast_later (
    user_id TEXT NOT NULL,
    program_id TEXT NOT NULL,
    track_snapshot TEXT NOT NULL,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, program_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_music_podcast_later_added
    ON music_podcast_later(user_id, added_at DESC)`,
  `CREATE TABLE IF NOT EXISTS music_subsonic_token (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    secret_ciphertext TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE TABLE IF NOT EXISTS music_subsonic_play_queue (
    user_id TEXT NOT NULL,
    current_track_id TEXT,
    position_ms INTEGER NOT NULL DEFAULT 0,
    entry_ids_json TEXT NOT NULL DEFAULT '[]',
    changed_at INTEGER NOT NULL,
    PRIMARY KEY (user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS music_smart_playlist (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    rules_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_music_smart_playlist_user
    ON music_smart_playlist(user_id, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS music_cleanup (
    object_key TEXT NOT NULL,
    user_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (object_key)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_music_cleanup_created ON music_cleanup(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_music_blocklist_user_scope ON music_blocklist(user_id, scope)`,
  `CREATE INDEX IF NOT EXISTS idx_music_playback_session_user_updated ON music_playback_session(user_id, updated_at DESC)`,

  `CREATE TABLE IF NOT EXISTS music_track_variant (
    user_id TEXT NOT NULL,
    track_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    quality TEXT NOT NULL DEFAULT '',
    target_track_id TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'ready',
    format TEXT NOT NULL DEFAULT '',
    r2_key TEXT NOT NULL DEFAULT '',
    size INTEGER,
    error TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, track_id, kind, quality)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_music_track_variant_user ON music_track_variant(user_id, track_id)`,
]

export const MUSIC_REQUIRED_TABLES: readonly string[] = [
  'music_track',
  'music_playback_state',
  'music_playlist_folder',
  'music_playlist',
  'music_playlist_member',
  'music_listening_room',
  'music_playlist_item',
  'music_favorite',
  'music_play_daily',
  'music_history',
  'music_recent',
  'music_download',
  'music_object',
  'music_upload',
  'music_upload_part',
  'music_lyric',
  'music_track_lyric',
  'music_lyric_ai',
  'music_blocklist',
  'music_playback_session',
  'music_track_variant',
  'music_account',
  'music_scrobble_account',
  'music_scrobble',
  'music_mount',
  'music_setting',
  'music_source_override',
  'music_subscription',
  'music_podcast_watch',
  'music_podcast_episode',
  'music_podcast_progress',
  'music_podcast_later',
  'music_subsonic_token',
  'music_subsonic_play_queue',
  'music_smart_playlist',
  'music_cleanup',
]

export const MUSIC_REQUIRED_INDEXES: readonly string[] = [
  'idx_music_track_provider_updated',
  'idx_music_track_sha',
  'idx_music_track_size',
  'idx_music_track_search_pinyin',
  'idx_music_track_search_initials',
  'idx_music_track_r2_key',
  'idx_music_track_cover_key',
  'idx_music_playlist_folder_user',
  'idx_music_playlist_folder',
  'idx_music_playlist_user',
  'idx_music_playlist_pinned',
  'idx_music_playlist_share',
  'idx_music_playlist_member_invites',
  'idx_music_playlist_member_owner',
  'idx_music_listening_room_expiry',
  'idx_music_playlist_item_order',
  'idx_music_playlist_item_track',
  'idx_music_playlist_item_track_access',
  'idx_music_favorite_recent',
  'idx_music_favorite_pinned',
  'idx_music_play_daily_day',
  'idx_music_history_recent',
  'idx_music_history_track',
  'idx_music_recent_time',
  'idx_music_download_queue',
  'idx_music_download_key',
  'idx_music_object_sha',
  'idx_music_object_track',
  'idx_music_object_trash',
  'idx_music_object_list_created',
  'idx_music_object_list_size',
  'idx_music_track_trash',
  'idx_music_track_genre',
  'idx_music_track_year',
  'idx_music_track_rating',
  'idx_music_track_album_order',
  'idx_music_upload_status',
  'idx_music_scrobble_due',
  'idx_music_scrobble_user_track',
  'idx_music_mount_user',
  'idx_music_smart_playlist_user',
  'idx_music_cleanup_created',
  'idx_music_blocklist_user_scope',
  'idx_music_playback_session_user_updated',
  'idx_music_track_variant_user',
  'idx_music_podcast_watch_due',
  'idx_music_podcast_episode_program',
  'idx_music_podcast_later_added',
]

export const MUSIC_REQUIRED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  music_track: [
    'user_id', 'id', 'provider', 'provider_id', 'kind', 'title', 'artists', 'album', 'album_id', 'album_artist',
    'cover_url', 'cover_key', 'duration_ms', 'format', 'bitrate', 'size', 'sha256', 'r2_key',
    'source', 'source_quality', 'fee', 'provider_meta', 'gain_db', 'peak', 'loudness_source', 'program_id', 'description', 'created_at', 'updated_at', 'deleted_at', 'metadata_scanned_at', 'metadata_scan_error', 'genre', 'year',
    'disc_no', 'track_no', 'composer', 'rating', 'search_pinyin', 'search_initials',
  ],
  music_playback_state: ['user_id', 'track_id', 'position_ms', 'duration_ms', 'updated_at'],
  music_playlist_folder: ['user_id', 'id', 'name', 'sort_order', 'created_at', 'updated_at'],
  music_playlist_member: [
    'user_id', 'owner_user_id', 'playlist_id', 'role', 'status', 'created_at', 'updated_at',
  ],
  music_listening_room: [
    'user_id', 'playlist_id', 'current_track_id', 'status', 'position_ms', 'revision',
    'updated_at', 'host_seen_at', 'expires_at',
  ],
  music_playlist: [
    'user_id', 'id', 'name', 'description', 'cover_url', 'cover_key', 'provider', 'provider_id',
    'kind', 'folder_id', 'sort_order', 'pinned_at', 'share_slug', 'share_expires_at', 'share_version', 'share_mode', 'share_password_hash', 'tags', 'created_at', 'updated_at',
  ],
  music_playlist_item: ['user_id', 'playlist_id', 'track_id', 'position', 'added_at'],
  music_favorite: ['user_id', 'track_id', 'created_at', 'pinned_at'],
  music_play_daily: ['user_id', 'day', 'track_id', 'plays', 'duration_ms'],
  music_history: [
    'user_id', 'id', 'track_id', 'played_at', 'day', 'duration_played', 'completed', 'context_type',
    'context_id',
  ],
  music_recent: [
    'user_id', 'id', 'kind', 'provider_id', 'name', 'cover_url', 'last_played_at', 'play_count',
  ],
  music_download: [
    'user_id', 'id', 'track_id', 'quality', 'format', 'status', 'progress', 'size', 'r2_key',
    'error', 'attempts', 'created_at', 'updated_at', 'completed_at',
  ],
  music_object: ['user_id', 'r2_key', 'track_id', 'format', 'quality', 'size', 'sha256', 'created_at', 'deleted_at', 'display_name', 'folder_path'],
  music_r2_folder: ['user_id', 'path', 'created_at'],
  music_upload: [
    'user_id', 'id', 'filename', 'mime', 'size', 'format', 'status', 'r2_key', 'track_id',
    'cover_key', 'metadata_json', 'upload_id', 'parts_json', 'error', 'created_at', 'updated_at',
  ],
  music_upload_part: ['user_id', 'upload_id', 'part_number', 'etag', 'size', 'created_at'],
  music_lyric: ['user_id', 'track_key', 'source', 'lrc', 'tlyric', 'yrc', 'roma', 'fetched_at'],
  music_track_lyric: [
    'user_id', 'track_id', 'lrc', 'tlyric', 'yrc', 'roma', 'source', 'synced',
    'embedded_backup_json', 'locked', 'revision', 'updated_at',
  ],
  music_blocklist: ['user_id', 'scope', 'provider', 'provider_id', 'artist_key', 'created_at'],
  music_playback_session: ['user_id', 'device_id', 'instance_id', 'device_label', 'track_json', 'queue_json', 'position_ms', 'playing', 'version', 'takeover_by_instance_id', 'takeover_at', 'updated_at'],
  music_track_variant: [
    'user_id', 'track_id', 'kind', 'quality', 'target_track_id', 'status',
    'format', 'r2_key', 'size', 'error', 'created_at', 'updated_at',
  ],
  music_lyric_ai: [
    'user_id', 'track_key', 'kind', 'lang', 'source_hash', 'payload', 'model', 'created_at',
    'updated_at',
  ],
  music_account: [
    'user_id', 'provider', 'account_id', 'nickname', 'avatar_url', 'cookie_ciphertext', 'status',
    'updated_at',
  ],
  music_scrobble_account: [
    'user_id', 'provider', 'token_ciphertext', 'enabled', 'created_at', 'updated_at',
  ],
  music_scrobble: [
    'user_id', 'event_id', 'track_id', 'provider', 'kind', 'played_at', 'duration_ms',
    'payload_json', 'status', 'attempts', 'next_retry_at', 'last_error', 'created_at', 'updated_at',
  ],
  music_podcast_watch: [
    'user_id', 'subscription_id', 'notify_enabled', 'auto_cache', 'next_check_at',
    'last_checked_at', 'last_error', 'updated_at',
  ],
  music_podcast_episode: [
    'user_id', 'program_id', 'episode_id', 'track_id', 'notified_at', 'cache_state',
    'created_at', 'updated_at',
  ],
  music_mount: [
    'user_id', 'id', 'kind', 'name', 'base_url', 'root_path', 'secret', 'status', 'created_at',
    'updated_at',
  ],
  music_setting: ['user_id', 'settings', 'updated_at'],
  music_source_override: ['user_id', 'track_key', 'source', 'config', 'updated_at'],
  music_subscription: ['user_id', 'id', 'kind', 'provider_id', 'name', 'cover_url', 'created_at'],
  music_podcast_progress: ['user_id', 'program_id', 'position_ms', 'duration_ms', 'track_snapshot', 'updated_at'],
  music_podcast_later: ['user_id', 'program_id', 'track_snapshot', 'added_at'],
  music_subsonic_token: ['user_id', 'id', 'name', 'secret_ciphertext', 'created_at', 'last_used_at'],
  music_subsonic_play_queue: ['user_id', 'current_track_id', 'position_ms', 'entry_ids_json', 'changed_at'],
  music_smart_playlist: ['user_id', 'id', 'name', 'rules_json', 'created_at', 'updated_at'],
  music_cleanup: ['object_key', 'user_id', 'created_at'],
}
