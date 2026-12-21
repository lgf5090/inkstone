
import { createGroup, deleteGroup, renameGroup, toggleBook } from '../book-groups'
import type { LibraryActionContext } from './library-actions-context'
import type { LibraryState } from './library'

/** Build one domain slice of the reading library store. */
export function createLibraryGroupActions(ctx: LibraryActionContext): Pick<LibraryState, 'addGroup' | 'renameGroup' | 'dropGroup' | 'moveBook'> {
  const { set, get, nextTimestamp, withTombstone, withoutTombstone, schedulePersist } = ctx
  return {
    addGroup(name) {
      const answer = createGroup(get().groups, name)
      if (answer.ok) {
        const created = answer.groups[answer.groups.length - 1]!
        set((state) => ({
          groups: answer.groups,
          deleted: withoutTombstone(state.deleted, 'groups', created.id),
        }))
        schedulePersist(get)
      }
      return answer
    },
    renameGroup(id, name) {
      const answer = renameGroup(get().groups, id, name)
      if (answer.ok) {
        set((state) => ({
          groups: answer.groups.map((group) => group.id === id
            ? { ...group, updatedAt: nextTimestamp(group.updatedAt) }
            : group),
          deleted: withoutTombstone(state.deleted, 'groups', id),
        }))
        schedulePersist(get)
      }
      return answer
    },
    dropGroup(id) {
      const previous = get().groups.find((group) => group.id === id)
      const deletedAt = nextTimestamp(previous?.updatedAt)
      set((state) => ({
        groups: deleteGroup(state.groups, id),
        deleted: withTombstone(state.deleted, 'groups', id, '', deletedAt),
      }))
      schedulePersist(get)
    },
    moveBook(id, bookId) {
      const answer = toggleBook(get().groups, id, bookId)
      if (answer.ok) {
        set((state) => ({
          groups: answer.groups.map((group) => group.id === id
            ? { ...group, updatedAt: nextTimestamp(group.updatedAt) }
            : group),
          deleted: withoutTombstone(state.deleted, 'groups', id),
        }))
        schedulePersist(get)
      }
      return answer
    },
  }
}
