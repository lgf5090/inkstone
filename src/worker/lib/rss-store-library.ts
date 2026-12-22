/** RSS library diffing, persistence, patch and lookup operations. */
import { parseRssLibrary, RSS_LIMITS, type RssFeed, type RssLibrary } from '@shared/rss/model'
import { type RssMarkKind } from '@shared/rss/marks'
import type { RssPatch } from '@shared/rss/patch'
import { SqlValue, RowSpec, FEED_ROW, GROUP_ROW, TAG_ROW, MARK_ROW, STATE_ROW, RssStored, LibraryRows } from './rss-store-types'
import { readLibraryRows, readRssEnvelope, rowsToLibrary } from './rss-store-rows'
import { RssStatement, upserts, deletes, runBatches, feedValues, groupValues, markValues, tagValues, normaliseStored, rowKey, storedValues, sameValue, isChanged } from './rss-store-write'

/**
 * The statements that turn what is stored into what the library says, touching nothing else.
 *
 * The account's state row comes last on purpose: it is the marker that says the rows are the truth,
 * so a write that dies half-way must leave the reader reading the old library rather than an empty
 * one. Rows the library no longer wants are deleted only after the new ones are in.
 */
export async function storeRssLibraryRows(
  db: D1Database,
  rows: LibraryRows,
  userId: string,
  library: RssLibrary,
  savedAt: number,
): Promise<RssWriteReport> {
  const { pending, written, deleted } = diffRows(rows, userId, library, savedAt)
  await runBatches(db, pending)
  return { statements: pending.length, rowsWritten: written, rowsDeleted: deleted, pending }
}

export function diffRows(
  rows: LibraryRows,
  userId: string,
  library: RssLibrary,
  savedAt: number,
): { pending: RssStatement[]; written: number; deleted: number } {
  const keepAt = new Map<string, number>()
  for (const mark of rows.marks) keepAt.set(`${mark.kind}|${mark.entry_id}`, mark.at)

  const statements: RssStatement[] = []
  let written = 0
  let deleted = 0
  const tables: [RowSpec, Record<string, unknown>[], SqlValue[][]][] = [
    [FEED_ROW, rows.feeds, library.feeds.map(feedValues)],
    [GROUP_ROW, rows.groups, library.groups.map(groupValues)],
    [TAG_ROW, rows.tags, tagValues(library)],
    [MARK_ROW, rows.marks, markValues(library, keepAt)],
  ]
  for (const [spec, existing, wanted] of tables) {
    const byKey = new Map<string, SqlValue[]>()
    for (const row of wanted) byKey.set(rowKey(spec, row), row)
    const present = new Set<string>()
    const touched: SqlValue[][] = []
    const gone: SqlValue[][] = []
    for (const row of existing) {
      const stored = storedValues(spec, row)
      const key = rowKey(spec, stored)
      present.add(key)
      const match = byKey.get(key)
      if (!match) gone.push(spec.key.map(column => stored[spec.columns.indexOf(column)]))
      else if (isChanged(spec, row, match)) touched.push(match)
    }
    for (const [key, row] of byKey) {
      if (!present.has(key)) touched.push(row)
    }
    written += touched.length
    deleted += gone.length
    statements.push(...upserts(spec, userId, touched), ...deletes(spec, userId, gone))
  }

  const state: SqlValue[] = [library.lastChannel, savedAt]
  const storedState = rows.state
  const stateChanged = !storedState
    || !sameValue(normaliseStored(storedState.last_channel), state[0])
    || !sameValue(normaliseStored(storedState.saved_at), state[1])
  if (stateChanged) {
    written += 1
    statements.push(...upserts(STATE_ROW, userId, [state]))
  }
  return { pending: statements, written, deleted }
}

/**
 * What a write amounted to: the statements themselves, and how much of the library they move.
 *
 * A save that re-orders a list reports zero rows written, which is the point of diffing rather than
 * rewriting. `statements` is the count of D1 round trips the write needs.
 */
export interface RssWriteReport {
  statements: number
  rowsWritten: number
  rowsDeleted: number
  pending: RssStatement[]
}

