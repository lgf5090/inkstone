import { MEMOS_SCHEMA_STATEMENTS } from '../memos/schema'

import type { SchemaMigration } from './schema-types'

export const SCHEMA_MIGRATIONS_2_B: readonly SchemaMigration[] = [
{
    // One column, one version, as every other pair here: `skipIfColumnExists` can only guard one, and
    // a version that added two would skip the second one on a database that had somehow acquired only
    // the first.
    version: 118,
    skipIfColumnExists: { table: 'sub_category', column: 'color' },
    statements: [
      `ALTER TABLE sub_category ADD COLUMN color TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    // Which currency the dashboard totals are added up in.
    //
    // It was fixed at CNY in the client, which is a defensible default for an app whose reference
    // implementation was written for yuan and is an odd one for a reader whose every subscription is
    // billed in dollars — they were shown a yuan total converted at a rate they never chose. The
    // conversion itself lives in `app_meta`'s cached rate table; this is only the preference.
    version: 119,
    skipIfColumnExists: { table: 'sub_settings', column: 'base_currency' },
    statements: [
      `ALTER TABLE sub_settings ADD COLUMN base_currency TEXT NOT NULL DEFAULT 'CNY'`,
    ],
  },
  {
    // When the reader told an expired subscription's rule they had seen it.
    //
    // `repeat_until` has been stored since the first version and read by nothing — the reference project
    // had the same dropdown and the same dead field, and its engine header even claimed the scheduler
    // filtered on it, which the scheduler does not. `acknowledged` could not mean anything without a
    // record of the acknowledgement, so this is the half that was missing rather than a new idea.
    version: 120,
    skipIfColumnExists: { table: 'sub_reminder_rule', column: 'acknowledged_at' },
    statements: [
      `ALTER TABLE sub_reminder_rule ADD COLUMN acknowledged_at INTEGER`,
    ],
  },
  {
    // The subscription trash.
    //
    // Deleting a subscription used to erase it and every receipt under it in one batch, which is a
    // strange thing for the one table in this app that holds financial history: a mis-tap cost the reader
    // a record they may have kept for years, and no confirm dialog is a substitute for being able to
    // change one's mind. Nullable rather than a status flag, and shaped exactly like `notes.deleted_at`,
    // so the two trashes are the same idea in one database.
    version: 121,
    skipIfColumnExists: { table: 'sub_item', column: 'deleted_at' },
    statements: [
      `ALTER TABLE sub_item ADD COLUMN deleted_at INTEGER`,
    ],
  },
  {
    // When a free trial stops being free.
    //
    // A trial is not a free subscription (`amount` null already means that) and not a zero-cost period
    // either: it is a known date after which the real price starts biting, which makes it the single
    // most worth-reminding-about thing in a subscription list. Nullable, because most rows are not
    // trials and a sentinel would put a fake date in front of every reminder that reads this column.
    version: 122,
    skipIfColumnExists: { table: 'sub_item', column: 'trial_ends_at' },
    statements: [
      `ALTER TABLE sub_item ADD COLUMN trial_ends_at INTEGER`,
    ],
  },
  {
    // What a month of subscriptions is allowed to cost.
    //
    // The dashboard already says what was spent; the question a reader actually asks is whether that is
    // too much, and that needs a number they supply rather than one the app invents. NULL is "no budget
    // set", which is different from a budget of zero and must stay distinguishable in the column.
    version: 123,
    skipIfColumnExists: { table: 'sub_settings', column: 'budget_monthly' },
    statements: [
      `ALTER TABLE sub_settings ADD COLUMN budget_monthly REAL`,
    ],
  },
  {
    // An in-app notification about a plan said what was due and nothing else: the row had no pointer back
    // to the subscription it was written for, so the reader had to go find it in the list. Nullable rather
    // than defaulted, because a notification from a routine or an automation names no plan and keeps
    // arriving exactly as it did before this column existed.
    version: 124,
    skipIfColumnExists: { table: 'chat_notifications', column: 'subscription_id' },
    statements: [
      `ALTER TABLE chat_notifications ADD COLUMN subscription_id TEXT`,
    ],
  },
  {
    // The rates an account pinned for itself, as `1 unit = N CNY`.
    //
    // The feed answers once a day for everybody; a reader billing in a currency that moves faster than
    // that, or at their bank's price rather than an index, had no way to say so and got totals that looked
    // authoritative. A JSON map rather than one column per currency because the currencies are a set the
    // app already enumerates, and a column each would mean a migration every time one is added.
    version: 125,
    skipIfColumnExists: { table: 'sub_settings', column: 'rate_overrides' },
    statements: [
      `ALTER TABLE sub_settings ADD COLUMN rate_overrides TEXT NOT NULL DEFAULT '{}'`,
    ],
  },
  {
    // What a year of subscriptions is allowed to cost.
    //
    // A monthly ceiling cannot carry this question: an annual plan charges once, lands entirely in one
    // month, and makes that month read as reckless while the year it pays for is on plan. NULL is "no
    // ceiling", which stays a different state from a ceiling of zero.
    version: 126,
    skipIfColumnExists: { table: 'sub_settings', column: 'budget_yearly' },
    statements: [
      `ALTER TABLE sub_settings ADD COLUMN budget_yearly REAL`,
    ],
  },
  {
    // What a year of one category is allowed to cost, as a map of the reader's own names to numbers.
    //
    // A JSON cell rather than a table: these are a handful of numbers read and written as one bundle, never
    // queried one at a time, and a table would buy a join for nothing. Names are the key because that is
    // how the reader chose them and how the dashboard already groups the spending.
    version: 127,
    skipIfColumnExists: { table: 'sub_settings', column: 'budget_categories' },
    statements: [
      `ALTER TABLE sub_settings ADD COLUMN budget_categories TEXT NOT NULL DEFAULT '{}'`,
    ],
  },
  {
    // Where a delivered notice was about.
    //
    // A reminder said what had happened and whether the reader had looked, and nothing said where the thing
    // itself lives — so pressing it could only ever open a list, which is the half of the loop that makes a
    // reminder worth having. `link` carries `<app>:<id>`, `todo:<task id>` first, and it is an app-and-id
    // pair rather than a URL on purpose: a stored address would let whatever wrote the row aim a reader's
    // press at a site this deployment never chose, while the client resolves the pair inside its own origin
    // and already knows what to do with a task it cannot read. Nullable with no default because a digest, a
    // finished run and every row written before this column all genuinely point nowhere — an honest absence,
    // and the reading the notification centre expands instead of navigating on. One column, one version; no
    // index, since the only reader reaches the row by the primary key it already has.
    version: 128,
    skipIfColumnExists: { table: 'chat_notifications', column: 'link' },
    statements: [
      `ALTER TABLE chat_notifications ADD COLUMN link TEXT`,
    ],
  },
  {
    // The newest-first order the task list gained — `sort=created` — for one account at a time.
    //
    // The table's indexes are all built around what a view filters on (`status, due_at`, `list_id,
    // status`), and none of them can produce `ORDER BY created_at`, so the sort was a full build over
    // the account's whole shelf on every page: the larger the history, the slower each first page
    // became. A separate number is what lets a database built before the order existed get the index
    // on its next boot. The same statement lives in `todos/schema.ts`, so a fresh install creates it
    // without replaying this history.
    version: 129,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_todos_tasks_created
     ON todos_tasks(user_id, created_at)`,
    ],
  },
  {
    // The other order the list gained — `sort=completed` — and the same shape of gap as 129.
    //
    // Finished tasks are read newest-finish first, and `completed_at` had no index at all: SQLite had
    // to visit every row the account owns and sort it, even though the view shows one page. Keyed on
    // the account first for the reason every index here is, so the walk never crosses into another
    // account's rows. One index, one version.
    version: 130,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_todos_tasks_completed
     ON todos_tasks(user_id, completed_at)`,
    ],
  },
  {
    // The day the reader finished the task, in the account's own zone.
    //
    // The statistics group finished work by day, and a day computed from `completed_at` at query time
    // is wrong twice a year: a fixed offset shifts by an hour across a DST boundary, and a per-row
    // conversion in the database grows with the shelf. The stored day is the one fact the group needs,
    // and a streak then costs one index walk. Nullable with no default because an unfinished task has
    // no completion day — an honest absence, filled in by `migrateTodoDayColumns` for rows that
    // finished before this column existed.
    version: 131,
    skipIfColumnExists: { table: 'todos_tasks', column: 'completed_on' },
    statements: [
      `ALTER TABLE todos_tasks ADD COLUMN completed_on TEXT`,
    ],
  },
  {
    // The day the task was written, in the account's own zone, for the same reason as 131.
    //
    // Created-versus-completed is the pair the daily trend compares, and both sides have to be read
    // in one calendar. Nullable because rows written before the column existed have no day until the
    // backfill computes one from `created_at`.
    version: 132,
    skipIfColumnExists: { table: 'todos_tasks', column: 'created_on' },
    statements: [
      `ALTER TABLE todos_tasks ADD COLUMN created_on TEXT`,
    ],
  },
  {
    // What the statistics read: one account's finished tasks by the day they were finished.
    //
    // Keyed on the account first for the reason every index here is — the walk never crosses into
    // another reader's rows — and on the day second so a streak or a daily trend is one ordered
    // range instead of a full scan of the shelf. One index, one version.
    version: 133,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_todos_tasks_completed_on
     ON todos_tasks(user_id, completed_on)`,
    ],
  },
  {
    // The day a reader picked a task into "today" — "My Day", which is not the same question as
    // "what is due today".
    //
    // The value is the account's calendar day (`YYYY-MM-DD`), the same shape `completed_on` uses and
    // for the same reason: a day derived from an offset drifts across DST. It is a day rather than a
    // boolean because the membership has to lapse at midnight without a sweep — yesterday's string
    // simply stops equalling today's, so no cron and no state drift. Nullable with no default because
    // a task nobody picked is an honest absence, not a different kind of plan. The number follows the index above it: the
    // to-do read switch this column once left room for arrived later under its own number.
    version: 134,
    skipIfColumnExists: { table: 'todos_tasks', column: 'planned_for' },
    statements: [
      `ALTER TABLE todos_tasks ADD COLUMN planned_for TEXT`,
    ],
  },
  {
    // The today view now reads two predicates — due by the end of the day, or picked for it — and the
    // second had no index: every listing and every badge walked the account's whole shelf. Keyed on
    // the account first for the reason every index here is, and on the picked day second so the
    // membership is one range. One index, one version.
    version: 135,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_todos_tasks_planned
     ON todos_tasks(user_id, planned_for)`,
    ],
  },
  {
    // The task row's own version, so an edit cannot land on a row somebody else already changed.
    //
    // A task stays on screen for as long as the reader takes to edit it, and a route, the assistant and
    // a second device can all save inside that window: the later write used to replace the other one
    // without a word. `rev` is moved on by every write path — `updateTask`, `planTask`, `setTaskTags`
    // and the row-touching ones beside them — and a guarded write names the revision it read, so a
    // stale one is refused (409, zero writes) instead of overwriting a newer edit. NOT NULL with a
    // default of 1 because every row written before this column existed is a first revision, and a
    // nullable column would make "no version" indistinguishable from one. One column, one version.
    version: 136,
    skipIfColumnExists: { table: 'todos_tasks', column: 'rev' },
    statements: [
      `ALTER TABLE todos_tasks ADD COLUMN rev INTEGER NOT NULL DEFAULT 1`,
    ],
  },
  {
    // When a list was put away, or null while it is in use.
    //
    // Archiving is a stamp rather than a boolean so the shelf can say when a list was put away, and
    // nullable because every list that was never archived is an honest absence rather than a date.
    // The lists endpoint reads it as the difference between the working page and the archive, and
    // every account-wide count leaves a stamped list's tasks out. One column, one version.
    version: 137,
    skipIfColumnExists: { table: 'todos_lists', column: 'archived_at' },
    statements: [
      `ALTER TABLE todos_lists ADD COLUMN archived_at INTEGER`,
    ],
  },
  {
    // The one container a list may sit under.
    //
    // Grouping is deliberately one level: the organizer page draws a list inside its parent and a
    // parent inside nothing, so the column names a root and a route refuses a parent that is itself a
    // child. Nullable because most lists are roots, and no foreign key because deleting a container
    // must not delete its lists — the app lifts its children to the top level instead. One column,
    // one version.
    version: 138,
    skipIfColumnExists: { table: 'todos_lists', column: 'parent_id' },
    statements: [
      `ALTER TABLE todos_lists ADD COLUMN parent_id TEXT`,
    ],
  },
  {
    // When a task was moved to the trash, or null while it is live.
    //
    // Deleting a task is now a stamp rather than a row removal, so an accidental delete can be taken
    // back with the row's steps, tags and reminders intact. Nullable because a task that was never
    // deleted has no deletion day — an honest absence rather than a sentinel. Every task read names
    // `deleted_at IS NULL` through the predicate in `assistant/store.ts`, and the stamp is what the
    // trash list and the 30-day sweep read instead. The index pairs the account with the stamp: the
    // sweep asks for every account's expired rows at once, and the trash page reads one account's
    // newest first, so the account has to lead. One column and its index, one version.
    version: 139,
    skipIfColumnExists: { table: 'todos_tasks', column: 'deleted_at' },
    statements: [
      `ALTER TABLE todos_tasks ADD COLUMN deleted_at INTEGER`,
      `CREATE INDEX IF NOT EXISTS idx_todos_tasks_trash
     ON todos_tasks(user_id, deleted_at)`,
    ],
  },
  {
    // When a task may be begun, or null when the reader named no start.
    //
    // A start date is not a second due date: it marks the day the row becomes work, while the due
    // date says when it is owed. Nullable because most tasks are work from the moment they are filed,
    // and an absent start is an honest absence rather than a sentinel. The plan view falls back to the
    // due date when it is absent. One column, one version.
    version: 140,
    skipIfColumnExists: { table: 'todos_tasks', column: 'start_at' },
    statements: [
      `ALTER TABLE todos_tasks ADD COLUMN start_at INTEGER`,
    ],
  },
  {
    // The account switch behind `todos:read`.
    //
    // A key that names the to-do scope could read tasks with no account switch to stop it, while the
    // note family and the to-do writes both answered to one. The column defaults to 1 rather than 0:
    // every account whose keys already read tasks was allowed to, and a switch that arrives off would
    // revoke that silently on the boot that added it. One column, one version.
    version: 141,
    skipIfColumnExists: { table: 'mcp_preferences', column: 'todo_read_enabled' },
    statements: [
      `ALTER TABLE mcp_preferences ADD COLUMN todo_read_enabled INTEGER NOT NULL DEFAULT 1`,
    ],
  },
  {
    // Where a task sits in the reader's own order, or null while nobody has placed it.
    //
    // The to-do list has only ever been read in an order the app computed — due date first — and the
    // drag and the phone's move menu need the reader's own answer stored somewhere. REAL rather than
    // INTEGER because a row lands between two neighbours by folding their midpoint: an integer would
    // run out of room after one drop into the same gap. Nullable with no default because a task
    // nobody placed is an honest absence, and every read keeps its old order until the first move.
    // The index leads with the account and the list, which is the scope a move and a listing read,
    // so a manual order is an ordered range rather than a sort of the whole shelf. One column and its
    // index, one version.
    version: 142,
    skipIfColumnExists: { table: 'todos_tasks', column: 'position' },
    statements: [
      `ALTER TABLE todos_tasks ADD COLUMN position REAL`,
      `CREATE INDEX IF NOT EXISTS idx_todos_tasks_position
     ON todos_tasks(user_id, list_id, position)`,
    ],
  },
  {
    // The task's own icon, or null while it wears its list's.
    //
    // A list has carried one since lists existed, and a task that names none reads the list's — the
    // fallback the inbox gets today. Nullable with no default because "the reader placed nothing here"
    // and "the reader kept the list's" are different rows, and only one of them is an absence. The
    // colour below arrives in its own version because the migration ledger counts one column per
    // version: they reach the reader as one feature but travel one migration at a time. A fresh
    // database already carries both from the table declaration, so the guard is the icon column
    // alone; a database that somehow holds one and not the other is completed from that declaration
    // by `repairMissingColumns`.
    version: 143,
    skipIfColumnExists: { table: 'todos_tasks', column: 'icon' },
    statements: [
      `ALTER TABLE todos_tasks ADD COLUMN icon TEXT`,
    ],
  },
  {
    // The task's own colour, or null while it wears its list's.
    //
    // The second half of the face the icon started: an icon with no colour is half a look, and the
    // editor that sets one sets both. Its own version rather than a second statement above because
    // the migration ledger counts one new column per version — one feature, two migrations. The
    // guard is the colour column because a database that ran 143 already carries the icon, and a
    // fresh database carries both from the table declaration; only a database skipped by 126 needs
    // this one, and `repairMissingColumns` closes the gap if it ever holds the icon without the
    // colour.
    version: 144,
    skipIfColumnExists: { table: 'todos_tasks', column: 'color' },
    statements: [
      `ALTER TABLE todos_tasks ADD COLUMN color TEXT`,    ],
  },
  {
    version: 145,
    statements: MEMOS_SCHEMA_STATEMENTS,
  },
  {
    // Where an attachment's bytes actually are, so a rename or a re-file can no longer move them.
    //
    // Deliberately not backfilled: null reads as "this row predates the hub", and those objects are
    // still sitting in the flat unprefixed layout. Reproducing the extension rule in SQL to fill
    // this column in would be the one chance to get a key wrong on a row nobody can otherwise
    // detect, for no benefit a reader does not already get from the fallback.
    version: 146,
    skipIfColumnExists: { table: 'attachments', column: 'object_key' },
    statements: [
      `ALTER TABLE attachments ADD COLUMN object_key TEXT`,
    ],
  },
  {
    // Which application owns an attachment row.
    //
    // Task uploads already shared this table with notes and were told apart by a null `note_id`,
    // which is also what an MCP upload with no note looks like and what a note's file looks like
    // once its note is trashed — so the column cannot be inferred at read time and has to be
    // stamped at write time. The backfill uses the only structured link that exists, the task's own
    // row in `todos_attachments`; a file linked to two tasks lands in `todos` either way, and a
    // file whose task was deleted with the link removed has no home left to be wrong about.
    version: 147,
    skipIfColumnExists: { table: 'attachments', column: 'scope' },
    statements: [
      `ALTER TABLE attachments ADD COLUMN scope TEXT NOT NULL DEFAULT 'notes'`,
      `UPDATE attachments SET scope = 'todos'
        WHERE EXISTS (
          SELECT 1 FROM todos_attachments ta
           WHERE ta.user_id = attachments.user_id AND ta.attachment_id = attachments.id
        )`,
    ],
  },
  {
    // The four columns the hub filters and files shares by, one version each so a database that
    // died halfway through the feature resumes at the column it did not get rather than at the
    // start of a bundle whose earlier halves `skipIfColumnExists` would have to guess about.
    //
    // `is_enabled` is `NOT NULL DEFAULT 1` and the payload reads it as `!== 0`, which makes "the
    // link answers a reader" one value rather than a value plus a missing case — the ALTER fills
    // existing rows with 1, so a share that predates the hub is live, exactly as it was.
    version: 148,
    skipIfColumnExists: { table: 'shares', column: 'folder_id' },
    statements: [
      `ALTER TABLE shares ADD COLUMN folder_id TEXT`,
    ],
  }
]
