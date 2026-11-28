import { describe, expect, it } from 'vitest'
import { emptyLibrary, newFeed, type RssEntry } from '@shared/rss/model'
import type { RssChannelView } from './store'
import { selectRssArticles } from './selection'

const feed = newFeed('f1', 'https://example.com/feed', 'Example', 0)
const entries: RssEntry[] = [
  { id: 'old', feedId: feed.id, title: 'Old unread', link: 'https://example.com/old', author: '', publishedTs: 100, summary: '', content: '', imageUrl: '', audioUrl: '' },
  { id: 'read', feedId: feed.id, title: 'Already read', link: 'https://example.com/read', author: '', publishedTs: 300, summary: '', content: '', imageUrl: '', audioUrl: '' },
  { id: 'video', feedId: feed.id, title: 'Video review', link: 'https://www.youtube.com/watch?v=abcdef12345', author: '', publishedTs: 400, summary: '', content: '', imageUrl: '', audioUrl: '' },
]
const view: RssChannelView = { entryId: '', filter: 'all', query: '', sort: 'newest', version: 'original', platform: 'all', listTop: 0, readerTop: 0 }

function library() {
  return { ...emptyLibrary(), feeds: [feed], readIds: ['read'] }
}

describe('RSS visible article selection', () => {
  it('applies unread watermarks before counting visible unread rows', () => {
    const value = { ...library(), feeds: [{ ...feed, readBefore: 200 }] }
    const selected = selectRssArticles(value, { [feed.id]: entries }, { kind: 'all' }, { ...view, filter: 'unread' })
    expect(selected.entries.map(entry => entry.id)).toEqual(['video'])
  })

  it('keeps platform filtering inside the same selection used by reader navigation', () => {
    const selected = selectRssArticles(library(), { [feed.id]: entries }, { kind: 'all' }, { ...view, platform: 'youtube' })
    expect(selected.entries.map(entry => entry.id)).toEqual(['video'])
    expect(selected.listed.map(entry => entry.id)).toEqual(['video', 'read', 'old'])
  })

  it('reports invalid advanced queries instead of turning them into an empty result', () => {
    const selected = selectRssArticles(library(), { [feed.id]: entries }, { kind: 'all' }, { ...view, query: 'after:not-a-date' })
    expect(selected.error).toBe('advanced')
    expect(selected.entries).toEqual([])
  })
})
