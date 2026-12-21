/** Export columns, purge routines, usage and search helpers. */
import type { Automation } from '@shared/assistant'
import { TODO_TRASH_RETENTION_DAYS } from '@shared/todos/model'
import { zonedTimeToUtc } from '@shared/assistant-schedule'
import { localDate } from '@shared/assistant-time'
import { chunkMarks, idChunks } from '../db/writes'
import { toAutomation } from './assistant-store-automation-rows'
import { AUTOMATION_CLAIM_MS } from './assistant-store-constants'
import { DAY_MS, TASK_TRASHED_PREDICATE, TODO_TRASH_PURGE_LIMIT } from './assistant-store-core'
import type { AutomationRow } from './assistant-store-automation-rows'
/**
 * Every column an imported row may set.
 *
 * The table name reaches `importRow` from a backup file, and a column list is built from the same
 * object, so this map is what keeps a hostile file from naming a table or a column at all: an entry
 * that is not here is refused before any SQL is assembled.
 *
 * `chat_push_subscriptions` is absent on purpose, and so is `chat_active_runs`: a push subscription is a
 * credential — endpoint plus p256dh plus auth is the right to place a notification on somebody's device — so
 * it goes nowhere near an export, a share or an off-site snapshot, and it is not what a restore is for. The
 * device re-subscribes itself. Adding it here is a privacy regression, not a missing feature, and
 * `tests/push-subscription-store.test.ts` fails the moment the triple reaches any export path.
 *
 * `chat_active_runs` and `chat_run_events` stay out for the same kind of reason. A lease and its replay log
 * describe a request at one instant, not a finished turn; restoring them would attach fragments to a thread
 * on another machine and could replay events the reader never saw. `exportTables()` reads the same allowlist,
 * so one list keeps both sides honest. What deserves to survive is the finished answer in `chat_messages`.
 */
