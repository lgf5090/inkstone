/** Shared request guards, validation helpers and small utilities for the assistant route modules. */
import { type Context } from 'hono'
import { MAX_TOKEN_CEILING, ASSISTANT_TOOL_SPECS, MAX_TURN_SCOPES, MAX_TURN_TOOLS, type AssistantLogQuery, type AssistantTurnScope, LOG_MAX_PAGE_SIZE, LOG_QUERY_MAX_CHARS, LOG_RETENTION_MAX_DAYS, LOG_SORT_KEYS, type AssistantLogSortDir, type AssistantLogSortKey } from '@shared/assistant'
import { localDayBounds } from '@shared/assistant-time'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { forgetBalances } from '../assistant/balance'
import { isValidId } from '../lib/id'
import { isExternalToolName } from '../assistant/mcp-tools'
import { AssistantStore, type ConversationCursor } from '../assistant/store'
/** A context budget is the reader's own choice from the composer's slider; null means 'use the global limit'. */
/**
 * A per-model context budget in tokens.
 *
 * The ceiling is the hardware-sized one, not the composer's chip list: capping here at the largest chip
 * (262K) silently rewrote a 1M model's own window down to a quarter of what it is, and the reader had no
 * way to see it — the field showed the number they typed until the page was reloaded.
 */
export function contextBudgetValue(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number) || number <= 0) return null
  return Math.min(MAX_TOKEN_CEILING, Math.trunc(number))
}

/**
 * Hono types the request context as only what a middleware can see; workerd hands over the full
 * `ExecutionContext`, so the widening cast here is a type-level statement about the platform, not a
 * runtime one.
 */
export function executionContext(c: Context<AppBindings>): ExecutionContext {
  return c.executionCtx as unknown as ExecutionContext
}

export function store(c: Context<AppBindings>): AssistantStore {
  return new AssistantStore(c.env.DB, c.get('userId'), c.env)
}

/** A changed key ring makes every balance this isolate cached for that provider stale. */
export function forgetProviderBalances(c: Context<AppBindings>, providerId: string): void {
  forgetBalances(`${c.get('userId')}:${providerId}:`)
}

/** A skill field: trimmed and capped, and empty is allowed here because the pair is checked together. */
export function optionalSkillText(value: unknown, max: number): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw ApiError.badRequest('A text value is required.')
  return value.trim().slice(0, max)
}

/**
 * A field the reader may empty on purpose.
 *
 * Absent, `null` and `''` all mean the same thing here — "put it back to nothing" — because the editor
 * forms send the whole draft, including the boxes they never filled. Read one of those with `text` and the
 * answer is "This cannot be empty.", which refuses the request and every other field travelling with it.
 */
export function optionalTextAllowEmpty(value: unknown, max: number): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw ApiError.badRequest('A text value is required.')
  return value.trim().slice(0, max)
}

export function text(value: unknown, max: number, empty = 'This cannot be empty.'): string {
  if (typeof value !== 'string') throw ApiError.badRequest('A text value is required.')
  const trimmed = value.trim()
  if (!trimmed) throw ApiError.badRequest(empty)
  return trimmed.slice(0, max)
}

/**
 * The currency a model's price is written in, or `''` for a model that has not been priced.
 *
 * `''` is the column's default and the answer for every model until somebody reads a number off a pricing
 * page, so it is a value rather than a missing one; the store hands it back the same way and the editor
 * sends it in its draft. Nothing is substituted here — a currency invented for an unpriced model would put
 * a figure on the usage screen that nobody typed, under a sign nobody chose.
 */
export function currencyValue(value: unknown): string {
  if (value === undefined || value === null || value === '') return ''
  if (typeof value !== 'string') throw ApiError.badRequest('A currency code has to be text.')
  return value.trim().slice(0, 8).toUpperCase()
}

export function optionalText(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw ApiError.badRequest('A text value is required.')
  return value.trim().slice(0, max)
}

export function requiredId(value: unknown): string {
  if (!isValidId(value)) throw ApiError.notFound('Not found')
  return value
}

/**
 * Every log filter as a bounded value.
 *
 * A query string is reader input: an unparseable number is dropped rather than defaulted, because a
 * window that silently became "everything" is the one mistake a reader cannot see on the screen.
 */
