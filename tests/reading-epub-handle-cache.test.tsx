// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { readBookBlob } = vi.hoisted(() => ({
  readBookBlob: vi.fn<(userId: string | null, bookId: string) => Promise<Blob | null>>(),
}))

vi.mock('../src/client/features/reading/store/library', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/features/reading/store/library')>()
  return { ...actual, readBookBlob }
})

import { clearEpubHandles, epubCacheKey, useEpubHandle } from '../src/client/features/reading/reader/useEpubHandle'
import type { BookRecord } from '../src/client/features/reading/types'
import { useSession } from '../src/client/store/session'
import { installTestGlobals } from '../src/client/lib/test-render'

let root: Root | null = null
const host = () => document.createElement('div')

beforeEach(() => {
  installTestGlobals()
  clearEpubHandles()
  readBookBlob.mockReset()
  readBookBlob.mockResolvedValue(null)
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
})

const book = { id: 'book-1', format: 'epub' } as BookRecord

describe('the parsed archive cache', () => {
  it('keys archives by account as well as book, because the id is shared across accounts', () => {
    expect(epubCacheKey('alice', 'book-1')).toBe('alice|book-1')
    expect(epubCacheKey('bob', 'book-1')).not.toBe(epubCacheKey('alice', 'book-1'))
    expect(epubCacheKey(null, 'book-1')).toBe('anon|book-1')
  })

  it('does not hand one account the archive another opened under the same book id', async () => {
    const element = host()
    root = createRoot(element)
    function Probe() {
      useEpubHandle(book)
      return null
    }
    await act(async () => {
      useSession.setState({ user: { id: 'alice' } as never })
      root!.render(createElement(Probe))
    })
    expect(readBookBlob).toHaveBeenLastCalledWith('alice', 'book-1')

    // A rejection is not cached either: switching account, or retrying the same book, opens afresh.
    await act(async () => {
      useSession.setState({ user: { id: 'bob' } as never })
    })
    expect(readBookBlob).toHaveBeenLastCalledWith('bob', 'book-1')
    expect(readBookBlob).toHaveBeenCalledTimes(2)
  })
})