import { taskColorOrNull, taskIconOrNull } from '@shared/todos/model'
import { isValidId } from '../lib/id'

export const TODOS_BACKUP_VERSION = 1 as const

/** The task title ceiling the task route writes with, restated for the door that is not the route. */
export const MAX_TASK_TITLE_CHARS = 300
/** A repeat rule is a small JSON document; the app's own ceiling on skipped days keeps it far below this. */
export const MAX_REPEAT_RULE_CHARS = 4_096
/** The widest order a list or a step may hold. Positions are gaps a reader folds, not a count. */
export const MAX_POSITION = 1_000_000
/** A task's revision number: every write moves it, and a restore keeps the count the account got to. */
export const MAX_REV = 1_000_000_000

/** Ceilings on a restore. Above these the file is not one person's to-do list. */
export const MAX_TASKS = 50_000
export const MAX_ROWS_PER_TABLE = 500_000

/** The instants a file may name, and the day shape every day column holds. */
export const STAMP_MAX = Date.UTC(9999, 11, 31, 23, 59, 59)
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

/** The two kinds of history row the flow chart replays, as the store that writes them spells them. */
export const TASK_EVENT_KINDS = ['born', 'status'] as const

/** The account column: bound from the session in every statement, never read out of the file. */
export const TENANT_COLUMN = 'user_id'

/** A value the bind takes: what the column holds, or SQL NULL. */
export type BoundValue = string | number | null
/** A row the file cannot describe: it leaves, and the answer says which column said so. */
export const UNPLACABLE = Symbol('todos.backup.unplacable')
/**
 * A value that says the document is not this account's archive rather than merely untidy: an id the app
 * cannot make. References between the file's own rows are read by id, so one that was never an id makes
 * every row that names it meaningless, and the only honest answer is to refuse the whole restore before
 * it has written half of a task list.
 */
export const UNTRUSTED = Symbol('todos.backup.untrusted')
/** One reason, recorded without its count so a bad file cannot grow the answer without bound. */
export type Note = (reason: string) => void

export interface ColumnRule {
  readonly column: string
  /**
   * The value to bind, `null`, {@link UNPLACABLE} when the row cannot be described, or
   * {@link UNTRUSTED} when the file itself is not to be believed.
   */
  read: (value: unknown, note: Note) => BoundValue | typeof UNPLACABLE | typeof UNTRUSTED
}

export interface PreparedRow {
  [column: string]: BoundValue
}

export type IdSets = ReadonlyMap<string, ReadonlySet<string>>

export interface TodoTableSpec {
  /** What the summary and the reader are told this collection of rows is called. */
  readonly label: string
  /** The tables whose ids these rows name. They are written first and cleared last. */
  readonly dependsOn: readonly string[]
  /** The columns that make one row unique inside the account, and the order the export reads them in. */
  readonly key: readonly string[]
  /**
   * Columns the account holds only one of, spelled in the database's own words as a case-folded index.
   * A file that names two lists called `Work` is not restored twice: the database would refuse the
   * second row by breaking the batch it travels in, and everybody in that batch would lose their place.
   */
  readonly unique?: readonly string[]
  readonly ceiling: number
  readonly rules: readonly ColumnRule[]
  /**
   * One row once the ids it points at are known: a reference the file does not carry is nulled where the
   * column allows it, and the row leaves where it would otherwise be unreachable from every screen and
   * every later delete.
   */
  readonly place?: (row: PreparedRow, ids: IdSets, note: Note) => PreparedRow | null
  /** Rows the section does not export at all, in the database's own words. */
  readonly readFilter?: string
}

// ------------------------------------------------------------ column rules

export function idRule(column: string, options: { notNull?: boolean } = {}): ColumnRule {
  return {
    column,
    read: (value) => {
      if (value === null || value === undefined || value === '') return options.notNull ? UNPLACABLE : null
      // The repo's own guard, before the value reaches a statement: ids are how the file's rows point at
      // each other, and a value that was never one cannot be repaired without breaking that map.
      return isValidId(value) ? value : UNTRUSTED
    },
  }
}

/**
 * A text column, with the two ways it can be missing kept apart.
 *
 * `notNull` is the column's own promise: a description the reader left empty is a real value, and an
 * absent one in a hand-edited file is not. `nonEmpty` is the app's promise — a task, a list or a step
 * with nothing written on it is not a row any screen can offer, so it leaves rather than landing blank.
 */
