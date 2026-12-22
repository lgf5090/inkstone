
import type { TaskStatus } from '@shared/assistant'
import { COMPLETED_PAGE_SIZE, MAX_TASKS_PER_QUERY, taskColorOrNull, taskIconOrNull, type RepeatRule, type TaskRef, type TaskTag, type TodoTask } from '@shared/todos/model'
import { SQL_TASK_OPEN, isTaskOpen } from '@shared/todos/status'
import { dayBounds, localDate } from '@shared/assistant-time'
import { chunkMarks, idChunks } from '../db/writes'
import { ApiError } from '../lib/errors'
import { isValidId, newId } from '../lib/id'
import { COMPLETED_VIEW_STATUSES } from './assistant-store-constants'
import { Query, TASK_LIVE_PREDICATE, TASK_VISIBLE_PREDICATE, assertScoped, containsPattern, taskLive, taskVisibleOnShelf } from './assistant-store-core'
import { TASK_REMINDER_TIMES, TASK_TIME_ROLLUP, reminderTimesOf, taskOrder, upcomingBoundary } from './assistant-store-task-contracts'
import { MAX_DEPS_PER_TASK, MAX_TASK_TREE_DEPTH, TaskRefusal, flagValue, toTask, toTaskTag } from './assistant-store-task-rows'
import type { NewTask, TaskQuery } from './assistant-store-task-contracts'
import type { DepRow, ParentStepRow, TaskDeps, TaskRow, TaskTagRow } from './assistant-store-task-rows'
import { AssistantStoreMemory } from './assistant-store-memory'
export abstract class AssistantStoreTaskQueries extends AssistantStoreMemory {

  // ------------------------------------------------------------------- tasks

  /**
   * The starting clause a read by reference shares: this account, and only rows that are not in the trash.
   *
   * The one place a read-by-id or a title match is opened. A statement that begins from `Query` itself
   * instead is how a soft-deleted row stays visible somewhere while every test of the app's main list
   * still passes. A read that answers "which rows may the reader see" opens with `visibleTaskQuery`,
   * which adds the shelf on top of this rule.
   */
  taskQuery(): Query {
    return new Query(this.userId).raw(TASK_LIVE_PREDICATE)
  }

  /**
   * The opener for the row sets the app itself draws: live, and not filed on a shelf.
   *
   * Split from `taskQuery` on purpose. That one is also what `getTask` and the assistant's title match
   * open with, and those are reads by reference, not listings: a task in a put-away list is still the
   * task its id names, and a screen that reached it by name should not answer 404 because its list is
   * shelved. Anything that draws a set of rows the reader is looking at belongs here instead, and the
   * badges below open the same way — the equality between the two is the point.
   */
  visibleTaskQuery(): Query {
    return new Query(this.userId).raw(TASK_VISIBLE_PREDICATE)
  }

