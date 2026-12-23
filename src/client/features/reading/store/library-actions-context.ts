import type { LibraryDeletionEntity, LibraryDeletions } from '../sync-merge'
import type { LibraryState } from './library'

/** Store writer exposed to reading library action factories. */
export type LibrarySet = (partial: Partial<LibraryState> | ((state: LibraryState) => Partial<LibraryState>)) => void
/** Store reader exposed to reading library action factories. */
export type LibraryGet = () => LibraryState
/** Shared write helpers passed into reading library domain factories. */
export interface LibraryActionContext {
  set: LibrarySet
  get: LibraryGet
  schedulePersist: (getState: LibraryGet) => void
  /** Persist locally now but only push stats to the cloud on the slow stats cadence. */
  scheduleStatsPersist: (getState: LibraryGet) => void
  nextTimestamp: (previous?: number) => number
  withTombstone: (deletions: LibraryDeletions, entity: LibraryDeletionEntity, id: string, bookId: string, updatedAt: number) => LibraryDeletions
  withoutTombstone: (deletions: LibraryDeletions, entity: LibraryDeletionEntity | 'vocabulary', id?: string) => LibraryDeletions
}
