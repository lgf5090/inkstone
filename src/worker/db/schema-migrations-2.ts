/** Schema migrations, part 2 of the append-only ledger (versions 88–148). */
import { MEMOS_SCHEMA_STATEMENTS } from '../memos/schema'
import { READER_SCHEMA_STATEMENTS } from './reader-schema'
import type { SchemaMigration } from './schema-types'

export const SCHEMA_MIGRATIONS_2: readonly SchemaMigration[] = [
  {
    // The note a memory was saved as, when the reader asked for one. Nullable and never defaulted: a
    // memory that has not been written out is not a memory with an empty note, and the two read
    // differently in the list. It is a pointer into the vault rather than a copy of the text, so a note
    // the reader deletes leaves the memory whole and its link pointing at nothing — which the screen
    // says out loud instead of offering a note that is not there.
    version: 88,
    skipIfColumnExists: { table: 'chat_memories', column: 'note_id' },
    statements: [
      `ALTER TABLE chat_memories ADD COLUMN note_id TEXT`,
    ],
  },
  {
    // The conversation a branch was forked from; null for one that started the thread of its own. Nullable
    // rather than defaulted, because "not a branch" is not an empty parent — every conversation that
    // existed before this column did was its own root, and that is exactly what null says. The parent is
    // only a label on the tree: deleting either side leaves the other whole, since a fork copies its turns.
    version: 89,
    skipIfColumnExists: { table: 'chat_conversations', column: 'parent_id' },
    statements: [
      `ALTER TABLE chat_conversations ADD COLUMN parent_id TEXT`,
    ],
  },
  {
    // The note a conversation was started from. Null for one that was not started from a note, and for
    // every thread written before this column existed — a guessed origin is worse than none.
    version: 90,
    skipIfColumnExists: { table: 'chat_conversations', column: 'note_id' },
    statements: [
      `ALTER TABLE chat_conversations ADD COLUMN note_id TEXT`,
    ],
  },
  {
    // What a turn was allowed to read. The scope is chosen per turn and used to be gone the moment the
    // answer landed, so a reader coming back could not tell why an answer only knew one note — the
    // transcript now says it. Defaulted rather than nullable: an unscoped turn is an empty list, which is
    // also what every row written before this column means.
    version: 91,
    skipIfColumnExists: { table: 'chat_messages', column: 'scopes' },
    statements: [
      `ALTER TABLE chat_messages ADD COLUMN scopes TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    // The context window the vendor says this model has, learned from its listing or its published docs
    // when the row was made. Nullable with no default and no backfill, because every row written before
    // this column is one nobody has asked a vendor about: a guess here would cut the editor's ladder and
    // warn about a number nobody stated. Kept apart from `context_tokens` on purpose — that one is the
    // reader's own setting, whose null means "inherit the account's ceiling".
    version: 92,
    skipIfColumnExists: { table: 'chat_models', column: 'vendor_context_tokens' },
    statements: [
      `ALTER TABLE chat_models ADD COLUMN vendor_context_tokens INTEGER`,
    ],
  },
  {
    // The output ceiling the vendor says this model has. Same reading as the window above: null is
    // "not known", and only a known ceiling is allowed to shorten a reader's answer.
    version: 93,
    skipIfColumnExists: { table: 'chat_models', column: 'vendor_max_output_tokens' },
    statements: [
      `ALTER TABLE chat_models ADD COLUMN vendor_max_output_tokens INTEGER`,
    ],
  },
  {
    // Which model a day's per-model usage was billed to, held as its id next to the label.
    //
    // The label alone cannot carry a cost across a rename: renaming a model detaches every row filed under
    // the old word, so a reader who tidies a name silently loses that model's whole spending history. The id
    // survives the rename, and the read path resolves a price by it first. Nullable because a usage row may
    // name a model the reader has since deleted.
    //
    // The backfill sets the id only where the label names exactly one of this account's models. Where two
    // models share a label, or none carries it any more, the row is left NULL: a guessed attribution would
    // bill one model for another's tokens, which is worse than none — the same rule `note_id` was written
    // under at version 90. A NULL row still reads by its label, so nothing that can be resolved is lost.
    version: 94,
    skipIfColumnExists: { table: 'chat_usage_daily_model', column: 'model_id' },
    statements: [
      `ALTER TABLE chat_usage_daily_model ADD COLUMN model_id TEXT`,
      `UPDATE chat_usage_daily_model SET model_id = (
         SELECT m.id FROM chat_models m
          WHERE m.user_id = chat_usage_daily_model.user_id
            AND m.label = chat_usage_daily_model.model_label
       ) WHERE model_id IS NULL AND (
         SELECT COUNT(*) FROM chat_models m
          WHERE m.user_id = chat_usage_daily_model.user_id
            AND m.label = chat_usage_daily_model.model_label
       ) = 1`,
    ],
  },
  {
    // The reader's shelf and reading state, so a cleared browser or a second device finds the books
    // where they were left.
    //
    // This entry used to claim version 30 beside the `users.rss` column, and the pair cancelled each
    // other out: the ledger keys on the number alone, so whichever boot recorded 30 first spent it, and
    // every later boot skipped both entries — neither one's statements were ever sent again. It now
    // sits at the end with a number nobody has spent, which is where a fresh entry belongs: nothing here
    // depends on its position, because every statement is `CREATE ... IF NOT EXISTS` and the boot that
    // runs migrations has already created these tables from SCHEMA_STATEMENTS. A database whose ledger
    // spent 30 on the reader lineage simply re-runs this no-op and gains its `rss` column from the
    // entry that now owns 30.
    version: 95,
    statements: READER_SCHEMA_STATEMENTS,
  },
  {
    // The reader's standing decision that this model never gets a tool, kept apart from `supports_tools`
    // because that one answers "what the vendor says this model can do" and this one answers "what this
    // account will let it do": a model that calls tools well and writes to the vault when asked is both
    // capable and not wanted. Defaulted rather than nullable so a row from before this column reads as
    // the switch never being touched, which is what it was. One column, one version number.
    version: 96,
    skipIfColumnExists: { table: 'chat_models', column: 'no_tools' },
    statements: [
      `ALTER TABLE chat_models ADD COLUMN no_tools INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    // The pages a project reads by name. `note_scope` selects whole folders, which is the wrong grain for
    // a brief that should be answered from three specific pages sitting in a folder of three hundred.
    // One JSON list beside the other, defaulted rather than nullable: an empty selection is what every
    // project written before this column means, and it is also what "no selection" reads as.
    version: 97,
    skipIfColumnExists: { table: 'chat_projects', column: 'note_ids' },
    statements: [
      `ALTER TABLE chat_projects ADD COLUMN note_ids TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    // Which facts the assistant remembers were written out of which page.
    //
    // `chat_memories.note_id` has been here since version 90, and nothing has ever asked for the rows by
    // it: the memory page filters by project, by status and by text, and the note's own backlink panel did
    // not exist. That panel is the first reader that names a page and asks what is known about it, and the
    // only index the query could reach starts with `user_id` alone — so the answer walked every fact in the
    // account. An index led by the account and then the page is what makes it a seek, and the same read
    // keeps working for a vault with one page or with ten thousand facts.
    version: 98,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_chat_memories_note
         ON chat_memories(user_id, note_id, updated_at DESC)`,
    ],
  },
  {
    // The folder a note-writing schedule files its answer into.
    //
    // A schedule that could only leave a notification behind cannot answer "turn yesterday into a log
    // page every morning", so the routine now writes the page itself — and the reader has to say where.
    // Nullable rather than defaulted: every schedule that already exists writes nothing, and a routine of
    // the other kinds must be able to say so without a sentinel. The create refuses a folder this account
    // does not own instead of dropping it, because a schedule that quietly lost its target would run
    // forever and write nothing. One column, one version number; its pair is the next one.
    version: 99,
    skipIfColumnExists: { table: 'chat_automations', column: 'target_folder_id' },
    statements: [
      `ALTER TABLE chat_automations ADD COLUMN target_folder_id TEXT`,
    ],
  },
  {
    // The page a note-writing schedule rewrites instead of making a new one.
    //
    // The other half of the choice the reader makes: file the answer somewhere, or keep one standing
    // page and refill it. Exactly one of this and `target_folder_id` is ever set, and the pair is what
    // the next version's `chat_runs.note_id` reports as written.
    version: 100,
    skipIfColumnExists: { table: 'chat_automations', column: 'target_note_id' },
    statements: [
      `ALTER TABLE chat_automations ADD COLUMN target_note_id TEXT`,
    ],
  },
  {
    // Which page a run wrote, named on the receipt.
    //
    // "Success" is not enough for a schedule that makes a page every morning: the reader looking at the
    // run list wants to open what it made, and a result string cut to 2000 characters is not an address.
    // Null for every run that filed nothing, including the failures — pointing at a page that was never
    // written would be worse than pointing at none.
    version: 101,
    skipIfColumnExists: { table: 'chat_runs', column: 'note_id' },
    statements: [
      `ALTER TABLE chat_runs ADD COLUMN note_id TEXT`,
    ],
  },
  {
    // The answer the reader kept.
    //
    // A thread is the unit every other shortlist here works on — `starred`, `pinned` and `archived` are all
    // columns of `chat_conversations` — but keeping is something a reader does to one answer: the paragraph
    // that finally answered the question, not the forty turns around it. Nullable rather than a 0/1 flag:
    // the column says both whether this turn is kept and since when, and NULL is what every row written
    // before it means — a turn nobody kept, which is the reading that loses nothing. One column, one
    // version number; the index the kept list needs is the next one.
    version: 102,
    skipIfColumnExists: { table: 'chat_messages', column: 'saved_at' },
    statements: [
      `ALTER TABLE chat_messages ADD COLUMN saved_at INTEGER`,
    ],
  },
  {
    // The kept answers, reached without walking the transcript.
    //
    // The list reads one account's turns where `saved_at` is set, newest kept first. Nothing asked that
    // question before — the flag was on the conversation, and `idx_chat_messages_user` is ordered by when
    // the turn was written — so the only index a saved read could reach led with `user_id` alone and then
    // looked at every turn the account has, which is the same shape as the message count at version 98.
    // The account still leads: this is one reader's shelf, and an index that could serve another's would be
    // a scan waiting to happen.
    version: 103,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_chat_messages_saved
         ON chat_messages(user_id, saved_at DESC, id)`,
    ],
  },
  {
    // The devices a reader has asked to be pushed to. Created here as well as in the table list so an
    // account that has been running since before Web Push existed gets it on the next boot.
    //
    // One table, one version; the unique index the per-account upsert needs is the next one. The triple is
    // a credential and is deliberately kept out of every export path — see the comment on the table in
    // `assistant/schema.ts`.
    version: 104,
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_push_subscriptions (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    failures INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    PRIMARY KEY (user_id, id)
  )`,
    ],
  },
  {
    // One endpoint per account, which is what lets a renewed subscription overwrite its own keys instead of
    // stacking a second credential for the same device. It leads with `user_id` for the same reason every
    // other index here does: the only list this serves is one reader's devices.
    version: 105,
    statements: [
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_push_subscriptions_endpoint
     ON chat_push_subscriptions(user_id, endpoint)`,
    ],
  },
  {
    // The delivery fact behind a late nudge.
    //
    // `chat_notifications` said only what was delivered and whether the reader had looked; nothing said
    // whether a device was ever told. A cron catch-up fire has to know that, or it re-nudges every unread
    // row inside its window on every fire — the "same notification, four times an hour" shape the task this
    // column exists for forbids. No other reading works: `read_at` is the reader's state, so a row they have
    // not opened is not a row nobody was told about, and a window rule alone cannot tell a notification the
    // sweep already nudged from one the process died before nudging. Null is every row written before the
    // marker, which decays out of the window instead of being backfilled into a send that never happened.
    version: 106,
    skipIfColumnExists: { table: 'chat_notifications', column: 'pushed_at' },
    statements: [
      `ALTER TABLE chat_notifications ADD COLUMN pushed_at INTEGER`,
    ],
  },
  {
    // The rows a catch-up fire is looking for, reached without walking the notification history.
    //
    // The fire runs three times an hour on every account's un-nudged rows, and a deployment never deletes a
    // delivered notification, so the query it runs is against a table that only grows. Partial on
    // `pushed_at IS NULL`: the marked rows are never candidates for anything, and leaving them out is what
    // keeps this index the size of the backlog rather than the size of the shelf. Same shape as version 103
    // spending its own number on the index a column two versions up needed.
    version: 107,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_chat_notifications_unpushed
     ON chat_notifications(user_id, created_at) WHERE pushed_at IS NULL`,
    ],
  },
  {
    // The words a turn had already written, carried on the claim that turn is standing on.
    //
    // A Worker isolate killed by its CPU limit takes the request with it, and the assistant row is written
    // at `finish`, so nothing about that turn ever reaches `chat_messages` — while `chat_active_runs` goes
    // on claiming the conversation for the whole `RUN_LEASE_MS`. The reader who came back to that thread saw
    // a marker, then a toast, then nothing: the half answer was simply gone, and the control that continues
    // an answer reads the last stored row, which did not exist. Writing the fragment out with the renewal
    // the turn already performs costs no extra round trip and leaves something to be read back.
    //
    // Nullable, and only nullable: a claim made before this column, and a claim by a turn that has not
    // streamed a word yet, both mean "nothing written yet", which is a different fact from "an empty
    // answer". One column, one version — and no index to spend on it, because the only reader reaches this
    // row by its primary key.
    version: 108,
    skipIfColumnExists: { table: 'chat_active_runs', column: 'partial_text' },
    statements: [
      `ALTER TABLE chat_active_runs ADD COLUMN partial_text TEXT`,
    ],
  },
  {
    // The follow-up chips a naming pass volunteers for a finished first answer.
    //
    // The reader asked for the thread to be named by the model rather than by their first line, and the same
    // cheap second call that writes that title also proposes three questions to ask next. Those questions
    // belong to the answer they follow, so they are stored on the assistant row that produced them — the one
    // place that survives reopening the thread, and a restore onto another device, and is why the transcript
    // can show the same three chips tomorrow without a second call. `[]` means none, which is what every row
    // written before this column carries and what a naming call that failed leaves behind: an honest absence,
    // not a frame of filler. NOT NULL with a default because the column rides in the assistant backup's
    // `EXPORT_COLUMNS`, and a nullable one there is the quiet half of a bug this table has paid for twice — a
    // restore that binds the missing key NULL into a NOT NULL column loses the whole message row to
    // `INSERT OR IGNORE`. One column, one version.
    version: 109,
    skipIfColumnExists: { table: 'chat_messages', column: 'suggestions' },
    statements: [
      `ALTER TABLE chat_messages ADD COLUMN suggestions TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    // The history of one draft. The artifact row stays the head, so the list of drafts does not need a
    // join; each version is a full snapshot because a diff is a view over two of them, not the storage
    // format. The unique key makes replaying the backfill below idempotent.
    version: 110,
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_artifact_versions (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    artifact_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('user','assistant','restore','import')),
    message_id TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_artifact_versions_unique
         ON chat_artifact_versions(user_id, artifact_id, version)`,
      `CREATE INDEX IF NOT EXISTS idx_chat_artifact_versions_conversation
         ON chat_artifact_versions(user_id, conversation_id, version DESC)`,
    ],
  },
  {
    // The head version number. Existing rows are version 1; the backfill in the next migration writes
    // the matching version row, so a draft that predates history still opens with one entry in it.
    version: 111,
    skipIfColumnExists: { table: 'chat_artifacts', column: 'version' },
    statements: [
      `ALTER TABLE chat_artifacts ADD COLUMN version INTEGER NOT NULL DEFAULT 1`,
    ],
  },
  {
    // One version row per draft that predates history. `INSERT OR IGNORE` against the unique key makes
    // a retry safe; the id is generated in SQL because a migration has no access to the app's id helper.
    // The alphabet SQLite produces here (lowercase hex) is a subset of the app's id alphabet.
    version: 112,
    statements: [
      `INSERT OR IGNORE INTO chat_artifact_versions
         (id, user_id, artifact_id, conversation_id, version, title, content, source, message_id, created_at)
       SELECT lower(hex(randomblob(13))), user_id, id, conversation_id, 1, title, content, 'import', NULL, updated_at
         FROM chat_artifacts`,
    ],
  },
  {
    // A pricing page with peak and off-peak hours, stored as one JSON array on the model. The usage side
    // records only which window was in force, so a rate change stays a read-time estimate like the base
    // price already is, and a deleted window falls back to that base.
    version: 113,
    skipIfColumnExists: { table: 'chat_models', column: 'price_periods' },
    statements: [
      `ALTER TABLE chat_models ADD COLUMN price_periods TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    // Tokens split by the pricing window that was active when the turn was recorded. The daily model and
    // key tables keep their totals; this sidecar is what lets a cost be computed per window without
    // rebuilding either table's primary key. Tokens written before it, or outside every window, have no
    // row here and are priced at the base rate.
    version: 114,
    statements: [
      `CREATE TABLE IF NOT EXISTS chat_usage_daily_period (
        user_id TEXT NOT NULL,
        day TEXT NOT NULL,
        model_label TEXT NOT NULL,
        model_id TEXT,
        period_id TEXT NOT NULL,
        provider_id TEXT NOT NULL DEFAULT '',
        key_id TEXT NOT NULL DEFAULT '',
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, day, model_label, period_id, provider_id, key_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_chat_usage_period_user
         ON chat_usage_daily_period(user_id, day DESC)`,
    ],
  },
  {
    // The mark a provider wears. The picker stores a short encoded value; the listing that reads a row
    // written before this column existed gets '' and infers the brand from the name and address.
    version: 115,
    skipIfColumnExists: { table: 'chat_providers', column: 'icon' },
    statements: [
      `ALTER TABLE chat_providers ADD COLUMN icon TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    // A model's own mark, overriding the one inferred from its family and provider. The same encoding
    // as the provider column: brand, emoji, Lucide name, or a small uploaded image.
    version: 116,
    skipIfColumnExists: { table: 'chat_models', column: 'icon' },
    statements: [
      `ALTER TABLE chat_models ADD COLUMN icon TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    // The face a subscription type or category wears.
    //
    // `sub_category` existed as a bare name list, which is enough to autocomplete a form and nothing
    // else: the reader who wants a streaming type to read as red-on-tv and a gym one as green-on-dumbbell
    // has to put that choice somewhere, and a name is the wrong place to hang it because renaming the
    // label would take the identity with it. An empty string means "nobody chose", which is deliberately
    // not the same as a chosen value — a preset that changes later still reaches the accounts that never
    // picked.
    //
    // Defaults rather than nullable because these columns ride in a backup, and a restore that binds a
    // missing key NULL into a NOT NULL column loses the row to `INSERT OR IGNORE`.
    version: 117,
    skipIfColumnExists: { table: 'sub_category', column: 'icon' },
    statements: [
      `ALTER TABLE sub_category ADD COLUMN icon TEXT NOT NULL DEFAULT ''`,
    ],
  },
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
  },
]
