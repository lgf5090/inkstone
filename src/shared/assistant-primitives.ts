/** Primitive assistant enums, statuses and shared size limits. */
export type AssistantProtocol = 'openai' | 'anthropic' | 'gemini'

/**
 * A vendor's thinking contract, as `reasoning.ts` names them.
 *
 * It is part of the provider record because a provider is where the reader can pin it: the rest of the time
 * it is read off the address and the model's own name, which is right for every service that announces
 * itself and no help at all for a gateway that does not.
 */
export const REASONING_DIALECTS = [
  'openai', 'deepseek', 'qwen', 'openrouter', 'gemini-budget', 'gemini-level', 'claude-budget', 'claude-effort',
] as const

export type ReasoningDialect = (typeof REASONING_DIALECTS)[number]

export function reasoningDialectValue(value: unknown): ReasoningDialect | null {
  return typeof value === 'string' && (REASONING_DIALECTS as readonly string[]).includes(value)
    ? (value as ReasoningDialect)
    : null
}

export const ASSISTANT_PROTOCOLS = ['openai', 'anthropic', 'gemini'] as const

export const ASSISTANT_MEMORY_CATEGORIES = [
  'preference',
  'fact',
  'goal',
  'habit',
  'person',
  'place',
  'other',
] as const

export type AssistantMemoryCategory = (typeof ASSISTANT_MEMORY_CATEGORIES)[number]

export const ASSISTANT_MEMORY_STATUSES = ['active', 'historical', 'uncertain'] as const

export type AssistantMemoryStatus = (typeof ASSISTANT_MEMORY_STATUSES)[number]

export const ASSISTANT_MEMORY_SOURCES = ['manual', 'assistant', 'import'] as const

export type AssistantMemorySource = (typeof ASSISTANT_MEMORY_SOURCES)[number]

export const TASK_STATUSES = ['todo', 'in_progress', 'done', 'cancelled'] as const

export type TaskStatus = (typeof TASK_STATUSES)[number]

/**
 * The finished state as the notebook's board and the chat's task surface read it.
 *
 * Those surfaces draw a `Task`, so they share this type, but they answer a two-state question —
 * finished or not — and the notes board has no abandoned state to draw: a kanban column and the
 * chat's "on me today" list gain nothing from a third terminal status. The to-do app's own rule is
 * `TASK_OPEN_STATUSES`/`TASK_DONE_STATUSES` in `shared/todos/status`, and widening those sets is
 * deliberate work with its own tests; this list exists so that widening them cannot quietly move a
 * notebook UI. A reader who wants a cancelled column on the board should widen this list there, not
 * borrow the app's sets.
 */
export const TASK_DONE_STATUSES_LEGACY: readonly TaskStatus[] = ['done']

/** Whether a task reads as finished on the notes board or the chat's task surface. */
export function isTaskDoneLegacy(status: unknown): boolean {
  return typeof status === 'string'
    && (TASK_DONE_STATUSES_LEGACY as readonly string[]).includes(status)
}

export const TASK_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const

export type TaskPriority = (typeof TASK_PRIORITIES)[number]

export const AUTOMATION_KINDS = ['reminder', 'task_digest', 'assistant_prompt', 'note_write'] as const

export type AutomationKind = (typeof AUTOMATION_KINDS)[number]

export const AUTOMATION_STATUSES = ['scheduled', 'running', 'paused', 'completed', 'failed'] as const

export type AutomationStatus = (typeof AUTOMATION_STATUSES)[number]

export const PENDING_ACTION_STATUSES = ['pending', 'approved', 'cancelled', 'expired', 'failed'] as const

export type PendingActionStatus = (typeof PENDING_ACTION_STATUSES)[number]

export const MEMORY_REVIEW_ACTIONS = ['keep_both', 'mark_historical', 'replace', 'discard'] as const

export type MemoryReviewAction = (typeof MEMORY_REVIEW_ACTIONS)[number]

export const MAX_MESSAGE_CHARS = 16_000

