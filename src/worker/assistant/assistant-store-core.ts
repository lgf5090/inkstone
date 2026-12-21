/** Shared query builder, predicates and row decoders for AssistantStore. */
import { MAX_TURN_SCOPES, clipMusicClientEffect, clipSuggestionList, clipToolPayload, isMusicClientEffect, isNoteSourceId, isSourceUrl } from '@shared/assistant'
import type { AssistantSource, AssistantTurnScope, AssistantStatsReport, AssistantStatsDimension, PendingAction, ToolActivity } from '@shared/assistant'
import { ID_READ_BATCH } from '../db/writes'
import { parseStoredJson } from '../lib/json'
import { ACTION_STATUSES, type MemoryScope } from './assistant-store-constants'
export function bool(value: unknown): boolean {
  return value === 1 || value === true
}

export function num(value: unknown): number | null {
  if (value === null || value === undefined) return null
  const numeric = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(numeric) ? numeric : null
}

export function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : fallback
}

/**
 * A contains-pattern for LIKE, with the wildcards in the reader's own text escaped.
 *
 * The app's shared `likePattern` is a *prefix* pattern — right for a tag tree, wrong here: a memory
 * search for "live" would only find statements that begin with it, which silently disables the whole
 * conflict check for anything but the first word.
 *
 * D1 caps a LIKE/GLOB pattern at 50 bytes, including the two wildcards and any escape characters.
 * Truncation therefore happens by encoded bytes rather than character count, so a long Chinese term
 * cannot pass the local SQLite check and then fail the hosted database.
 */
export const LIKE_TERM_CEILING = 16_000

export const LIKE_PATTERN_ENCODER = new TextEncoder()

export function containsPattern(term: string): string {
  const escape = (value: string) => value.replace(/[\\%_]/g, (character) => `\\${character}`)
  let literal = ''
  for (const character of term.slice(0, LIKE_TERM_CEILING)) {
    const candidate = literal + character
    if (LIKE_PATTERN_ENCODER.encode(`%${escape(candidate)}%`).length > 50) break
    literal = candidate
  }
  return `%${escape(literal)}%`
}

/**
 * Where the previous page of a list stopped.
 *
 * Three fields because the list is ordered by all three: pinned rows first, then by recency, then by id
 * to break ties between turns written in the same millisecond. Search adds a relevance rank before recency.
 * A cursor that carried only the timestamp would either repeat or skip rows that share it.
 */
export interface ConversationCursor {
  pinned: number
  updatedAt: number
  id: string
  rank?: number
}

/** How many ids one delete statement may carry: the bind-variable ceiling, not SQLite's. */
export const ATTACHMENT_DELETE_BATCH = ID_READ_BATCH

/**
 * How long a notification's pointer may be.
 *
 * The column holds `<app>:<id>`, which is a couple of dozen characters in every shape written today; the
 * ceiling is there because the writer is a Worker that may be handed a string it did not build, and a
 * pointer that has been allowed to become a paragraph is no longer a pointer. Clamped on the way in rather
 * than refused, so one badly-formed pointer cannot cost the reader the notice it was carried with.
 */
export const NOTIFICATION_LINK_MAX_CHARS = 200

/** How much of a matched message the search row shows, on each side of the hit. */
export const SEARCH_SNIPPET_RADIUS = 40

/**
 * A short excerpt around the first hit, so a search row can be judged without opening the thread.
 *
 * Whitespace is collapsed first: a match inside a code block or a list would otherwise arrive as a strip
 * of newlines, and the reader would see the snippet machinery instead of their own words.
 */
