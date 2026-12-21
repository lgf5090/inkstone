/** Todo offline outbox queue identity and payload helpers. */
import { CLIENT_ID } from '../../lib/api'
import { type OutboxItem } from '../../lib/db'
import { type TodoOutboxPayload } from './todo-outbox'
/** Whether this document already knows it has no network; the API's own failures are handled live. */
export function offlineNow(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

/**
 * The queue is byte-for-byte FIFO for one task: two edits typed in the same millisecond must not
 * replay in the order their random ids happen to sort in.
 */
let lastTodoQueuedAt = 0

export function todoQueueId(entityId: string, writeId: string): string {
  return `todo:${CLIENT_ID}:${entityId}:${writeId}`
}

export function newTodoWriteId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function newLocalTodoId(): string {
  return `local-${newTodoWriteId()}`
}

export function queuedTodoItem(entityId: string, payload: TodoOutboxPayload): OutboxItem {
  const writeId = newTodoWriteId()
  const createdAt = Math.max(Date.now(), lastTodoQueuedAt + 1)
  lastTodoQueuedAt = createdAt
  return {
    id: todoQueueId(entityId, writeId),
    clientId: CLIENT_ID,
    writeId,
    entity: 'todo',
    entityId,
    payload,
    attempts: 0,
    createdAt,
  }
}
