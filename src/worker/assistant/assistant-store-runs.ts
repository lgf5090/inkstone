
import { normalizeAssistantResearchRun, type AssistantResearchRun } from '@shared/assistant-research'
import type { AssistantMessage } from '@shared/assistant'
import { normalizeReminderTimes } from '@shared/todos/model'
import { RUN_PARTIAL_MAX_CHARS } from '@shared/assistant'
import { MAX_BATCH_STATEMENTS } from '../db/writes'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { parseStoredJson } from '../lib/json'
import { RUN_LEASE_MS, clipRunPartial } from './assistant-store-constants'
import { Query, TASK_LIVE_PREDICATE } from './assistant-store-core'
import { EXPORT_COLUMNS, idReadChunks, normaliseBind } from './assistant-store-maintenance'
import type { RunLease } from './assistant-store-constants'
import { AssistantStoreUsage } from './assistant-store-usage'
export abstract class AssistantStoreRuns extends AssistantStoreUsage {

  // -------------------------------------------------------------- run leases

  /**
   * Claims a conversation for one turn, returning the token that proves the caller owns it.
   *
   * A second message while a reply is streaming would start a second run whose output interleaves into
   * the same assistant message. The read-then-write this replaces let two requests both see a free row
   * and both start a turn; one conditional upsert now decides it in the database — the insert takes a
   * free conversation, and the conflict branch only moves the lease when the old one has expired.
   * The lease expires on purpose: a stream abandoned by a closed laptop must not lock a conversation.
   *
   * The token is the claim's `started_at`. `releaseRun` takes it back, so a turn that overran its lease
   * cannot let go of a claim somebody else has taken in the meantime.
   *
   * A takeover is also the last moment a dead turn's half answer exists anywhere else, so it is the moment
   * it gets filed: the upsert below clears `partial_text` — deliberately, since a new answer must never
   * start from another turn's first half — and without the read above that would delete the only copy of
   * what a killed Worker had already written. See `adoptRunPartial` for why this is not done by the read
   * that shows the fragment instead.
   */
  async claimRun(conversationId: string, now = Date.now()): Promise<number | null> {
    // One extra read per turn, on the row this statement is about to write anyway, and it files anything
    // only when the claim has aged out: a lease somebody is holding has nothing to adopt, and `adoptRunPartial`
    // refuses it again under the same condition.
    const held = await this.readRunLease(conversationId, now)
    if (held.text) await this.adoptRunPartial(conversationId, held, now)
    const result = await this.db.prepare(
      `INSERT INTO chat_active_runs (conversation_id, user_id, started_at, lease_until)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(user_id, conversation_id) DO UPDATE SET
         started_at = excluded.started_at, lease_until = excluded.lease_until, partial_text = NULL
       WHERE chat_active_runs.lease_until <= ?3`,
    ).bind(conversationId, this.userId, now, now + RUN_LEASE_MS).run()
    return (result.meta?.changes ?? 0) > 0 ? now : null
  }

  /**
   * Keeps a claim alive, and with a token only the claim that token owns.
   *
   * A turn that knows its token renews with `touchRun`, which answers whether the claim is still its own.
   * This is for a caller that holds the lease itself and never hands the token out: with nothing to
   * compare, an unguarded renewal extends whatever claim the conversation has.
   *
   * The words the turn has written so far ride along on the same statement. A turn that dies without
   * running its `finish` — a Worker isolate out of CPU leaves no assistant row at all — otherwise leaves
   * the conversation holding a lease and nothing else, which is the half answer this repository keeps
   * losing. Nothing here waits for that case: the renewal is the only write a live turn makes anyway.
   */
  async renewRun(conversationId: string, token?: number, now = Date.now(), partialText?: string | null): Promise<void> {
    const guard = token === undefined ? '' : ' AND started_at = ?4'
    const binds: (string | number | null)[] = token === undefined
      ? [conversationId, now + RUN_LEASE_MS, this.userId]
      : [conversationId, now + RUN_LEASE_MS, this.userId, token]
    // Bringing no draft is not the same as bringing an empty one: the timestamp moves and what the turn
    // wrote earlier stays. Clearing takes saying so, because a renewal that knows nothing about the column
    // must not be able to empty a thread somebody is still reading.
    const carry = partialText === undefined ? null : clipRunPartial(partialText)
    const set = partialText === undefined
      ? 'lease_until = ?2'
      : `lease_until = ?2, partial_text = ?${binds.length + 1}`
    if (partialText !== undefined) binds.push(carry)
    await this.db.prepare(`UPDATE chat_active_runs SET ${set} WHERE conversation_id = ?1 AND user_id = ?3${guard}`)
      .bind(...binds).run()
  }

