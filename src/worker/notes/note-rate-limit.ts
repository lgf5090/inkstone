/**
 * Per-account write budgets for the note routes.
 *
 * Every mutating request under `/api/notes` spends one attempt in its bucket through the shared
 * `login_attempts` ledger, keyed by account so one user's burst cannot exhaust another's and a
 * leaked session cannot loop creates, edits, purges or webhook changes without limit. A refusal is
 * the shared 429 with `details.retryAfter` and a `Retry-After` header. The client's offline outbox
 * already classifies 429 as retryable (`outboxFailureOptions`), so a replay that meets the budget
 * backs off and resumes once the window clears instead of turning the queued write into a failure.
 */
import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'

export type NoteWriteBucket = 'write' | 'trash-empty' | 'webhook'

export interface NoteWriteBudget {
  maxAttempts: number
  windowMs: number
  lockMs: number
}

export const NOTE_WRITE_BUDGETS: Record<NoteWriteBucket, NoteWriteBudget> = {
  write: { maxAttempts: 300, windowMs: 60_000, lockMs: 60_000 },
  'trash-empty': { maxAttempts: 30, windowMs: 60_000, lockMs: 60_000 },
  webhook: { maxAttempts: 60, windowMs: 60_000, lockMs: 60_000 },
}

const MESSAGES: Record<NoteWriteBucket, string> = {
  write: 'Too many note writes',
  'trash-empty': 'Too many empty-trash requests',
  webhook: 'Too many note webhook changes',
}

export function noteWriteBudgetKey(bucket: NoteWriteBucket, userId: string): string {
  return `notes:${bucket}:${userId}`
}

export async function consumeNoteWriteBudget(db: D1Database, userId: string, bucket: NoteWriteBucket): Promise<void> {
  const budget = NOTE_WRITE_BUDGETS[bucket]
  await assertAttemptBudget(
    () => consumeAttemptBudget(db, [{ key: noteWriteBudgetKey(bucket, userId), ...budget }]),
    MESSAGES[bucket],
  )
}