  /**
   * The WHERE clause one query names, with its binds.
   *
   * One builder rather than a query per view: the smart lists differ only in this clause, and a second
   * copy of "what is due today" is how the app and the reminder sweep start disagreeing. Both the page
   * of rows and its count go through here, which is the only reason the two can be trusted to be about
   * the same tasks.
   *
   * Async only because the today view's second half is a stored calendar day: a caller that did not
   * name one gets it from the account's zone, read here rather than re-derived by every caller. The
   * route names it, so the page and the badge below share one string even when the request lands on
   * midnight.
   */
  async taskFilter(query: TaskQuery = {}): Promise<Query> {
    // The shelf is the one condition a caller may want to read from the other side of, so it is settled
    // here rather than left baked into the default predicate: `visibleTaskQuery` always hides put-away
    // rows, and a search that used it could answer "no such task" about work the reader only shelved.
    const q = query.archived === true || query.archived === 'any'
      ? new Query(this.userId).raw(query.archived === 'any' && query.includeShelvedLists
        ? taskLive()
        : taskVisibleOnShelf(query.archived === true ? 'on' : 'any'))
      : this.visibleTaskQuery()
    const status = query.status ?? 'all'
    if (Array.isArray(status)) q.inList(`status`, status)
    else if (status === 'open') q.raw(SQL_TASK_OPEN)
    else if (status !== 'all') q.eq(`status`, status)
    const now = Date.now()
    const dayEnd = query.dayEnd ?? now
    // The zone is resolved at most once for this filter, and only by the branches that cut a day or a
    // window out of it; a caller that already read the settings hands them in through `query.zone`.
    let zone = query.zone
    const zoneOf = async (): Promise<string> => zone ??= (await this.getSettings()).timezone
    const today = query.view === 'today'
      ? query.today ?? localDate(now, await zoneOf())
      : null
    switch (query.view) {
      case 'inbox':
        q.raw(`${SQL_TASK_OPEN} AND list_id IS NULL`)
        break
      case 'today':
        // Today is two questions with one badge: what is owed by the end of the day, and what the
        // reader picked for it. A plan from an earlier day is not cleared — it simply stops equalling
        // today's string — which is what makes the rollover need no sweep.
        q.raw(`${SQL_TASK_OPEN} AND ((due_at IS NOT NULL AND due_at < ${q.add(dayEnd)})
          OR (due_at IS NULL AND status = 'in_progress')
          ${today === null ? '' : `OR planned_for = ${q.add(today)}`})`)
        break
      case 'upcoming': {
        // Counted in calendar days in the account's own zone, so a window that crosses a
        // daylight-saving change holds the days it names and no part of the one after them.
        const upcomingEnd = upcomingBoundary(dayEnd, await zoneOf())
        q.raw(`${SQL_TASK_OPEN} AND due_at IS NOT NULL AND due_at >= ${q.add(dayEnd)} AND due_at < ${q.add(upcomingEnd)}`)
        break
      }
      case 'overdue':
        q.raw(`${SQL_TASK_OPEN} AND due_at IS NOT NULL AND due_at < ${q.add(now)}`)
        break
      case 'open':
        q.raw(SQL_TASK_OPEN)
        break
      case 'completed':
        // Finished and abandoned ride the same page: both left the plate, and the screen shows them as
        // two sections side by side. It is deliberately not `NOT open` — that would sweep in any value
        // the column happens to hold; this names exactly the two terminal states the app writes.
        q.inList('status', COMPLETED_VIEW_STATUSES)
        break
      case 'starred':
        q.raw(`${SQL_TASK_OPEN} AND starred = 1`)
        break
      default:
        break
    }
    if (query.projectId) q.eq(`project_id`, query.projectId)
    if (query.listId === null) q.raw(`list_id IS NULL`)
    else if (query.listId) {
      // A list read with its sections: a section is a child list, and nesting is one level deep by the
      // route's own rule, so one subquery is the whole subtree. The lookup is correlated on `user_id`, so
      // another account's nesting never reaches this page. Nothing here filters an archived section's
      // rows — `taskVisible` already hides work filed in a list the reader put away, and spelling that
      // rule a second time in a clause is the bug that constant exists to prevent.
      if (query.listSubtree) {
        q.raw(`(list_id = ${q.add(query.listId)} OR list_id IN (
            SELECT kid.id FROM todos_lists kid
             WHERE kid.user_id = ?1 AND kid.parent_id = ${q.add(query.listId)}
          ))`)
      } else q.eq(`list_id`, query.listId)
    }
    if (query.tagId) {
      q.raw(`id IN (SELECT task_id FROM todos_tag_links WHERE user_id = ?1 AND tag_id = ${q.add(query.tagId)})`)
    }
    if (query.priority) q.eq(`priority`, query.priority)
    if (query.starred) q.raw(`starred = 1`)
    // An undated task is in no due window: a range asks when something is owed, and a task with no date
    // answers that question with "not yet decided", not with "any time you like".
    if (query.dueFrom !== undefined) q.raw(`due_at IS NOT NULL AND due_at >= ${q.add(query.dueFrom)}`)
    if (query.dueTo !== undefined) q.raw(`due_at IS NOT NULL AND due_at < ${q.add(query.dueTo)}`)
    // A completion window is a calendar-day window on the day the row was finished, not a due window:
    // the two ends are half-open and the comparison is lexical, which is exact for `YYYY-MM-DD`.
    // `NULL` fails both comparisons, so a finished row with no recorded day is in no window.
    if (query.completedFrom !== undefined) q.raw(`completed_on >= ${q.add(query.completedFrom)}`)
    if (query.completedTo !== undefined) q.raw(`completed_on < ${q.add(query.completedTo)}`)
    if (query.workedOn !== undefined) {
      // The day is the entry's own column, written by the statement that closed the span, so the filter
      // compares a day to a day and never re-zones an instant here.
      q.raw(`${SQL_TASK_OPEN} AND EXISTS (
        SELECT 1 FROM todos_time_entries w
         WHERE w.user_id = ?1 AND w.task_id = todos_tasks.id
           AND w.day = ${q.add(query.workedOn)} AND w.end_at IS NOT NULL
      )`)
    }
    if (query.owedOn !== undefined) {
      // A malformed day would match nothing, and "nothing is owed that day" is a fact the screen would
      // draw as an empty section. The two bounds cannot be compared as strings either, so a day that
      // cannot be cut into instants is refused at the builder rather than answered quietly.
      const bounds = dayBounds(query.owedOn, await zoneOf())
      if (!bounds) throw new Error(`An owed-on day must be a date like 2026-01-31, not ${query.owedOn}.`)
      q.raw(`${SQL_TASK_OPEN} AND (planned_for = ${q.add(query.owedOn)}
        OR (due_at IS NOT NULL AND due_at >= ${q.add(bounds.start)} AND due_at < ${q.add(bounds.end)}))`)
    }
    if (query.query) {
      const pattern = q.add(containsPattern(query.query))
      // Measured, not assumed (2026-10-24, node:sqlite against the real schema): one search of a
      // 20,000-task account costs about 63 ms p50 / 78 ms p95 for the page, and it scales linearly
      // with the account's live rows — 10,000 is roughly half of that. The plan walks every live row
      // because a leading-wildcard `LIKE` cannot use an index, so this is the ceiling the app writes
      // down: an account past it wants FTS5 (measured flat at ~30 ms for 100k), not a wider `q`.
      // The route pays it twice — the page and `countTasks` — which is the next thing to trade away
      // if an account outgrows this.
      // A tag's name is part of what a reader sees on the row, so it is part of what a search for
      // those words should find. The subquery is correlated and tenant-filtered: one statement for
      // the whole page, not one per tag, and no link from another account can answer it.
      const byTag = `EXISTS (
        SELECT 1 FROM todos_tag_links l
          JOIN todos_tags tag ON tag.user_id = l.user_id AND tag.id = l.tag_id
         WHERE l.user_id = ?1 AND l.task_id = todos_tasks.id AND tag.name LIKE ${pattern} ESCAPE '\\'
      )`
      q.or([
        `title LIKE ${pattern} ESCAPE '\\'`,
        `description LIKE ${pattern} ESCAPE '\\'`,
        byTag,
      ])
    }
    return q
  }