/**
 * How much of an unfinished answer the run lease is allowed to carry.
 *
 * The lease row in `chat_active_runs` is a lock, and `partial_text` rides on it only so that a turn killed
 * mid-flight — a Worker isolate out of CPU leaves no `chat_messages` row at all — has somewhere its already
 * written words can be read back from. That makes the row a copy of model output, and a lock table is the
 * wrong place to store a body of text: an unbounded column here would turn every abandoned turn into a
 * permanent duplicate of an answer the reader may never come back for.
 *
 * So the fragment is cut to this, which is deliberately well under what an answer can be: enough to read
 * the direction an answer was going in and to pick it up again, too little for the row to be mistaken for
 * the transcript. The cut has to be visible from outside, which is why a value at the ceiling is reported
 * as truncated rather than as the whole thing.
 */
export const RUN_PARTIAL_MAX_CHARS = 4_000

export const MAX_MEMORY_CHARS = 2_000

export const MAX_TASK_TITLE_CHARS = 300

export const MAX_TASK_NOTES_CHARS = 10_000

export const MAX_AUTOMATION_MESSAGE_CHARS = 4_000

/**
 * How long an id field of a schedule may be.
 *
 * A note or folder id is 26 characters, and the only real use of a bound here is to stop a body carrying
 * a paragraph where an id belongs: the value is never shape-checked, because the ownership read the create
 * performs is what rejects one that is not the reader's, whatever it looks like.
 */
export const MAX_AUTOMATION_TARGET_ID_CHARS = 64

export const MAX_CONVERSATION_TITLE_CHARS = 200

/** How much standing instruction the prompt will carry: enough for a page, short enough to stay a rule. */
export const MAX_CUSTOM_INSTRUCTIONS_CHARS = 2_000

/** A title prompt is a short instruction, not a second standing brief. */
export const MAX_TITLE_PROMPT_CHARS = 4_000

/** Timeout bounds for a primary request, in milliseconds. */
export const MIN_REQUEST_TIMEOUT_MS = 5_000

export const MAX_REQUEST_TIMEOUT_MS = 300_000

/** Age-based log cleanup bounds; zero keeps rows by age. */
export const LOG_RETENTION_MIN_DAYS = 0

export const LOG_RETENTION_MAX_DAYS = 365

export const LOG_MAX_ROWS_LIMIT = 20_000

export const LOG_CLEANUP_STATUSES = ['all', 'ok', 'failed'] as const

/** One page of the log screen, and the widest page a caller may ask for. */
export const LOG_PAGE_SIZE = 25

/** The widest page any caller may ask for: the screen reads 25, an export reads all of it. */
export const LOG_MAX_PAGE_SIZE = 500

export const LOG_NOTE_MAX_CHARS = 500

export const LOG_QUERY_MAX_CHARS = 200

export const LOG_BATCH_DELETE_LIMIT = 200

/** How many follow-up questions the model may volunteer under a finished answer. A shorter list is honest; padding one is not. */
export const MAX_TITLE_SUGGESTIONS = 3

/** The widest a single follow-up chip may run before the server trims it, so one long sentence cannot crowd the footline. */
export const MAX_TITLE_SUGGESTION_CHARS = 200

/**
 * The largest backup the import route will read, and the size the export warns about.
 *
 * One number for both halves: a backup that can be written but not read back is not a backup, so the
 * reader is told when the file they just downloaded is past the ceiling instead of finding out on the
 * day they need it.
 *
 * The number is measured, not guessed: a ten-thousand-task account — the scale this app's own stress
 * tests use — writes a backup of 8.13 MB pretty-printed (5.42 MB compact) through the real store and the
 * real routes, so four megabytes was a ceiling an ordinary heavy reader crossed by using the app.
 * Sixteen keeps that account restorable with room for another year at the same pace, and it is still a
 * bound: one request parses the whole file.
 */
export const MAX_BACKUP_BYTES = 16 * 1024 * 1024

/**
 * How long a temporary conversation is kept before the sweep deletes it.
 *
 * Counted from its last change rather than its creation, so a thread the reader came back to is not
 * deleted mid-use. The number is in the interface — "kept 30 days" is a promise a reader can hold this
 * app to, and one they can check against the row's own timestamp.
 */
export const EPHEMERAL_CONVERSATION_RETENTION_DAYS = 30

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}
