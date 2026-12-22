/**
 * Task lists and tags: the containers a task is filed under and the labels it wears.
 *
 * Split out of `assistant-store-task-details.ts` so neither mixin outgrows the soft size budget. The
 * public `AssistantStore` still mixes both through `AssistantStoreTaskDetails`, which extends this
 * class, so every caller reaches these methods exactly where it did before.
 */
import { MAX_LIST_NAME_CHARS, MAX_TAG_NAME_CHARS, defaultColorFor, normalizeTagNames, type TaskTag } from '@shared/todos/model'
import { SQL_TASK_DONE, SQL_TASK_OPEN, isTaskDone, isTaskOpen, sqlTaskOpen } from '@shared/todos/status'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { TASK_VISIBLE_PREDICATE, taskVisible } from './assistant-store-core'
import { toTaskList, toTaskTag } from './assistant-store-task-rows'
import type { TaskListEntry } from './assistant-store-task-contracts'
import type { TaskListRow, TaskTagRow } from './assistant-store-task-rows'
import { AssistantStoreTaskWrites } from './assistant-store-task-writes'

/**
 * Whether a write failed on the per-account unique name index of lists or tags.
 *
 * Renaming onto a name the account already uses is the caller's mistake, not a server fault. The
 * pre-checks below catch the ordinary case; this also turns the UNIQUE violation a concurrent create or
 * rename can still trigger into the same 409 answer instead of a logged 500.
 */
function isUniqueNameViolation(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message)
}

export abstract class AssistantStoreTaskTaxonomy extends AssistantStoreTaskWrites {

  // ------------------------------------------------------------------- lists

  async listTaskLists(options: { archived?: boolean } = {}): Promise<TaskListEntry[]> {
    const where = options.archived ? 'archived_at IS NOT NULL' : 'archived_at IS NULL'
    const lists = await this.rows<TaskListRow>(
      `SELECT * FROM todos_lists WHERE user_id = ?1 AND ${where} ORDER BY position ASC, name COLLATE NOCASE ASC`,
      this.userId,
    )
    const counts = await this.rows<{ list_id: string; status: string; n: number }>(
      `SELECT list_id, status, COUNT(*) AS n FROM todos_tasks
        WHERE user_id = ?1 AND list_id IS NOT NULL AND ${TASK_VISIBLE_PREDICATE} GROUP BY list_id, status`,
      this.userId,
    )
    const byList = new Map<string, { open: number; done: number }>()
    for (const row of counts) {
      const bucket = byList.get(row.list_id) ?? { open: 0, done: 0 }
      // Read the same way as the badges above, because a sidebar row and the board card that prints
      // `done / total` off it are one number: work still owed, and work finished, and nothing in between.
      if (isTaskDone(row.status)) bucket.done += row.n
      else if (isTaskOpen(row.status)) bucket.open += row.n
      byList.set(row.list_id, bucket)
    }
    return lists.map((row) => toTaskList(row, byList.get(row.id) ?? { open: 0, done: 0 }))
  }

  async getTaskList(id: string): Promise<TaskListEntry | null> {
    const row = await this.one<TaskListRow>(`SELECT * FROM todos_lists WHERE user_id = ?1 AND id = ?2`, this.userId, id)
    if (!row) return null
    const counts = await this.one<{ open: number | null; done: number | null }>(
      `SELECT SUM(CASE WHEN ${SQL_TASK_DONE} THEN 1 ELSE 0 END) AS done,
              SUM(CASE WHEN ${SQL_TASK_OPEN} THEN 1 ELSE 0 END) AS open
         FROM todos_tasks WHERE user_id = ?1 AND list_id = ?2 AND ${TASK_VISIBLE_PREDICATE}`,
      this.userId, id,
    )
    return toTaskList(row, { open: counts?.open ?? 0, done: counts?.done ?? 0 })
  }

  async findTaskListByName(name: string): Promise<TaskListEntry | null> {
    const row = await this.one<TaskListRow>(
      `SELECT * FROM todos_lists WHERE user_id = ?1 AND lower(name) = lower(?2) LIMIT 1`,
      this.userId, name.trim(),
    )
    return row ? await this.getTaskList(row.id) : null
  }

  async resolveTaskList(ref: string): Promise<TaskListEntry | null> {
    return (await this.getTaskList(ref)) ?? (await this.findTaskListByName(ref))
  }