export const EXPORT_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  // `project_id` and `parent_id` are part of a stored thread even though the backup did not always
  // carry them: a restore that lost them put every thread back at the account's root, and a fork
  // forgot what it was forked from.
  // `note_id` rides along for the same reason: a thread restored without it forgets which note it came
  // from, and the chip that says so has nothing left to say.
  chat_conversations: ['id', 'title', 'summary', 'summary_upto', 'pinned', 'starred', 'archived', 'folder_id', 'project_id', 'parent_id', 'fork_source_message_id', 'fork_target_message_id', 'note_id', 'settings', 'origin', 'created_at', 'updated_at'],
  chat_artifacts: ['id', 'conversation_id', 'title', 'content', 'note_id', 'version', 'created_at', 'updated_at'],
  // Every snapshot travels: a restore onto another device that kept only the head would turn a document
  // with history into one that has never been edited, which is the opposite of what the panel promises.
  chat_artifact_versions: ['id', 'artifact_id', 'conversation_id', 'version', 'title', 'content', 'source', 'message_id', 'created_at'],
  chat_conversation_tags: ['conversation_id', 'tag_id', 'created_at'],
  // `sources` is where a searched answer says what it read, and `feedback` is the reader's own verdict:
  // both are shown by the transcript, so a restored row without them is a different row.
  // `saved_at` rides with them for the sharper reason: the shelf that lists keeps is built from this column,
  // so a restore that lost it leaves the reader with a thread whose answer they had kept, kept nowhere — and
  // because the column is nullable, `INSERT OR IGNORE` drops nothing on the way back in. The row lands with
  // the mark gone, which is the quiet version of the loss rather than the loud one.
  chat_messages: ['id', 'conversation_id', 'role', 'content', 'reasoning', 'tools', 'attachments', 'status', 'error', 'source', 'input_tokens', 'output_tokens', 'cached_input_tokens', 'duration_ms', 'model_label', 'sources', 'feedback', 'scopes', 'suggestions', 'saved_at', 'created_at'],
  chat_answer_versions: ['id', 'message_id', 'conversation_id', 'content', 'reasoning', 'tools', 'sources', 'attachments', 'suggestions', 'model_label', 'input_tokens', 'output_tokens', 'duration_ms', 'created_at'],
  chat_attachments: ['id', 'kind', 'folder_id', 'filename', 'mime', 'size', 'key', 'extracted_text', 'is_starred', 'is_pinned', 'tags', 'created_at'],
  // `note_id` is the note a fact was written out as: a pointer the management screen shows, so it
  // travels with the fact it belongs to.
  chat_memories: ['id', 'content', 'category', 'source', 'status', 'superseded_by', 'valid_from', 'valid_until', 'project_id', 'note_id', 'created_at', 'updated_at'],
  // Every column the app reads travels, not only the ones the tool layer writes: a task restored
  // without its list, star, repeat or note link is a different task, and a delivered reminder is the one
  // thing that does not travel — a restore is not a delivery, so the next sweep may announce it again.
  // `created_on` and `completed_on` are the statistics' day columns: a restore that dropped them
  // would leave every restored task with no day until a boot backfilled it, and the fingerprint note
  // means a boot after a restore does not come back through the repair. They are nullable, so an old
  // backup without the keys still lands.
  // The task's `remind_at` / `reminded_at` columns were superseded by `todos_reminders` and dropped from
  // the table by migration 155, so no column list and no row of this file names them. What travels is the
  // `reminders` field `exportTables()` writes from the pending rows, which the restore turns back into
  // rows of that table; a file written before it carried one `remind_at` number per task stays readable
  // (see `fileReminders` in backup.ts).
  // `deleted_at` is absent for a different reason: trashed rows are not exported at all (see
  // `exportTables`), so a column that would only ever be null is not part of the format.
  // `planned_for` stays out for the same kind of reason, stated here because it is the one column a
  // reader would expect to come back: the pick is the claim "I chose this for one particular day", and
  // restoring a file written on another day cannot honour it — the row would land picked into a today
  // that never saw the choice. `completed_on` and `created_on` do travel, because a day something
  // *happened* on is a record; a pick is an intention, and intentions are not portable.
  // `icon` and `color` are the task's own face: a restore that dropped them would silently hand every
  // restored task back its list's, which is a different row than the one that was backed up. Both are
  // nullable, so an old backup without the keys still lands.
  // `archived_at` travels, unlike `deleted_at`: a row the reader put away is still theirs, and a restore
  // that dropped the mark would drop the whole reason for the shelf — every finished day would come
  // back onto today's board.
  // `position` travels for the same kind of reason and one more: it is the manual order the reader set
  // by dragging, which nothing else in the row can reconstruct — a restore without it would hand back
  // the account sorted by whatever the query happens to read first. Nullable, so a file written before
  // the column was carried still lands, and the row it restores is simply unplaced.
  todos_tasks: ['id', 'title', 'description', 'status', 'priority', 'due_at', 'due_all_day', 'due_on', 'start_at', 'project_id', 'list_id', 'icon', 'color', 'starred', 'repeat_rule', 'note_id', 'conversation_id', 'created_at', 'updated_at', 'completed_at', 'created_on', 'completed_on', 'time_estimate_ms', 'archived_at', 'position'],
  // A list's `archived_at` and `parent_id` travel for the same reason the task's shelf mark does: the
  // first is why the collection is off the working page, and the second is which list it sits inside.
  // Drop either and a restored account is not merely untidy — an archived list reappears as a live one,
  // and a section loses the list it was a part of.
  todos_lists: ['id', 'name', 'icon', 'color', 'position', 'archived_at', 'parent_id', 'created_at', 'updated_at'],
  todos_steps: ['id', 'task_id', 'text', 'done', 'position', 'created_at'],
  todos_tags: ['id', 'name', 'color', 'created_at', 'updated_at'],
  // A link has no id of its own: its key is the pair, so it is only ever inserted, never patched.
  todos_tag_links: ['task_id', 'tag_id', 'created_at'],
  // The same shape for the same reason: a task's file link is keyed by the pair, and the file itself is
  // the hub's row rather than something this file carries. Without these the restored task lists no
  // attachments at all and says nothing about it.
  todos_attachments: ['task_id', 'attachment_id', 'created_at'],
  // The time ledger travels closed rows only (the plan's D13): a restored "running timer" would fight
  // the unique open-row index and the reader's own expectation, so the one interval still going stays
  // where it runs. Every column the ledger's reads speak travels — a restore that lost `day` would put
  // every hour back on the wrong calendar day, which is the whole thing the column exists to prevent.
  todos_time_entries: ['id', 'task_id', 'start_at', 'end_at', 'day', 'source', 'created_at', 'updated_at'],
  // The habits, without the run: `running_since` is one device's stopwatch, and a restored account that
  // came back mid-run would be timing something nobody started. The days travel as the pair the screen
  // reads them by — a habit and a date — because an amount with no day to sit on is not a habit at all.
  todos_counters: ['id', 'title', 'kind', 'icon', 'color', 'goal', 'created_at', 'updated_at'],
  todos_counter_ticks: ['counter_id', 'day', 'amount'],
  // The brief and the folders a project reads are what make it a context rather than a folder; a
  // restored project without them is the same name over an empty brief. `note_ids` travels with them: a
  // project that named three pages and came back naming none would answer from the whole vault, which is
  // the opposite of what the reader picked. `model_id` is left out on purpose: models are not in the
  // backup, so a carried id could only point at nothing.
  chat_projects: ['id', 'name', 'description', 'icon', 'instructions', 'note_scope', 'exclude_scope', 'note_ids', 'tools', 'tools_limited', 'tool_overrides', 'skill_ids', 'focus_sync', 'time_aware', 'read_project_instructions', 'position', 'created_at', 'updated_at'],
  // The two targets travel with the schedule: a routine that was told to file its answer into one folder,
  // or to refill one standing page, restored without that pointer would have to be re-pointed by hand —
  // and a reader who restores a backup expecting their morning log page to keep being written would find
  // a schedule that writes nothing and says nothing about it.
  chat_automations: ['id', 'name', 'kind', 'message', 'schedule', 'enabled', 'status', 'next_run', 'last_run', 'last_result', 'last_error', 'run_count', 'target_folder_id', 'target_note_id', 'created_at', 'updated_at'],
  // `pushed_at` stays out on purpose, unlike the rest of the row: it is this deployment's bookkeeping about
  // devices that a restored machine does not have. Carrying it over would hand the restore a shelf of
  // notifications the new devices were never told about and a marker saying they were — the reader would get
  // no nudge for news they have not seen, which is the quiet direction of the mistake this table has made
  // twice before for the opposite reason.
  //
  // `link` does travel, and that is a decision rather than an oversight: it is the notice's own statement of
  // what it was about, the reader's press is what reads it, and the tasks it points at are in this same file.
  // A restore that brought back a reminder and threw away its pointer would leave a notice that looks the
  // same and does less than the one the reader had.
  chat_notifications: ['id', 'title', 'body', 'automation_id', 'link', 'subscription_id', 'read_at', 'created_at'],
}

