/** Automation, run, notification, push and pending-action row mappers. */
import type { AssistantNotification, Automation, AutomationRun, PendingAction } from '@shared/assistant'
import { AUTOMATION_KINDS, type PendingActionStatus } from '@shared/assistant'
import { parseScheduleSpec } from '@shared/assistant-schedule'
import { ACTION_STATUSES, AUTOMATION_STATUS_VALUES, RUN_STATUSES } from './assistant-store-constants'
import { bool, num, parseJson, pickEnum } from './assistant-store-core'
import type { AssistantPushSubscription } from './assistant-store-constants'
export interface AutomationRow {
  id: string
  name: string
  kind: string
  message: string | null
  schedule: string
  enabled: number
  status: string
  next_run: number | null
  last_run: number | null
  last_result: string | null
  last_error: string | null
  run_count: number | null
  claimed_at: number | null
  target_folder_id: string | null
  target_note_id: string | null
  created_at: number
  updated_at: number
}

/** Returns nothing for a row whose schedule no longer parses, rather than inventing one. */
export function toAutomation(r: AutomationRow): Automation[] {
  const schedule = parseScheduleSpec(parseJson(r.schedule))
  if (!schedule) return []
  return [{
    id: r.id,
    name: r.name,
    kind: pickEnum(r.kind, AUTOMATION_KINDS, 'reminder'),
    message: r.message ?? '',
    schedule,
    enabled: bool(r.enabled),
    status: pickEnum(r.status, AUTOMATION_STATUS_VALUES, 'scheduled'),
    nextRun: num(r.next_run),
    lastRun: num(r.last_run),
    lastResult: r.last_result,
    lastError: r.last_error,
    runCount: r.run_count ?? 0,
    targetFolderId: r.target_folder_id ?? null,
    targetNoteId: r.target_note_id ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }]
}

export interface RunRow {
  id: string
  automation_id: string
  automation_name: string
  started_at: number
  finished_at: number | null
  status: string
  result: string | null
  error: string | null
  note_id: string | null
}

export function toRun(r: RunRow): AutomationRun {
  return {
    id: r.id,
    automationId: r.automation_id,
    automationName: r.automation_name,
    startedAt: r.started_at,
    finishedAt: num(r.finished_at),
    status: pickEnum(r.status, RUN_STATUSES, 'running'),
    result: r.result,
    error: r.error,
    noteId: r.note_id ?? null,
  }
}

export interface NotificationRow {
  id: string
  title: string
  body: string | null
  automation_id: string | null
  link: string | null
  read_at: number | null
  created_at: number
  subscription_id: string | null
}

export function toNotification(r: NotificationRow): AssistantNotification {
  return {
    id: r.id,
    title: r.title,
    body: r.body ?? '',
    automationId: r.automation_id,
    link: r.link ?? null,
    subscriptionId: r.subscription_id,
    readAt: num(r.read_at),
    createdAt: r.created_at,
  }
}

export interface PushSubscriptionRow {
  id: string
  user_id: string
  endpoint: string
  p256dh: string
  auth: string
  created_at: number
  failures: number
  last_error: string | null
}

export function toPushSubscription(r: PushSubscriptionRow): AssistantPushSubscription {
  return {
    id: r.id,
    userId: r.user_id,
    endpoint: r.endpoint,
    p256dh: r.p256dh,
    auth: r.auth,
    createdAt: r.created_at,
    failures: num(r.failures) ?? 0,
    lastError: r.last_error ?? null,
  }
}

export interface ActionRow {
  id: string
  conversation_id: string
  tool: string
  target_id: string
  target_label: string | null
  args?: string | null
  status: string
  error: string | null
  created_at: number
  expires_at: number
}

/** A JSON column that should hold an object; anything else reads as no arguments. */
export function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export function toAction(r: ActionRow): PendingAction {
  const stored = pickEnum(r.status, ACTION_STATUSES, 'pending')
  // An unanswered request that ran out of time reads as expired, so a card cannot keep offering Approve
  // on a target the reader has long since moved on from.
  const status: PendingActionStatus = stored === 'pending' && r.expires_at <= Date.now() ? 'expired' : stored
  return {
    id: r.id,
    tool: r.tool,
    conversationId: r.conversation_id,
    targetId: r.target_id,
    targetLabel: r.target_label ?? '',
    args: recordValue(parseJson(r.args ?? '{}')),
    status,
    error: r.error,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
  }
}