  /**
   * The rows a query matches, before tags and step counts are attached.
   *
   * The page is cut here rather than in the caller: a reader scrolling for more is asking the database
   * for the next rows, not asking for a bigger copy of the same answer.
   */
  async taskRows(query: TaskQuery = {}): Promise<TaskRow[]> {
    const q = await this.taskFilter(query)
    const pageSize = query.view === 'completed' ? COMPLETED_PAGE_SIZE : MAX_TASKS_PER_QUERY
    const limit = q.add(Math.min(query.limit ?? pageSize, MAX_TASKS_PER_QUERY))
    const offset = query.offset && query.offset > 0 ? ` OFFSET ${q.add(Math.trunc(query.offset))}` : ''
    return await this.rows<TaskRow>(
      `SELECT *, ${TASK_REMINDER_TIMES}, ${TASK_TIME_ROLLUP} FROM todos_tasks WHERE ${q.where}
        ORDER BY ${taskOrder(query.sort, query.view)} LIMIT ${limit}${offset}`,
      ...q.binds,
    )
  }

  /**
   * How many tasks a filter matches, whichever page of them is being shown.
   *
   * The same clause the rows come from, so the number cannot describe a different question than the
   * list beside it. It is one `COUNT`, not one per row or per page, and it is what lets a listing say
   * "there is more" instead of leaving the reader to guess whether the screen is the whole answer.
   */
  async countTasks(query: TaskQuery = {}): Promise<number> {
    const q = await this.taskFilter(query)
    const row = await this.one<{ n: number | null }>(
      `SELECT COUNT(*) AS n FROM todos_tasks WHERE ${q.where}`,
      ...q.binds,
    )
    return row?.n ?? 0
  }

