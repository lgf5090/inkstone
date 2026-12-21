/** Sync, realtime and deletion contracts. */
import type { TodoTask } from './todos/model'
import type { Folder, NoteSummary, Tag } from './types-notes'
export interface SyncDeletion {
  entity: 'note' | 'folder' | 'tag'
  id: string
}

export interface SyncResponse {
  cursor: number
  full: boolean

  hasMore: boolean

  nextKey: string | null

  facetsFull: boolean

  settingsChanged: boolean
  profileChanged?: boolean
  siteChanged?: boolean
  notes: NoteSummary[]
  folders: Folder[]
  tags: Tag[]
  deletions: SyncDeletion[]
  /**
   * The task delta, present when the request named `todosSince` (or on a full snapshot).
   *
   * Tasks move on their own clock: `updated_at` is the cursor, not the change-log sequence notes use.
   * A deleted row is still a row (a soft tombstone), so the delta names it in `todosDeleted` rather
   * than shipping a task the client should never show.
   */
  todos?: TodoTask[]
  todosDeleted?: string[]
  todosCursor?: number
  serverTime: number
}

/** One page of the task delta, served on its own so a poll never re-reads the note library. */
export interface TodosSyncResponse {
  todos: TodoTask[]
  deleted: string[]
  /** The newest `updated_at` in this page; send it back as `todosSince`. */
  cursor: number
  serverTime: number
}

export type ProjectRealtimeEntity = 'board' | 'card' | 'comment' | 'content' | 'view'

export type RealtimeMessage =
  | { type: 'changed'; cursor: number; origin: string | null }
  | {
      type: 'project-changed'
      cursor: number
      origin: string | null
      boardId: string
      entity: ProjectRealtimeEntity
      cardId?: string
      commentId?: string
    }
  | { type: 'music-room-changed'; playlistId: string; revision: number; origin: string | null }
  | { type: 'ping' }
  | { type: 'pong'; serverTime: number }
