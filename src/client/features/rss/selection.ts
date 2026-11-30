import { compileQuery } from '../../lib/query-match'
import { filterByPlatform } from '@shared/rss/platform'
import { parseRssSearchQuery, rssEntryMatchesAdvancedQuery } from '@shared/rss/query'
import {
  channelEntries,
  isEntryRead,
  selectEntries,
  sortEntries,
  type RssChannel,
} from '@shared/rss/reading'
import type { RssEntry, RssLibrary } from '@shared/rss/model'
import { searchEntries } from './search'
import type { RssChannelView } from './store'

export interface RssArticleSelection {
  listed: RssEntry[]
  entries: RssEntry[]
  error: 'advanced' | 'query' | null
}

export function selectRssArticles(
  library: RssLibrary,
  articles: Record<string, RssEntry[]>,
  channel: RssChannel,
  view: RssChannelView,
): RssArticleSelection {
  const ordered = sortEntries(channelEntries({ library, articles }, channel), view.sort, library.feeds)
  const filtered = selectEntries(ordered, { filter: view.filter }, { library, articles })
  const advanced = parseRssSearchQuery(view.query)
  if (advanced.error) return { listed: [], entries: [], error: 'advanced' }
  const query = compileQuery(advanced.text)
  if (query.error) return { listed: [], entries: [], error: 'query' }
  const hasAdvanced = Boolean(advanced.author || advanced.after || advanced.before || advanced.mark || advanced.field !== 'any')
  let listed = filtered
  if (query.text || hasAdvanced) {
    const names = new Map(library.feeds.map(feed => [feed.id, feed.title]))
    const matches = query.text ? searchEntries(filtered, query, names) : filtered.map(entry => ({ entry, ranges: [] }))
    const read = new Set(library.readIds)
    const feeds = new Map(library.feeds.map(feed => [feed.id, feed]))
    for (const list of Object.values(articles)) {
      for (const entry of list) {
        if (isEntryRead(entry, read, feeds.get(entry.feedId)?.readBefore)) read.add(entry.id)
      }
    }
    const marks = {
      read,
      starred: new Set(library.favorites),
      later: new Set(library.readLater),
    }
    listed = matches
      .filter(item => rssEntryMatchesAdvancedQuery(item.entry, advanced, marks))
      .map(item => item.entry)
  }
  return { listed, entries: filterByPlatform(listed, view.platform), error: null }
}
