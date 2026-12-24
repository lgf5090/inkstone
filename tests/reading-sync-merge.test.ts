import { describe, expect, it } from 'vitest'
import { emptyDeletions, libraryFingerprint, mergeRemoteLibrary, tombstonePayload, type LibraryData } from '../src/client/features/reading/sync-merge'
import type { BookRecord, Highlight } from '../src/client/features/reading/types'

function book(id: string, updatedAt: number): BookRecord {
  return { id, format: 'epub', title: id, author: '', language: '', publisher: '', filename: `${id}.epub`, size: 1, addedAt: 1, updatedAt, unitCount: 1, coverPath: null, toc: [] }
}

function mark(id: string, updatedAt: number): Highlight {
  return { id, bookId: 'b1', chapter: 0, start: 0, end: 1, color: 'yellow', quote: id, prefix: '', suffix: '', comment: '', createdAt: updatedAt, updatedAt }
}

function data(over: Partial<LibraryData> = {}): LibraryData {
  return {
    books: [book('b1', 10)], progress: {}, highlights: {}, marks: {}, stats: {},
    notes: { byBook: {}, updatedAt: {}, vocabulary: null, vocabularyUpdatedAt: null },
    groups: [], deleted: emptyDeletions(), ...over,
  }
}

describe('mergeRemoteLibrary', () => {
  it('keeps both devices highlights and rejects an older progress snapshot', () => {
    const local = data({
      progress: { b1: { bookId: 'b1', position: { kind: 'epub', chapter: 0, offset: 20 }, fraction: 0.4, updatedAt: 40, finishedAt: null } },
      highlights: { b1: [mark('mine', 20)] },
    })
    const remote = data({
      progress: { b1: { bookId: 'b1', position: { kind: 'epub', chapter: 0, offset: 5 }, fraction: 0.1, updatedAt: 30, finishedAt: null } },
      highlights: { b1: [mark('theirs', 25)] },
    })
    const merged = mergeRemoteLibrary(local, remote)
    expect(merged.highlights.b1?.map((one) => one.id).sort()).toEqual(['mine', 'theirs'])
    expect(merged.progress.b1?.position).toEqual({ kind: 'epub', chapter: 0, offset: 20 })
  })

  it('applies a newer tombstone but keeps a newer local edit', () => {
    const local = data({ highlights: { b1: [mark('keep', 50), mark('remove', 20)] } })
    const remote = data()
    remote.deleted.highlights = [
      { id: 'remove', bookId: 'b1', updatedAt: 40 },
      { id: 'keep', bookId: 'b1', updatedAt: 30 },
    ]
    const merged = mergeRemoteLibrary(local, remote)
    expect(merged.highlights.b1?.map((one) => one.id)).toEqual(['keep'])
    expect(merged.deleted.highlights.map((one) => one.id)).toEqual(['remove'])
  })

  it('cascades a book tombstone into children and groups', () => {
    const local = data({
      highlights: { b1: [mark('h1', 20)] },
      marks: { b1: [{ id: 'm1', bookId: 'b1', label: 'mark', position: { kind: 'fixed', page: 1 }, createdAt: 20, updatedAt: 20 }] },
      progress: { b1: { bookId: 'b1', position: null, fraction: 0.2, updatedAt: 20, finishedAt: null } },
      groups: [{ id: 'g1', name: 'Reading', bookIds: ['b1'], createdAt: 1, updatedAt: 1 }],
    })
    const remote = data({ books: [] })
    remote.deleted.books = [{ id: 'b1', bookId: '', updatedAt: 60 }]
    const merged = mergeRemoteLibrary(local, remote)
    expect(merged.books).toEqual([])
    expect(merged.highlights).toEqual({})
    expect(merged.marks).toEqual({})
    expect(merged.progress).toEqual({})
    expect(merged.groups[0]?.bookIds).toEqual([])
    expect(merged.deleted.highlights[0]).toMatchObject({ id: 'h1', updatedAt: 60 })
  })

  it('merges vocabulary by version and deletion', () => {
    const local = data({ notes: { byBook: {}, updatedAt: {}, vocabulary: 'old', vocabularyUpdatedAt: 10 } })
    const remote = data({ notes: { byBook: {}, updatedAt: {}, vocabulary: 'new', vocabularyUpdatedAt: 20 } })
    expect(mergeRemoteLibrary(local, remote).notes.vocabulary).toBe('new')
    remote.deleted.vocabulary = { deleted: true, updatedAt: 30 }
    const merged = mergeRemoteLibrary(local, remote)
    expect(merged.notes.vocabulary).toBeNull()
    expect(merged.deleted.vocabulary?.updatedAt).toBe(30)
  })

  it('merges reader settings by version', () => {
    const local = data({ settings: { fontSize: 20 }, settingsUpdatedAt: 10 })
    const remote = data({ settings: { fontSize: 24 }, settingsUpdatedAt: 20 })
    expect(mergeRemoteLibrary(local, remote).settings).toEqual({ fontSize: 24 })
    expect(mergeRemoteLibrary(remote, local).settings).toEqual({ fontSize: 24 })
  })

  it('fingerprints the shelf by content so an unchanged push is skipped and a single edit is not', () => {
    const base = {
      books: [{ id: 'b1', title: 'Book', author: '', updatedAt: 10 } as never],
      progress: { b1: { bookId: 'b1', position: null, fraction: 0.2, updatedAt: 10, finishedAt: null } },
      highlights: { b1: [{ id: 'h1', bookId: 'b1', color: 'yellow', comment: '', updatedAt: 10 } as never] },
      marks: {},
      stats: { b1: { bookId: 'b1', seconds: 30, days: {}, updatedAt: 10 } },
      notes: { byBook: { b1: 'n1' }, updatedAt: { b1: 10 }, vocabulary: null, vocabularyUpdatedAt: null },
      groups: [],
      deleted: emptyDeletions(),
      settings: {},
      settingsUpdatedAt: 0,
    }
    expect(libraryFingerprint(base)).toBe(libraryFingerprint(structuredClone(base)))
    // A map rebuilt in another key order is still the same shelf.
    expect(libraryFingerprint({ ...base, notes: { ...base.notes, byBook: { b1: 'n1' }, updatedAt: { b1: 10 } } }))
      .toBe(libraryFingerprint(base))

    const edited = structuredClone(base)
    ;(edited.highlights.b1[0] as { comment: string }).comment = 'changed'
    expect(libraryFingerprint(edited)).not.toBe(libraryFingerprint(base))
    const timed = structuredClone(base)
    timed.stats.b1.seconds = 45
    expect(libraryFingerprint(timed)).not.toBe(libraryFingerprint(base))
  })

  it('forgets tombstones older than the retention window once the shelf has moved far past them', () => {
    const day = 86_400_000
    const local: LibraryData = {
      books: [], progress: {}, highlights: {}, marks: {}, stats: {},
      notes: { byBook: {}, updatedAt: {}, vocabulary: null, vocabularyUpdatedAt: null },
      groups: [],
      deleted: { ...emptyDeletions(), highlights: [
        { id: 'ancient', bookId: 'b1', updatedAt: 1 },
        { id: 'recent', bookId: 'b1', updatedAt: 100 * day + 10 },
      ] },
    }
    const remote: LibraryData = {
      books: [],
      progress: {},
      highlights: { b1: [{ id: 'fresh', bookId: 'b1', chapter: 0, startOffset: 0, endOffset: 1, quote: 'x', prefix: '', suffix: '', color: 'yellow', comment: '', createdAt: 80 * day, updatedAt: 80 * day } as never] },
      marks: {},
      stats: {},
      notes: { byBook: {}, updatedAt: {}, vocabulary: null, vocabularyUpdatedAt: null },
      groups: [],
      deleted: emptyDeletions(),
    }
    const merged = mergeRemoteLibrary(local, remote)
    expect(merged.deleted.highlights.map((one) => one.id)).toEqual(['recent'])
  })

it('sends each tombstone with its own timestamp, keeping the legacy summary for older servers', () => {
    const deleted = emptyDeletions()
    deleted.highlights = [
      { id: 'h1', bookId: 'b1', updatedAt: 10 },
      { id: 'h1', bookId: 'b1', updatedAt: 15 },
      { id: 'h2', bookId: 'b1', updatedAt: 20 },
    ]
    expect(tombstonePayload(deleted).highlights).toEqual({
      ids: ['h1', 'h2'],
      updatedAt: 20,
      items: [{ id: 'h1', updatedAt: 15 }, { id: 'h2', updatedAt: 20 }],
    })
  })
})