  /**
   * Renews a claim and says whether the caller still holds it, in one statement.
   *
   * Renewal and ownership cannot be two reads, because the gap between them is the bug: a turn that
   * renewed blindly kept a conversation it had already lost, and a turn that only asked whether the
   * conversation was live read whoever was streaming and carried on — which is how two answers came to be
   * written into one thread. The token is the `started_at` the claim was made under, so the UPDATE moves
   * this claim's row and no other: false means somebody else owns the conversation now, and the caller
   * stops.
   *
   * Expiry is deliberately not part of the guard. A step that outlived the lease is still this turn's
   * step, and a claim only the owner can extend is what makes that safe. A lease nobody touches is still
   * open for the next `claimRun` to take, so a laptop that closes its tab does not lock a conversation.
   *
   * `partialText` is the answer as the turn has it right now, cut to the ceiling the column may carry. It
   * is written by the same statement rather than a second one, because the renewal happens every
   * sixteenth event and an extra round trip on that path is a price the streaming turn pays for something
   * it may never need. Absent is a caller with no draft to report and leaves the column alone; null or an
   * empty string is a turn that has written nothing yet, and clears it.
   */
  async touchRun(conversationId: string, token: number, now = Date.now(), partialText?: string | null): Promise<boolean> {
    const binds: (string | number | null)[] = [conversationId, this.userId, now + RUN_LEASE_MS, token]
    const set = partialText === undefined ? 'lease_until = ?3' : 'lease_until = ?3, partial_text = ?5'
    if (partialText !== undefined) binds.push(clipRunPartial(partialText))
    const result = await this.db.prepare(
      `UPDATE chat_active_runs SET ${set}
        WHERE conversation_id = ?1 AND user_id = ?2 AND started_at = ?4`,
    ).bind(...binds).run()
    return (result.meta?.changes ?? 0) > 0
  }

