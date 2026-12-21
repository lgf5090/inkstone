/**
 * The todo module's vocabulary, shared by the worker, the client and the tests.
 *
 * A task itself is the assistant's `Task` — the tool layer has written that shape since the chat
 * could create one — and this module only adds the fields the to-do app needs on top of it. Keeping
 * the extension here rather than widening `Task` means a backup, a shared conversation or an old
 * answer version never has to learn about lists and tags it does not carry.
 */
/**
 * The reminder tiers live in `todos/reminders`, a module with no imports of its own, and are re-exported
 * here so the rest of the app has one door to the to-do vocabulary. They cannot live *in* this file:
 * `shared/constants.ts` has to read the same list to validate `todo.defaultRemind`, and this module
 * reaches `organizer-colors`, which reaches `constants` — the ring would close.
 */
export {
  REMIND_OFFSETS,
  REMIND_OFFSET_MS,
  isRemindOffset,
  remindAtFor,
  remindOffsetForDelta,
} from './reminders'

export type { RemindOffset, RemindTier } from './reminders'

/** The priorities, ordered as the app shows them. Re-exported so callers need one import. */
export type { TaskPriority, TaskStatus } from '../assistant'

export * from './model-core'
export * from './model-repeat'
export * from './model-time'
export * from './model-stats'
export * from './model-counters'