/**
 * The ids of one read, deduplicated and cut into chunks that keep every statement under the
 * bind-variable ceiling D1 imposes — the same reason the delete loops above page themselves.
 */
export function idReadChunks(ids: readonly string[]): string[][] {
  return idChunks([...new Set(ids)])
}

export function normaliseBind(value: unknown): string | number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  if (typeof value === 'string') return value
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

/**
 * Accounts whose next run has arrived, claimed as it is read.
 *
 * The cron tick is the only caller and it spans every account, so this is the one query in the module
 * that is not scoped to a user — which is why each result carries its own `user_id` and the executor
 * opens a store for that account rather than the caller's. The claim is a conditional update, so two
 * overlapping ticks cannot both run the same automation.
 */
export async function dueAutomations(
  db: D1Database,
  now: number,
  limit = 20,
): Promise<{ userId: string, automation: Automation }[]> {
  const { results } = await db.prepare(
    `SELECT * FROM chat_automations
      WHERE enabled = 1 AND next_run IS NOT NULL AND next_run <= ?1
        AND (claimed_at IS NULL OR claimed_at < ?2)
      ORDER BY next_run LIMIT ?3`,
  ).bind(now, now - AUTOMATION_CLAIM_MS, limit).all<AutomationRow & { user_id: string }>()
  const out: { userId: string, automation: Automation }[] = []
  for (const r of results ?? []) {
    const claimed = await db.prepare(
      `UPDATE chat_automations SET claimed_at = ?1
         WHERE user_id = ?2 AND id = ?3 AND (claimed_at IS NULL OR claimed_at < ?4)`,
    ).bind(now, r.user_id, r.id, now - AUTOMATION_CLAIM_MS).run()
    if (!claimed.meta?.changes) continue
    const automation = toAutomation(r)[0]
    if (automation) out.push({ userId: r.user_id, automation })
  }
  return out
}

