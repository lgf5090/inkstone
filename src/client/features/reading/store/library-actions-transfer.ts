
import { parseLibraryExport } from '../library-import'
import { mergeRemoteLibrary } from '../sync-merge'
import type { LibraryActionContext } from './library-actions-context'
import type { LibraryState } from './library'

/** Build one domain slice of the reading library store. */
export function createLibraryTransferActions(ctx: LibraryActionContext): Pick<LibraryState, 'saveReaderSettings' | 'exportLibrary' | 'importLibrary'> {
  const { set, get, nextTimestamp, schedulePersist } = ctx
  return {
    saveReaderSettings(settings) {
      set((state) => ({ settings, settingsUpdatedAt: nextTimestamp(state.settingsUpdatedAt) }))
      schedulePersist(get)
    },
    async exportLibrary() {
      const state = get()
      return JSON.stringify({
        version: 1,
        exportedAt: new Date().toISOString(),
        books: state.books,
        progress: state.progress,
        highlights: state.highlights,
        marks: state.marks,
        stats: state.stats,
        notes: state.notes,
        groups: state.groups,
        settings: state.settings,
        settingsUpdatedAt: state.settingsUpdatedAt,
        deleted: state.deleted,
      }, null, 2)
    },
    async importLibrary(raw) {
      const { data: incoming, rejected } = parseLibraryExport(raw)
      const state = get()
      // Import is the same id-versioned merge as a pull, including explicit deletion tombstones.
      const merged = mergeRemoteLibrary({
        books: state.books,
        progress: state.progress,
        highlights: state.highlights,
        marks: state.marks,
        stats: state.stats,
        notes: state.notes,
        groups: state.groups,
        settings: state.settings,
        settingsUpdatedAt: state.settingsUpdatedAt,
        deleted: state.deleted,
      }, incoming)
      set(merged)
      schedulePersist(get)
      return {
        books: incoming.books.length,
        highlights: Object.values(merged.highlights).reduce((total, list) => total + list.length, 0),
        rejected,
      }
    },
  }
}