  async createTaskList(input: { name: string; icon?: string | null; color?: string | null }): Promise<TaskListEntry> {
    const name = input.name.trim().slice(0, MAX_LIST_NAME_CHARS)
    if (!name) throw new Error('A list needs a name.')
    const existing = await this.findTaskListByName(name)
    if (existing) return existing
    const id = newId()
    const at = Date.now()
    const position = await this.nextListPosition()
    const changed = await this.write(
      `INSERT OR IGNORE INTO todos_lists (id, user_id, name, icon, color, position, created_at, updated_at)
       VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8)`,
      id, name, input.icon ?? null, input.color ?? defaultColorFor(name), position, at, at,
    )
    if (!changed) {
      const raced = await this.findTaskListByName(name)
      if (raced) return raced
    }
    const created = await this.getTaskList(id)
    if (!created) throw new Error(`The list ${id} was written but could not be read back.`)
    return created
  }

  async updateTaskList(id: string, patch: { name?: string; icon?: string | null; color?: string | null; position?: number; archivedAt?: number | null; parentId?: string | null }): Promise<TaskListEntry | null> {
    const existing = await this.getTaskList(id)
    if (!existing) return null
    const fields: (readonly [string, unknown])[] = []
    if (patch.name !== undefined) {
      const name = patch.name.trim().slice(0, MAX_LIST_NAME_CHARS)
      const clash = await this.findTaskListByName(name)
      if (clash && clash.id !== id) throw ApiError.conflict('A list with that name already exists.')
      fields.push(['name', name])
    }
    if (patch.icon !== undefined) fields.push(['icon', patch.icon])
    if (patch.color !== undefined) fields.push(['color', patch.color])
    if (patch.position !== undefined) fields.push(['position', Math.trunc(patch.position)])
    if (patch.archivedAt !== undefined) fields.push(['archived_at', patch.archivedAt])
    if (patch.parentId !== undefined) fields.push(['parent_id', patch.parentId])
    fields.push(['updated_at', Date.now()])
    try {
      await this.partialUpdate('todos_lists', id, fields)
    } catch (error) {
      if (isUniqueNameViolation(error)) throw ApiError.conflict('A list with that name already exists.')
      throw error
    }
    return await this.getTaskList(id)
  }

  /** How many lists call this one their container. Used to keep grouping one level deep. */
  async countTaskListChildren(id: string): Promise<number> {
    const row = await this.one<{ n: number }>(
      `SELECT COUNT(*) AS n FROM todos_lists WHERE user_id = ?1 AND parent_id = ?2`,
      this.userId, id,
    )
    return row?.n ?? 0
  }

  /**
   * Deletes a list. Its tasks are not deleted with it: they move to the inbox, where nothing is lost.
   * Its child lists are lifted to the top level for the same reason — deleting a container is not a
   * statement about the lists inside it.
   */
  async deleteTaskList(id: string): Promise<void> {
    await this.write(`UPDATE todos_tasks SET list_id = NULL, updated_at = ?3, rev = rev + 1 WHERE user_id = ?1 AND list_id = ?2`, id, Date.now())
    await this.write(`UPDATE todos_lists SET parent_id = NULL, updated_at = ?3 WHERE user_id = ?1 AND parent_id = ?2`, id, Date.now())
    await this.write(`DELETE FROM todos_lists WHERE user_id = ?1 AND id = ?2`, id)
  }

  async nextListPosition(): Promise<number> {
    const row = await this.one<{ next: number | null }>(
      `SELECT COALESCE(MAX(position), -1) + 1 AS next FROM todos_lists WHERE user_id = ?1`,
      this.userId,
    )
    return row?.next ?? 0
  }

  // -------------------------------------------------------------------- tags

  async listTaskTags(): Promise<TaskTag[]> {
    const tags = await this.rows<TaskTagRow>(
      `SELECT * FROM todos_tags WHERE user_id = ?1 ORDER BY name COLLATE NOCASE ASC`,
      this.userId,
    )
    const counts = await this.rows<{ tag_id: string; n: number }>(
      `SELECT l.tag_id, COUNT(*) AS n FROM todos_tag_links l
         JOIN todos_tasks t ON t.user_id = l.user_id AND t.id = l.task_id
        WHERE l.user_id = ?1 AND ${sqlTaskOpen('t.status')} AND ${taskVisible('t')} GROUP BY l.tag_id`,
      this.userId,
    )
    const byTag = new Map(counts.map((row) => [row.tag_id, row.n]))
    return tags.map((row) => toTaskTag(row, byTag.get(row.id) ?? 0))
  }

