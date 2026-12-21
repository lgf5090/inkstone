import { TASK_PRIORITIES, TASK_STATUSES } from '@shared/assistant'
import {
  COUNTER_KINDS,
  MAX_COUNTER_DAY_AMOUNT,
  MAX_LIST_NAME_CHARS,
  MAX_STEP_TEXT_CHARS,
  MAX_TAG_NAME_CHARS,
  MAX_TASK_DESCRIPTION_CHARS,
  MAX_TIME_ESTIMATE_MS,
  FOCUS_RUN_KINDS,
  TIME_ENTRY_SOURCES,
} from '@shared/todos/model'
import { TODOS_REQUIRED_COLUMNS, TODOS_REQUIRED_TABLES } from './schema'
import {
  MAX_POSITION,
  MAX_REPEAT_RULE_CHARS,
  MAX_REV,
  MAX_TASK_TITLE_CHARS,
  MAX_TASKS,
  MAX_ROWS_PER_TABLE,
  STAMP_MAX,
  TENANT_COLUMN,
  TASK_EVENT_KINDS,
  chainPlace,
  colorRule,
  dayRule,
  flattenMissingParent,
  flattenSelfOrMissingParent,
  flagRule,
  iconRule,
  idRule,
  intRule,
  jsonRule,
  realRule,
  requireParents,
  stampRule,
  textRule,
  wordRule,
  type TodoTableSpec,
} from './todos-backup-rules'