export const CHAT_ATTACHMENT_PURGE_LIMIT = 100

/**
 * The seven statements that remove one account's trashed tasks for good.
 *
 * Shared by the endpoint and the retention sweep so the trash is emptied one way: steps, tag links,
 * reminders, attachment links, the task's time ledger and the task's history go with their task, and
 * the deletes that could catch a row a stale id names repeat the trash predicate so a live task can
 * never be one of them. The `IN` list is built here from ids the account already owns, one place
 * after a scoped read — and cut into chunks, because a sweep page (`TODO_TRASH_PURGE_LIMIT`) names
 * more ids than one statement may bind. The history and the ledger go and the trash's soft delete
 * does not: a trashed task still happened, and spent time still spent — only a purge says it did not.
 */
export function purgeTaskStatements(db: D1Database, userId: string, ids: readonly string[]): D1PreparedStatement[] {
  if (!ids.length) return []
  const statements: D1PreparedStatement[] = []
  for (const chunk of idChunks(ids)) {
    const marks = chunkMarks(chunk)
    const binds = [userId, ...chunk]
    statements.push(
      db.prepare(`DELETE FROM todos_steps WHERE user_id = ?1 AND task_id IN (${marks})`).bind(...binds),
      db.prepare(`DELETE FROM todos_tag_links WHERE user_id = ?1 AND task_id IN (${marks})`).bind(...binds),
      db.prepare(`DELETE FROM todos_reminders WHERE user_id = ?1 AND task_id IN (${marks})`).bind(...binds),
      // Both ends of a dependency, in the trash-guarded form: a link that names a row this batch is
      // about to remove is a row no read can reach, and one torn off a task that won the race and
      // restored itself would silently delete what that task waits on.
      db.prepare(
        `DELETE FROM todos_task_links
          WHERE user_id = ?1 AND task_id IN (
            SELECT id FROM todos_tasks WHERE user_id = ?1 AND id IN (${marks}) AND ${TASK_TRASHED_PREDICATE}
          )`,
      ).bind(...binds),
      db.prepare(
        `DELETE FROM todos_task_links
          WHERE user_id = ?1 AND depends_on_id IN (
            SELECT id FROM todos_tasks WHERE user_id = ?1 AND id IN (${marks}) AND ${TASK_TRASHED_PREDICATE}
          )`,
      ).bind(...binds),
      // The rows nested under a purged task are promoted rather than deleted: a step of a step is still
      // the reader's own work, and a child left naming a row that no longer exists is a place in a tree
      // nothing can draw. This runs ahead of the task delete below for the same reason the ledger's
      // guarded subquery reads the trash — a stale id must not catch a live row.
      db.prepare(
        `UPDATE todos_tasks SET parent_id = NULL
          WHERE user_id = ?1 AND parent_id IN (
            SELECT id FROM todos_tasks WHERE user_id = ?1 AND id IN (${marks}) AND ${TASK_TRASHED_PREDICATE}
          )`,
      ).bind(...binds),
      // A link row is the one child whose survival costs something outside this account's rows: the
      // sweep asks `todos_attachments` whether a file is still in use, so a link left behind by a
      // purge pins that file's bytes forever — the task it names no longer exists to unlink it. It
      // asks the trash the same question the history and the task delete do, because a link torn off
      // a task that restored itself in the race would be the same mistake in the other direction:
      // the next sweep would delete a file a live task still shows.
      db.prepare(
        `DELETE FROM todos_attachments
          WHERE user_id = ?1 AND task_id IN (
            SELECT id FROM todos_tasks WHERE user_id = ?1 AND id IN (${marks}) AND ${TASK_TRASHED_PREDICATE}
          )`,
      ).bind(...binds),
      // The ledger follows the history's rule, stated in the trash-guarded form for the same race:
      // a stale id must not catch a live task's rows, and a child left behind by a purge is a
      // permanent orphan no reader reaches — §4.5 counts one leaked child table as a leak forever.
      db.prepare(
        `DELETE FROM todos_time_entries
          WHERE user_id = ?1 AND task_id IN (
            SELECT id FROM todos_tasks WHERE user_id = ?1 AND id IN (${marks}) AND ${TASK_TRASHED_PREDICATE}
          )`,
      ).bind(...binds),
      // The history asks the trash the same question the task delete does, and for the same reason:
      // a stale id must not be able to catch a live row. Without the predicate, a restore that won
      // the race would keep its task while the batch erased the past the task came back with.
      db.prepare(
        `DELETE FROM todos_task_events
          WHERE user_id = ?1 AND task_id IN (
            SELECT id FROM todos_tasks WHERE user_id = ?1 AND id IN (${marks}) AND ${TASK_TRASHED_PREDICATE}
          )`,
      ).bind(...binds),
      db.prepare(
        `DELETE FROM todos_tasks WHERE user_id = ?1 AND id IN (${marks}) AND ${TASK_TRASHED_PREDICATE}`,
      ).bind(...binds),
    )
  }
  return statements
}