export function requestLogQuery(c: Context<AppBindings>): AssistantLogQuery & { before?: number | null } {
  const raw = (name: string) => c.req.query(name)
  const short = (name: string, max: number): string | undefined => {
    const value = raw(name)
    return value ? value.trim().slice(0, max) : undefined
  }
  const number = (name: string, max: number): number | undefined => {
    const value = raw(name)
    if (!value) return undefined
    const parsed = Number(value)
    return Number.isFinite(parsed) && parsed >= 0 ? Math.min(Math.trunc(parsed), max) : undefined
  }
  const status = raw('status')
  const sortBy = raw('sortBy')
  const sortDir = raw('sortDir')
  return {
    ...(short('q', LOG_QUERY_MAX_CHARS) ? { q: short('q', LOG_QUERY_MAX_CHARS) } : {}),
    ...(short('providerId', 40) ? { providerId: short('providerId', 40) } : {}),
    ...(short('keyId', 40) ? { keyId: short('keyId', 40) } : {}),
    ...(short('model', 120) ? { model: short('model', 120) } : {}),
    ...(short('operation', 40) ? { operation: short('operation', 40) } : {}),
    ...(short('errorKind', 40) ? { errorKind: short('errorKind', 40) } : {}),
    ...(status === 'ok' ? { status: 'ok' as const } : status === 'failed' ? { status: 'failed' as const } : {}),
    ...(raw('starred') === '1' ? { starred: true } : {}),
    ...(number('from', Number.MAX_SAFE_INTEGER) !== undefined ? { from: number('from', Number.MAX_SAFE_INTEGER) } : {}),
    ...(number('to', Number.MAX_SAFE_INTEGER) !== undefined ? { to: number('to', Number.MAX_SAFE_INTEGER) } : {}),
    ...(number('sinceMs', LOG_RETENTION_MAX_DAYS * 86_400_000) !== undefined
      ? { sinceMs: number('sinceMs', LOG_RETENTION_MAX_DAYS * 86_400_000) } : {}),
    ...(number('minLatencyMs', 3_600_000) !== undefined ? { minLatencyMs: number('minLatencyMs', 3_600_000) } : {}),
    ...(number('minInputTokens', 10_000_000) !== undefined ? { minInputTokens: number('minInputTokens', 10_000_000) } : {}),
    ...(number('before', Number.MAX_SAFE_INTEGER) !== undefined ? { before: number('before', Number.MAX_SAFE_INTEGER) } : {}),
    ...(number('page', 100_000) !== undefined ? { page: Math.max(1, number('page', 100_000)!) } : {}),
    ...(number('limit', LOG_MAX_PAGE_SIZE) !== undefined ? { pageSize: Math.max(1, number('limit', LOG_MAX_PAGE_SIZE)!) } : {}),
    ...(number('pageSize', LOG_MAX_PAGE_SIZE) !== undefined ? { pageSize: Math.max(1, number('pageSize', LOG_MAX_PAGE_SIZE)!) } : {}),
    ...(raw('order') === 'asc' ? { order: 'asc' as const } : {}),
    ...(LOG_SORT_KEYS.includes(sortBy as AssistantLogSortKey) ? { sortBy: sortBy as AssistantLogSortKey } : {}),
    ...(sortDir === 'asc' || sortDir === 'desc' || sortDir === 'none' ? { sortDir: sortDir as AssistantLogSortDir } : {}),
  }
}

/** The end of the reader's local day, so "today" is theirs and not the server's. */
export function readerDayEnd(timezone: string): number {
  return localDayBounds(timezone).end
}

/**
 * A page boundary, encoded so the browser treats it as opaque.
 *
 * The client hands the string back verbatim. It is not a capability — every query below is scoped to the
 * reader — but it is the list's own position, and letting a caller compose one would only invite a
 * malformed tuple that the SQL would have to defend against.
 */
export function encodeListCursor(value: { pinned: boolean, updatedAt: number, id: string, matchRank?: number }): string {
  const rank = value.matchRank === undefined ? '' : `:${value.matchRank}`
  return btoa(`${value.pinned ? 1 : 0}:${value.updatedAt}:${value.id}${rank}`)
}

export function decodeListCursor(raw: string): ConversationCursor | null {
  try {
    const [pinned, updatedAt, id, rank] = atob(raw).split(':')
    if ((pinned !== '0' && pinned !== '1') || !/^\d{1,16}$/.test(updatedAt ?? '') || !isValidId(id ?? '')) return null
    if (rank !== undefined && !/^[0-3]$/.test(rank)) return null
    return { pinned: Number(pinned), updatedAt: Number(updatedAt), id: id!, ...(rank === undefined ? {} : { rank: Number(rank) }) }
  } catch {
    return null
  }
}

