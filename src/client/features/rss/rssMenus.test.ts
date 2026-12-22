import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { emptyLibrary, newFeed, type RssEntry } from '@shared/rss/model'
import { initI18n, t } from '../../lib/i18n'
import { useRss } from './store'
import { entryMenuItems } from './rssMenus'

const feed = { ...newFeed('f1', 'https://example.com/feed.xml', 'Example', 0), readBefore: Date.UTC(2025, 8, 1) }
const entry: RssEntry = {
  id: 'e1', feedId: 'f1', title: 'Older article', link: 'https://example.com/1', author: '',
  publishedTs: Date.UTC(2025, 7, 1), summary: '', content: '', imageUrl: '', audioUrl: '',
}
const newer: RssEntry = { ...entry, id: 'e2', title: 'Newer article', publishedTs: Date.UTC(2025, 8, 2) }

beforeAll(async () => {
  await initI18n()
})

afterEach(() => {
  useRss.getState().reset()
})

describe('entryMenuItems', () => {
  it('treats articles below the feed read watermark as read', () => {
    const library = { ...emptyLibrary(), feeds: [feed] }
    useRss.setState({ library })
    const older = entryMenuItems(entry, library, { onOpen: vi.fn() })
    expect(older.find(item => item.id === 'read')?.label).toBe(t('rss.mark_unread'))
    const fresh = entryMenuItems(newer, library, { onOpen: vi.fn() })
    expect(fresh.find(item => item.id === 'read')?.label).toBe(t('rss.mark_read'))
  })
})