  async getTaskTag(id: string): Promise<TaskTag | null> {
    const row = await this.one<TaskTagRow>(`SELECT * FROM todos_tags WHERE user_id = ?1 AND id = ?2`, this.userId, id)
    return row ? toTaskTag(row, 0) : null
  }

  async findTaskTagByName(name: string): Promise<TaskTag | null> {
    const row = await this.one<TaskTagRow>(
      `SELECT * FROM todos_tags WHERE user_id = ?1 AND lower(name) = lower(?2) LIMIT 1`,
      this.userId, name.trim(),
    )
    return row ? toTaskTag(row, 0) : null
  }

  async resolveTaskTag(ref: string): Promise<TaskTag | null> {
    return (await this.getTaskTag(ref)) ?? (await this.findTaskTagByName(ref))
  }

  async createTaskTag(input: { name: string; color?: string | null }): Promise<TaskTag> {
    const name = input.name.trim().slice(0, MAX_TAG_NAME_CHARS)
    if (!name) throw new Error('A tag needs a name.')
    const existing = await this.findTaskTagByName(name)
    if (existing) return existing
    const id = newId()
    const at = Date.now()
    const changed = await this.write(
      `INSERT OR IGNORE INTO todos_tags (id, user_id, name, color, created_at, updated_at)
       VALUES (?2, ?1, ?3, ?4, ?5, ?6)`,
      id, name, input.color ?? defaultColorFor(name), at, at,
    )
    if (!changed) {
      const raced = await this.findTaskTagByName(name)
      if (raced) return raced
    }
    const created = await this.getTaskTag(id)
    if (!created) throw new Error(`The tag ${id} was written but could not be read back.`)
    return created
  }

  touchTagTasksStatement(tagId: string, at: number): D1PreparedStatement {
    return this.db.prepare(
      `UPDATE todos_tasks SET updated_at = ?2, rev = rev + 1
        WHERE user_id = ?1 AND id IN (
          SELECT task_id FROM todos_tag_links WHERE user_id = ?1 AND tag_id = ?3
        )`,
    ).bind(this.userId, at, tagId)
  }

  async updateTaskTag(id: string, patch: { name?: string; color?: string | null }): Promise<TaskTag | null> {
    const existing = await this.getTaskTag(id)
    if (!existing) return null
    const fields: (readonly [string, unknown])[] = []
    if (patch.name !== undefined) {
      const name = patch.name.trim().slice(0, MAX_TAG_NAME_CHARS)
      const clash = await this.findTaskTagByName(name)
      if (clash && clash.id !== id) throw ApiError.conflict('A tag with that name already exists.')
      fields.push(['name', name])
    }
    if (patch.color !== undefined) fields.push(['color', patch.color])
    const at = Date.now()
    fields.push(['updated_at', at])
    const update = this.db.prepare(
      `UPDATE todos_tags SET ${fields.map(([column], index) => `${column} = ?${index + 2}`).join(', ')}
        WHERE user_id = ?1 AND id = ?${fields.length + 2}`,
    ).bind(this.userId, ...fields.map(([, value]) => value), id)
    try {
      await this.db.batch([update, this.touchTagTasksStatement(id, at)])
    } catch (error) {
      if (isUniqueNameViolation(error)) throw ApiError.conflict('A tag with that name already exists.')
      throw error
    }
    return await this.getTaskTag(id)
  }

