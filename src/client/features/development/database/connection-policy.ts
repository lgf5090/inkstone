export interface ConnectionWriteState {
  readOnly: boolean
  unlockedUntil: number
}

/**
 * A read-only connection is writable again while its timed unlock is in the future. The server
 * applies the same rule, so migration and compare targets must not be stricter than the API.
 */
export function isConnectionLocked(connection: ConnectionWriteState, now = Date.now()): boolean {
  return connection.readOnly && !(connection.unlockedUntil > now)
}