/** Store a whole library. Every row it does not change is left alone. */
export async function storeRssLibrary(
  db: D1Database,
  userId: string,
  library: RssLibrary,
  savedAt: number,
): Promise<RssWriteReport> {
  return storeRssLibraryRows(db, await readLibraryRows(db, userId), userId, library, savedAt)
}

export type RssRowPatch = Omit<RssPatch, 'feeds'> & { feeds: { upsert: RssFeed[], remove: string[] } }

export const MARK_CEILINGS: Record<RssMarkKind, number> = {
  read: RSS_LIMITS.readIds,
  star: RSS_LIMITS.favorites,
  later: RSS_LIMITS.readLater,
  hidden: RSS_LIMITS.hiddenIds,
  opened: RSS_LIMITS.openedRecords,
  note: RSS_LIMITS.savedNotes,
  copy: RSS_LIMITS.savedNotes,
}

/** Validate a marks-only change set with counts and touched keys, without reading every feed and mark. */
export async function rssMarkPatchFits(db: D1Database, userId: string, patch: RssPatch): Promise<boolean> {
  const state = await db.prepare('SELECT 1 FROM rss_state WHERE user_id = ?1').bind(userId).first()
  if (!state) await loadRssLibrary(db, userId)
  const counts = await db.prepare('SELECT kind, COUNT(*) AS count FROM rss_mark WHERE user_id = ?1 GROUP BY kind').bind(userId).all<{ kind: RssMarkKind, count: number }>()
  const current = new Map<RssMarkKind, number>(counts.results.map(row => [row.kind, Number(row.count)]))
  const touched = new Map<string, { remove: boolean, upsert: boolean }>()
  for (const row of patch.marks.remove) touched.set(`${row.kind}\u0000${row.entryId}`, { remove: true, upsert: false })
  for (const row of patch.marks.upsert) touched.set(`${row.kind}\u0000${row.entryId}`, { remove: false, upsert: true })
  const ids = [...new Set([...patch.marks.remove, ...patch.marks.upsert].map(row => row.entryId))]
  const existing = new Set<string>()
  for (let offset = 0; offset < ids.length; offset += 80) {
    const chunk = ids.slice(offset, offset + 80)
    const placeholders = chunk.map((_, index) => `?${index + 2}`).join(',')
    const rows = await db.prepare(`SELECT kind, entry_id FROM rss_mark WHERE user_id = ?1 AND entry_id IN (${placeholders})`)
      .bind(userId, ...chunk).all<{ kind: RssMarkKind, entry_id: string }>()
    for (const row of rows.results) existing.add(`${row.kind}\u0000${row.entry_id}`)
  }
  const projected = new Map(current)
  for (const [key, change] of touched) {
    const kind = key.slice(0, key.indexOf('\u0000')) as RssMarkKind
    const before = existing.has(key) ? 1 : 0
    const after = change.upsert ? 1 : 0
    projected.set(kind, (projected.get(kind) ?? 0) + after - before)
  }
  for (const [kind, count] of projected) {
    if (count > MARK_CEILINGS[kind]) return false
  }
  const savedNotes = (projected.get('note') ?? 0) + (projected.get('copy') ?? 0)
  return savedNotes <= RSS_LIMITS.savedNotes
}