export function textRule(
  column: string,
  max: number,
  options: { notNull?: boolean; nonEmpty?: boolean } = {},
): ColumnRule {
  return {
    column,
    read: (value, note) => {
      if (value === null || value === undefined) return options.notNull ? UNPLACABLE : null
      if (typeof value !== 'string') return UNPLACABLE
      // Control characters other than tab and line breaks are not text a reader wrote.
      const text = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
      if (options.nonEmpty && !text.trim()) return UNPLACABLE
      if (text.length > max) {
        note(`${column} longer than the app stores, cut to fit`)
        return text.slice(0, max)
      }
      return text
    },
  }
}

export function stampRule(column: string, options: { notNull?: boolean } = {}): ColumnRule {
  return {
    column,
    read: (value, note) => {
      if (value === null || value === undefined || value === '') {
        if (!options.notNull) return null
        note(`${column} named no instant, stamped with the restore's clock`)
        return Date.now()
      }
      const instant = Number(value)
      if (!Number.isSafeInteger(instant) || instant < 0 || instant > STAMP_MAX) {
        if (!options.notNull) return null
        note(`${column} named an instant the calendar cannot hold, stamped with the restore's clock`)
        return Date.now()
      }
      return instant
    },
  }
}

export function intRule(column: string, options: { min: number; max: number; notNull?: boolean }): ColumnRule {
  return {
    column,
    read: (value, note) => {
      const number = typeof value === 'number' || typeof value === 'string' ? Number(value) : Number.NaN
      if (!Number.isFinite(number)) {
        if (!options.notNull) return null
        note(`${column} was not a number, set to the smallest the app allows`)
        return options.min
      }
      const whole = Math.trunc(number)
      if (whole < options.min || whole > options.max) {
        note(`${column} was outside what the app allows, pulled back inside`)
        return Math.min(options.max, Math.max(options.min, whole))
      }
      return whole
    },
  }
}

/** A position a reader folded between two neighbours: REAL, because a gap can be halved for ever. */
export function realRule(column: string): ColumnRule {
  return {
    column,
    read: (value) => {
      const number = typeof value === 'number' || typeof value === 'string' ? Number(value) : Number.NaN
      return Number.isFinite(number) ? number : null
    },
  }
}

export function flagRule(column: string): ColumnRule {
  return { column, read: (value) => (truthy(value) ? 1 : 0) }
}

export function dayRule(column: string, options: { notNull?: boolean } = {}): ColumnRule {
  return {
    column,
    read: (value, note) => {
      if (value === null || value === undefined || value === '') {
        return options.notNull ? UNPLACABLE : null
      }
      if (typeof value === 'string' && DAY_RE.test(value) && isRealDay(value)) return value
      note(`${column} was not a calendar day`)
      return options.notNull ? UNPLACABLE : null
    },
  }
}

/**
 * A column that stores one of a fixed set of words.
 *
 * `fallback` is what the app's own default is, and a word outside the set comes back as it rather than
 * taking the row down with it: a status no view matches would hide a task the reader still owns, and a
 * restore is not allowed to lose a row over one adjective. The substitution is counted, because it is
 * still the file being wrong.
 */
export function wordRule(column: string, allowed: readonly string[], fallback: string | null): ColumnRule {
  return {
    column,
    read: (value, note) => {
      if (typeof value === 'string' && allowed.includes(value)) return value
      if (value === null || value === undefined || value === '') return fallback
      note(`${column} was a word the app does not know, restored as ${fallback ?? 'none'}`)
      return fallback
    },
  }
}

export function iconRule(column: string): ColumnRule {
  return {
    column,
    read: (value, note) => {
      const icon = taskIconOrNull(value)
      if (icon === null && value !== null && value !== undefined && value !== '') {
        note(`${column} was not an icon the app can show`)
      }
      return icon
    },
  }
}

export function colorRule(column: string): ColumnRule {
  return {
    column,
    read: (value, note) => {
      const color = taskColorOrNull(value)
      if (color === null && value !== null && value !== undefined && value !== '') {
        note(`${column} was not a colour of the palette`)
      }
      return color
    },
  }
}