/**
 * Empties the trash that has outlived its retention window, oldest deletion first.
 *
 * The hourly cron is the only caller and it spans every account, so this is another query in the
 * module that is not scoped to one reader — hence the returned ids and the per-account batches below,
 * the shape `purgeExpiredEphemeralConversations` already uses. The work is bounded per fire: a backlog
 * is drained over several ticks rather than in one invocation nobody is watching, and the ceiling is
 * a named constant so a test can pin it.
 */
export async function purgeExpiredTodoTrash(
  db: D1Database,
  now = Date.now(),
  limit = TODO_TRASH_PURGE_LIMIT,
): Promise<number> {
  const cutoff = now - TODO_TRASH_RETENTION_DAYS * DAY_MS
  const capped = Math.min(TODO_TRASH_PURGE_LIMIT, Math.max(1, Math.trunc(limit)))
  const { results } = await db.prepare(
    `SELECT user_id, id FROM todos_tasks
      WHERE ${TASK_TRASHED_PREDICATE} AND deleted_at < ?1
      ORDER BY deleted_at ASC, id ASC LIMIT ?2`,
  ).bind(cutoff, capped).all<{ user_id: string, id: string }>()

  // One account is one batch of seven statements, however many of its rows the page holds.
  const byUser = new Map<string, string[]>()
  for (const row of results ?? []) {
    const bucket = byUser.get(row.user_id) ?? []
    bucket.push(row.id)
    byUser.set(row.user_id, bucket)
  }
  let removed = 0
  for (const [userId, ids] of byUser) {
    await db.batch(purgeTaskStatements(db, userId, ids))
    removed += ids.length
  }
  return removed
}