/** The same for a thread: the oldest message already on screen, and the page before it. */
export function encodeMessageCursor(message: { createdAt: number, id: string }): string {
  return btoa(`${message.createdAt}:${message.id}`)
}

export function decodeMessageCursor(raw: string): { createdAt: number, id: string } | null {
  try {
    const [createdAt, id] = atob(raw).split(':')
    if (!/^\d{1,16}$/.test(createdAt ?? '') || !isValidId(id ?? '')) return null
    return { createdAt: Number(createdAt), id: id! }
  } catch {
    return null
  }
}

/** A page size the caller asked for, kept between one row and the ceiling the query can afford. */
export function pageSize(raw: string | undefined, fallback: number, ceiling: number): number {
  const parsed = Number(raw ?? '')
  if (!Number.isFinite(parsed) || parsed < 1) return fallback
  return Math.min(Math.floor(parsed), ceiling)
}

/** The same pair for the shelf of kept answers: the last row a page showed, and what comes after it. */
export function encodeSavedCursor(row: { savedAt: number, id: string }): string {
  return btoa(`${row.savedAt}:${row.id}`)
}

export function decodeSavedCursor(raw: string): { savedAt: number, id: string } | null {
  try {
    const [savedAt, id] = atob(raw).split(':')
    if (!/^\d{1,16}$/.test(savedAt ?? '') || !isValidId(id ?? '')) return null
    return { savedAt: Number(savedAt), id: id! }
  } catch {
    return null
  }
}

/** A non-reversible fingerprint of the calling session; raw cookies and addresses stay out of the row. */
export async function auditContext(c: Context): Promise<{ sessionId: string, ip: string, userAgent: string }> {
  const fingerprint = async (value: string): Promise<string> => {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
    return [...new Uint8Array(bytes)].slice(0, 12).map((byte) => byte.toString(16).padStart(2, '0')).join('')
  }
  const address = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? ''
  return {
    sessionId: await fingerprint(c.req.header('cookie') ?? ''),
    ip: address ? await fingerprint(address) : '',
    userAgent: (c.req.header('user-agent') ?? '').slice(0, 200),
  }
}

/** One atomic throttle shared by the expensive entry points, counted per account and fixed window. */
export async function throttle(c: Context, scope: string, limit: number, windowMs: number): Promise<void> {
  if (!(await store(c).consumeRateLimit(scope, limit, windowMs))) {
    throw new ApiError(429, 'too_many_attempts', 'Too many requests. Please wait a moment.')
  }
}

/**
 * The two lists that narrow a turn, read the one way they are ever written: with the message, or saved
 * ahead of time on a skill that stands for a kind of message.
 *
 * A tool the assistant cannot call is not a request but a caller naming something the turn should not
 * reach, and an external tool is not in the built-in registry, so its namespaced shape is what says it is
 * real — the call itself is still refused later if the server turned out not to offer it.
 */
export function pinnedTools(value: unknown): string[] {
  const callable = new Set(ASSISTANT_TOOL_SPECS.map((spec) => spec.name))
  return Array.isArray(value)
    ? [...new Set(value.filter((name): name is string =>
      typeof name === 'string' && (callable.has(name) || isExternalToolName(name))))].slice(0, MAX_TURN_TOOLS)
    : []
}

/**
 * A pinned tag, folder or note: the id has to be one, and the label is only ever shown, never trusted.
 *
 * A note is included because the composer's own chips are notes as well as folders — the reader pointing
 * at one page. The runner re-reads every note id against this account before it reaches a tool, so a
 * shape-checked id here is not a promise that the note exists.
 */
export function pinnedScopes(value: unknown): AssistantTurnScope[] {
  return (Array.isArray(value) ? value : [])
    .map((entry): AssistantTurnScope | null => {
      if (typeof entry !== 'object' || entry === null) return null
      const record = entry as Record<string, unknown>
      if (record.kind !== 'tag' && record.kind !== 'folder' && record.kind !== 'note') return null
      if (typeof record.id !== 'string' || !isValidId(record.id)) return null
      return { kind: record.kind, id: record.id, name: typeof record.name === 'string' ? record.name.slice(0, 60) : '' }
    })
    .filter((entry): entry is AssistantTurnScope => entry !== null)
    .slice(0, MAX_TURN_SCOPES)
}