  /** The step counts of many tasks in one query, so a listing is not a query per row. */
  async stepCounts(ids: readonly string[]): Promise<Map<string, { total: number; done: number }>> {
    const out = new Map<string, { total: number; done: number }>()
    for (const chunk of idChunks(ids)) {
      const list = await this.rows<{ task_id: string; total: number; done: number | null }>(
        `SELECT task_id, COUNT(*) AS total, SUM(CASE WHEN done = 1 THEN 1 ELSE 0 END) AS done
           FROM todos_steps WHERE user_id = ?1 AND task_id IN (${chunkMarks(chunk)}) GROUP BY task_id`,
        this.userId, ...chunk,
      )
      for (const row of list) out.set(row.task_id, { total: row.total, done: row.done ?? 0 })
    }
    return out
  }

  /** The tags of many tasks in one query, keyed by task. */
  async tagsForTasks(ids: readonly string[]): Promise<Map<string, TaskTag[]>> {
    const out = new Map<string, TaskTag[]>()
    for (const chunk of idChunks(ids)) {
      const list = await this.rows<TaskTagRow & { task_id: string }>(
        `SELECT l.task_id, t.id, t.name, t.color, t.created_at, t.updated_at
           FROM todos_tag_links l
           JOIN todos_tags t ON t.user_id = l.user_id AND t.id = l.tag_id
          WHERE l.user_id = ?1 AND l.task_id IN (${chunkMarks(chunk)})
          ORDER BY t.name COLLATE NOCASE`,
        this.userId, ...chunk,
      )
      for (const row of list) {
        const bucket = out.get(row.task_id) ?? []
        bucket.push(toTaskTag(row, 0))
        out.set(row.task_id, bucket)
      }
    }
    return out
  }

  /**
   * Both ends of every dependency the page's rows take part in, read in two passes.
   *
   * A listing needs "what this row waits on" to say whether it is waiting, and "what waits on this row"
   * to say what finishing it would let go. Those are one table read from either end. Folding them into a
   * single statement would name the page's ids twice in one `IN` list, and D1 counts every bind against
   * the same ceiling the chunk size is already set to — so the chunk would halve and the statement count
   * would not. Both passes are therefore sent together, under one `Promise.all`.
   *
   * The partner's live status travels with it, and trashed partners are left out of the answer: a task on
   * its way to being gone cannot be what you are waiting for, and it is not something to report either.
   * The link rows themselves stay — a restore brings the task back with its place in the graph intact.
   */
  async depsForTasks(ids: readonly string[]): Promise<TaskDeps> {
    const dependsOn = new Map<string, TaskRef[]>()
    const blocks = new Map<string, TaskRef[]>()
    if (!ids.length) return { dependsOn, blocks }
    for (const chunk of idChunks(ids)) {
      const marks = chunkMarks(chunk)
      const [down, up] = await Promise.all([
        this.rows<DepRow & { key: string }>(
          `SELECT l.user_id, l.task_id AS key, t.id, t.title, t.status
             FROM todos_task_links l
             JOIN todos_tasks t ON t.user_id = l.user_id AND t.id = l.depends_on_id
            WHERE l.user_id = ?1 AND l.task_id IN (${marks}) AND t.deleted_at IS NULL
            ORDER BY l.created_at ASC, l.depends_on_id ASC`,
          this.userId, ...chunk,
        ),
        this.rows<DepRow & { key: string }>(
          `SELECT l.user_id, l.depends_on_id AS key, t.id, t.title, t.status
             FROM todos_task_links l
             JOIN todos_tasks t ON t.user_id = l.user_id AND t.id = l.task_id
            WHERE l.user_id = ?1 AND l.depends_on_id IN (${marks}) AND t.deleted_at IS NULL
            ORDER BY l.created_at ASC, l.task_id ASC`,
          this.userId, ...chunk,
        ),
      ])
      for (const [rows, into] of [[down, dependsOn], [up, blocks]] as const) {
        for (const row of rows) {
          const bucket = into.get(row.key) ?? []
          bucket.push({ id: row.id, title: row.title, status: row.status })
          into.set(row.key, bucket)
        }
      }
    }
    return { dependsOn, blocks }
  }