/**
 * The accounts holding a notification no device has ever been told about, inside the window.
 *
 * A catch-up fire is the third query in this module that is not scoped to one reader, and it is the same
 * shape as the two above it: it goes straight to `db.prepare`, it returns ids and nothing else, and every
 * read that follows one is made through a store bound to that account. It has to be cross-account because
 * the fire is looking for the sweep that did not happen — a process killed between writing the row and
 * sending the nudge leaves no trace anybody could ask a per-account reader about.
 *
 * `limit` is per fire, so a restored backup or a week of a deployment without VAPID keys is worked off over
 * several ticks rather than in one invocation nobody is watching.
 */
export async function accountsWithUnpushedNotifications(
  db: D1Database,
  sinceAt: number,
  limit: number,
): Promise<string[]> {
  const { results } = await db.prepare(
    `SELECT user_id FROM chat_notifications
      WHERE pushed_at IS NULL AND read_at IS NULL AND created_at >= ?1
      GROUP BY user_id ORDER BY min(created_at) LIMIT ?2`,
  ).bind(sinceAt, limit).all<{ user_id: string }>()
  return (results ?? []).map((row) => row.user_id)
}

/** Terms worth searching a memory with: the words a reader would actually type. */
export function memorySearchTerms(query: string): string[] {
  const cleaned = query.replace(/\s+/g, ' ').trim()
  if (!cleaned) return []
  const han = cleaned.match(/[\p{Script=Han}]+/gu) ?? []
  const latin = cleaned.match(/[a-zA-Z0-9]{3,}/g) ?? []
  const terms = new Set<string>()
  for (const run of han) {
    terms.add(run)
    // A long Han run rarely appears verbatim in a memory; its two-character parts are what match.
    for (let index = 0; index + 2 <= run.length; index++) terms.add(run.slice(index, index + 2))
  }
  for (const word of latin) terms.add(word)
  return [...terms].slice(0, 8)
}

/**
 * The day a usage counter is filed under.
 *
 * With a zone it is that reader's calendar day; without one it is UTC, which is what the arithmetic in
 * `dayBefore` wants — stepping a day string back never needs to know where anybody is.
 */
export function usageDay(date = new Date(), timezone?: string): string {
  return timezone ? localDate(date, timezone) : date.toISOString().slice(0, 10)
}

/**
 * Where a `YYYY-MM-DD` day begins, in UTC milliseconds.
 *
 * A day is a reader's day when a zone is given, and an arbitrary UTC frame when it is not — the latter is
 * only ever used to step between day strings, so the exact instant behind them does not matter there.
 */
export function startOfDayMillis(day: string, timezone?: string): number {
  if (timezone) {
    const [year, month, date] = day.split('-').map(Number)
    if (year && month && date) return zonedTimeToUtc(year, month, date, 0, 0, timezone).getTime()
  }
  const parsed = Date.parse(`${day}T00:00:00.000Z`)
  return Number.isFinite(parsed) ? parsed : Date.now()
}

/** The day `count` days before `day`, so a window of 7 includes today. */
export function dayBefore(day: string, count: number): string {
  return usageDay(new Date(startOfDayMillis(day) - count * 86_400_000))
}

/**
 * The runs of consecutive days a reader has spent something on.
 *
 * The current run counts back from today, and a day not yet spent on does not break it — otherwise a reader
 * would watch their own streak read zero every morning until their first question. The longest run is just
 * the longest the whole history has ever been, so a broken streak is not a number lost.
 */
export function usageStreaks(days: readonly string[], today: string): { currentStreak: number, longestStreak: number } {
  const spent = new Set(days)
  let longest = 0
  let run = 0
  let previous: string | null = null
  for (const day of [...spent].sort()) {
    run = previous !== null && dayBefore(day, 1) === previous ? run + 1 : 1
    previous = day
    if (run > longest) longest = run
  }
  let current = 0
  for (let cursor = spent.has(today) ? today : dayBefore(today, 1); spent.has(cursor); cursor = dayBefore(cursor, 1)) current++
  return { currentStreak: current, longestStreak: longest }
}