  async deleteTaskTag(id: string): Promise<void> {
    const at = Date.now()
    await this.db.batch([
      this.touchTagTasksStatement(id, at),
      this.db.prepare(`DELETE FROM todos_tag_links WHERE user_id = ?1 AND tag_id = ?2`).bind(this.userId, id),
      this.db.prepare(`DELETE FROM todos_tags WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id),
    ])
  }

  /**
   * Replaces a task's tags with the names given, creating the ones this account does not have.
   *
   * Names rather than ids because that is what the model and the reader type; the tag list is the
   * account's own vocabulary, and a name it has not used yet is a new word, not an error. A tag edit
   * is a task edit, so the row's revision moves on with it.
   */
  async setTaskTags(taskId: string, names: readonly string[], expectedRev?: number): Promise<TaskTag[]> {
    if (expectedRev !== undefined) {
      const existing = await this.getTask(taskId)
      if (!existing) throw ApiError.notFound('Task not found')
      if (existing.rev !== expectedRev) throw this.taskConflict(taskId, existing)
      const changed = await this.updateTaskRow(taskId, [], expectedRev)
      if (!changed) await this.missingOrConflict(taskId)
    } else {
      await this.updateTaskRow(taskId, [])
    }
    return await this.replaceTaskTags(taskId, names)
  }

  /**
   * The link replacement both tag writers share.
   *
   * It deliberately leaves the revision alone: `createTask` and `updateTask` call it as part of a
   * write that has already moved (or, at creation, is about to settle on) the row's version, and a
   * second bump there would make one edit count as two.
   *
   * The tags come back in the order the caller named them, which is the order the tag bar reads.
   * `linkTaskTags` is the same write answering in the database's own order, which is what a task
   * read (`getTask`) has always returned.
   */
  async replaceTaskTags(taskId: string, names: readonly string[]): Promise<TaskTag[]> {
    const wanted = normalizeTagNames(names)
    const found = await this.linkTaskTags(taskId, wanted)
    const byName = new Map(found.map((tag) => [tag.name.toLowerCase(), tag]))
    return wanted
      .map((name) => byName.get(name.toLowerCase()))
      .filter((tag): tag is TaskTag => tag !== undefined)
  }

  /**
   * Write the named tags and the task's links to them, answering in the order the database sorts
   * tags by name.
   *
   * The vocabulary is written in two statements instead of one per name: an insert that ignores the
   * names the account already owns, then a select that hands back the rows the task links to.
   * `clearLinks` is false for a task that has just been created, where there is nothing to clear.
   */
  async linkTaskTags(
    taskId: string,
    names: readonly string[],
    clearLinks = true,
  ): Promise<TaskTag[]> {
    const at = Date.now()
    const statements: D1PreparedStatement[] = []
    if (clearLinks) {
      statements.push(this.db.prepare(
        `DELETE FROM todos_tag_links WHERE user_id = ?1 AND task_id = ?2`,
      ).bind(this.userId, taskId))
    }
    if (names.length) {
      statements.push(this.tagInsertStatement(names, at), this.tagLinkStatement(taskId, names, at))
    }
    if (statements.length) await this.db.batch(statements)
    return names.length ? await this.tagsNamed(names) : []
  }

  /**
   * The account's vocabulary in one statement: every name the caller named, ignoring the ones the
   * unique index already holds. `INSERT OR IGNORE` rather than a select-then-insert pair keeps a
   * concurrent create from failing the whole write on a name the other one just added.
   */
  tagInsertStatement(names: readonly string[], at: number): D1PreparedStatement {
    const rows = JSON.stringify(names.map((name) => ({ id: newId(), name, color: defaultColorFor(name) })))
    return this.db.prepare(
      `INSERT OR IGNORE INTO todos_tags (id, user_id, name, color, created_at, updated_at)
       SELECT json_extract(j.value, '$.id'), ?1, json_extract(j.value, '$.name'),
              json_extract(j.value, '$.color'), ?3, ?3
         FROM json_each(?2) AS j`,
    ).bind(this.userId, rows, at)
  }

  /**
   * One task's links to the named tags, matched case-insensitively inside the database.
   *
   * Joining on `lower(name)` rather than shipping ids means the row the insert just created is the
   * row that is linked, even when the name already existed under different casing.
   */
  tagLinkStatement(taskId: string, names: readonly string[], at: number): D1PreparedStatement {
    const rows = JSON.stringify(names)
    return this.db.prepare(
      `INSERT OR IGNORE INTO todos_tag_links (user_id, task_id, tag_id, created_at)
       SELECT ?1, ?2, t.id, ?4
         FROM json_each(?3) AS j
         JOIN todos_tags t ON t.user_id = ?1 AND lower(t.name) = lower(j.value)`,
    ).bind(this.userId, taskId, rows, at)
  }

  /**
   * The named tags as the account's rows hold them, in the order a task read sorts tags.
   *
   * `COLLATE NOCASE` is the same order `tagsForTasks` gives a task, so a create's returned tag list
   * matches what a later `getTask` would answer.
   */
  async tagsNamed(names: readonly string[]): Promise<TaskTag[]> {
    if (!names.length) return []
    const marks = names.map((_, index) => `lower(?${index + 2})`).join(', ')
    const rows = await this.rows<TaskTagRow>(
      `SELECT id, name, color, created_at, updated_at FROM todos_tags
        WHERE user_id = ?1 AND lower(name) IN (${marks})
        ORDER BY name COLLATE NOCASE`,
      this.userId, ...names,
    )
    return rows.map((row) => toTaskTag(row, 0))
  }
}
