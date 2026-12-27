/** Cross-tab cache invalidation broadcasts. */
import type { Note, NoteSummary } from '@shared/types'
import { dbState } from './db-storage'
export type BroadcastPayload = (
  | { type: 'local-write'; clientId: string }
  | { type: 'pulled'; cursor: number; clientId: string }
  | { type: 'todos-pulled'; clientId: string; cursor: number }
  | {
      type: 'project-changed'
      clientId: string
      boardId: string
      cursor: number
      origin: string | null
      entity: 'board' | 'card' | 'comment' | 'content' | 'view'
      cardId?: string
      commentId?: string
    }
  | { type: 'music-room-changed'; clientId: string; playlistId: string; revision: number; origin: string | null }
  | { type: 'claim-leader'; clientId: string; at: number }
  | { type: 'settings-changed'; clientId: string }
  | { type: 'template-library-changed'; clientId: string }
  | { type: 'quickadd-changed'; clientId: string }
  | { type: 'profile-changed'; clientId: string }
  | { type: 'site-changed'; clientId: string }
  | { type: 'session-cleared'; clientId: string }
  | {
      type: 'outbox-base-advanced'
      clientId: string
      noteId: string
      writeId: string
      expectedRev: number
      nextRev: number
    }
  | {
      type: 'outbox-result'
      clientId: string
      targetClientId: string
      noteId: string
      writeId: string
      outcome: 'saved' | 'recovered'
      recoveryReason?: 'conflict' | 'deleted'
      rev?: number
      updatedAt?: number
      savedTitle?: string
      savedNote?: Note | NoteSummary
      copyId?: string
    }
) & { userId?: string }

export let broadcastPublisher: BroadcastChannel | null = null

export function publishBroadcast(payload: BroadcastPayload): void {
  if (typeof BroadcastChannel === 'undefined') return
  try {
    broadcastPublisher ??= new BroadcastChannel('inkstone')
    broadcastPublisher.postMessage({ ...payload, userId: dbState.activeUserId })
  } catch {
    // Notifying the other tabs is best-effort: this tab's own state is already updated, and a
    // browser that refuses the channel — or one without BroadcastChannel, guarded above — simply
    // hears no echo.
  }
}

export function createBroadcast(
  onMessage: (payload: BroadcastPayload) => void,
): { post: (payload: BroadcastPayload) => void; close: () => void } {
  if (typeof BroadcastChannel === 'undefined') {
    return { post: () => {}, close: () => {} }
  }
  const channel = new BroadcastChannel('inkstone')
  channel.onmessage = (event) => {
    const payload = event.data as BroadcastPayload
    if (!dbState.activeUserId || payload?.userId !== dbState.activeUserId) return
    onMessage(payload)
  }
  return {
    post: (payload) => {
      // `postMessage` throws when the channel has no port left to write to, which is the state of a tab the
      // browser has already closed — the one case this cross-tab notice cannot deliver and the reader has no
      // action for. Nothing awaits `post`, and the receiving tab re-reads through the sync engine anyway.
      try {
        channel.postMessage({ ...payload, userId: dbState.activeUserId })
      } catch { /* Posting to a closed broadcast channel is best-effort; the other tab re-reads through sync. */ }
    },
    close: () => channel.close(),
  }
}
