import { MAX_BATCH_STATEMENTS } from '../db/writes'
import {
  TENANT_COLUMN,
  TODOS_BACKUP_VERSION,
  UNPLACABLE,
  UNTRUSTED,
  type BoundValue,
  type Note,
  type PreparedRow,
  type TodoTableSpec,
} from './todos-backup-rules'
import {
  CARRIED_SET,
  CARRIED_TABLES,
  carriedColumns,
  countNote,
  isRecord,
  specFor,
  type TodosBackupSummary,
} from './todos-backup-specs'

export async function readBackupTodos(db: D1Database, userId: string): Promise<string | null> {
  const tables: Record<string, Array<Record<string, unknown>>> = {}
  let total = 0
  for (const table of CARRIED_TABLES) {
    const spec = specFor(table)
    const columns = carriedColumns(table)
    const { results } = await db.prepare(
      `SELECT ${columns.join(', ')} FROM ${table} WHERE ${TENANT_COLUMN} = ?1`
      + (spec.readFilter ? ` AND ${spec.readFilter}` : '')
      + ` ORDER BY ${spec.key.join(', ')}`,
    ).bind(userId).all<Record<string, unknown>>()
    tables[table] = results
    total += results.length
  }
  if (total === 0) return null
  return JSON.stringify({
    version: TODOS_BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    tables,
  })
}

/**
 * Put a carried document back, replacing whatever the account has in these tables now.
 *
 * Replace rather than merge, because that is what "restore this backup" means and a merge would produce a
 * state that never existed at any moment — and because a restore that ran twice has to leave the same
 * rows, which only a replace can promise. The whole document is judged *before* anything is written: one
 * unreadable id or one row naming another account fails the restore as a whole rather than leaving the
 * account holding the first ninety per cent of a task list.
 */
export async function applyBackupTodos(
  db: D1Database,
  userId: string,
  carried: unknown,
): Promise<TodosBackupSummary> {
  const tables = parseDocument(carried)
  const notes = new Map<string, number>()
  const validated = new Map<string, PreparedRow[]>()
  const ids = new Map<string, Set<string>>()

  // First pass: judge every row and collect the ids the file really holds, in the order the references
  // are written in. Nothing is dropped for a missing parent yet, because a table's own rows are what its
  // children — and in the case of a list, itself — are checked against.
  for (const table of CARRIED_TABLES) {
    const spec = specFor(table)
    const note: Note = (reason) => countNote(notes, `${spec.label} - ${reason}`)
    const rows: PreparedRow[] = []
    const seen = new Set<string>()
    // Two lists of the same name, or two tags, would break the unique index the account keeps them apart
    // by — and a batch that breaks takes every row in its chunk with it. The second one leaves.
    const named = new Set<string>()
    for (const raw of fileRows(tables[table], spec, note)) {
      const row = readRow(spec, raw, userId, note)
      if (!row) continue
      const key = spec.key.map((column) => String(row[column] ?? '')).join('|')
      if (seen.has(key)) {
        note('repeated a row the file had already carried')
        continue
      }
      if (spec.unique) {
        const name = spec.unique.map((column) => String(row[column] ?? '').toLocaleLowerCase()).join('|')
        if (named.has(name)) {
          note(`repeated a ${spec.unique.join(' + ')} the account can hold only once`)
          continue
        }
        named.add(name)
      }
      seen.add(key)
      rows.push(row)
    }
    validated.set(table, rows)
    ids.set(table, heldIds(spec, rows))
  }

  for (const name of Object.keys(tables)) {
    if (!CARRIED_SET.has(name)) countNote(notes, `${name} names a table this build does not restore`)
  }

  // Second pass: place each row against the ids around it. A table another table names is never dropped
  // here — the ones that leave are leaves — so the sets the children were checked against stay true.
  const kept = new Map<string, PreparedRow[]>()
  for (const table of CARRIED_TABLES) {
    const spec = specFor(table)
    const note: Note = (reason) => countNote(notes, `${spec.label} - ${reason}`)
    const rows: PreparedRow[] = []
    for (const row of validated.get(table) ?? []) {
      const placed = spec.place ? spec.place(row, ids, note) : row
      if (placed) rows.push(placed)
    }
    kept.set(table, rows)
  }

  const statements: D1PreparedStatement[] = []
  for (const table of CARRIED_TABLES.toReversed()) {
    statements.push(db.prepare(`DELETE FROM ${table} WHERE ${TENANT_COLUMN} = ?1`).bind(userId))
  }
  // `todos_attachments` points outside the section, at the shared file hub. A link is written only where
  // the account still holds the file, because a link to a row nobody owns is unreachable by every screen
  // that reads it — and the count says how many the hub could not answer for.
  const linkRows = kept.get('todos_attachments') ?? []
  const heldFiles = linkRows.length > 0 ? await loadAttachmentIds(db, userId) : null
  const written: Record<string, number> = {}
  for (const table of CARRIED_TABLES) {
    const spec = specFor(table)
    const note: Note = (reason) => countNote(notes, `${spec.label} - ${reason}`)
    const columns = carriedColumns(table)
    const sql = `INSERT INTO ${table} (${[TENANT_COLUMN, ...columns].join(', ')})`
      + ` VALUES (${[TENANT_COLUMN, ...columns].map((_, index) => `?${index + 1}`).join(', ')})`
    let landed = 0
    for (const row of kept.get(table) ?? []) {
      if (table === 'todos_attachments' && !heldFiles?.has(String(row.attachment_id))) {
        note('left out: the account holds no such file')
        continue
      }
      // The account is the session's, never the file's: it is the value written here and the predicate on
      // every statement around it, so no row a file names can land in somebody else's shelves.
      const values: BoundValue[] = [userId, ...columns.map((column) => row[column] ?? null)]
      statements.push(db.prepare(sql).bind(...values))
      landed += 1
    }
    written[table] = landed
  }

  await batchInChunks(db, statements)
  return { rows: written, skipped: [...notes].map(([reason, total]) => `${total} ${reason}`) }
}

