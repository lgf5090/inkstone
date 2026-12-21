/** Shared backup row parsing and validation helpers. */
import { ASSISTANT_TOOL_BY_NAME, ASSISTANT_TOOL_MODES } from '@shared/assistant'
import { normalizeReminderTimes, parseRepeatRule, MAX_COUNTER_DAY_AMOUNT } from '@shared/todos/model'
import { MAX_AUTOMATION_TARGET_ID_CHARS, MAX_PROJECT_NOTES } from '@shared/assistant'
import { AssistantStore } from './store'
/** A stored repeat rule, read the way the listing reads it: anything unreadable means "does not repeat". */
export function storedRepeatRule(value: unknown): { freq: string, interval: number } | null {
  if (typeof value !== 'string') return null
  try {
    return parseRepeatRule(JSON.parse(value))
  } catch {
    return null
  }
}

export function rows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object') : []
}

export function numberValue(value: unknown, fallback = 0): number {
  const numeric = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(numeric) ? Math.trunc(numeric) : fallback
}

export function textValue(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

export function idValue(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9a-hjkmnp-tv-z]{26}$/.test(value) ? value : null
}

/**
 * A schedule's folder or page target, kept as the opaque reference it is.
 *
 * Deliberately not `idValue`: that one guards ids that are *keys* of the rows the restore writes, and it
 * would silently empty the column of any value whose shape it dislikes — which is precisely the failure a
 * note-writing schedule cannot absorb, since it would go on firing and writing nothing. The bound is the
 * same one the create applies, and the reference itself is proved where it is used: the sweep reads the
 * target through a query scoped to this account and refuses out loud when it is not there.
 */
export function targetIdValue(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const id = value.trim()
  return id && id.length <= MAX_AUTOMATION_TARGET_ID_CHARS ? id : null
}

/** The bound the notification writer puts on its pointer; a file must not be able to widen it. */
export const NOTIFICATION_LINK_MAX_CHARS = 200

/**
 * Where a restored notice points, kept as the opaque `<app>:<id>` pair it is.
 *
 * Deliberately not `idValue`: the pair is not a key of any row this restore writes — the client is what
 * reads `todo:` and knows what to do with a task it cannot open — so a shape this build does not read is
 * still the notice's own statement of what it was about, and dropping it would bring back a notice that
 * looks the same and does less. Missing and blank both answer null, which is the writer's answer too: a
 * file that predates the column says its notice points nowhere, rather than failing to say anything.
 */
export function notificationLinkValue(value: unknown): string | null {
  if (typeof value !== 'string') return null
  return value.trim().slice(0, NOTIFICATION_LINK_MAX_CHARS) || null
}

/**
 * The pending instants one task row of the file names, in either shape the format has had.
 *
 * The current field is `reminders`, the whole pending list. Every file written before it carries a
 * single `remind_at` number instead, and a restore of one of those used to bring back exactly that one
 * alarm while the reader's other four had gone out of the file silently — so the old shape stays
 * readable for a version cycle, and the new one wins whenever both are present.
 */
export function fileReminders(task: Record<string, unknown>): number[] {
  if (Array.isArray(task.reminders)) return normalizeReminderTimes(task.reminders.filter((value): value is number => typeof value === 'number'))
  return typeof task.remind_at === 'number' ? normalizeReminderTimes([task.remind_at]) : []
}

export function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : fallback
}

export function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const numeric = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(numeric) ? Math.trunc(numeric) : null
}

export function dateValue(value: unknown): string | null {
  return typeof value === 'string' && /^\d{4}(-\d{2}(-\d{2})?)?$/.test(value) ? value : null
}

/**
 * A calendar day, in the one form the day columns store.
 *
 * Stricter than `dateValue` above because these two are compared as strings against a computed today:
 * a file that wrote `2026` or `2026-1` would land as a day no bucket ever matches, which is the loss
 * again, just quieter.
 */
export function dayValue(value: unknown): string | null {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null
}

/**
 * One habit's target or one day's amount, in the unit the habit itself speaks.
 *
 * Whole, never negative, and never more than a day holds: the two ceilings are the writer's, restated
 * here because a backup file is input off a disk and a restore that wrote `1e9` taps would be a fact no
 * screen can draw. A goal of none is a different answer from a goal of zero, so only an unreadable value
 * falls back to `null` — a zero in the file stays the target the reader set.
 */