  async appendRunEvents(conversationId: string, runId: number, events: readonly { seq: number, event: unknown }[]): Promise<void> {
    if (!events.length) return
    const at = Date.now()
    await this.db.batch(events.map(({ seq, event }) => this.db.prepare(
      `INSERT INTO chat_run_events (user_id, conversation_id, run_id, seq, event, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    ).bind(this.userId, conversationId, runId, seq, JSON.stringify(event), at)))
  }

  async listRunEvents(conversationId: string, runId: number, after: number, limit = 500): Promise<{ seq: number, event: unknown }[]> {
    const rows = await this.rows<{ seq: number, event: string }>(
      `SELECT seq, event FROM chat_run_events
        WHERE user_id = ?1 AND conversation_id = ?2 AND run_id = ?3 AND seq > ?4
        ORDER BY seq ASC LIMIT ?5`,
      this.userId, conversationId, runId, after, Math.min(1_000, Math.max(1, Math.trunc(limit))),
    )
    return rows.map((row) => ({ seq: row.seq, event: parseStoredJson(row.event) }))
  }

  /**
   * What a replay from a cursor still has to know when nothing after the cursor says the run ended.
   *
   * Two facts decide it and neither can be read off the cursor alone: whether the run already wrote its
   * terminal frame at or before the cursor (the reader's cursor moved past it), and whether the run is
   * still the live claim this conversation holds. A run that finished, or whose claim is gone or expired,
   * has nothing left to replay; answering `false` for it would leave the reader polling a run that ended.
   * The run's terminal frame is its newest event, so the last row answers the first question without
   * scanning the log. Only the lease window and token are read: the partial text is not this question's.
   */
  async runReplayState(conversationId: string, runId: number, now = Date.now()): Promise<{ finished: boolean, active: boolean }> {
    const last = await this.one<{ event: string }>(
      `SELECT event FROM chat_run_events
        WHERE user_id = ?1 AND conversation_id = ?2 AND run_id = ?3
        ORDER BY seq DESC LIMIT 1`,
      this.userId, conversationId, runId,
    )
    const lastEvent = last ? parseStoredJson(last.event) : null
    const type = lastEvent && typeof lastEvent === 'object' ? (lastEvent as { type?: unknown }).type : null
    const lease = await this.one<{ lease_until: number, started_at: number }>(
      `SELECT lease_until, started_at FROM chat_active_runs WHERE conversation_id = ?1 AND user_id = ?2`,
      conversationId, this.userId,
    )
    return {
      finished: type === 'done' || type === 'error',
      active: !!lease && lease.lease_until > now && lease.started_at === runId,
    }
  }

  async getResearchRun(): Promise<AssistantResearchRun | null> {
    const row = await this.one<{ payload: string }>(
      `SELECT payload FROM chat_research_runs WHERE user_id = ?1`,
      this.userId,
    )
    if (!row) return null
    try {
      return normalizeAssistantResearchRun(JSON.parse(row.payload))
    } catch {
      return null
    }
  }

  async saveResearchRun(value: unknown): Promise<AssistantResearchRun> {
    const run = normalizeAssistantResearchRun(value)
    if (!run) throw ApiError.badRequest('Invalid research run.')
    await this.write(
      `INSERT INTO chat_research_runs (user_id, run_id, payload, updated_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(user_id) DO UPDATE SET run_id = excluded.run_id, payload = excluded.payload, updated_at = excluded.updated_at`,
      run.id, JSON.stringify(run), run.updatedAt,
    )
    return run
  }

  async deleteResearchRun(): Promise<void> {
    await this.write(`DELETE FROM chat_research_runs WHERE user_id = ?1`)
  }

  /**
   * The claim on a conversation as it stands: whether it is live, and what had been written under it.
   *
   * `isRunning` answers the first question and clears a claim nobody is holding any more. This answers the
   * other one too, and deliberately does not clear anything: the row is the only place an interrupted
   * turn's words still exist, so the read that reports them has to leave them for whoever asks next.
   * Ownership is the `user_id` in the WHERE clause — a lease is keyed by account, and one account can read
   * neither another's claim nor another's half answer.
   */
  async readRunLease(conversationId: string, now = Date.now()): Promise<RunLease> {
    const row = await this.one<{ started_at: number, lease_until: number, partial_text: string | null }>(
      `SELECT started_at, lease_until, partial_text FROM chat_active_runs WHERE conversation_id = ?1 AND user_id = ?2`,
      conversationId, this.userId,
    )
    if (!row) return { claimed: false, running: false, token: null, text: null, truncated: false }
    const text = typeof row.partial_text === 'string' && row.partial_text.length > 0 ? row.partial_text : null
    return {
      claimed: true,
      running: row.lease_until > now,
      token: row.started_at,
      text,
      // The column is only ever written at or below the ceiling, so filling it is the whole of what a
      // truncation can be detected from. Guessing "probably complete" here is the lie this exists to stop:
      // an exact-multiple-of-the-ceiling answer is reported as cut short, which is the safe direction.
      truncated: text !== null && text.length >= RUN_PARTIAL_MAX_CHARS,
    }
  }

  /**
   * Files a dead turn's fragment as the unfinished answer it is, and lets go of the claim with it.
   *
   * This is what makes the half answer continuable rather than merely visible. A continuation picks an
   * answer up out of `chat_messages` — `routes/assistant.ts` refuses one whose newest row is not an
   * assistant row with words in it, and `runner.ts` reads the same row to start writing from — so a
   * fragment that only ever lives on the lease has nothing for the control to carry on from, and a screen
   * that offered it would be offering a turn the worker refuses. Filing the row turns the interrupted-
   * worker case into the state that path was already written for: an answer with content and a status
   * that says it did not finish.
   *
   * Called from `claimRun`, which is where the fragment is about to be destroyed, and not from the
   * conversation read that shows it. That read is how the half answer reaches the screen at all, and a
   * read that also filed the row would delete the claim it has just reported — so the reader would have
   * to re-open the thread to keep the words they were just shown. `tests/assistant-run-partial.test.ts`
   * pins both halves of that: the read reports a stale claim's fragment, and the claim still holds it
   * after the read returned.
   *
   * Only a claim nobody holds any more is taken this way. A lease inside its window may belong to an
   * isolate that is still writing, and a fragment lifted from under a live turn would leave that answer
   * arriving beside a copy of its own first half. The delete names the token the caller read *and* the
   * window, in one statement: two turns reaching one dead claim file one answer, and the one that loses
   * the race finds nothing to take and files nothing.
   *
   * No model label and no usage, deliberately. A turn killed before `finish` never settled which model
   * was answering, and its request was already charged when the turn started — charging it again would
   * spend the reader's daily ceiling twice for work no vendor finished selling.
   */
  async adoptRunPartial(conversationId: string, lease: RunLease, now = Date.now()): Promise<AssistantMessage | null> {
    if (!lease.text || lease.token === null || lease.running) return null
    const result = await this.db.prepare(
      `DELETE FROM chat_active_runs
        WHERE conversation_id = ?1 AND user_id = ?2 AND started_at = ?3 AND lease_until <= ?4`,
    ).bind(conversationId, this.userId, lease.token, now).run()
    if ((result.meta?.changes ?? 0) === 0) return null
    return this.addMessage({
      conversationId,
      role: 'assistant',
      content: lease.text,
      // `error`, not `cancelled`: nobody stopped this turn, and the transcript has to say which of the two
      // happened. An error row with words in it is also the exact shape the continue control already admits.
      status: 'error',
      error: lease.truncated
        // Both halves of the truth, because each alone reads as the other: the deployment cut the turn off,
        // and the ceiling on the column that carried it cut what is filed here off again.
        ? `The worker writing this answer ran out of time before it finished, so it stops where it does; the model did not choose this ending. Only the first ${RUN_PARTIAL_MAX_CHARS} characters of what it had written were kept, so more was written than is shown above.`
        : 'The worker writing this answer ran out of time before it finished, so it stops where it does; the model did not choose this ending. Everything above is what it had written.',
    })
  }

  /**
   * Lets go of a claim, and only of one's own when a token is given.
   *
   * The token is what `claimRun` returned. Without it a turn that outlived its lease could finish after
   * another tab had claimed the conversation and delete that newer claim, letting a third turn in beside
   * a live one. A stop carries the token of the turn it stopped for the same reason: press stop and send
   * again straight away, and an unguarded delete here would unlock — and so abort — the turn that had just
   * begun. No token is right for a conversation being deleted, where there is no turn whose claim to
   * protect and the point is exactly to release whatever is held.
   */
  async releaseRun(conversationId: string, token?: number): Promise<void> {
    const guard = token === undefined ? '' : ' AND started_at = ?3'
    const binds = token === undefined ? [conversationId, this.userId] : [conversationId, this.userId, token]
    await this.db.prepare(`DELETE FROM chat_active_runs WHERE conversation_id = ?1 AND user_id = ?2${guard}`)
      .bind(...binds).run()
  }

  /**
   * Whether somebody is streaming into this conversation right now — a read, for the UI.
   *
   * A running turn asks this question of its own lease and gets the wrong answer when the row has been
   * taken over: an expired claim deleted here reads as "not running", while another run's fresh claim
   * reads as "still mine". `touchRun` is what a turn checks; this one stays here because the conversation
   * screen only wants to know whether a reply is arriving.
   */
  async isRunning(conversationId: string, now = Date.now()): Promise<boolean> {
    const r = await this.one<{ lease_until: number, started_at: number }>(
      `SELECT lease_until, started_at FROM chat_active_runs WHERE conversation_id = ?1 AND user_id = ?2`,
      conversationId, this.userId,
    )
    if (!r) return false
    if (r.lease_until > now) return true
    // Only the expired claim this read saw is cleared: a fresh one taken between the read and the
    // delete belongs to a turn that is running right now.
    await this.releaseRun(conversationId, r.started_at)
    return false
  }

  // ------------------------------------------------------------------ import

  /** The columns an imported row may set, read off the allowlist before any SQL is assembled. */
  importColumns(table: string): readonly string[] {
    const columns = EXPORT_COLUMNS[table]
    if (!columns) throw new Error(`unknown assistant export table ${table}`)
    return columns
  }

  /**
   * One imported row, written only for the columns the row itself names.
   *
   * The partial `UPDATE` below has always worked this way — a key the file never carried says nothing, and the
   * patch skips it — and the insert had to agree, because binding an absent key as NULL into a `NOT NULL`
   * column that has a default makes `INSERT OR IGNORE` drop the whole row without a word. That silent drop is
   * what a new column does to an import: three times this table has paid for a caller that did not know the
   * list, so the primitive now defers to the column's own default instead of depending on every caller to
   * remember it. A key the row does carry is still written exactly as given, including an explicit `null`.
   */
  importInsert(table: string, columns: readonly string[], row: Record<string, unknown>): D1PreparedStatement {
    const named = columns.filter((column) => column in row)
    const names = ['user_id', ...named]
    const placeholders = names.map((_, index) => `?${index + 1}`).join(', ')
    const values = [this.userId, ...named.map((column) => normaliseBind(row[column]))]
    return this.db.prepare(`INSERT OR IGNORE INTO ${table} (${names.join(', ')}) VALUES (${placeholders})`)
      .bind(...values)
  }

  /**
   * A partial `UPDATE` for one imported row, or null when it names no column this table holds.
   *
   * Only the columns the caller named are written: a restore that rewrote a column the file never
   * carried would blank local data the backup had nothing to say about.
   */
  importPatch(table: string, columns: readonly string[], id: string, row: Record<string, unknown>): D1PreparedStatement | null {
    const sets: string[] = []
    const binds: unknown[] = [this.userId]
    for (const column of columns) {
      if (column === 'id' || column === 'user_id') continue
      if (!(column in row)) continue
      binds.push(normaliseBind(row[column]))
      sets.push(`${column} = ?${binds.length}`)
    }
    if (!sets.length) return null
    binds.push(id)
    return this.db.prepare(`UPDATE ${table} SET ${sets.join(', ')} WHERE user_id = ?1 AND id = ?${binds.length}`)
      .bind(...binds)
  }

  async importRow(table: string, row: Record<string, unknown>): Promise<void> {
    await this.importInsert(table, this.importColumns(table), row).run()
  }

  async importUpdate(table: string, id: string, row: Record<string, unknown>): Promise<void> {
    await this.importPatch(table, this.importColumns(table), id, row)?.run()
  }

  async importedSessionThreads(threadIds: readonly string[]): Promise<Set<string>> {
    if (!threadIds.length) return new Set()
    const rows = await this.rows<{ thread_id: string }>(
      `SELECT thread_id FROM chat_import_threads
        WHERE user_id = ?1 AND thread_id IN (SELECT value FROM json_each(?2))`,
      this.userId, JSON.stringify(threadIds),
    )
    return new Set(rows.map((row) => row.thread_id))
  }

  async markSessionThreadImported(threadId: string, messageCount: number): Promise<void> {
    await this.write(
      `INSERT INTO chat_import_threads (user_id, thread_id, message_count, completed_at)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(user_id, thread_id) DO UPDATE SET
         message_count = excluded.message_count,
         completed_at = excluded.completed_at`,
      threadId, messageCount, Date.now(),
    )
  }

  /**
   * A page of imported rows, written as few times as D1 allows.
   *
   * Each chunk is one batch and a batch is one transaction, so a chunk is all-or-nothing; that is the
   * whole of the atomicity a restore can have here, because no D1 transaction spans two of them. Which is
   * why the rows are counted as each chunk lands rather than once at the end: a restore that stops between
   * two batches has to report the rows that are really in the account, and the caller is the only thing
   * that can hear them.
   */
  async importRows(table: string, rows: readonly Record<string, unknown>[], onLanded?: (landed: number) => void): Promise<void> {
    if (!rows.length) return
    const columns = this.importColumns(table)
    await this.runImportBatch(rows.map((row) => this.importInsert(table, columns, row)), onLanded)
    // A task row names its pending instants in the `reminders` field; the columns they used to live in
    // are no longer written (see `EXPORT_COLUMNS`), so this turns the field into the rows that now own
    // them. They are written after the tasks they belong to, and only when the same instant is not
    // already pending here: importing one file twice must not double its alarms.
    if (table === 'todos_tasks') await this.importTaskReminders(rows)
  }

  /** The `reminders` list a backup attached to its task rows, as rows of `todos_reminders`. */
  async importTaskReminders(rows: readonly Record<string, unknown>[]): Promise<void> {
    const at = Date.now()
    const statements: D1PreparedStatement[] = []
    for (const row of rows) {
      const taskId = typeof row.id === 'string' ? row.id : ''
      if (!taskId) continue
      // The reader `backup.ts` ends the deprecated single-instant field into, so this side has one shape.
      const times = Array.isArray(row.reminders) ? row.reminders as readonly number[] : []
      for (const remindAt of normalizeReminderTimes(times)) {
        statements.push(this.db.prepare(
          `INSERT INTO todos_reminders (user_id, id, task_id, remind_at, fired_at, created_at)
           SELECT ?1, ?2, ?3, ?4, NULL, ?5
            WHERE NOT EXISTS (
              SELECT 1 FROM todos_reminders
               WHERE user_id = ?1 AND task_id = ?3 AND remind_at = ?4 AND fired_at IS NULL
            )`,
        ).bind(this.userId, newId(), taskId, remindAt, at))
      }
    }
    await this.runImportBatch(statements)
  }

  /** The same, for the rows this account already holds and the file is allowed to rewrite. */
  async importUpdates(table: string, patches: readonly { id: string, row: Record<string, unknown> }[], onLanded?: (landed: number) => void): Promise<void> {
    if (!patches.length) return
    const columns = this.importColumns(table)
    const statements = patches
      .map((patch) => this.importPatch(table, columns, patch.id, patch.row))
      .filter((statement): statement is D1PreparedStatement => statement !== null)
    await this.runImportBatch(statements, onLanded)
    // The reminder named by a newer file joins the local task's pending list; the task's own edit
    // still wins for every column above, and a duplicate instant is not added twice.
    if (table === 'todos_tasks') await this.importTaskReminders(patches.map((patch) => patch.row))
  }

  async runImportBatch(statements: readonly D1PreparedStatement[], onLanded?: (landed: number) => void): Promise<void> {
    for (let start = 0; start < statements.length; start += MAX_BATCH_STATEMENTS) {
      const results = await this.db.batch(statements.slice(start, start + MAX_BATCH_STATEMENTS))
      onLanded?.(results.reduce((total, result) => total + (result.meta?.changes ?? 0), 0))
    }
  }

  /** Which of these ids this account already holds — one chunked read, not one round trip per row. */
  async hasRows(table: string, ids: readonly string[]): Promise<Set<string>> {
    if (!this.importColumns(table).includes('id')) throw new Error(`assistant export table ${table} has no id column`)
    const found = new Set<string>()
    for (const chunk of idReadChunks(ids)) {
      const q = new Query(this.userId)
      q.inList('id', chunk)
      const list = await this.rows<{ id: string }>(`SELECT id FROM ${table} WHERE ${q.where}`, ...q.binds)
      for (const row of list) found.add(row.id)
    }
    return found
  }

  /**
   * When this account's own copy of each named row was last edited, for the ids it has one for.
   *
   * An import merges by id, and the one rule it must never break is not to replace a newer local edit
   * with an older copy out of the file. That needs the stored timestamp before deciding, so it is read
   * through the same column map `importRow` already trusts rather than a table name out of the file —
   * and read for the whole page at once, because a restore of a big library is a lot of rows.
   */
  async storedUpdatedAts(table: string, ids: readonly string[]): Promise<Map<string, number>> {
    if (!this.importColumns(table).includes('updated_at')) throw new Error(`unknown assistant export table ${table}`)
    const stored = new Map<string, number>()
    for (const chunk of idReadChunks(ids)) {
      const q = new Query(this.userId)
      q.inList('id', chunk)
      const list = await this.rows<{ id: string, updated_at: number }>(
        `SELECT id, updated_at FROM ${table} WHERE ${q.where}`, ...q.binds,
      )
      for (const row of list) stored.set(row.id, Number(row.updated_at))
    }
    return stored
  }

  /**
   * Every conversation id this account holds, for deciding which dependent rows an import may keep.
   *
   * Read as ids rather than through `listConversations`, whose page is capped: a library larger than one
   * page would otherwise restore its newest threads whole and silently drop the messages of every older
   * one, which is the quiet half of a data loss.
   */
  async conversationIds(): Promise<string[]> {
    const list = await this.rows<{ id: string }>(`SELECT id FROM chat_conversations WHERE user_id = ?1`, this.userId)
    return list.map((row) => row.id)
  }

  /**
   * Everything a backup carries.
   *
   * A temporary conversation is left out, and so is everything hanging off it. The reader asked for a
   * thread that would not be kept, and a file they hand to somebody else is the last place it should
   * reappear. The dependent tables are filtered through the conversation rather than by a column of their
   * own, because none of them carries the flag.
   *
   * Three to-do tables are left out on purpose. `todos_feeds` and `todos_mail_tokens` hold the credential
   * rather than the thing it grants — a feed's password hash and a mail address's token are the right to
   * read or to post, so they go nowhere near a file that leaves the deployment, and the reader regenerates
   * them. `todos_task_events` is the cumulative flow's history: measured, one row costs 217 bytes and a
   * ten-thousand-task account's export already runs past the ceiling a restore accepts without it, so
   * carrying the replay would only make an unrestorable file bigger. The restore summary says both of
   * those out loud instead of letting the reader find them by counting what came back.
   */
  async exportTables(): Promise<Record<string, Record<string, unknown>[]>> {
    const onlyKept = 'conversation_id IN (SELECT id FROM chat_conversations WHERE user_id = ?1 AND ephemeral = 0)'
    const select = (table: string, extra = '') => this.db.prepare(`SELECT * FROM ${table} WHERE user_id = ?1 ${extra} ORDER BY created_at`)
      .bind(this.userId).all<Record<string, unknown>>().then((r) => r.results ?? [])
    // A habit has a creation stamp; its days do not, so the ledger of days is walked in the order the
    // reader reads it — one habit after another, one day after another — rather than by a column it
    // deliberately does not carry.
    const selectOrdered = (table: string, order: string) => this.db.prepare(`SELECT * FROM ${table} WHERE user_id = ?1 ORDER BY ${order}`)
      .bind(this.userId).all<Record<string, unknown>>().then((r) => r.results ?? [])
    // The trash is not part of a backup. A file is a snapshot of what the account still has; a task
    // the reader deleted is on its way out (the retention sweep will remove it within 30 days), and a
    // restore must not bring back what they deliberately put away. The children follow their task, so
    // filtering the task alone would leave orphaned steps, links and reminders in the file.
    const liveTask = `task_id IN (SELECT id FROM todos_tasks WHERE user_id = ?1 AND ${TASK_LIVE_PREDICATE})`
    const tasks = await select('todos_tasks', `AND ${TASK_LIVE_PREDICATE}`)
    // The stamp of a live row is null and carries no information into another account; the format
    // does not have the column (see `EXPORT_COLUMNS`), so `SELECT *` has to drop it here or a restore
    // would read a key the allowlist never accepts.
    for (const task of tasks) delete task.deleted_at
    // A habit's open run is one device's state, not a fact the account keeps: the same reason an interval
    // nobody has stopped is left out of the ledger below, the stamp is dropped here, and the habit comes
    // back stopped. The file has no column for it, so leaving it in would put a key in front of a restore
    // that is not allowed to read it.
    const habits = await select('todos_counters')
    for (const habit of habits) delete habit.running_since
    // A reminder travels on its task, as the whole pending list rather than one instant: the format used
    // to hold a single `remind_at` per task, so a reader who set five got one back and the other four
    // went out of the file without a word. Fired rows stay behind: a restore is not a delivery, and
    // history the file does not need is not a reason to write it into another account.
    const pending = await select('todos_reminders', `AND fired_at IS NULL AND ${liveTask}`)
    const byTask = new Map<string, number[]>()
    for (const row of pending) {
      const taskId = typeof row.task_id === 'string' ? row.task_id : ''
      const remindAt = typeof row.remind_at === 'number' ? row.remind_at : null
      if (!taskId || remindAt === null) continue
      const bucket = byTask.get(taskId) ?? []
      bucket.push(remindAt)
      byTask.set(taskId, bucket)
    }
    for (const task of tasks) {
      const list = typeof task.id === 'string' ? byTask.get(task.id) : undefined
      task.reminders = normalizeReminderTimes(list ?? [])
    }
    return {
      conversations: await select('chat_conversations', 'AND ephemeral = 0'),
      artifacts: await select('chat_artifacts', `AND ${onlyKept}`),
      artifact_versions: await select('chat_artifact_versions', `AND ${onlyKept}`),
      conversation_tags: await select('chat_conversation_tags', `AND ${onlyKept}`),
      messages: await select('chat_messages', `AND ${onlyKept}`),
      answer_versions: await select('chat_answer_versions', `AND ${onlyKept}`),
      chat_attachments: await select('chat_attachments', `AND (
        id IN (SELECT j.value FROM chat_messages m JOIN json_each(m.attachments) j WHERE m.user_id = ?1 AND ${onlyKept})
        OR id IN (SELECT j.value FROM chat_answer_versions v JOIN json_each(v.attachments) j WHERE v.user_id = ?1 AND ${onlyKept})
        OR NOT EXISTS (SELECT 1 FROM chat_messages m JOIN json_each(m.attachments) j WHERE m.user_id = ?1 AND j.value = chat_attachments.id)
      )`),
      memories: await select('chat_memories'),
      tasks,
      task_lists: await select('todos_lists'),
      task_steps: await select('todos_steps', `AND ${liveTask}`),
      task_tags: await select('todos_tags'),
      task_tag_links: await select('todos_tag_links', `AND ${liveTask}`),
      // Which file each task shows. The bytes live in the attachment hub and travel in no backup — the
      // same rule the notes side follows — so this carries the link, and a restore onto a device that
      // still holds the file puts the task's attachments back rather than leaving it looking empty.
      task_attachments: await select('todos_attachments', `AND ${liveTask}`),
      // The time ledger, closed rows of live tasks only: a running interval is a state on one device,
      // not a fact yet, and it belongs to a task the file may not carry at all (D13).
      task_time_entries: await select('todos_time_entries', `AND end_at IS NOT NULL AND ${liveTask}`),
      // The habits and their days. A habit hangs off nothing, so the file needs no other row to make
      // sense of it; the days do hang off a habit, and a day whose habit the file does not carry is a
      // record of a habit nobody can name, which is what the import refuses to write.
      counters: habits,
      counter_ticks: await selectOrdered('todos_counter_ticks', 'counter_id, day'),
      projects: await select('chat_projects'),
      automations: await select('chat_automations'),
      notifications: await select('chat_notifications'),
    }
  }
}