/** Apply only the rows a change set names, so concurrent devices cannot delete each other's additions. */
export async function storeRssPatch(
  db: D1Database,
  userId: string,
  patch: RssRowPatch,
  savedAt: number,
): Promise<{ rows: number }> {
  const statements = [
    ...upserts(GROUP_ROW, userId, patch.groups.upsert.map(groupValues)),
    ...upserts(FEED_ROW, userId, patch.feeds.upsert.map(feedValues)),
    ...deletes(TAG_ROW, userId, patch.tags.remove.map(key => [key.feedId, key.tag])),
    ...upserts(TAG_ROW, userId, patch.tags.upsert.map(key => [key.feedId, key.tag])),
    ...deletes(FEED_ROW, userId, patch.feeds.remove.map(id => [id])),
    ...patch.feeds.remove.map(id => ({ sql: 'DELETE FROM rss_feed_tag WHERE user_id = ?1 AND feed_id = ?2', params: [userId, id] })),
    ...patch.feeds.remove.map(id => ({ sql: 'DELETE FROM rss_article WHERE user_id = ?1 AND feed_id = ?2', params: [userId, id] })),
    ...deletes(GROUP_ROW, userId, patch.groups.remove.map(id => [id])),
    ...deletes(MARK_ROW, userId, patch.marks.remove.map(row => [row.kind, row.entryId])),
    ...upserts(MARK_ROW, userId, patch.marks.upsert.map(row => [row.kind, row.entryId, row.value, row.at])),
    ...(patch.state ? upserts(STATE_ROW, userId, [[patch.state.lastChannel, savedAt]]) : [
      { sql: 'UPDATE rss_state SET saved_at = ?1 WHERE user_id = ?2', params: [savedAt, userId] },
      { sql: 'INSERT OR IGNORE INTO rss_state (user_id, last_channel, saved_at) VALUES (?1, ?, ?2)', params: [userId, savedAt] },
    ]),
  ]
  await runBatches(db, statements)
  const rows = patch.groups.upsert.length + patch.feeds.upsert.length
    + patch.tags.remove.length + patch.tags.upsert.length
    + patch.feeds.remove.length + patch.groups.remove.length
    + patch.marks.remove.length + patch.marks.upsert.length
    + 1
  return { rows }
}

/**
 * What the account has stored, reading the legacy column once and splitting it on the way out.
 *
 * The split is the whole migration: there is no cron over every account, and a reader who never
 * opens the app again never needs their marks moved. An account with neither rows nor a legacy
 * column has nothing, which is a different answer from an account that has empty rows.
 */
export async function loadRssLibrary(db: D1Database, userId: string): Promise<RssStored> {
  const rows = await readLibraryRows(db, userId)
  const stored = rowsToLibrary(rows)
  if (stored) return { savedAt: rows.state?.saved_at ?? 0, library: stored }

  const user = await db.prepare('SELECT rss FROM users WHERE id = ?1').bind(userId).first<{ rss: string | null }>()
  const raw = user?.rss ?? null
  if (!raw) return { savedAt: 0, library: null }

  const envelope = readRssEnvelope(raw)
  if (!envelope) throw new Error('Stored RSS library is unreadable; legacy data was left untouched')
  const parsed = parseRssLibrary(envelope.library)
  if (!parsed.data || parsed.dropped > 0 || parsed.truncated) {
    throw new Error('Stored RSS library could not be migrated without losing data')
  }
  const library = parsed.data
  const savedAt = envelope.savedAt
  await runBatches(db, diffRows(rows, userId, library, savedAt).pending)
  await db.prepare('UPDATE users SET rss = NULL WHERE id = ?1').bind(userId).run()
  return { savedAt, library }
}


/**
 * Whether the account the session names still has its row.
 *
 * The library writes in this module are addressed by account id, so an account deleted between the
 * session read and this request would otherwise have its rows written into a row that is already
 * gone. The route asks here rather than inlining the probe, because the same `users` row this module
 * already reads (the legacy `rss` column of `loadRssLibrary`) is what answers the question.
 */
export async function accountExists(db: D1Database, userId: string): Promise<boolean> {
  const account = await db.prepare('SELECT id FROM users WHERE id = ?1').bind(userId).first()
  return account !== null
}

/** The common migrated-account check for a reading upload: one feed row, not the whole library. */
export async function rssFeedExists(db: D1Database, userId: string, feedId: string): Promise<boolean> {
  const feed = await db.prepare('SELECT 1 FROM rss_feed WHERE user_id = ?1 AND id = ?2').bind(userId, feedId).first()
  if (feed) return true
  const state = await db.prepare('SELECT 1 FROM rss_state WHERE user_id = ?1').bind(userId).first()
  if (state) return false
  // No state row means either a new account or a legacy library that still needs its one-time split.
  const stored = await loadRssLibrary(db, userId)
  return Boolean(stored.library?.feeds.some(item => item.id === feedId))
}