export const TABLE_SPECS: Readonly<Record<string, TodoTableSpec>> = {
  todos_lists: {
    label: 'lists',
    dependsOn: [],
    key: ['id'],
    unique: ['name'],
    ceiling: MAX_ROWS_PER_TABLE,
    rules: [
      idRule('id', { notNull: true }),
      textRule('name', MAX_LIST_NAME_CHARS, { notNull: true, nonEmpty: true }),
      iconRule('icon'),
      colorRule('color'),
      intRule('position', { min: 0, max: MAX_POSITION, notNull: true }),
      stampRule('archived_at'),
      idRule('parent_id'),
      stampRule('created_at', { notNull: true }),
      stampRule('updated_at', { notNull: true }),
    ],
    place: flattenSelfOrMissingParent('todos_lists', 'id', 'parent_id', 'list'),
  },
  todos_tags: {
    label: 'tags',
    dependsOn: [],
    key: ['id'],
    unique: ['name'],
    ceiling: MAX_ROWS_PER_TABLE,
    rules: [
      idRule('id', { notNull: true }),
      textRule('name', MAX_TAG_NAME_CHARS, { notNull: true, nonEmpty: true }),
      colorRule('color'),
      stampRule('created_at', { notNull: true }),
      stampRule('updated_at', { notNull: true }),
    ],
  },
  todos_counters: {
    label: 'habits',
    dependsOn: [],
    key: ['id'],
    ceiling: MAX_ROWS_PER_TABLE,
    rules: [
      idRule('id', { notNull: true }),
      // A habit's name is written under the list name's ceiling by the route that creates it.
      textRule('title', MAX_LIST_NAME_CHARS, { notNull: true, nonEmpty: true }),
      wordRule('kind', COUNTER_KINDS, 'clicks'),
      iconRule('icon'),
      colorRule('color'),
      intRule('goal', { min: 0, max: MAX_COUNTER_DAY_AMOUNT }),
      stampRule('created_at', { notNull: true }),
      stampRule('updated_at', { notNull: true }),
    ],
  },
  todos_tasks: {
    label: 'tasks',
    dependsOn: ['todos_lists'],
    key: ['id'],
    ceiling: MAX_TASKS,
    rules: [
      idRule('id', { notNull: true }),
      textRule('title', MAX_TASK_TITLE_CHARS, { notNull: true, nonEmpty: true }),
      textRule('description', MAX_TASK_DESCRIPTION_CHARS, { notNull: true }),
      wordRule('status', TASK_STATUSES, 'todo'),
      wordRule('priority', TASK_PRIORITIES, 'medium'),
      intRule('matrix_important', { min: 0, max: 1 }),
      intRule('matrix_urgent', { min: 0, max: 1 }),
      realRule('position'),
      stampRule('due_at'),
      flagRule('due_all_day'),
      dayRule('due_on'),
      stampRule('start_at'),
      intRule('time_estimate_ms', { min: 0, max: MAX_TIME_ESTIMATE_MS }),
      stampRule('completed_at'),
      dayRule('completed_on'),
      dayRule('created_on'),
      idRule('project_id'),
      idRule('list_id'),
      idRule('parent_id'),
      iconRule('icon'),
      colorRule('color'),
      flagRule('starred'),
      jsonRule('repeat_rule', MAX_REPEAT_RULE_CHARS),
      idRule('spawned_next_id'),
      dayRule('planned_for'),
      idRule('note_id'),
      idRule('conversation_id'),
      stampRule('created_at', { notNull: true }),
      stampRule('updated_at', { notNull: true }),
      intRule('rev', { min: 1, max: MAX_REV, notNull: true }),
      stampRule('archived_at'),
      stampRule('deleted_at'),
    ],
    place: chainPlace(
      flattenMissingParent('todos_lists', 'list_id', 'list'),
      flattenSelfOrMissingParent('todos_tasks', 'id', 'parent_id', 'task'),
    ),
  },
  todos_reminders: {
    label: 'reminders',
    dependsOn: ['todos_tasks'],
    key: ['id'],
    ceiling: MAX_ROWS_PER_TABLE,
    rules: [
      idRule('id', { notNull: true }),
      idRule('task_id', { notNull: true }),
      stampRule('remind_at', { notNull: true }),
      // `fired_at` travels: a reminder the account already sent comes back already sent, or the next
      // sweep would hand the reader a pile of alarms they had years ago.
      stampRule('fired_at'),
      stampRule('created_at', { notNull: true }),
    ],
    place: requireParents({ task_id: ['todos_tasks', 'task'] }),
  },
  todos_task_events: {
    label: 'history rows',
    dependsOn: ['todos_tasks'],
    key: ['id'],
    ceiling: MAX_ROWS_PER_TABLE,
    rules: [
      idRule('id', { notNull: true }),
      idRule('task_id', { notNull: true }),
      stampRule('at', { notNull: true }),
      dayRule('on_day', { notNull: true }),
      wordRule('kind', TASK_EVENT_KINDS, 'status'),
      wordRule('from_status', TASK_STATUSES, null),
      wordRule('to_status', TASK_STATUSES, 'todo'),
    ],
    place: requireParents({ task_id: ['todos_tasks', 'task'] }),
  },
  todos_steps: {
    label: 'steps',
    dependsOn: ['todos_tasks'],
    key: ['id'],
    ceiling: MAX_ROWS_PER_TABLE,
    rules: [
      idRule('id', { notNull: true }),
      idRule('task_id', { notNull: true }),
      textRule('text', MAX_STEP_TEXT_CHARS, { notNull: true, nonEmpty: true }),
      flagRule('done'),
      intRule('position', { min: 0, max: MAX_POSITION, notNull: true }),
      stampRule('created_at', { notNull: true }),
    ],
    place: requireParents({ task_id: ['todos_tasks', 'task'] }),
  },
  todos_tag_links: {
    label: 'tag links',
    dependsOn: ['todos_tasks', 'todos_tags'],
    key: ['task_id', 'tag_id'],
    ceiling: MAX_ROWS_PER_TABLE,
    rules: [
      idRule('task_id', { notNull: true }),
      idRule('tag_id', { notNull: true }),
      stampRule('created_at', { notNull: true }),
    ],
    place: requireParents({ task_id: ['todos_tasks', 'task'], tag_id: ['todos_tags', 'tag'] }),
  },
  todos_task_links: {
    label: 'blocking links',
    dependsOn: ['todos_tasks'],
    key: ['task_id', 'depends_on_id'],
    ceiling: MAX_ROWS_PER_TABLE,
    rules: [
      idRule('task_id', { notNull: true }),
      idRule('depends_on_id', { notNull: true }),
      stampRule('created_at', { notNull: true }),
    ],
    // Both halves are checked: a task blocked by a row the file does not carry could never be finished,
    // and no later read could tell the reader why.
    place: requireParents({ task_id: ['todos_tasks', 'task'], depends_on_id: ['todos_tasks', 'blocker'] }),
  },
  todos_attachments: {
    label: 'task file links',
    dependsOn: ['todos_tasks'],
    key: ['task_id', 'attachment_id'],
    ceiling: MAX_ROWS_PER_TABLE,
    rules: [
      idRule('task_id', { notNull: true }),
      idRule('attachment_id', { notNull: true }),
      stampRule('created_at', { notNull: true }),
    ],
    place: requireParents({ task_id: ['todos_tasks', 'task'] }),
  },
  todos_time_entries: {
    label: 'ledger rows',
    dependsOn: ['todos_tasks'],
    key: ['id'],
    ceiling: MAX_ROWS_PER_TABLE,
    rules: [
      idRule('id', { notNull: true }),
      idRule('task_id', { notNull: true }),
      stampRule('start_at', { notNull: true }),
      // Not null, and the reason is the open row: an interval with no end would bill every minute
      // between the archive and the restore to the task it names.
      stampRule('end_at', { notNull: true }),
      dayRule('day', { notNull: true }),
      wordRule('source', TIME_ENTRY_SOURCES, 'timer'),
      stampRule('created_at', { notNull: true }),
      stampRule('updated_at', { notNull: true }),
    ],
    place: requireParents({ task_id: ['todos_tasks', 'task'] }),
    readFilter: 'end_at IS NOT NULL',
  },
  todos_focus_runs: {
    label: 'focus records',
    dependsOn: ['todos_tasks'],
    key: ['id'],
    ceiling: MAX_ROWS_PER_TABLE,
    rules: [
      idRule('id', { notNull: true }),
      // A break may name no task, so this reference is nullable like a task's parent.
      idRule('task_id'),
      wordRule('kind', FOCUS_RUN_KINDS, 'work'),
      stampRule('started_at', { notNull: true }),
      stampRule('ended_at', { notNull: true }),
      intRule('planned_ms', { min: 0, max: STAMP_MAX, notNull: true }),
      intRule('actual_ms', { min: 0, max: STAMP_MAX, notNull: true }),
      flagRule('completed'),
      dayRule('day', { notNull: true }),
      stampRule('created_at', { notNull: true }),
    ],
    // A record whose task the file does not carry still happened, so the reference is nulled rather
    // than the row being dropped; the break and cancelled blocks that name no task stay as well.
    place: (row, ids, note) => {
      const taskId = row.task_id
      if (typeof taskId === 'string' && !ids.get('todos_tasks')?.has(taskId)) {
        note('focus record kept without its task: the task is not in the file')
        return { ...row, task_id: null }
      }
      return row
    },
  },
  todos_counter_ticks: {
    label: 'habit days',
    dependsOn: ['todos_counters'],
    key: ['counter_id', 'day'],
    ceiling: MAX_ROWS_PER_TABLE,
    rules: [
      idRule('counter_id', { notNull: true }),
      dayRule('day', { notNull: true }),
      intRule('amount', { min: 0, max: MAX_COUNTER_DAY_AMOUNT, notNull: true }),
    ],
    place: requireParents({ counter_id: ['todos_counters', 'habit'] }),
  },
}