  /**
   * Sets one task's dependencies to exactly this list, refusing a graph that could not be read.
   *
   * Four things are checked before a single row is written, because a half-applied set is worse than a
   * refused one: the ids are real ids, they name tasks this account holds (an id of somebody else's task
   * is refused as missing rather than confirmed as existing), a task does not wait on itself, and no
   * number of links closes a circle. SQLite will not refuse a cycle on insert, and a cycle would mean a
   * set of tasks no reader could ever finish and no surface could explain — so the walk is done here.
   *
   * The walk goes forward from each proposed dependency along the edges that already exist: the new edge
   * is `task -> dependency`, so a cycle exists exactly when the dependency can already reach the task.
   */
  async replaceTaskDeps(taskId: string, dependsOn: readonly string[]): Promise<void> {
    const wanted = await this.checkedTaskDeps(taskId, dependsOn)
    const at = Date.now()
    await this.db.batch([
      this.db.prepare(`DELETE FROM todos_task_links WHERE user_id = ?1 AND task_id = ?2`).bind(this.userId, taskId),
      ...wanted.map((id) => this.db.prepare(
        `INSERT INTO todos_task_links (user_id, task_id, depends_on_id, created_at) VALUES (?1, ?2, ?3, ?4)`,
      ).bind(this.userId, taskId, id, at)),
    ])
  }

  /**
   * The dependency list this task may be given, or the reason it may not.
   *
   * Public because the HTTP route is the one that has to answer a refusal with a 400 and a sentence; the
   * store's own write calls this too, so an MCP or assistant caller that goes straight to the store is
   * refused by the same rule rather than by a weaker copy of it.
   */
  async checkedTaskDeps(taskId: string, dependsOn: readonly string[]): Promise<string[]> {
    const wanted = [...new Set(dependsOn)]
    if (wanted.length > MAX_DEPS_PER_TASK) {
      throw new TaskRefusal(`A task can wait on at most ${MAX_DEPS_PER_TASK} others.`)
    }
    if (wanted.includes(taskId)) throw new TaskRefusal('A task cannot wait on itself.')
    for (const id of wanted) {
      if (!isValidId(id)) throw new TaskRefusal('A dependency must name a task id.')
    }
    if (wanted.length) {
      const held = await this.rows<{ id: string }>(
        `SELECT id FROM todos_tasks WHERE user_id = ?1 AND id IN (${wanted.map((_, i) => `?${i + 2}`).join(', ')})`,
        this.userId, ...wanted,
      )
      const found = new Set(held.map((row) => row.id))
      const missing = wanted.filter((id) => !found.has(id))
      // One sentence for all of them, and it does not say whether the id exists somewhere else: an id
      // belonging to another account is the same "not yours to wait on" as one nobody has ever written.
      if (missing.length) throw new TaskRefusal('A task can only wait on another task in this account.')
      for (const id of wanted) {
        if (await this.dependsReaches(id, taskId)) {
          throw new TaskRefusal('That would make two tasks wait on each other, and neither could ever finish.')
        }
      }
    }
    return wanted
  }

  /** Whether `start` already waits on `target`, walking the whole reachable graph once. */
  async dependsReaches(start: string, target: string): Promise<boolean> {
    const seen = new Set<string>([start])
    let frontier = [start]
    while (frontier.length) {
      const next: string[] = []
      for (const chunk of idChunks(frontier)) {
        const rows = await this.rows<{ depends_on_id: string }>(
          `SELECT depends_on_id FROM todos_task_links WHERE user_id = ?1 AND task_id IN (${chunkMarks(chunk)})`,
          this.userId, ...chunk,
        )
        for (const row of rows) {
          if (row.depends_on_id === target) return true
          if (seen.has(row.depends_on_id)) continue
          seen.add(row.depends_on_id)
          next.push(row.depends_on_id)
        }
      }
      frontier = next
    }
    return false
  }

