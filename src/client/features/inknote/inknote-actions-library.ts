
import { inknoteApi } from './api'
import { sanitizeInknoteSettings } from '@shared/inknote/settings'
import { ApiError } from '../../lib/api'
import { readCachedLibrary, saveCachedLibrary } from './offline-library'
import type { InknoteState } from './store-types'
import { message } from './inknote-store-support'
import type { InknoteActionContext } from './inknote-actions-context'

/** Build one domain slice of the Inknote client store. */
export function createInknoteLibraryActions(ctx: InknoteActionContext): Pick<InknoteState, 'bootstrap' | 'refreshLibrary'> {
  const { set, get, contentVersions, cacheUserId, isOfflineError } = ctx
  return {
    async bootstrap() {
      if (get().loading) return
      set({ loading: true, error: null, unauthorized: false })
      try {
        const [library, settings, templates] = await Promise.all([
          inknoteApi.library(),
          inknoteApi.settings(),
          inknoteApi.templates(),
        ])
        set({
          library: {
            subjects: library.subjects,
            notebooks: library.notebooks,
            notes: library.notes.map((entry) => contentVersions.has(entry.id) ? { ...entry, contentVersion: contentVersions.get(entry.id) } : entry),
            settings: sanitizeInknoteSettings(settings.config),
            templates: templates.templates,
          },
          settingsUpdatedAt: settings.updatedAt,
          tabs: library.settings.openTabs.filter((id) => library.notes.some((note) => note.id === id)),
          loading: false,
          initialized: true,
          error: null,
        })
        const userId = cacheUserId()
        if (userId) {
          try {
            await saveCachedLibrary(userId, {
              ...library,
              settings: sanitizeInknoteSettings(settings.config),
              templates: templates.templates,
            })
            set({ offlineCacheError: false })
          } catch (error) {
            console.warn('[inkstone] Could not cache the Inknote library:', error)
            set({ offlineCacheError: true })
          }
        }
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          set({ loading: false, initialized: true, unauthorized: true, error: null })
          return
        }
        const userId = cacheUserId()
        let cached: Awaited<ReturnType<typeof readCachedLibrary>>
        try {
          cached = isOfflineError(error) && userId ? await readCachedLibrary(userId) : undefined
        } catch {
          set({ loading: false, initialized: true, error: message(error) })
          return
        }
        if (cached) {
          set({
            library: {
              subjects: cached.subjects,
              notebooks: cached.notebooks,
              notes: cached.notes,
              settings: sanitizeInknoteSettings(cached.settings),
              templates: cached.templates,
            },
            tabs: cached.settings.openTabs.filter((id) => cached.notes.some((note) => note.id === id)),
            loading: false,
            initialized: true,
            error: null,
            saveState: 'offline',
          })
          return
        }
        set({ loading: false, initialized: true, error: message(error) })
      }
    },
    async refreshLibrary() {
      try {
        const library = await inknoteApi.library()
        set((state) => {
          const server = state.note ? library.notes.find((entry) => entry.id === state.note!.id) : undefined
          // A refresh that returned the same revision is not a change to the open note. Keeping the
          // object is what keeps its paper's identity stable, so the canvas's paper effect does not
          // re-fit the zoom every time a background refresh lands.
          const same = state.note !== null && server !== undefined
            && server.rev === state.note.rev
            && server.updatedAt === state.note.updatedAt
          return {
            library: {
              subjects: library.subjects,
              notebooks: library.notebooks,
              notes: library.notes.map((entry) => contentVersions.has(entry.id) ? { ...entry, contentVersion: contentVersions.get(entry.id) } : entry),
              settings: state.library?.settings ?? sanitizeInknoteSettings(library.settings),
              templates: state.library?.templates ?? library.templates,
            },
            note: state.note ? (same ? state.note : server ?? state.note) : null,
          }
        })
        const userId = cacheUserId()
        const current = get().library
        if (userId && current) {
          try {
            await saveCachedLibrary(userId, { ...library, settings: current.settings, templates: current.templates })
          } catch (error) {
            console.warn('[inkstone] Could not refresh the offline Inknote library:', error)
            set({ offlineCacheError: true })
          }
        }
      } catch {
        // A background refresh is allowed to miss; the next save or focus retries it.
      }
    },
  }
}
