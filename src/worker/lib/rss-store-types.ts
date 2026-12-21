/** Shared row specs, record types and D1 parameter budgets for RSS storage. */
import { type RssLibrary } from '@shared/rss/model'

/** D1 binds at most 100 variables per statement; stay under it the way `routes/tags.ts` does. */
export const PARAM_BUDGET = 90
export const STATEMENT_BUDGET = 90

export type SqlValue = string | number | null

export interface RowSpec {
  table: string
  /** The written columns, in the order the values come. Primary key columns lead. */
  columns: readonly string[]
  /** The identifying columns, without `user_id`. */
  key: readonly string[]
  /** Replace rows rather than updating them in place; article inserts must not fire webhook triggers twice. */
  replace?: boolean
}

export const FEED_ROW: RowSpec = {
  table: 'rss_feed',
  columns: [
    'id', 'url', 'title', 'site_url', 'image_url', 'group_id', 'position', 'updated_at',
    'last_attempt_at', 'error', 'error_count', 'last_error_at', 'etag', 'last_modified',
    'paused', 'pinned', 'title_locked', 'read_before',
  ],
  key: ['id'],
}

export const GROUP_ROW: RowSpec = {
  table: 'rss_group',
  columns: ['id', 'parent_id', 'name', 'position', 'collapsed', 'icon', 'color', 'created_at', 'updated_at'],
  key: ['id'],
}

export const TAG_ROW: RowSpec = { table: 'rss_feed_tag', columns: ['feed_id', 'tag'], key: ['feed_id', 'tag'] }

export const MARK_ROW: RowSpec = { table: 'rss_mark', columns: ['kind', 'entry_id', 'value', 'at'], key: ['kind', 'entry_id'] }
export const ARTICLE_ROW: RowSpec = {
  table: 'rss_article',
  columns: ['entry_id', 'feed_id', 'title', 'link', 'author', 'published_ts', 'summary', 'content', 'content_released', 'image_url', 'audio_url', 'duration', 'episode', 'season', 'fetched_at'],
  key: ['entry_id'],
  replace: false,
}

export const STATE_ROW: RowSpec = { table: 'rss_state', columns: ['last_channel', 'saved_at'], key: [] }

export interface RssStored {
  savedAt: number
  library: RssLibrary | null
}

export interface Row { [column: string]: SqlValue }

export interface FeedRecord extends Row {
  id: string
  url: string
  title: string
  site_url: string
  image_url: string
  group_id: string
  position: number
  updated_at: number
  last_attempt_at: number
  error: string
  error_count: number
  last_error_at: number
  etag: string
  last_modified: string
  paused: number
  pinned: number
  title_locked: number
  read_before: number
}

export interface GroupRecord extends Row {
  id: string
  parent_id: string | null
  name: string
  position: number
  collapsed: number
  icon: string | null
  color: string | null
  created_at: number
  updated_at: number
}

export interface TagRecord extends Row { feed_id: string; tag: string }
export interface MarkRecord extends Row { kind: string; entry_id: string; value: string; at: number }
export interface StateRecord extends Row { last_channel: string; saved_at: number }

export interface LibraryRows {
  feeds: FeedRecord[]
  groups: GroupRecord[]
  tags: TagRecord[]
  marks: MarkRecord[]
  state: StateRecord | null
}

