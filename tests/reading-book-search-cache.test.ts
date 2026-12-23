// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { CHAPTER_TEXT_CACHE_LIMIT, chapterText } from '../src/client/features/reading/engine/book-search'
import type { EpubHandle } from '../src/client/features/reading/reader/useEpubHandle'

function fakeHandle(chapters: number) {
  const reads = new Map<string, number>()
  const handle = {
    pkg: {
      spine: Array.from({ length: chapters }, (_, at) => ({ item: { href: `chapter-${at}.xhtml` } })),
    },
    archive: {
      readText: vi.fn(async (href: string) => {
        reads.set(href, (reads.get(href) ?? 0) + 1)
        return `<p>${href}</p>`
      }),
    },
  }
  return { handle: handle as unknown as EpubHandle, readText: handle.archive.readText, reads }
}

describe('chapter text cache', () => {
  it('reuses recently read chapters without touching the archive again', async () => {
    const { handle, readText } = fakeHandle(3)
    expect(await chapterText(handle, 1)).toBe('chapter-1.xhtml')
    expect(await chapterText(handle, 1)).toBe('chapter-1.xhtml')
    expect(readText).toHaveBeenCalledTimes(1)
  })

  it('evicts the least recently used chapter once the window is full', async () => {
    const { handle, readText } = fakeHandle(CHAPTER_TEXT_CACHE_LIMIT + 2)
    for (let slot = 0; slot < CHAPTER_TEXT_CACHE_LIMIT; slot++) await chapterText(handle, slot)
    // Touch the oldest chapter so it survives the eviction that the next chapters trigger.
    await chapterText(handle, 0)
    await chapterText(handle, CHAPTER_TEXT_CACHE_LIMIT)
    await chapterText(handle, CHAPTER_TEXT_CACHE_LIMIT + 1)
    expect(readText).toHaveBeenCalledTimes(CHAPTER_TEXT_CACHE_LIMIT + 2)
    // Slot 0 was refreshed, so it is still cached; slot 1 was the oldest and was evicted.
    await chapterText(handle, 0)
    expect(readText).toHaveBeenCalledTimes(CHAPTER_TEXT_CACHE_LIMIT + 2)
    await chapterText(handle, 1)
    expect(readText).toHaveBeenCalledTimes(CHAPTER_TEXT_CACHE_LIMIT + 3)
  })
})