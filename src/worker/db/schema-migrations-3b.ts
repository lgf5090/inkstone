import { BLOG_COMMENT_SCHEMA_STATEMENTS } from '../blog/schema'
import { BLOG_MIGRATION_204_STATEMENTS } from '../blog/migration-204'
import { CALCULATOR_SCHEMA_STATEMENTS } from '../tools/calculator/schema'
import { DEVELOPMENT_APITESTER_SCHEMA_STATEMENTS, DEVELOPMENT_APITESTER_WS_SESSION_SCHEMA_STATEMENTS } from '../development/api-tester/schema'
import { DEVELOPMENT_DATABASE_SCHEMA_STATEMENTS } from '../development/database/schema'
import { DEVELOPMENT_GITHUB_COLLECTIONS_SCHEMA_STATEMENTS, DEVELOPMENT_GITHUB_PREFERENCES_SCHEMA_STATEMENTS, DEVELOPMENT_GITHUB_SCHEMA_STATEMENTS } from '../development/github/schema'
import { DEVELOPMENT_XGET_SCHEMA_STATEMENTS } from '../development/xget/schema'
import { IMGBED_FTS_STATEMENTS } from '../imgbed/schema'

import { TOOLS_ID_PHOTO_ORPHAN_SCHEMA_STATEMENTS } from '../tools/id-photo/schema'

import type { SchemaMigration } from './schema-types'