// ------------------------------------------------------------ reading a file

export function parseDocument(carried: unknown): Record<string, unknown> {
  const parsed = typeof carried === 'string' ? safeParse(carried) : carried
  if (!isRecord(parsed)) throw new Error('The backup contains no readable to-do data')
  if (parsed.version !== TODOS_BACKUP_VERSION) {
    throw new Error(`Unsupported to-do backup version: ${String(parsed.version)}`)
  }
  if (parsed.tables === undefined) return {}
  if (!isRecord(parsed.tables)) throw new Error("The backup's to-do tables are not a list of tables")
  return parsed.tables
}

/**
 * The rows one table's key holds, judged in bulk first.
 *
 * A ceiling is not a preference: past it the document is not one person's task list, and a restore that
 * tried would trade a transaction for a file nobody meant to send.
 */
export function fileRows(value: unknown, spec: TodoTableSpec, note: Note): Array<Record<string, unknown>> {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new Error(`The backup's ${spec.label} are not a list`)
  if (value.length > spec.ceiling) {
    throw new Error(`The backup carries ${value.length} ${spec.label}, over the ${spec.ceiling} limit`)
  }
  const rows = value.filter(isRecord)
  if (rows.length !== value.length) note('held an entry that is not a row at all')
  return rows
}

export function readRow(spec: TodoTableSpec, raw: Record<string, unknown>, userId: string, note: Note): PreparedRow | null {
  const account = raw[TENANT_COLUMN]
  if (account !== undefined && account !== null && account !== userId) {
    // The one thing a file may not be allowed to do is name whose row this is; the tenant column of
    // every statement comes from the session, and a file that disagrees is not this account's archive.
    throw new Error(`The backup carries a ${spec.label} row that belongs to another account`)
  }
  const row: PreparedRow = {}
  for (const rule of spec.rules) {
    const value = rule.read(raw[rule.column], note)
    if (value === UNTRUSTED) {
      throw new Error(`The backup carries a ${spec.label} row whose ${rule.column} is not one the app makes`)
    }
    if (value === UNPLACABLE) {
      note(`left out: ${rule.column} is not a value the app can store`)
      return null
    }
    row[rule.column] = value
  }
  return row
}

/** The ids of the rows that survived, in the shape the tables below them are checked against. */
export function heldIds(spec: TodoTableSpec, rows: readonly PreparedRow[]): Set<string> {
  const held = new Set<string>()
  // A single-column key is a table's own id, which is what the tables below it name. A composite key is
  // a relationship between two of them, and nothing references a relationship.
  if (spec.key.length !== 1) return held
  const column = spec.key[0]!
  for (const row of rows) {
    const value = row[column]
    if (typeof value === 'string') held.add(value)
  }
  return held
}

async function loadAttachmentIds(db: D1Database, userId: string): Promise<Set<string>> {
  const { results } = await db.prepare(
    `SELECT id FROM attachments WHERE user_id = ?1`,
  ).bind(userId).all<{ id: string }>()
  return new Set((results ?? []).map((row) => row.id))
}

export function safeParse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    // Null is the caller's "this archive holds nothing readable", which it already has to answer: the
    // whole document is judged before a single row is written.
    return null
  }
}

// ------------------------------------------------------------ writing them back

/** D1 refuses an oversized batch, and a decade of a busy account's history is a plausible archive. */
async function batchInChunks(db: D1Database, statements: D1PreparedStatement[]): Promise<void> {
  for (let offset = 0; offset < statements.length; offset += MAX_BATCH_STATEMENTS) {
    await db.batch(statements.slice(offset, offset + MAX_BATCH_STATEMENTS))
  }
}


/**
 * The carried tables, ordered by the references their rows declare.
 *
 * Derived from `TODOS_REQUIRED_TABLES` rather than written out again, so the archive cannot drift behind
 * the schema by forgetting a name: a table the schema declares and this module has no plan for lands in
 * neither list and fails the parity test. The tie-break is the schema's own declaration order, so the
 * result is the same on every boot and in every test.
 */