/** A rule the app replays rather than a number it counts: read back as JSON or not at all. */
export function jsonRule(column: string, max: number): ColumnRule {
  return {
    column,
    read: (value, note) => {
      if (value === null || value === undefined || value === '') return null
      if (typeof value !== 'string' || value.length > max) {
        note(`${column} was not a rule the app can read`)
        return null
      }
      try {
        JSON.parse(value)
      } catch {
        // A repeat rule that will not parse is a rule the replay would stop at, which is what "none"
        // means to every reader of the column — and the count says the file had something else here.
        note(`${column} was not readable, restored as no rule`)
        return null
      }
      return value
    },
  }
}

export function truthy(value: unknown): boolean {
  if (typeof value === 'number') return value === 1
  if (typeof value === 'boolean') return value
  return ['1', 'true', 'yes'].includes(String(value ?? '').toLocaleLowerCase())
}

export function isRealDay(value: string): boolean {
  const [year, month, day] = value.split('-').map((part) => Number(part))
  if (!year || !month || !day) return false
  const probe = new Date(Date.UTC(year, month - 1, day))
  return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day
}

// ------------------------------------------------------------ the reference graph

/** A reference into a table the file does not carry: the column is nullable, so the row stays and the
 *  nesting flattens. An inbox task and a top-level list are both readable; a dangling one is not. */
export function flattenMissingParent(table: string, column: string, noun: string) {
  return (row: PreparedRow, ids: IdSets, note: Note): PreparedRow => {
    const value = row[column]
    if (typeof value === 'string' && !ids.get(table)?.has(value)) {
      note(`${column} named a ${noun} the file does not carry, restored at the top level`)
      row[column] = null
    }
    return row
  }
}

/**
 * The same flattening for a reference that points at the row itself.
 *
 * `flattenMissingParent` cannot see this one: the row's own id *is* in the file, so a task whose parent is
 * itself passes that check and lands in the account as a row nested inside itself — a tree a reader can
 * open forever. The same sentence covers both, because the repair is the same: put the row at the top.
 */
export function flattenSelfOrMissingParent(table: string, keyColumn: string, column: string, noun: string) {
  return (row: PreparedRow, ids: IdSets, note: Note): PreparedRow => {
    const value = row[column]
    if (typeof value !== 'string') return row
    if (value === row[keyColumn]) {
      note(`${column} named the ${noun} itself, restored at the top level`)
      row[column] = null
    } else if (!ids.get(table)?.has(value)) {
      note(`${column} named a ${noun} the file does not carry, restored at the top level`)
      row[column] = null
    }
    return row
  }
}

/** Two placement steps, run in order — the second sees what the first left. */
export function chainPlace(
  first: NonNullable<TodoTableSpec['place']>,
  second: NonNullable<TodoTableSpec['place']>,
): NonNullable<TodoTableSpec['place']> {
  return (row, ids, note) => {
    const placed = first(row, ids, note)
    return placed ? second(placed, ids, note) : null
  }
}

/**
 * A row whose parent the file does not carry is unreachable from every screen and every later delete, so
 * writing it would plant an orphan in the account instead of restoring a row. Every column the row names
 * is checked, because a link with one half missing means something a later read cannot undo: a tag no
 * task carries, or a blocker that can never be finished.
 */
export function requireParents(nouns: Readonly<Record<string, readonly [table: string, noun: string]>>) {
  return (row: PreparedRow, ids: IdSets, note: Note): PreparedRow | null => {
    for (const [column, [table, noun]] of Object.entries(nouns)) {
      const value = row[column]
      if (typeof value === 'string' && !ids.get(table)?.has(value)) {
        note(`left out: the ${noun} it names is not in the file`)
        return null
      }
    }
    return row
  }
}

// ------------------------------------------------------------ the section

/**
 * One entry per table the section carries, keyed by the schema module's own table name.
 *
 * `TODOS_REQUIRED_TABLES` is what decides which tables exist; this map is what decides how each one
 * travels. A table the schema declares and this map does not — and `EXCLUDED_TABLES` does not either —
 * fails `tests/todo-backup-archive.test.ts`, which is the point: the day the app grows a `todos_*` table,
 * the archive has to be told, out loud.
 */