/** Tables the section refuses, each with the reason the module header and the archive README repeat. */
export const EXCLUDED_TABLES: Readonly<Record<string, string>> = {
  todos_feeds: 'a published feed address is a read grant over the whole task list, so it is re-published in Settings',
  todos_mail_tokens: 'the mail-to-task address is the write credential itself, so it is issued again in Settings',
  todos_mail_messages: 'a ledger of mail already delivered, which a restore neither replays nor prevents',
}

/**
 * Columns a carried table does not travel with, and why.
 *
 * The schema module's own `TODOS_REQUIRED_COLUMNS` decides which columns a table has, so a new column is
 * either given a rule above or named here; anything else fails the parity test rather than being dropped
 * from every archive in silence. `user_id` is not in this list because it is not a loss: it is bound from
 * the session in every statement, and a file that names a different one is refused.
 */
export const EXCLUDED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  todos_counters: ['running_since'],
}

// ------------------------------------------------------------ the API

export interface TodosBackupSummary {
  /** Rows the restore wrote, per carried table. */
  readonly rows: Readonly<Record<string, number>>
  /** Rows and values the file carried that the restore could not place, counted per reason. */
  readonly skipped: readonly string[]
}

/** The tables the section carries, in the order a restore writes them: parents before children. */
export function todosBackupCarriedTables(): readonly string[] {
  return CARRIED_TABLES
}