  /**
   * The parent this task may be given, or the reason it may not.
   *
   * Three things a listing could never undo are refused before a row is written: a parent that is not
   * this account's own live task (an id of somebody else's row, or of one in the trash, is refused with
   * the same sentence as an id nothing ever wrote, so nothing here confirms that a stranger's task
   * exists), a row nested inside itself, and a chain that would either loop back or bury the row past
   * {@link MAX_TASK_TREE_DEPTH}.
   *
   * The walk goes up from the proposed parent rather than down from the task, because one pass then
   * answers both questions at once: meeting this task on the way up is exactly the loop, and the number
   * of rows above the parent is exactly the depth the child would land at. It costs one read per level,
   * so the cap is also what bounds the work — unlike the dependency graph, a tree is never wider than it
   * is deep.
   */
  async checkedTaskParent(taskId: string, parentId: string): Promise<string> {
    if (!isValidId(parentId)) throw new TaskRefusal('A parent must name a task id.')
    if (parentId === taskId) throw new TaskRefusal('A task cannot sit inside itself.')
    const walked = new Set<string>()
    let depth = 1
    let cursor: string | null = parentId
    while (cursor !== null) {
      if (cursor === taskId || walked.has(cursor)) {
        throw new TaskRefusal('That would put a task inside itself, by a route.')
      }
      if (depth >= MAX_TASK_TREE_DEPTH) {
        throw new TaskRefusal(`A task sits at most ${MAX_TASK_TREE_DEPTH} levels below the top.`)
      }
      depth += 1
      walked.add(cursor)
      const above: ParentStepRow[] = await this.rows<ParentStepRow>(
        `SELECT parent_id, deleted_at FROM todos_tasks WHERE user_id = ?1 AND id = ?2`,
        this.userId, cursor,
      )
      const row = above[0] ?? null
      if (!row || row.deleted_at !== null) {
        throw new TaskRefusal('A task can only sit inside another live task in this account.')
      }
      cursor = row.parent_id
    }
    return parentId
  }

  async tasksWithDetails(rows: TaskRow[]): Promise<TodoTask[]> {
    if (!rows.length) return []
    const ids = rows.map((row) => row.id)
    const [steps, tags, deps] = await Promise.all([
      this.stepCounts(ids), this.tagsForTasks(ids), this.depsForTasks(ids),
    ])
    return rows.map((row) => toTask(row, {
      tags: tags.get(row.id) ?? [],
      dependsOn: deps.dependsOn.get(row.id) ?? [],
      blocks: deps.blocks.get(row.id) ?? [],
      stepTotal: steps.get(row.id)?.total ?? 0,
      stepDone: steps.get(row.id)?.done ?? 0,
      // The page's own select packed these in; no separate reminder read per listing.
      reminders: reminderTimesOf(row.reminder_times),
    }))
  }

  async listTasks(query: TaskQuery = {}): Promise<TodoTask[]> {
    return await this.tasksWithDetails(await this.taskRows(query))
  }

