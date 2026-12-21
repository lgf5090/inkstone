/** Row hydration and legacy envelope decoding for the RSS library store. */
import { emptyLibrary, parseRssLibrary, type RssFeed, type RssGroup, type RssLibrary } from '@shared/rss/model'
import { marksIntoLibrary, type RssMarkKind } from '@shared/rss/marks'
import { FeedRecord, GroupRecord, TagRecord, MarkRecord, StateRecord, LibraryRows } from './rss-store-types'

export function readLibraryRows(db: D1Database, userId: string): Promise<LibraryRows> {
  const statements = [
    ['rss_feed', ' ORDER BY position ASC, id ASC'],
    ['rss_group', ' ORDER BY position ASC, id ASC'],
    ['rss_feed_tag', ' ORDER BY feed_id ASC, tag ASC'],
    ['rss_mark', ' ORDER BY kind ASC, at DESC, entry_id ASC'],
    ['rss_state', ''],
  ] as const
  return db.batch(
    statements.map(([table, order]) => db.prepare(`SELECT * FROM ${table} WHERE user_id = ?1${order}`).bind(userId)),
  ).then(([feeds, groups, tags, marks, state]) => ({
    feeds: (feeds.results ?? []) as unknown as FeedRecord[],
    groups: (groups.results ?? []) as unknown as GroupRecord[],
    tags: (tags.results ?? []) as unknown as TagRecord[],
    marks: (marks.results ?? []) as unknown as MarkRecord[],
    state: ((state.results ?? []) as unknown as StateRecord[])[0] ?? null,
  }))
}

/** What the old column held: the library plus the instant it was accepted, in an envelope. */
export interface RssEnvelope {
  savedAt: number
  version: number
  library: unknown
}

export function readRssEnvelope(raw: string | null | undefined): RssEnvelope | null {
  if (typeof raw !== 'string' || !raw) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  }
  catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const value = parsed as { savedAt?: unknown; version?: unknown; library?: unknown }
  if (typeof value.savedAt !== 'number' || !Number.isFinite(value.savedAt)) return null
  if (!value.library || typeof value.library !== 'object') return null
  return {
    savedAt: Math.trunc(value.savedAt),
    version: typeof value.version === 'number' ? Math.trunc(value.version) : 0,
    library: value.library,
  }
}

export function feedFromRow(row: FeedRecord, tags: string[]): RssFeed {
  return {
    id: String(row.id ?? ''),
    url: String(row.url ?? ''),
    title: String(row.title ?? ''),
    siteUrl: String(row.site_url ?? ''),
    imageUrl: String(row.image_url ?? ''),
    groupId: String(row.group_id ?? ''),
    tags,
    order: Number(row.position ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
    lastAttemptAt: Number(row.last_attempt_at ?? 0),
    error: String(row.error ?? ''),
    errorCount: Number(row.error_count ?? 0),
    lastErrorAt: Number(row.last_error_at ?? 0),
    etag: String(row.etag ?? ''),
    lastModified: String(row.last_modified ?? ''),
    paused: Number(row.paused) === 1,
    pinned: Number(row.pinned) === 1,
    titleLocked: Number(row.title_locked) === 1,
    readBefore: Number(row.read_before ?? 0),
  }
}

export function groupFromRow(row: GroupRecord): RssGroup {
  return {
    id: String(row.id ?? ''),
    parentId: row.parent_id === null || row.parent_id === undefined ? null : String(row.parent_id),
    name: String(row.name ?? ''),
    icon: row.icon ? String(row.icon) : null,
    color: row.color ? String(row.color) : null,
    position: Number(row.position ?? 0),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
    collapsed: Number(row.collapsed) === 1,
  }
}

/**
 * The stored rows, in the shape `parseRssLibrary` expects.
 *
 * The re-assembled object goes back through the whitelist rather than being built straight into a
 * library, so a half-written row set reads exactly like a half-written blob would: the ceilings, the
 * folder-link repair and the canonical-address dedupe cannot be bypassed by whoever wrote the rows.
 */
export function rowsToLibrary(rows: LibraryRows): RssLibrary | null {
  if (!rows.state) return null
  const tagsByFeed = new Map<string, string[]>()
  for (const tag of rows.tags) {
    const list = tagsByFeed.get(tag.feed_id)
    if (list) list.push(tag.tag)
    else tagsByFeed.set(tag.feed_id, [tag.tag])
  }
  const marks = rows.marks.map(mark => ({
    kind: mark.kind as RssMarkKind,
    entryId: mark.entry_id,
    value: mark.value,
    at: mark.at,
  }))
  const parsed = parseRssLibrary(marksIntoLibrary(marks, {
    ...emptyLibrary(),
    feeds: rows.feeds.map(feed => feedFromRow(feed, tagsByFeed.get(feed.id) ?? [])),
    groups: rows.groups.map(groupFromRow),
    lastChannel: rows.state.last_channel,
  }))
  if (!parsed.data || parsed.dropped > 0 || parsed.truncated) {
    throw new Error('Stored RSS library could not be read without losing data')
  }
  return parsed.data
}
