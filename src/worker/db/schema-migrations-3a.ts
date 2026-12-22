

import { SHARE_HUB_SCHEMA_STATEMENTS } from '../share/hub-schema'
import { TOOLS_COLOR_SCHEMA_STATEMENTS } from '../tools/color/schema'
import { TOOLS_ID_PHOTO_SCHEMA_STATEMENTS } from '../tools/id-photo/schema'
import { TOOLS_PASSWORD_SCHEMA_STATEMENTS } from '../tools/password/schema'
import { TOOLS_QRCODE_SCHEMA_STATEMENTS } from '../tools/qrcode/schema'
import { TOOLS_SHORTLINKS_SCHEMA_STATEMENTS } from '../tools/shortlinks/schema'
import type { SchemaMigration } from './schema-types'

export const SCHEMA_MIGRATIONS_3_A: readonly SchemaMigration[] = [
{
    version: 149,
    skipIfColumnExists: { table: 'shares', column: 'tags' },
    statements: [
      `ALTER TABLE shares ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    version: 150,
    skipIfColumnExists: { table: 'shares', column: 'is_enabled' },
    statements: [
      `ALTER TABLE shares ADD COLUMN is_enabled INTEGER NOT NULL DEFAULT 1`,
    ],
  },
  {
    // Deliberately not backfilled from `shares.views`: the counter says a link *was* read but not
    // when, and a wrong timestamp would make a genuinely stale link look freshly opened. A null
    // reads as "this link predates the log", which the stale report already has to answer for.
    version: 151,
    skipIfColumnExists: { table: 'shares', column: 'last_viewed_at' },
    statements: [
      `ALTER TABLE shares ADD COLUMN last_viewed_at INTEGER`,
    ],
  },
  {
    version: 152,
    statements: [
      ...SHARE_HUB_SCHEMA_STATEMENTS,
      // The hub's two list-shaped indexes, after the columns above exist on a migrated database.
      // Both are `IF NOT EXISTS`, so a fresh install that already carries them from the table
      // declaration simply finds them there.
      `CREATE INDEX IF NOT EXISTS idx_shares_user_enabled_folder
         ON shares(user_id, is_enabled, folder_id, created_at DESC, slug DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_shares_user_expires ON shares(user_id, expires_at)`,
    ],
  },
  {
    // How long a task's reader expects it to take, in milliseconds.
    //
    // Nullable on purpose: "nobody estimated" and "the estimate is zero" are different answers, and
    // the worklog has to tell them apart. The table declaration carries the column for a fresh
    // database; this version is what an older one gains it under. `todos_time_entries` itself needs
    // no number — tables are built before the ledger is consulted, the same way `todos_task_events`
    // arrived without one.
    version: 153,
    skipIfColumnExists: { table: 'todos_tasks', column: 'time_estimate_ms' },
    statements: [
      `ALTER TABLE todos_tasks ADD COLUMN time_estimate_ms INTEGER`,
    ],
  },
  {
    // The shelf a task is put away on, as distinct from the trash it is deleted into.
    //
    // "Finish day" needs a place to send work the reader has looked at and is not going to do — a row
    // that is neither owed (so it leaves today, the badges, the board and the calendar) nor gone (so its
    // hours stay in the statistics and its record stays in the completed list). Nullable, because every
    // row written before this line is, correctly, not put away.
    version: 154,
    skipIfColumnExists: { table: 'todos_tasks', column: 'archived_at' },
    statements: [
      `ALTER TABLE todos_tasks ADD COLUMN archived_at INTEGER`,
    ],
  },
  {
    // The two columns a task's one reminder used to live in, and the index that read them.
    //
    // `todos_reminders` (one row per instant, `fired_at` as the delivery mark) superseded both: no code
    // has read or written `remind_at` / `reminded_at` since, `migrateTaskReminders` empties whatever a
    // database still holds into the table, and five reminders per task cannot fit in one column at all.
    // This round of the to-do app lives at 153, 154 and here: 148 to 152 were reached first by the
    // share hub on the branch this one merged, and a migration number is a promise to every database.
    //
    // Three statements, in this order, in one batch:
    //  - SQLite refuses `DROP COLUMN` for a column an index still names, so the partial index over
    //    `remind_at` has to go first (measured: the drop alone fails with "error in index … after drop
    //    column: no such column"). It is a dead index in any case — the sweep has read
    //    `todos_reminders.remind_at` since the table arrived, so this also stops every task write from
    //    maintaining an index nothing queries.
    //  - the columns follow, in the order the table declared them.
    // The guard is the mirror of an `ADD`'s: a fresh database has neither column, and `ALTER TABLE …
    // DROP COLUMN` of a column that is not there is an error rather than a no-op.
    version: 155,
    skipIfColumnMissing: { table: 'todos_tasks', column: 'remind_at' },
    statements: [
      `DROP INDEX IF EXISTS idx_todos_tasks_remind`,
      `ALTER TABLE todos_tasks DROP COLUMN remind_at`,
      `ALTER TABLE todos_tasks DROP COLUMN reminded_at`,
    ],
  },
  {
    version: 156,
    skipIfColumnExists: { table: 'mcp_preferences', column: 'email_enabled' },
    statements: [
      `ALTER TABLE mcp_preferences ADD COLUMN email_enabled INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 157,
    skipIfColumnExists: { table: 'email_contacts', column: 'pinned' },
    statements: [
      `ALTER TABLE email_contacts ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 158,
    skipIfColumnExists: { table: 'email_contacts', column: 'avatar' },
    statements: [
      `ALTER TABLE email_contacts ADD COLUMN avatar TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    version: 159,
    skipIfColumnExists: { table: 'email_groups', column: 'starred' },
    statements: [
      `ALTER TABLE email_groups ADD COLUMN starred INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 160,
    skipIfColumnExists: { table: 'email_groups', column: 'pinned' },
    statements: [
      `ALTER TABLE email_groups ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 161,
    skipIfColumnExists: { table: 'email_groups', column: 'avatar' },
    statements: [
      `ALTER TABLE email_groups ADD COLUMN avatar TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    version: 162,
    statements: [
      `CREATE TABLE IF NOT EXISTS email_deployment_settings (
        id TEXT PRIMARY KEY,
        domains TEXT NOT NULL DEFAULT '[]',
        provider TEXT NOT NULL DEFAULT 'cloudflare',
        resend_from TEXT NOT NULL DEFAULT '',
        resend_key_ciphertext TEXT NOT NULL DEFAULT '',
        resend_key_hint TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL
      )`,
    ],
  },
  {
    // Pinning a favourite is a sub-state of being a favourite, so the column is nullable and NULL is
    // "not pinned" — which is also the only honest reading of every row that predates it. The index
    // follows the list order (`(pinned_at IS NULL), pinned_at DESC`) rather than leading with it.
    version: 163,
    skipIfColumnExists: { table: 'music_favorite', column: 'pinned_at' },
    statements: [
      `ALTER TABLE music_favorite ADD COLUMN pinned_at INTEGER`,
      `CREATE INDEX IF NOT EXISTS idx_music_favorite_pinned
         ON music_favorite(user_id, pinned_at DESC)`,
    ],
  },
  {
    version: 164,
    skipIfColumnExists: { table: 'music_playlist', column: 'pinned_at' },
    statements: [
      `ALTER TABLE music_playlist ADD COLUMN pinned_at INTEGER`,
      `CREATE INDEX IF NOT EXISTS idx_music_playlist_pinned
         ON music_playlist(user_id, pinned_at DESC)`,
    ],
  },
  {
    // A cache rather than a library: deleting a track removes its rows, and the primary key already
    // answers the one lookup the translation route needs.
    version: 165,
    statements: [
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
      `CREATE INDEX IF NOT EXISTS idx_music_lyric_ai_track
         ON music_lyric_ai(user_id, track_key)`,
    ],
  },
  {
    version: 166,
    statements: [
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
    ],
  },
  {
    // A cover the reader uploaded lives beside the audio, not in the playlist row: the R2 key is
    // what the media route reads, while `cover_url` is the address the page renders.
    version: 167,
    skipIfColumnExists: { table: 'music_playlist', column: 'cover_key' },
    statements: [
      `ALTER TABLE music_playlist ADD COLUMN cover_key TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    // Sharing is a slug rather than a boolean so a link can be rotated and revoked independently.
    // The partial unique index keeps every generated address global while unshared rows stay NULL.
    version: 168,
    skipIfColumnExists: { table: 'music_playlist', column: 'share_slug' },
    statements: [
      `ALTER TABLE music_playlist ADD COLUMN share_slug TEXT`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_music_playlist_share
         ON music_playlist(share_slug) WHERE share_slug IS NOT NULL`,
    ],
  },
  {
    // Earlier builds asked Netease for no lyric forms, so stored LRC-only rows have to be fetched
    // again now that the provider request includes YRC. Only the provider cache is cleared.
    version: 169,
    statements: [
      `DELETE FROM music_lyric WHERE source = 'netease' AND yrc = ''`,
    ],
  },
  {
    version: 170,
    statements: TOOLS_PASSWORD_SCHEMA_STATEMENTS,
  },
  {
    version: 171,
    statements: TOOLS_QRCODE_SCHEMA_STATEMENTS,
  },
  {
    version: 172,
    statements: TOOLS_COLOR_SCHEMA_STATEMENTS,
  },
  {
    version: 173,
    statements: TOOLS_ID_PHOTO_SCHEMA_STATEMENTS,
  },
  {
    version: 174,
    statements: TOOLS_SHORTLINKS_SCHEMA_STATEMENTS,
  },
  {
    // The task this row is a step of. A child stays an ordinary task — listed, counted, due, exported —
    // and the parent's only added power is to gather the rows under it on screen, so the column is a
    // place in a tree rather than a second kind of row. Nullable with no default because a row that
    // stands on its own is not carrying a missing value. The index is declared beside the column for a
    // new database and created here for an old one, the same pair `music_playlist.share_slug` is.
    version: 175,
    skipIfColumnExists: { table: 'todos_tasks', column: 'parent_id' },
    statements: [
      `ALTER TABLE todos_tasks ADD COLUMN parent_id TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_todos_tasks_parent
         ON todos_tasks(user_id, parent_id)`,
    ],
  },
  {
    // External ids are unique per calendar, not per provider: two Google accounts (or two CalDAV
    // servers) can legitimately hand out the same event id. Existing rows get the first calendar
    // they belong to as their scope; the old index is replaced in the same migration.
    version: 176,
    skipIfColumnExists: { table: 'calendar_events', column: 'external_scope' },
    statements: [
      `ALTER TABLE calendar_events ADD COLUMN external_scope TEXT NOT NULL DEFAULT ''`,
      `UPDATE calendar_events
          SET external_scope = COALESCE((
            SELECT m.calendar_id FROM calendar_event_calendars m
             WHERE m.user_id = calendar_events.user_id AND m.event_id = calendar_events.id
             ORDER BY m.position ASC, m.calendar_id ASC LIMIT 1
          ), '')
        WHERE external_id IS NOT NULL AND external_scope = ''`,
      `DROP INDEX IF EXISTS idx_calendar_events_external`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_events_external
         ON calendar_events(user_id, calendar_source, external_scope, external_id)
         WHERE external_id IS NOT NULL`,
    ],
  },
  {
    // Reminders are claimed by (user, event, occurrence start) so two overlapping cron fires cannot
    // announce the same occurrence twice. The row is a delivery log, not an event relation.
    version: 177,
    statements: [
      `CREATE TABLE IF NOT EXISTS calendar_reminder_fires (
        user_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        occurrence_start_ms INTEGER NOT NULL,
        fired_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, event_id, occurrence_start_ms)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_calendar_reminder_fires_fired
         ON calendar_reminder_fires(user_id, fired_at)`,
    ],
  },
  {
    // The server may refresh only calendars the browser has already mapped to a connection. The
    // unique local id is the guard against two same-kind accounts claiming one calendar.
    version: 178,
    statements: [
      `CREATE TABLE IF NOT EXISTS calendar_provider_calendars (
        user_id TEXT NOT NULL,
        connection_id TEXT NOT NULL,
        remote_calendar_id TEXT NOT NULL,
        local_calendar_id TEXT NOT NULL,
        last_sync_at INTEGER,
        last_error_code TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, connection_id, remote_calendar_id)
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_provider_local
         ON calendar_provider_calendars(user_id, local_calendar_id)`,
      `CREATE INDEX IF NOT EXISTS idx_calendar_provider_due
         ON calendar_provider_calendars(user_id, connection_id, last_sync_at)`,
    ],
  },
  {
    // A reminder belongs to an event, not to a row of JSON: the sweep asks which events in a window
    // are due, and only a row per (event, minutes) can answer that without reading every event.
    version: 179,
    statements: [
      `CREATE TABLE IF NOT EXISTS calendar_event_reminders (
        user_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        minutes INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, event_id, minutes)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_calendar_event_reminders_window
         ON calendar_event_reminders(user_id, event_id)`,
    ],
  },
  {
    // The fire log keyed one occurrence once, which was enough while every reminder was the account's
    // own lead time. Per-event reminders mean the same occurrence can be due twice — at 60 minutes and
    // again at 10 — so the lead joins the key. Existing rows are stamped with the account's current
    // lead, which is the value that produced them unless the preference changed since.
    version: 180,
    skipIfColumnExists: { table: 'calendar_reminder_fires', column: 'minutes' },
    statements: [
      `ALTER TABLE calendar_reminder_fires RENAME TO calendar_reminder_fires_v1`,
      `CREATE TABLE calendar_reminder_fires (
        user_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        occurrence_start_ms INTEGER NOT NULL,
        minutes INTEGER NOT NULL DEFAULT 0,
        fired_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, event_id, occurrence_start_ms, minutes)
      )`,
      `INSERT INTO calendar_reminder_fires (user_id, event_id, occurrence_start_ms, minutes, fired_at)
       SELECT o.user_id, o.event_id, o.occurrence_start_ms,
              COALESCE((SELECT json_extract(p.preferences_json, '$.eventReminderMinutes')
                          FROM calendar_preferences p WHERE p.user_id = o.user_id), 0),
              o.fired_at
         FROM calendar_reminder_fires_v1 o`,
      `DROP TABLE calendar_reminder_fires_v1`,
      `CREATE INDEX IF NOT EXISTS idx_calendar_reminder_fires_fired
         ON calendar_reminder_fires(user_id, fired_at)`,
    ],
  },
  {
    // Who is invited, and what they answered. One row per guest so an email stays the key: the list is
    // replaced wholesale by the editor, and a guest who appears twice would answer twice.
    version: 181,
    statements: [
      `CREATE TABLE IF NOT EXISTS calendar_event_attendees (
        user_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        email TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'needs-action',
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, event_id, email)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_calendar_event_attendees_event
         ON calendar_event_attendees(user_id, event_id)`,
    ],
  },
  {
    // A public calendar link: one row per calendar, and the slug — which is the whole capability for a
    // reader who never logs in — gets the unique index the public lookup uses.
    version: 182,
    statements: [
      `CREATE TABLE IF NOT EXISTS calendar_shares (
        user_id TEXT NOT NULL,
        calendar_id TEXT NOT NULL,
        slug TEXT NOT NULL,
        views INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_viewed_at INTEGER,
        PRIMARY KEY (user_id, calendar_id)
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_shares_slug
         ON calendar_shares(slug)`,
    ],
  },
  {
    // Which files an event shows. The bytes live in the shared `attachments` table (scope `calendar`)
    // so one quota and one file door cover them; this table only holds the link.
    version: 183,
    statements: [
      `CREATE TABLE IF NOT EXISTS calendar_event_attachments (
        user_id TEXT NOT NULL,
        attachment_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, attachment_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_calendar_event_attachments_event
         ON calendar_event_attachments(user_id, event_id)`,
    ],
  }
]
