
import { api } from '../../lib/api'
import { replaceTodoAddress } from './todo-address'
import type { TodosState } from './todos-store-types'
import { PICKER_LIMIT, sortLists, toastError, viewSelection } from './todos-store-support'
import type { TodoStoreGet, TodoStoreSet } from './todos-store-action-context'

export function createTodoMetadataActions(set: TodoStoreSet, get: TodoStoreGet): Pick<TodosState, 'searchTasks' | 'createList' | 'updateList' | 'removeList' | 'loadArchivedLists' | 'createTag' | 'updateTag' | 'removeTag'> {
  return {
    /**
     * The picker's search: open tasks whose title (or note, or tag) says what the reader typed.
     *
     * A read on its own, not the page's listing: the picker is looking across the whole shelf while the
     * page behind it stays scoped to today. A failure is thrown to the caller rather than toasted here,
     * because the picker has to tell a failed search from one that found nothing.
     */
    searchTasks: async (query) => {
      const text = query.trim()
      if (!text) return []
      // The shelf is read from both sides here, and this is the surface that makes a put-away task
      // findable again: every listing hides it, so a search that hid it too would tell the reader the
      // work never existed. The hit still names which side it came from, so nothing downstream guesses.
      const page = await api.todos.list({ view: 'open', q: text, limit: PICKER_LIMIT, archived: 'any' })
      return page.tasks
    },
    createList: async (input) => {
      try {
        const { list } = await api.todos.createList(input)
        set((state) => ({ lists: sortLists([...state.lists.filter((entry) => entry.id !== list.id), list]) }))
        return list
      } catch (error) {
        toastError(error)
        return null
      }
    },
    updateList: async (id, patch) => {
      try {
        const { list } = await api.todos.updateList(id, patch)
        // Archiving moves the row between the working page and the shelf; the two arrays are the whole
        // difference, so one write updates both and no reload is needed.
        set((state) => ({
          lists: list.archivedAt === null
            ? sortLists([...state.lists.filter((entry) => entry.id !== id), list])
            : state.lists.filter((entry) => entry.id !== id),
          archivedLists: list.archivedAt !== null
            ? sortLists([...state.archivedLists.filter((entry) => entry.id !== id), list])
            : state.archivedLists.filter((entry) => entry.id !== id),
        }))
        // A put-away list leaves every account-wide count, so the badge has to be read again.
        if (patch.archived !== undefined) void get().refreshCounts()
        return list
      } catch (error) {
        toastError(error)
        return null
      }
    },
    removeList: async (id) => {
      try {
        await api.todos.removeList(id)
        set((state) => ({
          lists: state.lists
            .filter((entry) => entry.id !== id)
            // The server lifts a deleted container's children to the top level; the local copy follows
            // so the tree does not keep pointing at a row that is gone.
            .map((entry) => (entry.parentId === id ? { ...entry, parentId: null } : entry)),
          archivedLists: state.archivedLists.filter((entry) => entry.id !== id),
          tasks: state.tasks.map((task) => (task.listId === id ? { ...task, listId: null } : task)),
          view: state.view === 'list' && state.listId === id ? 'board' : state.view,
          listId: state.listId === id ? null : state.listId,
        }))
        // A view that was taken away is not a screen the reader chose, so the address is corrected in place
        // rather than given another entry to back out of.
        if (get().view === 'board' && !get().listId) replaceTodoAddress(viewSelection(get()))
        void get().refreshCounts()
      } catch (error) {
        toastError(error)
      }
    },
    loadArchivedLists: async () => {
      try {
        const { lists } = await api.todos.lists({ archived: '1' })
        set({ archivedLists: lists })
      } catch (error) {
        toastError(error)
      }
    },
    createTag: async (input) => {
      try {
        const { tag } = await api.todos.createTag(input)
        set((state) => ({ tags: [...state.tags.filter((entry) => entry.id !== tag.id), tag] }))
        return tag
      } catch (error) {
        toastError(error)
        return null
      }
    },
    updateTag: async (id, patch) => {
      try {
        const { tag } = await api.todos.updateTag(id, patch)
        set((state) => ({
          tags: state.tags.map((entry) => (entry.id === id ? tag : entry)),
          tasks: state.tasks.map((task) => ({
            ...task,
            tags: task.tags.map((entry) => (entry.id === id ? tag : entry)),
          })),
        }))
        return tag
      } catch (error) {
        toastError(error)
        return null
      }
    },
    removeTag: async (id) => {
      try {
        await api.todos.removeTag(id)
        set((state) => ({
          tags: state.tags.filter((entry) => entry.id !== id),
          tasks: state.tasks.map((task) => ({ ...task, tags: task.tags.filter((entry) => entry.id !== id) })),
          view: state.view === 'tag' && state.tagId === id ? 'board' : state.view,
          tagId: state.tagId === id ? null : state.tagId,
        }))
        // The same correction as a deleted list: the address must stop naming a tag that is gone.
        if (get().view === 'board' && !get().tagId) replaceTodoAddress(viewSelection(get()))
        void get().refreshCounts()
      } catch (error) {
        toastError(error)
      }
    },
  }
}
