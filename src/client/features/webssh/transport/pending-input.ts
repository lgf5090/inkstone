/**
 * Keystrokes typed while the reconnect ladder is between sockets.
 *
 * They are held in order up to a fixed budget and flushed once the shell is ready again, instead of
 * vanishing because no socket was open at that instant. Input beyond the budget is dropped, and the
 * caller is told so it can surface the loss instead of leaving it silent.
 */
export const PENDING_INPUT_LIMIT = 4 * 1024

export interface PendingInputMerge {
  pending: string
  overflow: boolean
}

export function appendPendingInput(pending: string, data: string, limit = PENDING_INPUT_LIMIT): PendingInputMerge {
  if (!data) return { pending, overflow: false }
  const room = Math.max(0, limit - pending.length)
  if (data.length <= room) return { pending: pending + data, overflow: false }
  return { pending: pending + data.slice(0, room), overflow: true }
}