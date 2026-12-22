
import { randomLocalId } from '../../../lib/random-id'
import { dayKey } from '../format-time'
import type { Highlight, LocationMark, ReadingProgress } from '../types'
import { numberOr } from './library-persistence'
import type { LibraryActionContext } from './library-actions-context'
import type { LibraryState } from './library'

/** Build one domain slice of the reading library store. */
export function createLibraryEntryActions(ctx: LibraryActionContext): Pick<LibraryState, 'renameBook' | 'updateBookMetadata' | 'setProgress' | 'markFinished' | 'addHighlight' | 'updateHighlight' | 'removeHighlight' | 'addMark' | 'removeMark' | 'recordSeconds' | 'linkNote' | 'linkVocabulary' | 'bookById' | 'highlightsOf'> {
  const { set, get, nextTimestamp, withTombstone, withoutTombstone, schedulePersist, scheduleStatsPersist } = ctx
  return {
    renameBook(id, title) {
      set((state) => ({
        books: state.books.map((book) => book.id === id
          ? { ...book, title, updatedAt: nextTimestamp(book.updatedAt) }
          : book),
        deleted: withoutTombstone(state.deleted, 'books', id),
      }))
      schedulePersist(get)
    },
    updateBookMetadata(id, metadata, author) {
      set((state) => ({
        books: state.books.map((book) => book.id === id ? { ...book, author: author ?? book.author, metadata, updatedAt: nextTimestamp(book.updatedAt) } : book),
      }))
      schedulePersist(get)
    },
    setProgress(progress) {
      set((state) => {
        const previous = state.progress[progress.bookId]
        const updatedAt = Math.max(numberOr(progress.updatedAt), nextTimestamp(previous?.updatedAt))
        return {
          progress: { ...state.progress, [progress.bookId]: {
            ...progress,
            updatedAt,
            finishedAt: progress.fraction >= 1 ? previous?.finishedAt ?? updatedAt : previous?.finishedAt ?? null,
          } },
          deleted: withoutTombstone(state.deleted, 'progress', progress.bookId),
        }
      })
      schedulePersist(get)
    },
    markFinished(bookId, finished) {
      set((state) => {
        const current = state.progress[bookId]
        const updatedAt = nextTimestamp(current?.updatedAt)
        const progress: ReadingProgress = current
          ? { ...current, finishedAt: finished ? updatedAt : null, updatedAt }
          : { bookId, position: null, fraction: finished ? 1 : 0, updatedAt, finishedAt: finished ? updatedAt : null }
        return {
          progress: { ...state.progress, [bookId]: progress },
          deleted: withoutTombstone(state.deleted, 'progress', bookId),
        }
      })
      schedulePersist(get)
    },
    addHighlight(highlight) {
      const now = Date.now()
      const created: Highlight = { ...highlight, id: randomLocalId('hl'), createdAt: now, updatedAt: now }
      set((state) => {
        const existing = state.highlights[created.bookId] ?? []
        return {
          highlights: { ...state.highlights, [created.bookId]: [...existing, created] },
          deleted: withoutTombstone(state.deleted, 'highlights', created.id),
        }
      })
      schedulePersist(get)
      return created
    },
    updateHighlight(bookId, id, patch) {
      set((state) => ({
        highlights: {
          ...state.highlights,
          [bookId]: (state.highlights[bookId] ?? []).map((one) => (
            one.id === id ? { ...one, ...patch, updatedAt: nextTimestamp(one.updatedAt) } : one
          )),
        },
        deleted: withoutTombstone(state.deleted, 'highlights', id),
      }))
      schedulePersist(get)
    },
    removeHighlight(bookId, id) {
      const previous = get().highlights[bookId]?.find((one) => one.id === id)
      const deletedAt = nextTimestamp(previous?.updatedAt ?? previous?.createdAt)
      set((state) => ({
        highlights: { ...state.highlights, [bookId]: (state.highlights[bookId] ?? []).filter((one) => one.id !== id) },
        deleted: withTombstone(state.deleted, 'highlights', id, bookId, deletedAt),
      }))
      schedulePersist(get)
    },
    addMark(mark) {
      const now = Date.now()
      const created: LocationMark = { ...mark, id: randomLocalId('mark'), createdAt: now, updatedAt: now }
      set((state) => ({
        marks: { ...state.marks, [mark.bookId]: [...(state.marks[mark.bookId] ?? []), created] },
        deleted: withoutTombstone(state.deleted, 'marks', created.id),
      }))
      schedulePersist(get)
    },
    removeMark(bookId, id) {
      const previous = get().marks[bookId]?.find((one) => one.id === id)
      const deletedAt = nextTimestamp(previous?.updatedAt ?? previous?.createdAt)
      set((state) => ({
        marks: { ...state.marks, [bookId]: (state.marks[bookId] ?? []).filter((one) => one.id !== id) },
        deleted: withTombstone(state.deleted, 'marks', id, bookId, deletedAt),
      }))
      schedulePersist(get)
    },
    recordSeconds(bookId, seconds) {
      if (seconds <= 0) return
      const day = dayKey()
      set((state) => {
        const current = state.stats[bookId] ?? { bookId, seconds: 0, days: {}, updatedAt: 0 }
        const updatedAt = nextTimestamp(current.updatedAt)
        return {
          stats: {
            ...state.stats,
            [bookId]: {
              bookId,
              seconds: current.seconds + seconds,
              days: { ...current.days, [day]: (current.days[day] ?? 0) + seconds },
              updatedAt,
            },
          },
          deleted: withoutTombstone(state.deleted, 'stats', bookId),
        }
      })
      // Reading time ticks every 15 seconds; each tick still lands on disk at once, but the cloud copy
      // only follows on its own slow timer — a full-shelf PUT per tick was 240 PUTs an hour.
      scheduleStatsPersist(get)
    },
    linkNote(bookId, noteId) {
      set((state) => {
        const byBook = { ...state.notes.byBook }
        const updatedAt = { ...state.notes.updatedAt }
        const changedAt = nextTimestamp(updatedAt[bookId])
        let deleted = state.deleted
        if (noteId) {
          byBook[bookId] = noteId
          updatedAt[bookId] = changedAt
          deleted = withoutTombstone(deleted, 'notes', bookId)
        } else {
          delete byBook[bookId]
          delete updatedAt[bookId]
          deleted = withTombstone(deleted, 'notes', bookId, bookId, changedAt)
        }
        return { notes: { ...state.notes, byBook, updatedAt }, deleted }
      })
      schedulePersist(get)
    },
    linkVocabulary(noteId) {
      set((state) => {
        const updatedAt = nextTimestamp(state.notes.vocabularyUpdatedAt ?? 0)
        return {
          notes: {
            ...state.notes,
            vocabulary: noteId,
            vocabularyUpdatedAt: noteId ? updatedAt : null,
          },
          deleted: noteId
            ? withoutTombstone(state.deleted, 'vocabulary')
            : { ...state.deleted, vocabulary: { deleted: true, updatedAt } },
        }
      })
      schedulePersist(get)
    },
    bookById: (id) => get().books.find((book) => book.id === id),
    highlightsOf: (bookId) => get().highlights[bookId] ?? [],
  }
}