  /**
   * The identities a CSV import compares against, without steps, tags or dependencies.
   *
   * Recognising a row is a title and a due instant, so loading every existing task with its details
   * spent a detail read per row on every slice. This reads just the three columns the match needs,
   * newest first like `sort=created`; the caller loads a full task only when a row actually matches.
   */
  async listImportCandidates(limit: number, offset: number): Promise<Pick<TodoTask, 'id' | 'title' | 'dueAt'>[]> {
    const q = this.visibleTaskQuery()
    const pageSize = q.add(Math.min(limit, MAX_TASKS_PER_QUERY))
    const skip = offset > 0 ? ` OFFSET ${q.add(Math.trunc(offset))}` : ''
    const rows = await this.rows<{ id: string; title: string; due_at: number | null }>(
      `SELECT id, title, due_at FROM todos_tasks WHERE ${q.where}
        ORDER BY created_at DESC, id DESC LIMIT ${pageSize}${skip}`,
      ...q.binds,
    )
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      dueAt: row.due_at === null ? null : Number(row.due_at),
    }))
  }

  /**
   * The account-zone years in which finished work was filed, newest first.
   *
   * The finished page's year menu cannot be read from one page of rows: an older year appears only
   * after loading far enough to reach it, and a year a collection filter excludes should not stay in
   * the menu. This asks the table's own day column instead, narrowed by the same collection the page
   * is narrowed to.
   */
  async completedYears(query: Pick<TaskQuery, 'listId'> = {}): Promise<string[]> {
    const q = this.visibleTaskQuery()
    q.inList('status', COMPLETED_VIEW_STATUSES)
    q.raw('completed_on IS NOT NULL')
    if (query.listId === null) q.raw('list_id IS NULL')
    else if (query.listId) q.eq('list_id', query.listId)
    const rows = await this.rows<{ year: string }>(
      `SELECT DISTINCT substr(completed_on, 1, 4) AS year FROM todos_tasks WHERE ${q.where} ORDER BY year DESC`,
      ...q.binds,
    )
    return rows.map((row) => row.year)
  }

  async getTask(id: string): Promise<TodoTask | null> {
    const q = this.taskQuery().eq('id', id)
    const row = await this.one<TaskRow>(
      `SELECT *, ${TASK_REMINDER_TIMES}, ${TASK_TIME_ROLLUP} FROM todos_tasks WHERE ${q.where}`,
      ...q.binds,
    )
    if (!row) return null
    const [task] = await this.tasksWithDetails([row])
    return task ?? null
  }

  /**
   * Many tasks at once, by id, as `getTask` would answer each of them.
   *
   * A batch names up to a hundred ids, and reading them one at a time is three statements each: the row,
   * its step counts and its tags. One read per id turns a hundred-row gesture into a thousand round trips
   * before a single write has happened, so the rows are read in chunked statements instead — the same
   * chunking the rest of this store uses, because a statement may not bind more than a hundred values and
   * the tenant's own bind already spends one of them.
   *
   * An id this account does not hold — another account's, or one already in the trash — is simply absent
   * from the map, which is the same answer `getTask` gives by returning null.
   */
  async getTasks(ids: readonly string[]): Promise<Map<string, TodoTask>> {
    const out = new Map<string, TodoTask>()
    const wanted = [...new Set(ids)]
    if (!wanted.length) return out
    const rows: TaskRow[] = []
    for (const chunk of idChunks(wanted)) {
      const marks = chunkMarks(chunk)
      rows.push(...await this.rows<TaskRow>(
        `SELECT *, ${TASK_REMINDER_TIMES}, ${TASK_TIME_ROLLUP} FROM todos_tasks
          WHERE user_id = ?1 AND id IN (${marks}) AND ${TASK_LIVE_PREDICATE}`,
        this.userId, ...chunk,
      ))
    }
    for (const task of await this.tasksWithDetails(rows)) out.set(task.id, task)
    return out
  }

  /**
   * The reader's calendar day for a task's day column.
   *
   * `created_on` and `completed_on` hold `YYYY-MM-DD` in the account's zone, because a day derived at
   * query time drifts across DST and files work under the wrong date. The zone is the one every due
   * date and every "today" is already read in; a caller that has just resolved it (`completeTask`)
   * passes it on, so the two rows one completion writes cannot land on different days.
   */
  async taskDay(at: number, timeZone?: string): Promise<string> {
    return localDate(at, timeZone ?? (await this.getSettings()).timezone)
  }

  /**
   * One row of a task's history: its birth, or one step from one status to another.
   *
   * The event is written in the same batch as the row that caused it, which is the whole point of
   * the table: a task holding a status its history does not explain would replay as work that
   * vanished from the flow, and a birth that never landed would make the replay subtract a task it
   * never counted. `on_day` is the account's calendar day of `at`, computed here at write time for
   * the reason `created_on` is — a day derived at query time drifts across DST and files the event
   * under the wrong one. A birth's `from_status` is NULL: it only ever adds.
   */
  taskEvent(
    taskId: string,
    at: number,
    onDay: string,
    kind: 'born' | 'status',
    fromStatus: TaskStatus | null,
    toStatus: TaskStatus,
  ): D1PreparedStatement {
    return this.db.prepare(
      `INSERT INTO todos_task_events (user_id, id, task_id, at, on_day, kind, from_status, to_status)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
    ).bind(this.userId, newId(), taskId, at, onDay, kind, fromStatus, toStatus)
  }

  taskStatusEventStatement(
    taskId: string,
    at: number,
    onDay: string,
    fromStatus: TaskStatus,
    toStatus: TaskStatus,
  ): D1PreparedStatement {
    return this.db.prepare(
      `INSERT INTO todos_task_events (user_id, id, task_id, at, on_day, kind, from_status, to_status)
       SELECT ?1, ?2, ?3, ?4, ?5, 'status', ?6, ?7
        WHERE EXISTS (
          SELECT 1 FROM todos_tasks
           WHERE user_id = ?1 AND id = ?3 AND status = ?7 AND updated_at = ?4
        )
          AND NOT EXISTS (
            SELECT 1 FROM todos_task_events
             WHERE user_id = ?1 AND task_id = ?3 AND kind = 'status'
               AND from_status = ?6 AND to_status = ?7 AND at = ?4
          )`,
    ).bind(this.userId, newId(), taskId, at, onDay, fromStatus, toStatus)
  }

  /**
   * Writes one task's named columns and moves its revision on.
   *
   * The bump rides in the same statement as the edit, so a revision can never describe a row that did
   * not move with it. With `expectedRev` the statement also matches that revision: a stale caller
   * changes no row, and the caller above turns the empty result into a conflict.
   *
   * `also` carries the statements that must land with the edit or not at all — today the one history
   * event a status change owes. They ride in the same `db.batch`, so a task can never hold a status
   * its event table does not explain.
   */
  async updateTaskRow(
    id: string,
    fields: readonly (readonly [column: string, value: unknown])[],
    expectedRev?: number,
    also?: readonly D1PreparedStatement[],
  ): Promise<number> {
    const sets = fields.map(([column], index) => `${column} = ?${index + 2}`)
    sets.push('rev = rev + 1')
    const guard = expectedRev === undefined ? '' : ` AND rev = ?${fields.length + 3}`
    const sql = `UPDATE todos_tasks SET ${sets.join(', ')}
        WHERE user_id = ?1 AND id = ?${fields.length + 2} AND ${TASK_LIVE_PREDICATE}${guard}`
    assertScoped(sql)
    const update = this.db.prepare(sql).bind(
      this.userId, ...fields.map(([, value]) => value), id, ...(expectedRev === undefined ? [] : [expectedRev]),
    )
    if (also?.length) {
      const results = await this.db.batch([update, ...also])
      return Number(results[0]?.meta?.changes ?? 0)
    }
    const result = await update.run()
    return result.meta?.changes ?? 0
  }

  /**
   * The refusal a guarded task write answers with: the row moved since the caller read it.
   *
   * The revision that actually stands rides in `details`, so a client can offer "reload and reapply"
   * without a second read, and the shape is the one every 409 in this repo already has.
   */
  taskConflict(id: string, current: TodoTask): ApiError {
    return ApiError.conflict(
      'The task changed since it was read. Reload it and try again.',
      { id, rev: current.rev },
    )
  }

  /**
   * What a guarded write that matched no row means: the task is gone, or it moved under the caller.
   *
   * The statement cannot tell the two apart — it matched no row either way — so the row is read again:
   * no row answers null and the caller says 404, a row answers with the revision that really stands.
   * Every guarded task write ends with this, which is the only reason a pick, a move and an edit refuse
   * a stale caller in the same words.
   */
  async missingOrConflict(id: string): Promise<null> {
    const current = await this.getTask(id)
    if (!current) return null
    throw this.taskConflict(id, current)
  }

  taskInsertStatement(
    input: NewTask,
    id: string,
    at: number,
    createdOn: string,
    parentId: string | null,
    status: TaskStatus,
    repeat: RepeatRule | null,
    guard?: { currentId: string, nextId: string },
  ): D1PreparedStatement {
    const columns = `(id, user_id, title, description, status, priority, matrix_important, matrix_urgent,
      due_at, start_at, project_id, list_id,
      icon, color, starred, repeat_rule, spawned_next_id, note_id, conversation_id, created_at, updated_at,
      completed_at, created_on, completed_on, planned_for, time_estimate_ms, archived_at, parent_id,
      due_all_day, due_on)`
    const values = `(?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30)`
    const sql = guard
      ? `INSERT INTO todos_tasks ${columns}
         SELECT ${values.slice(1, -1)}
          WHERE EXISTS (SELECT 1 FROM todos_tasks WHERE user_id = ?1 AND id = ?31 AND spawned_next_id = ?32)`
      : `INSERT INTO todos_tasks ${columns} VALUES ${values}`
    return this.db.prepare(sql).bind(
      this.userId, id, input.title.trim().slice(0, 300), input.description ?? '', status, input.priority ?? 'medium',
      flagValue(input.important), flagValue(input.urgent),
      input.dueAt ?? null, input.startAt ?? null, input.projectId ?? null, input.listId ?? null,
      taskIconOrNull(input.icon), taskColorOrNull(input.color), input.starred ? 1 : 0,
      repeat ? JSON.stringify(repeat) : null, null, input.noteId ?? null,
      input.conversationId ?? null, at, at, !isTaskOpen(status) ? at : null,
      createdOn, !isTaskOpen(status) ? createdOn : null, input.plannedFor ?? null,
      input.timeEstimateMs ?? null, input.archivedAt ?? null, parentId,
      input.dueAllDay ? 1 : 0, input.dueOn ?? null,
      ...(guard ? [guard.currentId, guard.nextId] : []),
    )
  }
}