export function counterAmount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return Math.max(0, Math.min(Math.trunc(value), MAX_COUNTER_DAY_AMOUNT))
}

export function counterGoal(value: unknown): number | null {
  if (value === null || value === undefined || typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.max(0, Math.min(Math.trunc(value), MAX_COUNTER_DAY_AMOUNT))
}

/**
 * A project name no existing project already holds.
 *
 * The projects table has a unique index on the folded name, so two accounts' "Client A" cannot both be
 * restored as they were. Renaming the arriving one keeps both, and the conversations the file filed under
 * it keep pointing at it — which a skipped row could not do.
 */
export async function uniqueProjectName(store: AssistantStore, base: string): Promise<string> {
  for (let attempt = 1; attempt <= 20; attempt++) {
    const candidate = attempt === 1 ? `${base} (imported)` : `${base} (imported ${attempt})`
    if (!(await store.findProjectByName(candidate))) return candidate
  }
  return `${base} (imported ${Date.now()})`
}

/**
 * The folders a restored project reads, kept only when they are folders of this notebook.
 */
export async function importProjectScope(store: AssistantStore, value: unknown): Promise<string[]> {
  return jsonIds(value, 12, (id) => store.knownFolder(id))
}

/**
 * The pages a restored project names, kept only when this notebook still holds them.
 *
 * Dropped rather than kept-and-hoped-for, same as a folder id from another deployment: a project that came
 * back naming three deleted pages would answer as if it had read them.
 */
export async function importProjectNotes(store: AssistantStore, value: unknown): Promise<string[]> {
  return jsonIds(value, MAX_PROJECT_NOTES, (id) => store.knownNote(id))
}

/** Saved skills an Agent names, kept only when this account still has them. */
export async function importProjectSkills(store: AssistantStore, value: unknown): Promise<string[]> {
  return jsonIds(value, 100, async (id) => Boolean(await store.getSkill(id)))
}

export function projectToolNames(value: unknown): string[] {
  return jsonStrings(value, 200).filter((name) => ASSISTANT_TOOL_BY_NAME.has(name))
}

export function projectToolOverrides(value: unknown): Record<string, string> {
  let record: unknown = value
  if (typeof value === 'string' && value) {
    try { record = JSON.parse(value) } catch { return {} }
  }
  if (!record || typeof record !== 'object' || Array.isArray(record)) return {}
  const out: Record<string, string> = {}
  for (const [name, mode] of Object.entries(record as Record<string, unknown>)) {
    if (ASSISTANT_TOOL_BY_NAME.has(name) && typeof mode === 'string' && (ASSISTANT_TOOL_MODES as readonly string[]).includes(mode)) {
      out[name] = mode
    }
  }
  return out
}

/** A JSON string list off a backup row, with no id lookup; used for tool names and positions. */
export function jsonStrings(value: unknown, limit: number): string[] {
  let entries: unknown[] = []
  if (Array.isArray(value)) entries = value
  else if (typeof value === 'string' && value) {
    try {
      const parsed: unknown = JSON.parse(value)
      entries = Array.isArray(parsed) ? parsed : []
    } catch {
      entries = []
    }
  }
  return entries.filter((entry): entry is string => typeof entry === 'string').slice(0, limit)
}

/**
 * One JSON list of ids off a backup row — text in a file this app wrote, an array in one written by hand —
 * with everything this notebook does not have left out.
 *
 * The column is `TEXT NOT NULL DEFAULT` and arrives through the same `INSERT` the export list drives, so
 * reading it here is also what keeps the two in step: a project row whose selection was never parsed would
 * bind a null into that column and lose the whole row to the ignore.
 */
export async function jsonIds(value: unknown, limit: number, known: (id: string) => Promise<boolean>): Promise<string[]> {
  let entries: unknown[] = []
  if (Array.isArray(value)) entries = value
  else if (typeof value === 'string' && value) {
    try {
      const parsed: unknown = JSON.parse(value)
      entries = Array.isArray(parsed) ? parsed : []
    } catch {
      entries = []
    }
  }
  const ids: string[] = []
  for (const entry of entries.slice(0, limit)) {
    const id = idValue(entry)
    if (!id || !(await known(id))) continue
    ids.push(id)
  }
  return ids
}