export const SCHEMA_MIGRATIONS_3_B: readonly SchemaMigration[] = [
{
    // The undo window behind deleting a Cloudflare account: the row moves here, the credential file
    // stays where it is, and the next read of the list purges whatever outlived the window.
    version: 184,
    statements: [
      `CREATE TABLE IF NOT EXISTS cloudflare_account_trash (
        id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        auth_type TEXT NOT NULL,
        email TEXT,
        cf_account_id TEXT,
        is_active INTEGER NOT NULL,
        enabled_features TEXT NOT NULL,
        available_features TEXT NOT NULL,
        has_credentials INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      )`,
    ],
  },
  {
    // A podcast episode's comments and description belong to the programme, not to the audio file
    // it streams from. Both columns are empty for songs and for rows written before this version;
    // a provider snapshot backfills them without touching the reader's edited metadata.
    version: 185,
    skipIfColumnExists: { table: 'music_track', column: 'program_id' },
    statements: [
      `ALTER TABLE music_track ADD COLUMN program_id TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    version: 186,
    skipIfColumnExists: { table: 'music_track', column: 'description' },
    statements: [
      `ALTER TABLE music_track ADD COLUMN description TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    // The development database Studio's tables: connections, saved queries, history, exports and
    // settings. Numbered after the Cloudflare and music migrations that were already on test.
    version: 187,
    statements: DEVELOPMENT_DATABASE_SCHEMA_STATEMENTS,
  },
  {
    // The Xget proxy's instance-wide settings row and its day/platform status counts.
    version: 188,
    statements: DEVELOPMENT_XGET_SCHEMA_STATEMENTS,
  },
  {
    // The API Tester's workspace state, encrypted history, R2 file registry and WebSocket tickets.
    // Renumbered after Xget took 188 on test while the port ran in parallel.
    version: 189,
    statements: DEVELOPMENT_APITESTER_SCHEMA_STATEMENTS,
  },
  {
    version: 190,
    statements: DEVELOPMENT_GITHUB_SCHEMA_STATEMENTS,
  },
  {
    version: 191,
    skipIfColumnExists: { table: 'imgbed_files', column: 'favorite' },
    statements: [
      `ALTER TABLE imgbed_files ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0`,
      `CREATE INDEX IF NOT EXISTS idx_imgbed_files_favorite ON imgbed_files(favorite, created_at DESC)`,
    ],
  },
  {
    version: 192,
    skipIfColumnExists: { table: 'imgbed_files', column: 'pinned' },
    statements: [
      `ALTER TABLE imgbed_files ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0`,
      `CREATE INDEX IF NOT EXISTS idx_imgbed_files_pinned ON imgbed_files(pinned, created_at DESC)`,
    ],
  },
  {
    version: 193,
    skipIfColumnExists: { table: 'youtube_tags', column: 'pinned' },
    statements: [`ALTER TABLE youtube_tags ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 194,
    skipIfColumnExists: { table: 'youtube_channels', column: 'sort_order' },
    statements: [`ALTER TABLE youtube_channels ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 195,
    skipIfColumnExists: { table: 'youtube_playlists', column: 'sort_order' },
    statements: [`ALTER TABLE youtube_playlists ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 196,
    statements: [
      `CREATE TABLE IF NOT EXISTS imgbed_upload_parts (
        session_id TEXT NOT NULL,
        part_index INTEGER NOT NULL,
        part_number INTEGER,
        etag TEXT,
        file_id TEXT,
        message_id TEXT,
        size INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (session_id, part_index)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_imgbed_upload_parts_session ON imgbed_upload_parts(session_id)`,
    ],
  },
  {
    version: 197,
    statements: [
      ...IMGBED_FTS_STATEMENTS,
      `INSERT INTO imgbed_files_fts(rowid, file_name, file_id, tags)
       SELECT f.rowid, f.file_name, f.id, COALESCE((SELECT group_concat(tag, ' ') FROM imgbed_file_tags WHERE file_id = f.id), '')
       FROM imgbed_files f`,
    ],
  },
  {
    version: 198,
    skipIfColumnExists: { table: 'CloudDrive_mounts', column: 'remark' },
    statements: [
      `ALTER TABLE CloudDrive_mounts ADD COLUMN remark TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    version: 199,
    skipIfColumnExists: { table: 'CloudDrive_mounts', column: 'folder_summary' },
    statements: [
      `ALTER TABLE CloudDrive_mounts ADD COLUMN folder_summary INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    // The API Tester's live WebSocket session rows: one per relayed socket, so concurrent
    // connections can be counted per account. New table only; migration 189 is already applied.
    version: 200,
    statements: DEVELOPMENT_APITESTER_WS_SESSION_SCHEMA_STATEMENTS,
  },
  {
    version: 201,
    skipIfColumnExists: { table: 'development_github_repos', column: 'notes' },
    statements: [
      `ALTER TABLE development_github_repos ADD COLUMN notes TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    version: 202,
    statements: DEVELOPMENT_GITHUB_COLLECTIONS_SCHEMA_STATEMENTS,
  },
  {
    // One short link has one primary code: two of them make the list and the QR pick different
    // codes for the same link. Dedupe first so the index can be created on an existing database.
    version: 203,
    statements: [
      `UPDATE tools_shortlinks_slugs SET is_primary = 0
         WHERE is_primary = 1
           AND rowid NOT IN (SELECT MIN(rowid) FROM tools_shortlinks_slugs WHERE is_primary = 1 GROUP BY link_id)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_tools_shortlinks_slugs_one_primary
         ON tools_shortlinks_slugs(link_id) WHERE is_primary = 1`,
    ],
  },
  {
    version: 204,
    statements: BLOG_MIGRATION_204_STATEMENTS,
  },
  {
    version: 205,
    statements: BLOG_COMMENT_SCHEMA_STATEMENTS,
  },
  {
    version: 206,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_blog_pages_user_note ON blog_pages(user_id, note_id)`,
      `CREATE INDEX IF NOT EXISTS idx_blog_posts_user_published ON blog_posts(user_id, published_at DESC, id)`,
    ],
  },
  {
    version: 207,
    statements: [
      `ALTER TABLE nav_categories ADD COLUMN kind TEXT NOT NULL DEFAULT 'normal'`,
    ],
    skipIfColumnExists: { table: 'nav_categories', column: 'kind' },
  },
  {
    version: 208,
    statements: [
      `ALTER TABLE blog_timeline ADD COLUMN location TEXT NOT NULL DEFAULT ''`,
    ],
    skipIfColumnExists: { table: 'blog_timeline', column: 'location' },
  },
  {
    version: 209,
    statements: [
      `ALTER TABLE blog_projects ADD COLUMN website TEXT NOT NULL DEFAULT ''`,
    ],
    skipIfColumnExists: { table: 'blog_projects', column: 'website' },
  },
  {
    version: 210,
    statements: [
      `UPDATE blog_settings SET value = '{"links":[{"label":"Home","href":"/"},{"label":"Archive","href":"/archive"},{"label":"Friends","href":"/friends"},{"label":"Moments","href":"/moments"},{"label":"Anime","href":"/anime"},{"label":"Compass","href":"/compass"},{"label":"Albums","href":"/albums"},{"label":"More","href":"/more","children":[{"label":"Timeline","href":"/timeline"},{"label":"Projects","href":"/projects"},{"label":"Devices","href":"/devices"},{"label":"Games","href":"/games"},{"label":"Skills","href":"/skills"},{"label":"About","href":"/about"}]}]}' WHERE key = 'nav' AND value LIKE '{"links":[{"label":"%","href":"/"}]}'`,
    ],
  },
  {
    version: 211,
    statements: [
      `UPDATE blog_settings SET value = json_set(value, '$.provider', 'local') WHERE key = 'comment' AND json_extract(value, '$.provider') = 'none'`,
    ],
  },
  {
    // The admin-side mutation budget (one row per account window). A table rather than a column so the
    // shortlinks module can keep its own counters without touching an existing table's shape.
    version: 213,
    statements: [
      `CREATE TABLE IF NOT EXISTS tools_shortlinks_rate_limits (
         bucket TEXT NOT NULL PRIMARY KEY,
         count INTEGER NOT NULL DEFAULT 0,
         window_start INTEGER NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS idx_tools_shortlinks_clicks_clicked
         ON tools_shortlinks_clicks(clicked_at)`,
    ],
  },
  {
    // The click counter rides the link row so the list can sort and page by clicks without aggregating
    // the whole clicks table; the rows themselves stay for the per-day and per-dimension breakdowns.
    version: 212,
    skipIfColumnExists: { table: 'tools_shortlinks_links', column: 'total_clicks' },
    statements: [
      `ALTER TABLE tools_shortlinks_links ADD COLUMN total_clicks INTEGER NOT NULL DEFAULT 0`,
      `UPDATE tools_shortlinks_links SET total_clicks =
         (SELECT COUNT(*) FROM tools_shortlinks_clicks c WHERE c.link_id = tools_shortlinks_links.id)`,
    ],
  },
  {
    // One random salt per vault, so the client can derive the encryption key with scrypt instead of
    // a fixed triple-MD5 of the passphrase. '' marks a vault created before this migration; its rows
    // are re-sealed on the next unlock.
    version: 214,
    skipIfColumnExists: { table: 'tools_password_vault', column: 'kdf_salt' },
    statements: [`ALTER TABLE tools_password_vault ADD COLUMN kdf_salt TEXT NOT NULL DEFAULT ''`],
  },
  {
    // The whole-vault listing filters by user and sorts by `sort`; the two older indexes lead with
    // group_id and is_favorite, so neither could serve it.
    version: 215,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_tools_password_accounts_user
         ON tools_password_accounts(user_id, sort ASC, id)`,
    ],
  },
  {
    // Sealed TOTP secret per account. '' means the account has no second factor stored.
    version: 216,
    skipIfColumnExists: { table: 'tools_password_accounts', column: 'totp_secret' },
    statements: [`ALTER TABLE tools_password_accounts ADD COLUMN totp_secret TEXT NOT NULL DEFAULT ''`],
  },
  {
    // A short curated icon id per group; '' keeps the default folder picture.
    version: 217,
    skipIfColumnExists: { table: 'tools_password_groups', column: 'icon' },
    statements: [`ALTER TABLE tools_password_groups ADD COLUMN icon TEXT NOT NULL DEFAULT ''`],
  },
  {
    version: 218,
    statements: TOOLS_ID_PHOTO_ORPHAN_SCHEMA_STATEMENTS,
  },
  {
    version: 219,
    statements: CALCULATOR_SCHEMA_STATEMENTS,
  },
  {
    version: 220,
    statements: [
      `CREATE TABLE IF NOT EXISTS calculator_currency_rates (
        base TEXT NOT NULL,
        rates_json TEXT NOT NULL,
        fetched_at INTEGER NOT NULL,
        PRIMARY KEY (base)
      )`,
    ],
  },
  {
    // Event-level color; one column per version so one refusal cannot hide the rest.
    version: 221,
    skipIfColumnExists: { table: 'calendar_events', column: 'color' },
    statements: [`ALTER TABLE calendar_events ADD COLUMN color TEXT`],
  },
  {
    version: 222,
    skipIfColumnExists: { table: 'calendar_events', column: 'recurrence_parent_id' },
    statements: [`ALTER TABLE calendar_events ADD COLUMN recurrence_parent_id TEXT`],
  },
  {
    version: 223,
    skipIfColumnExists: { table: 'calendar_events', column: 'recurrence_id' },
    statements: [`ALTER TABLE calendar_events ADD COLUMN recurrence_id TEXT`],
  },
  {
    version: 224,
    skipIfColumnExists: { table: 'calendar_events', column: 'recurrence_cancelled' },
    statements: [`ALTER TABLE calendar_events ADD COLUMN recurrence_cancelled INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 225,
    skipIfColumnExists: { table: 'calendar_events', column: 'resource_id' },
    statements: [
      `ALTER TABLE calendar_events ADD COLUMN resource_id TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_calendar_events_recurrence_parent
         ON calendar_events(user_id, recurrence_parent_id) WHERE recurrence_parent_id IS NOT NULL`,
    ],
  },
  {
    // Account sharing, contacts, templates, resources, booking links and reminder snoozes. These
    // tables were introduced together with the feature batch; existing databases get them here.
    version: 226,
    statements: [
      `CREATE TABLE IF NOT EXISTS calendar_members (
        owner_user_id TEXT NOT NULL,
        calendar_id TEXT NOT NULL,
        member_user_id TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'reader',
        status TEXT NOT NULL DEFAULT 'pending',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_user_id, calendar_id, member_user_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_calendar_members_member
         ON calendar_members(member_user_id, status)`,
      `CREATE INDEX IF NOT EXISTS idx_calendar_members_calendar
         ON calendar_members(owner_user_id, calendar_id, status)`,
      `CREATE TABLE IF NOT EXISTS calendar_contacts (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL,
        birthday TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        rev INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (user_id, id)
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_contacts_email
         ON calendar_contacts(user_id, lower(email))`,
      `CREATE TABLE IF NOT EXISTS calendar_event_templates (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        name TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL DEFAULT 'event',
        all_day INTEGER NOT NULL DEFAULT 0,
        duration_minutes INTEGER NOT NULL DEFAULT 60,
        color TEXT,
        meta_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        rev INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (user_id, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_calendar_templates_user
         ON calendar_event_templates(user_id, name)`,
      `CREATE TABLE IF NOT EXISTS calendar_resources (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        calendar_id TEXT NOT NULL,
        name TEXT NOT NULL,
        capacity INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_resources_calendar
         ON calendar_resources(user_id, calendar_id)`,
      `CREATE TABLE IF NOT EXISTS calendar_scheduling_links (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        calendar_id TEXT NOT NULL,
        slug TEXT NOT NULL,
        title TEXT NOT NULL,
        duration_minutes INTEGER NOT NULL DEFAULT 30,
        days_json TEXT NOT NULL DEFAULT '[1,2,3,4,5]',
        start_hour INTEGER NOT NULL DEFAULT 9,
        end_hour INTEGER NOT NULL DEFAULT 17,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_scheduling_slug
         ON calendar_scheduling_links(slug)`,
      `CREATE TABLE IF NOT EXISTS calendar_reminder_snoozes (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        notify_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_calendar_reminder_snoozes_due
         ON calendar_reminder_snoozes(user_id, notify_at)`,
    ],
  },
  {
    // A bookmark is only ever listed inside its owner's tenant, so an index on `category_id` alone is
    // written on every link insert and read by nothing: the plan for every category query already walks
    // (user_id, category_id, …). The replacement is declared with the nav tables; this drops the old one
    // from databases that created it before the swap.
    version: 227,
    statements: [`DROP INDEX IF EXISTS idx_nav_links_category`],
  },
  {
    version: 228,
    skipIfColumnExists: { table: 'chat_projects', column: 'icon' },
    statements: [`ALTER TABLE chat_projects ADD COLUMN icon TEXT NOT NULL DEFAULT ''`],
  },
  {
    version: 229,
    skipIfColumnExists: { table: 'chat_projects', column: 'exclude_scope' },
    statements: [`ALTER TABLE chat_projects ADD COLUMN exclude_scope TEXT NOT NULL DEFAULT '[]'`],
  },
  {
    version: 230,
    skipIfColumnExists: { table: 'chat_projects', column: 'tools' },
    statements: [`ALTER TABLE chat_projects ADD COLUMN tools TEXT NOT NULL DEFAULT '[]'`],
  },
  {
    version: 231,
    statements: DEVELOPMENT_GITHUB_PREFERENCES_SCHEMA_STATEMENTS,
  }
]