/** The tables the section refuses, with the reason for each. */
export function todosBackupExcludedTables(): Readonly<Record<string, string>> {
  return EXCLUDED_TABLES
}

/** The columns one carried table travels with, before the account column the file never holds. */
export function todosBackupCarriedColumns(table: string): readonly string[] {
  return carriedColumns(table)
}

/** The columns of a carried table the file never holds. */
export function todosBackupExcludedColumns(table: string): readonly string[] {
  return EXCLUDED_COLUMNS[table] ?? []
}

/**
 * The account's to-do data as JSON, or null when the account has none.
 *
 * Null rather than an empty document, exactly as the subscription section does it: an archive of a reader
 * who never opened the app should not grow a file that a restore then treats as "clear everything".
 */

export function specFor(table: string): TodoTableSpec {
  const spec = TABLE_SPECS[table]
  if (!spec) throw new Error(`The to-do backup has no plan for the table ${table}`)
  return spec
}

export const CARRIED_TABLES: readonly string[] = restoreOrder()
export const CARRIED_SET: ReadonlySet<string> = new Set(CARRIED_TABLES)
export const CARRIED_COLUMNS: ReadonlyMap<string, readonly string[]> = new Map(
  CARRIED_TABLES.map((table) => [table, planColumns(table)]),
)

/**
 * The columns one carried table travels with, in the order the schema module declares them.
 *
 * Judged when the module loads rather than only in the parity test: a column the schema declares and this
 * module neither carries nor refuses would otherwise be dropped out of every archive in silence — the same
 * failure the table list is built to make impossible, one level down. A rule for a column nothing declares
 * is refused in the same breath, because it would only be a statement that cannot be prepared.
 */
export function carriedColumns(table: string): readonly string[] {
  const columns = CARRIED_COLUMNS.get(table)
  if (!columns) throw new Error(`The to-do backup carries no columns for ${table}`)
  return columns
}

export function planColumns(table: string): readonly string[] {
  const spec = specFor(table)
  const declared = TODOS_REQUIRED_COLUMNS[table] ?? []
  if (declared.length === 0) throw new Error(`The to-do schema declares no columns for ${table}`)
  const rules = new Set(spec.rules.map((rule) => rule.column))
  const refused = new Set(EXCLUDED_COLUMNS[table] ?? [])
  for (const rule of spec.rules) {
    if (!declared.includes(rule.column)) {
      throw new Error(`The to-do backup plans ${table}.${rule.column}, which the schema does not declare`)
    }
  }
  const carried: string[] = []
  for (const column of declared) {
    if (column === TENANT_COLUMN) continue
    if (refused.has(column)) continue
    if (!rules.has(column)) throw new Error(`The to-do backup has no plan for ${table}.${column}`)
    carried.push(column)
  }
  return carried
}

export function restoreOrder(): string[] {
  const tables = TODOS_REQUIRED_TABLES.filter((table) => table in TABLE_SPECS)
  const wanted = new Set(tables)
  const emitted = new Set<string>()
  const ordered: string[] = []
  while (ordered.length < tables.length) {
    const next = tables.find(
      (table) => !emitted.has(table)
        && TABLE_SPECS[table]!.dependsOn.every((parent) => !wanted.has(parent) || emitted.has(parent)),
    )
    if (!next) {
      // Only a hand-edited plan can make a table wait for itself; the alternative is an archive that
      // restores in an order nobody can read.
      throw new Error(`The to-do backup's table references cannot be ordered: ${tables.join(', ')}`)
    }
    emitted.add(next)
    ordered.push(next)
  }
  return ordered
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function countNote(notes: Map<string, number>, reason: string): void {
  notes.set(reason, (notes.get(reason) ?? 0) + 1)
}