export function searchSnippet(content: string, query: string): string {
  const text = content.replace(/\s+/g, ' ').trim()
  const needle = query.trim().toLowerCase()
  if (!needle) return text.slice(0, SEARCH_SNIPPET_RADIUS * 2)
  const at = text.toLowerCase().indexOf(needle)
  if (at < 0) return text.slice(0, SEARCH_SNIPPET_RADIUS * 2)
  const start = Math.max(0, at - SEARCH_SNIPPET_RADIUS)
  const end = Math.min(text.length, at + needle.length + SEARCH_SNIPPET_RADIUS)
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`
}

/**
 * A JSON column that may not be there at all.
 *
 * The parse itself belongs to `parseStoredJson`; what this adds is the row that predates the column,
 * where the value is null or a stray number rather than text. Every consumer below treats a
 * non-object as "nothing stored", so both failures read the same way.
 */
export function parseJson(value: unknown): unknown {
  return typeof value === 'string' ? parseStoredJson(value) : null
}

/**
 * Every statement this module runs must name its owner.
 *
 * Twenty-odd of these were written before the pattern held, and the ones that slipped were silent: an
 * unscoped `DELETE FROM chat_messages` wipes every account's history and no test that runs one
 * account would notice. Reading `user_id = ?1` out of the SQL text is a cheap always-on check at the
 * one place all statements pass through, so the next unscoped statement fails loudly at the call
 * rather than quietly corrupting a neighbour. The cron sweep in `dueAutomations` is the one deliberate
 * exception, and it goes straight to `db.prepare` for that reason.
 */
export const SCOPED_STATEMENT = /\buser_id = \?\d+/

export function assertScoped(sql: string): void {
  if (/^\s*INSERT/i.test(sql)) return
  if (SCOPED_STATEMENT.test(sql)) return
  throw new Error(`assistant statement without a tenant filter: ${sql.replace(/\s+/g, ' ').slice(0, 120)}`)
}

/**
 * Builds a WHERE list and its parameters together.
 *
 * The alternative — splicing `?N` numbers by hand — is how a tenant filter gets forgotten: the number
 * is right, the clause is in the wrong place, and every gate still passes. Here a value and its
 * placeholder are produced by one call, so a clause cannot exist without its bind.
 */
export class Query {
  readonly binds: unknown[] = []
  private readonly clauses: string[] = []

  constructor(userId: string) {
    this.binds.push(userId)
    this.clauses.push(`user_id = ?1`)
  }

  /** Adds a clause that references no parameter. */
  raw(clause: string): this {
    this.clauses.push(clause)
    return this
  }

  /** Adds `column = ?n` and returns nothing; the placeholder is already inside the clause. */
  eq(column: string, value: unknown): this {
    this.binds.push(value)
    this.clauses.push(`${column} = ?${this.binds.length}`)
    return this
  }

  /**
   * Adds `column IN (?, ?, …)`. The placeholders come out of the same call that supplies the values,
   * which is the whole point: a hand-numbered list is where a tenant filter goes missing.
   */
  inList(column: string, values: readonly unknown[]): this {
    if (!values.length) {
      this.clauses.push('1 = 0')
      return this
    }
    this.clauses.push(`${column} IN (${values.map((value) => this.add(value)).join(', ')})`)
    return this
  }

  /** Adds a clause the caller writes around the placeholder `add` returns. */
  add(value: unknown): string {
    this.binds.push(value)
    return `?${this.binds.length}`
  }

  or(clauses: string[]): this {
    this.clauses.push(`(${clauses.join(' OR ')})`)
    return this
  }

  get where(): string {
    return this.clauses.join(' AND ')
  }
}

/**
 * The predicate every read of `todos_tasks` that means "the reader's tasks" has to carry.
 *
 * Deleting a task stamps `deleted_at` instead of removing the row, so a query that forgets this
 * clause brings the task back into a listing, a badge, a statistic, a calendar or the reminder sweep.
 * The rule is stated once here and imported by the reads that live outside this module (`todos/stats`,
 * `todos/feeds`, `assistant/tasks`), rather than spelled again at each call: a bare `FROM todos_tasks`
 * anywhere in this repo is the bug this constant exists to prevent, and a reviewer should read it as
 * one. The trash list and the retention sweep are the only reads that ask for the opposite and use
 * `TASK_TRASHED_PREDICATE` instead.
 */
export const TASK_LIVE_PREDICATE = 'deleted_at IS NULL'

/** The same rule for a statement that gives `todos_tasks` an alias. */
export function taskLive(alias = 'todos_tasks'): string {
  return `${alias}.deleted_at IS NULL`
}

/** The opposite read: the rows the trash page lists and the retention sweep removes. */
export const TASK_TRASHED_PREDICATE = 'deleted_at IS NOT NULL'

/** The shelf part of the visibility rule, for a caller that names which side of it it wants. */
export function taskShelf(alias = 'todos_tasks', shelf: 'off' | 'on' | 'any'): string {
  if (shelf === 'any') return ''
  return ` AND ${alias}.archived_at IS ${shelf === 'on' ? 'NOT NULL' : 'NULL'}`
}

/** The list half of the rule, restated once so the three readings below cannot drift apart. */
export function taskListNotPutAway(alias = 'todos_tasks'): string {
  return `AND (${alias}.list_id IS NULL OR ${alias}.list_id NOT IN (
    SELECT id FROM todos_lists WHERE user_id = ?1 AND archived_at IS NOT NULL))`
}

/**
 * The visibility rule with the caller's own answer about the shelf.
 *
 * `off` is what every listing has always meant, `on` is the shelf itself, and `any` is for the one
 * surface whose job is to find a row by what it says rather than by where it is kept: a search that
 * could not reach a shelved task would answer "no such task" about work the reader only put aside.
 */
export function taskVisibleOnShelf(shelf: 'off' | 'on' | 'any', alias = 'todos_tasks'): string {
  return `${taskLive(alias)}${taskShelf(alias, shelf)} ${taskListNotPutAway(alias)}`
}

/**
 * The predicate that decides whether a task reaches a listing at all: live, not put away on the row,
 * and not filed in a list the reader has put away.
 *
 * A shelved list and a shelved row are the same kind of statement — the work still exists, it is simply
 * not in front of the reader — so both belong in one rule, stated once. Four surfaces used to spell
 * "which tasks may this reader see" for themselves: the row set (`taskFilter`), the badges
 * (`taskCounts`), the board's per-card numbers (`perList`) and the published calendar (`todos/feeds`).
 * Three of them forgot one half and one remembered it, which is how a sidebar could say 3 while the
 * board it labels drew 5. A fifth spelling of this rule in a view is the bug this constant exists to
 * prevent; a reviewer should read one as that.
 *
 * Statistics deliberately keep reading `TASK_LIVE_PREDICATE`: "how much did I do" is about the work,
 * not about which shelf holds it. The trash page and the retention sweep ask for the opposite with
 * `TASK_TRASHED_PREDICATE`.
 *
 * `NOT EXISTS` rather than a join because the four surfaces are shaped differently — one is a plain
 * `FROM todos_tasks`, two alias the table, one groups in SQL — and a correlated subquery reads the same
 * in all of them. It also keeps a task whose `list_id` points at nothing visible, exactly as the join
 * it replaces did: only a list that is actually archived hides a row.
 */
export function taskVisible(alias = 'todos_tasks'): string {
  return taskVisibleOnShelf('off', alias)
}

/** The same rule for a statement that names the table rather than aliasing it. */
export const TASK_VISIBLE_PREDICATE = taskVisible()

/**
 * How many expired rows one cron fire purges.
 *
 * A backlog is worked off over several ticks: the sweep is a maintenance job, and a deployment with
 * years of trash must not spend the whole fire deleting it. Two hundred rows is four bounded batches
 * per account represented in the page, which keeps one invocation inside the platform's budget.
 */
export const TODO_TRASH_PURGE_LIMIT = 200

export const DAY_MS = 24 * 60 * 60 * 1000

export const HOUR_MS = 3_600_000

/** An auto-refresh asks for the same four aggregates again and again; ten seconds is one refresh tick. */
export const STATS_CACHE_TTL_MS = 10_000

export const statsCache = new Map<string, { at: number, signature: string, report: AssistantStatsReport }>()

export const LOG_SORT_COLUMNS: Record<string, string> = {
  at: 'at',
  provider: 'provider_label',
  model: 'model_label',
  key: 'key_hint',
  operation: 'operation',
  status: 'ok',
  latency: 'COALESCE(latency_ms, -1)',
  tokens: '(input_tokens + output_tokens)',
  attempt: 'attempt',
}

export const STATS_GROUP_COLUMNS: Record<AssistantStatsDimension, string> = {
  provider: 'provider_id',
  key: 'key_id',
  model: `COALESCE(NULLIF(model_label, ''), model_id)`,
  operation: 'operation',
  status: 'CAST(ok AS TEXT)',
  day: `CAST((at / ${DAY_MS}) * ${DAY_MS} AS TEXT)`,
}

export function decodeAction(value: unknown): PendingAction | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (typeof raw.id !== 'string' || typeof raw.tool !== 'string') return null
  return {
    id: raw.id,
    tool: raw.tool,
    conversationId: typeof raw.conversationId === 'string' ? raw.conversationId : '',
    targetId: typeof raw.targetId === 'string' ? raw.targetId : '',
    targetLabel: typeof raw.targetLabel === 'string' ? raw.targetLabel.slice(0, 300) : '',
    status: pickEnum(raw.status, ACTION_STATUSES, 'pending'),
    error: typeof raw.error === 'string' ? raw.error.slice(0, 300) : null,
    createdAt: num(raw.createdAt) ?? 0,
    expiresAt: num(raw.expiresAt) ?? 0,
  }
}

/** A stored `tools` array may hold anything; an entry that is not a tool activity is dropped. */
/** A stored JSON string list, tolerant of the row that predates the column. */
export function decodeStringList(value: unknown): string[] {
  const parsed = parseJson(value)
  return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : []
}

/**
 * The pages a stored answer searched.
 *
 * Read the same forgiving way tools are: a row written by an older build, or a backup from one, simply
 * has no sources, and a malformed entry is dropped rather than failing the whole transcript read.
 */
export function decodeSources(value: unknown): AssistantSource[] {
  const parsed = parseJson(value)
  if (!Array.isArray(parsed)) return []
  const out: AssistantSource[] = []
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') continue
    const raw = entry as Record<string, unknown>
    const cited = typeof raw.cited === 'string' && raw.cited ? { cited: raw.cited.slice(0, 400) } : {}
    const title = typeof raw.title === 'string' && raw.title ? raw.title.slice(0, 300) : ''
    // A note is recognized by its id, and its url is rewritten rather than trusted: the stored path is
    // the app's own, and rebuilding it here is what makes an exported transcript open the right note
    // wherever it is read.
    if (raw.kind === 'note' && isNoteSourceId(raw.id)) {
      out.push({ url: `/n/${raw.id}`, title: title || raw.id, kind: 'note', id: raw.id, ...cited })
      continue
    }
    if (!isSourceUrl(raw.url)) continue
    out.push({
      url: raw.url.slice(0, 2000),
      title: title || raw.url.slice(0, 300),
      ...cited,
    })
  }
  return out.slice(0, 20)
}

/**
 * What a turn was allowed to read, as it was stored with the reader's own words.
 *
 * Forgiving in the same way as the rest of a transcript row: an older row has no scopes, and a name this
 * build cannot recognise is dropped rather than failing the thread. The name is capped because it is a
 * label in a chip, not a copy of the note.
 */
export function decodeScopes(value: unknown): AssistantTurnScope[] {
  const parsed = parseJson(value)
  if (!Array.isArray(parsed)) return []
  const out: AssistantTurnScope[] = []
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') continue
    const raw = entry as Record<string, unknown>
    if (raw.kind !== 'tag' && raw.kind !== 'folder' && raw.kind !== 'note') continue
    if (typeof raw.id !== 'string' || !raw.id || typeof raw.name !== 'string') continue
    out.push({ kind: raw.kind, id: raw.id.slice(0, 64), name: raw.name.slice(0, 200) })
  }
  return out.slice(0, MAX_TURN_SCOPES)
}

/**
 * The follow-up chips an answer volunteered, read back through the same clip the naming pass wrote them with.
 *
 * A row that predates the column, and a backup that names none, both come back `[]` and the transcript shows
 * no group at all — which is the honest reading, not an empty frame. The clip re-runs here because this column
 * is also what a restore hands back, and a file is trusted for nothing a live turn was held to.
 */
export function decodeSuggestions(value: unknown): string[] {
  return clipSuggestionList(parseJson(value))
}

export function decodeTools(value: unknown): ToolActivity[] {
  const parsed = parseJson(value)
  if (!Array.isArray(parsed)) return []
  const out: ToolActivity[] = []
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') continue
    const raw = entry as Record<string, unknown>
    if (typeof raw.id !== 'string' || typeof raw.name !== 'string') continue
    const approval = decodeAction(raw.approval)
    // A stored playback effect is decoded like every other JSON column: a row may come from an older
    // build or a backup file, so only a shape this client can run is kept.
    const effect = isMusicClientEffect(raw.effect) ? clipMusicClientEffect(raw.effect) : null
    out.push({
      id: raw.id,
      name: raw.name,
      ...(typeof raw.detail === 'string' ? { detail: raw.detail.slice(0, 300) } : {}),
      ...(typeof raw.args === 'string' ? { args: clipToolPayload(raw.args) } : {}),
      ...(typeof raw.result === 'string' ? { result: clipToolPayload(raw.result) } : {}),
      status: pickEnum(raw.status, ['running', 'success', 'error'] as const, 'success'),
      ...(raw.pruned === true ? { pruned: true } : {}),
      ...(typeof raw.error === 'string' ? { error: raw.error.slice(0, 300) } : {}),
      ...(approval ? { approval } : {}),
      ...(effect ? { effect } : {}),
    })
  }
  return out
}

export function applyMemoryScope(q: Query, scope: MemoryScope | undefined, column = 'project_id'): void {
  if (!scope) return
  if (scope.projectId) q.raw(`(${column} IS NULL OR ${column} = ${q.add(scope.projectId)})`)
  else q.raw(`${column} IS NULL`)
}
