/** Tool activity, approval and tool specification contracts. */
import type { MessageKey } from './locales/en-US'
import type { MusicClientEffect } from './assistant-effects'
import type { PendingActionStatus } from './assistant-primitives'
export interface ToolActivity {
  id: string
  /** One of `ASSISTANT_TOOL_SPECS[].name`; the client renders the chip's words from the catalog. */
  name: string
  /** The fragment the tool acted on — a task title, a note name. User text, never invented copy. */
  detail?: string
  status: 'running' | 'success' | 'error'
  error?: string
  /**
   * Gemini's signature for the call this chip describes, kept so the next turn can echo the call.
   *
   * Google refuses a tool round whose earlier function call arrives without it, and the only copy of it
   * is the reply that is being stored here. Absent for every other protocol.
   */
  signature?: string
  /** The draft this call created or rewrote, so the chip can offer to open it. */
  artifactId?: string
  approval?: PendingAction
  /** A playback instruction for the tab that asked; never replayed from an old thread. */
  effect?: MusicClientEffect
  /**
   * What the model asked the tool for, as JSON — and what came back.
   *
   * Both are the same text the tool itself worked from and the model was handed, kept so the thread can
   * show a reader *why* a call happened when they open it: a chip that says "searched notes" is not
   * answerable to anything, while the query that was searched is. Capped by `MAX_TOOL_PAYLOAD_CHARS` at
   * both ends, because a listing tool can return a whole note and a message row is not a file store.
   */
  args?: string
  result?: string
  /** Removed from the model's context by the reader's prune call; the row still shows what it found. */
  pruned?: boolean
}

/**
 * How much of a tool's arguments or answer one activity may carry.
 *
 * A payload past this is truncated with a marker rather than dropped: the reader sees that the call did
 * happen and roughly what it cost, and the message row keeps a bound the thread can render without one
 * answer making the conversation slow to open.
 */
export const MAX_TOOL_PAYLOAD_CHARS = 4_000

/**
 * How much of a model's own thinking one answer keeps.
 *
 * A thinking model can spend tens of thousands of characters before it says anything, and a message row is
 * not a transcript of the process: the cap keeps a thread openable while the part that reads as reasoning —
 * the beginning of the trace — is still there. Higher than a tool payload, because a tool's answer is one
 * value and a trace is a whole argument the reader may want to follow.
 */
export const MAX_REASONING_CHARS = 12_000

export function clipped(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value
  return `${value.slice(0, maxChars)}\n… [${value.length - maxChars} more characters]`
}

export function clipToolPayload(value: string): string {
  return clipped(value, MAX_TOOL_PAYLOAD_CHARS)
}

/** The same bound, applied to the reasoning a turn stored with its answer. */
export function clipReasoning(value: string): string {
  return clipped(value, MAX_REASONING_CHARS)
}

/**
 * A tool's own value, as the thread shows it.
 *
 * A remote tool answers with text and a note reader answers with a structure, so the two are kept in the
 * shape that reads: text stays text, anything else is indented JSON. A value that cannot be serialized is
 * named rather than dropped, because a call that happened must not look like one that did not.
 */
export function toolPayloadText(value: unknown): string {
  if (typeof value === 'string') return clipToolPayload(value)
  try {
    return clipToolPayload(JSON.stringify(value ?? null, null, 2))
  } catch {
    return '[the value could not be shown as text]'
  }
}

export interface PendingAction {
  id: string
  tool: string
  conversationId: string
  targetId: string
  /** The target's own title, quoted on the approval card. */
  targetLabel: string
  /**
   * The arguments the model proposed, kept only so an external tool call can be replayed after approval:
   * a note deletion can be redone from its target id, a remote search cannot.
   */
  args?: Record<string, unknown>
  status: PendingActionStatus
  error: string | null
  createdAt: number
  expiresAt: number
}

/** The three kinds of action, in the order a reader thinks about them: reading, changing, removing. */
export const ASSISTANT_TOOL_PERMISSIONS = ['read', 'write', 'destructive'] as const

export type ToolPermission = (typeof ASSISTANT_TOOL_PERMISSIONS)[number]

export interface AssistantToolSpec {
  name: string
  labelKey: MessageKey
  /** The approval card's action-specific question. */
  approvalKey?: MessageKey
  permission: ToolPermission
  approvalByDefault?: boolean
  /** Optional override; the manager derives it from the name when absent. */
  category?: AssistantToolCategory
}

export const ASSISTANT_TOOL_CATEGORIES = ['notes', 'tasks', 'memory', 'context', 'external', 'apps'] as const

export type AssistantToolCategory = (typeof ASSISTANT_TOOL_CATEGORIES)[number]

export const TOOL_CATEGORY_NAMES: Record<AssistantToolCategory, readonly string[]> = {
  notes: ['create_note', 'update_note', 'delete_note', 'list_notes', 'count_notes', 'read_note', 'search_notes', 'list_folders', 'list_tags', 'list_artifacts', 'read_artifact', 'create_artifact', 'update_artifact'],
  tasks: ['create_task', 'create_tasks_from_note', 'list_tasks', 'get_task', 'update_task', 'complete_task', 'plan_task', 'move_task', 'list_trash', 'restore_task', 'snooze_task', 'delete_task', 'rename_task_tag', 'delete_task_tag', 'list_task_lists', 'create_task_list', 'update_task_list', 'delete_task_list', 'delete_completed_tasks', 'add_task_step', 'check_task_step', 'delete_task_step', 'decompose_task', 'plan_today', 'task_stats'],
  memory: ['remember', 'search_memories', 'update_memory', 'forget_memory'],
  context: ['search', 'search_knowledge', 'ask_user_question', 'read_skill', 'delegate_subagent', 'context_prune_tool_results', 'notify_reader'],
  external: ['image_generate', 'code_execute', 'fetch_url', 'web_search'],
  apps: [],
}

/** The group a tool is shown under. Unknown names — including remote tools — land under Apps. */
export function toolCategoryOf(name: string, override?: AssistantToolCategory): AssistantToolCategory {
  if (override) return override
  for (const category of ASSISTANT_TOOL_CATEGORIES) {
    if (TOOL_CATEGORY_NAMES[category].includes(name)) return category
  }
  return 'apps'
}

/**
 * Every tool the assistant can reach, named once for both sides.
 *
 * The client needs the label keys and the worker needs the names, and a tool that exists in one list
 * but not the other is either a chip that renders blank or a call no reader can approve.
 * `tests/assistant-tool-specs.test.ts` proves the two directions.
 */
export const ASSISTANT_TOOL_SPECS: readonly AssistantToolSpec[] = [
  { name: 'ask_user_question', labelKey: 'assistant.tool.ask_user_question', permission: 'read' },
  { name: 'context_prune_tool_results', labelKey: 'assistant.tool.context_prune_tool_results', permission: 'read' },
  { name: 'read_skill', labelKey: 'assistant.tool.read_skill', permission: 'read' },
  { name: 'delegate_subagent', labelKey: 'assistant.tool.delegate_subagent', permission: 'read' },
  { name: 'create_task', labelKey: 'assistant.tool.create_task', permission: 'write' },
  { name: 'create_tasks_from_note', labelKey: 'assistant.tool.create_tasks_from_note', permission: 'write' },
  { name: 'list_tasks', labelKey: 'assistant.tool.list_tasks', permission: 'read' },
  { name: 'update_task', labelKey: 'assistant.tool.update_task', permission: 'write' },
  { name: 'complete_task', labelKey: 'assistant.tool.complete_task', permission: 'write' },
  { name: 'plan_task', labelKey: 'assistant.tool.plan_task', permission: 'write' },
  { name: 'move_task', labelKey: 'assistant.tool.move_task', permission: 'write' },
  { name: 'list_trash', labelKey: 'assistant.tool.list_trash', permission: 'read' },
  { name: 'restore_task', labelKey: 'assistant.tool.restore_task', permission: 'write' },
  { name: 'snooze_task', labelKey: 'assistant.tool.snooze_task', permission: 'write' },
  { name: 'delete_task', labelKey: 'assistant.tool.delete_task', approvalKey: 'assistant.approval.delete_task', permission: 'destructive' },
  { name: 'rename_task_tag', labelKey: 'assistant.tool.rename_task_tag', permission: 'write' },
  { name: 'delete_task_tag', labelKey: 'assistant.tool.delete_task_tag', approvalKey: 'assistant.approval.delete_task_tag', permission: 'destructive' },
  { name: 'get_task', labelKey: 'assistant.tool.get_task', permission: 'read' },
  { name: 'list_task_lists', labelKey: 'assistant.tool.list_task_lists', permission: 'read' },
  { name: 'create_task_list', labelKey: 'assistant.tool.create_task_list', permission: 'write' },
  { name: 'update_task_list', labelKey: 'assistant.tool.update_task_list', permission: 'write' },
  { name: 'delete_task_list', labelKey: 'assistant.tool.delete_task_list', approvalKey: 'assistant.approval.delete_task_list', permission: 'destructive' },
  { name: 'delete_completed_tasks', labelKey: 'assistant.tool.delete_completed_tasks', approvalKey: 'assistant.approval.delete_completed_tasks', permission: 'destructive' },
  { name: 'add_task_step', labelKey: 'assistant.tool.add_task_step', permission: 'write' },
  { name: 'delete_task_step', labelKey: 'assistant.tool.delete_task_step', approvalKey: 'assistant.approval.delete_task_step', permission: 'destructive' },
  { name: 'check_task_step', labelKey: 'assistant.tool.check_task_step', permission: 'write' },
  { name: 'decompose_task', labelKey: 'assistant.tool.decompose_task', permission: 'write' },
  { name: 'plan_today', labelKey: 'assistant.tool.plan_today', permission: 'write' },
  { name: 'task_stats', labelKey: 'assistant.tool.task_stats', permission: 'read' },
  { name: 'set_task_face', labelKey: 'assistant.tool.set_task_face', permission: 'write' },
  { name: 'set_time_estimate', labelKey: 'assistant.tool.set_time_estimate', permission: 'write' },
  { name: 'archive_task', labelKey: 'assistant.tool.archive_task', permission: 'write' },
  { name: 'start_task_timer', labelKey: 'assistant.tool.start_task_timer', permission: 'write' },
  { name: 'stop_task_timer', labelKey: 'assistant.tool.stop_task_timer', permission: 'write' },
  { name: 'log_task_time', labelKey: 'assistant.tool.log_task_time', permission: 'write' },
  { name: 'list_habits', labelKey: 'assistant.tool.list_habits', permission: 'read' },
  { name: 'tick_habit', labelKey: 'assistant.tool.tick_habit', permission: 'write' },
  { name: 'remember', labelKey: 'assistant.tool.remember', permission: 'write' },
  { name: 'search_memories', labelKey: 'assistant.tool.search_memories', permission: 'read' },
  { name: 'update_memory', labelKey: 'assistant.tool.update_memory', permission: 'write' },
  { name: 'forget_memory', labelKey: 'assistant.tool.forget_memory', approvalKey: 'assistant.approval.forget_memory', permission: 'destructive' },
  { name: 'search_notes', labelKey: 'assistant.tool.search_notes', permission: 'read' },
  { name: 'search_knowledge', labelKey: 'assistant.tool.search_knowledge', permission: 'read' },
  { name: 'list_notes', labelKey: 'assistant.tool.list_notes', permission: 'read' },
  { name: 'count_notes', labelKey: 'assistant.tool.count_notes', permission: 'read' },
  { name: 'list_folders', labelKey: 'assistant.tool.list_folders', permission: 'read' },
  { name: 'list_tags', labelKey: 'assistant.tool.list_tags', permission: 'read' },
  { name: 'read_note', labelKey: 'assistant.tool.read_note', permission: 'read' },
  { name: 'create_note', labelKey: 'assistant.tool.create_note', permission: 'write' },
  { name: 'update_note', labelKey: 'assistant.tool.update_note', permission: 'write' },
  { name: 'list_artifacts', labelKey: 'assistant.tool.list_artifacts', permission: 'read' },
  { name: 'read_artifact', labelKey: 'assistant.tool.read_artifact', permission: 'read' },
  { name: 'create_artifact', labelKey: 'assistant.tool.create_artifact', permission: 'write' },
  { name: 'update_artifact', labelKey: 'assistant.tool.update_artifact', permission: 'write' },
  { name: 'delete_note', labelKey: 'assistant.tool.delete_note', approvalKey: 'assistant.approval.delete_note', permission: 'destructive' },
  { name: 'create_reminder', labelKey: 'assistant.tool.create_reminder', permission: 'write' },
  { name: 'create_automation', labelKey: 'assistant.tool.create_automation', permission: 'write' },
  { name: 'list_automations', labelKey: 'assistant.tool.list_automations', permission: 'read' },
  { name: 'cancel_automation', labelKey: 'assistant.tool.cancel_automation', approvalKey: 'assistant.approval.cancel_automation', permission: 'destructive' },
  { name: 'list_projects', labelKey: 'assistant.tool.list_projects', permission: 'read' },
  { name: 'create_project', labelKey: 'assistant.tool.create_project', permission: 'write' },
  { name: 'search', labelKey: 'assistant.tool.search', permission: 'read' },
  { name: 'database_list_connections', labelKey: 'assistant.tool.database_list_connections', permission: 'read' },
  { name: 'database_list_objects', labelKey: 'assistant.tool.database_list_objects', permission: 'read' },
  { name: 'database_describe_table', labelKey: 'assistant.tool.database_describe_table', permission: 'read' },
  { name: 'database_preview_rows', labelKey: 'assistant.tool.database_preview_rows', permission: 'read' },
  { name: 'database_run_query', labelKey: 'assistant.tool.database_run_query', permission: 'read' },
  { name: 'database_explain', labelKey: 'assistant.tool.database_explain', permission: 'read' },
  { name: 'database_insert_rows', labelKey: 'assistant.tool.database_insert_rows', permission: 'write' },
  { name: 'database_update_rows', labelKey: 'assistant.tool.database_update_rows', permission: 'write' },
  { name: 'database_write_sql', labelKey: 'assistant.tool.database_write_sql', permission: 'write' },
  { name: 'database_create_table', labelKey: 'assistant.tool.database_create_table', permission: 'write' },
  { name: 'database_alter_table', labelKey: 'assistant.tool.database_alter_table', permission: 'write' },
  { name: 'database_delete_rows', labelKey: 'assistant.tool.database_delete_rows', approvalKey: 'assistant.approval.database_delete_rows', permission: 'destructive' },
  { name: 'database_drop_table', labelKey: 'assistant.tool.database_drop_table', approvalKey: 'assistant.approval.database_drop_table', permission: 'destructive' },
  { name: 'database_run_script', labelKey: 'assistant.tool.database_run_script', approvalKey: 'assistant.approval.database_run_script', permission: 'destructive' },
  { name: 'img_search', labelKey: 'assistant.tool.img_search', permission: 'read' },
  { name: 'img_recent', labelKey: 'assistant.tool.img_recent', permission: 'read' },
  { name: 'img_info', labelKey: 'assistant.tool.img_info', permission: 'read' },
  { name: 'img_tag', labelKey: 'assistant.tool.img_tag', permission: 'write' },
  { name: 'img_stats', labelKey: 'assistant.tool.img_stats', permission: 'read' },
  { name: 'img_delete', labelKey: 'assistant.tool.img_delete', approvalKey: 'assistant.approval.img_delete', permission: 'destructive' },
  { name: 'notify_reader', labelKey: 'assistant.tool.notify_reader', permission: 'write' },
  { name: 'image_generate', labelKey: 'assistant.tool.image_generate', permission: 'write' },
  { name: 'code_execute', labelKey: 'assistant.tool.code_execute', permission: 'write' },
  { name: 'fetch_url', labelKey: 'assistant.tool.fetch_url', permission: 'read' },
  { name: 'web_search', labelKey: 'assistant.tool.web_search', permission: 'read' },
  { name: 'music_play', labelKey: 'assistant.tool.music_play', permission: 'write' },
  { name: 'music_queue', labelKey: 'assistant.tool.music_queue', permission: 'write' },
  { name: 'music_open', labelKey: 'assistant.tool.music_open', permission: 'write' },
  { name: 'music_search', labelKey: 'assistant.tool.music_search', permission: 'read' },
  { name: 'music_favorite', labelKey: 'assistant.tool.music_favorite', permission: 'write' },
  { name: 'music_pin', labelKey: 'assistant.tool.music_pin', permission: 'write' },
  { name: 'music_playlist_create', labelKey: 'assistant.tool.music_playlist_create', permission: 'write' },
  { name: 'list_subscriptions', labelKey: 'assistant.tool.list_subscriptions', permission: 'read' },
  { name: 'get_subscription', labelKey: 'assistant.tool.get_subscription', permission: 'read' },
  { name: 'subscription_summary', labelKey: 'assistant.tool.subscription_summary', permission: 'read' },
  { name: 'create_subscription', labelKey: 'assistant.tool.create_subscription', permission: 'write' },
  { name: 'update_subscription', labelKey: 'assistant.tool.update_subscription', permission: 'write' },
  { name: 'renew_subscription', labelKey: 'assistant.tool.renew_subscription', permission: 'write' },
  { name: 'set_subscription_reminders', labelKey: 'assistant.tool.set_subscription_reminders', permission: 'write' },
  { name: 'set_subscription_style', labelKey: 'assistant.tool.set_subscription_style', permission: 'write' },
  { name: 'restore_subscription', labelKey: 'assistant.tool.restore_subscription', permission: 'write' },
  { name: 'delete_subscription', labelKey: 'assistant.tool.delete_subscription', approvalKey: 'assistant.approval.delete_subscription', permission: 'destructive' },
  { name: 'subscription_channels', labelKey: 'assistant.tool.subscription_channels', permission: 'read' },
  { name: 'list_subscription_labels', labelKey: 'assistant.tool.list_subscription_labels', permission: 'read' },
  { name: 'list_subscription_templates', labelKey: 'assistant.tool.list_subscription_templates', permission: 'read' },
  { name: 'get_subscription_settings', labelKey: 'assistant.tool.get_subscription_settings', permission: 'read' },
  { name: 'set_subscription_settings', labelKey: 'assistant.tool.set_subscription_settings', permission: 'write' },
  { name: 'set_subscription_active', labelKey: 'assistant.tool.set_subscription_active', permission: 'write' },
  { name: 'subscription_logs', labelKey: 'assistant.tool.subscription_logs', permission: 'read' },
  { name: 'edit_subscription_payment', labelKey: 'assistant.tool.edit_subscription_payment', permission: 'write' },
  { name: 'delete_subscription_payment', labelKey: 'assistant.tool.delete_subscription_payment', approvalKey: 'assistant.approval.delete_subscription_payment', permission: 'destructive' },
  { name: 'bulk_update_subscriptions', labelKey: 'assistant.tool.bulk_update_subscriptions', permission: 'write' },
  { name: 'add_subscription_label', labelKey: 'assistant.tool.add_subscription_label', permission: 'write' },
  { name: 'rename_subscription_label', labelKey: 'assistant.tool.rename_subscription_label', permission: 'write' },
  { name: 'remove_subscription_label', labelKey: 'assistant.tool.remove_subscription_label', permission: 'write' },
  { name: 'purge_subscription', labelKey: 'assistant.tool.purge_subscription', approvalKey: 'assistant.approval.purge_subscription', permission: 'destructive' },
  { name: 'empty_subscription_trash', labelKey: 'assistant.tool.empty_subscription_trash', approvalKey: 'assistant.approval.empty_subscription_trash', permission: 'destructive' },
  { name: 'email_list_accounts', labelKey: 'assistant.tool.email_list_accounts', permission: 'read' },
  { name: 'webssh_list_hosts', labelKey: 'assistant.tool.webssh_list_hosts', permission: 'read' },
  { name: 'webssh_list_sessions', labelKey: 'assistant.tool.webssh_list_sessions', permission: 'read' },
  { name: 'email_list', labelKey: 'assistant.tool.email_list', permission: 'read' },
  { name: 'email_read', labelKey: 'assistant.tool.email_read', permission: 'read' },
  { name: 'email_thread', labelKey: 'assistant.tool.email_thread', permission: 'read' },
  { name: 'email_search', labelKey: 'assistant.tool.email_search', permission: 'read' },
  { name: 'email_draft_reply', labelKey: 'assistant.tool.email_draft_reply', permission: 'write' },
  { name: 'email_draft', labelKey: 'assistant.tool.email_draft', permission: 'write' },
  { name: 'email_mark_read', labelKey: 'assistant.tool.email_mark_read', permission: 'write' },
  { name: 'email_move', labelKey: 'assistant.tool.email_move', permission: 'write' },
  { name: 'email_discard_draft', labelKey: 'assistant.tool.email_discard_draft', approvalKey: 'assistant.approval.email_discard_draft', permission: 'destructive' },
  { name: 'email_inspect', labelKey: 'assistant.tool.email_inspect', permission: 'read' },
  { name: 'email_folder', labelKey: 'assistant.tool.email_folder', permission: 'write' },
  { name: 'email_tag', labelKey: 'assistant.tool.email_tag', permission: 'write' },
  { name: 'email_update_message', labelKey: 'assistant.tool.email_update_message', permission: 'write' },
  { name: 'email_batch', labelKey: 'assistant.tool.email_batch', permission: 'write' },
  { name: 'email_update_draft', labelKey: 'assistant.tool.email_update_draft', permission: 'write' },
  { name: 'email_send', labelKey: 'assistant.tool.email_send', approvalKey: 'assistant.approval.email_send', permission: 'destructive' },
  { name: 'email_schedule_send', labelKey: 'assistant.tool.email_schedule_send', approvalKey: 'assistant.approval.email_schedule_send', permission: 'destructive' },
  { name: 'email_rule', labelKey: 'assistant.tool.email_rule', permission: 'write' },
  { name: 'email_template', labelKey: 'assistant.tool.email_template', permission: 'write' },
  { name: 'email_signature', labelKey: 'assistant.tool.email_signature', permission: 'write' },
  { name: 'email_search_recipe', labelKey: 'assistant.tool.email_search_recipe', permission: 'write' },
  { name: 'email_contact', labelKey: 'assistant.tool.email_contact', permission: 'write' },
  { name: 'email_update_settings', labelKey: 'assistant.tool.email_update_settings', permission: 'write' },
  { name: 'email_delete', labelKey: 'assistant.tool.email_delete', approvalKey: 'assistant.approval.email_delete', permission: 'destructive' },
  { name: 'nav_overview', labelKey: 'assistant.tool.nav_overview', permission: 'read' },
  { name: 'nav_list_links', labelKey: 'assistant.tool.nav_list_links', permission: 'read' },
  { name: 'nav_get_link', labelKey: 'assistant.tool.nav_get_link', permission: 'read' },
  { name: 'nav_find_duplicates', labelKey: 'assistant.tool.nav_find_duplicates', permission: 'read' },
  { name: 'nav_create_link', labelKey: 'assistant.tool.nav_create_link', permission: 'write' },
  { name: 'nav_update_link', labelKey: 'assistant.tool.nav_update_link', permission: 'write' },
  { name: 'nav_move_links', labelKey: 'assistant.tool.nav_move_links', permission: 'write' },
  { name: 'nav_rewrite_links', labelKey: 'assistant.tool.nav_rewrite_links', permission: 'write' },
  { name: 'nav_create_category', labelKey: 'assistant.tool.nav_create_category', permission: 'write' },
  { name: 'nav_update_category', labelKey: 'assistant.tool.nav_update_category', permission: 'write' },
  { name: 'nav_sort_links', labelKey: 'assistant.tool.nav_sort_links', permission: 'write' },
  { name: 'nav_delete_links', labelKey: 'assistant.tool.nav_delete_links', approvalKey: 'assistant.approval.nav_delete_links', permission: 'destructive' },
  { name: 'nav_delete_category', labelKey: 'assistant.tool.nav_delete_category', approvalKey: 'assistant.approval.nav_delete_category', permission: 'destructive' },
  { name: 'calendar_list_calendars', labelKey: 'assistant.tool.calendar_list_calendars', permission: 'read' },
  { name: 'calendar_list_events', labelKey: 'assistant.tool.calendar_list_events', permission: 'read' },
  { name: 'calendar_search', labelKey: 'assistant.tool.calendar_search', permission: 'read' },
  { name: 'calendar_create_event', labelKey: 'assistant.tool.calendar_create_event', approvalKey: 'assistant.approval.calendar_create_event', approvalByDefault: true, permission: 'write' },
  { name: 'calendar_update_event', labelKey: 'assistant.tool.calendar_update_event', approvalKey: 'assistant.approval.calendar_update_event', approvalByDefault: true, permission: 'write' },
  { name: 'calendar_move_event', labelKey: 'assistant.tool.calendar_move_event', approvalKey: 'assistant.approval.calendar_move_event', approvalByDefault: true, permission: 'write' },
  { name: 'calendar_free_busy', labelKey: 'assistant.tool.calendar_free_busy', permission: 'read' },
  { name: 'calendar_find_slot', labelKey: 'assistant.tool.calendar_find_slot', permission: 'read' },
  { name: 'calendar_delete_event', labelKey: 'assistant.tool.calendar_delete_event', approvalKey: 'assistant.approval.calendar_delete_event', permission: 'destructive' },
  { name: 'drive_list', labelKey: 'assistant.tool.drive_list', permission: 'read' },
  { name: 'drive_info', labelKey: 'assistant.tool.drive_info', permission: 'read' },
  { name: 'drive_storage_stats', labelKey: 'assistant.tool.drive_storage_stats', permission: 'read' },
  { name: 'drive_create_folder', labelKey: 'assistant.tool.drive_create_folder', permission: 'write' },
  { name: 'drive_move', labelKey: 'assistant.tool.drive_move', permission: 'write' },
  { name: 'drive_rename', labelKey: 'assistant.tool.drive_rename', permission: 'write' },
  { name: 'drive_share_link', labelKey: 'assistant.tool.drive_share_link', permission: 'write' },
  { name: 'drive_trash', labelKey: 'assistant.tool.drive_trash', approvalKey: 'assistant.approval.drive_trash', permission: 'destructive' },
  { name: 'drive_empty_trash', labelKey: 'assistant.tool.drive_empty_trash', approvalKey: 'assistant.approval.drive_empty_trash', permission: 'destructive' },
  { name: 'memo_list', labelKey: 'assistant.tool.memo_list', permission: 'read' },
  { name: 'memo_search', labelKey: 'assistant.tool.memo_search', permission: 'read' },
  { name: 'memo_read', labelKey: 'assistant.tool.memo_read', permission: 'read' },
  { name: 'memo_create', labelKey: 'assistant.tool.memo_create', permission: 'write' },
  { name: 'memo_comment', labelKey: 'assistant.tool.memo_comment', approvalKey: 'assistant.approval.memo_comment', permission: 'destructive' },
  { name: 'memo_delete', labelKey: 'assistant.tool.memo_delete', approvalKey: 'assistant.approval.memo_delete', permission: 'destructive' },
  { name: 'blog_list_posts', labelKey: 'assistant.tool.blog_list_posts', permission: 'read' },
  { name: 'blog_read_post', labelKey: 'assistant.tool.blog_read_post', permission: 'read' },
  { name: 'blog_create_draft', labelKey: 'assistant.tool.blog_create_draft', permission: 'write' },
  { name: 'blog_update_post', labelKey: 'assistant.tool.blog_update_post', approvalKey: 'assistant.approval.blog_update_post', permission: 'destructive' },
  { name: 'blog_seo', labelKey: 'assistant.tool.blog_seo', permission: 'read' },
  { name: 'blog_apply_seo', labelKey: 'assistant.tool.blog_apply_seo', approvalKey: 'assistant.approval.blog_apply_seo', permission: 'destructive' },
  { name: 'blog_publish', labelKey: 'assistant.tool.blog_publish', approvalKey: 'assistant.approval.blog_publish', permission: 'destructive' },
  { name: 'reading_list_books', labelKey: 'assistant.tool.reading_list_books', permission: 'read' },
  { name: 'reading_book_info', labelKey: 'assistant.tool.reading_book_info', permission: 'read' },
  { name: 'reading_list_highlights', labelKey: 'assistant.tool.reading_list_highlights', permission: 'read' },
  { name: 'reading_chapter_info', labelKey: 'assistant.tool.reading_chapter_info', permission: 'read' },
  { name: 'rss_list_feeds', labelKey: 'assistant.tool.rss_list_feeds', permission: 'read' },
  { name: 'rss_list_entries', labelKey: 'assistant.tool.rss_list_entries', permission: 'read' },
  { name: 'rss_read_entry', labelKey: 'assistant.tool.rss_read_entry', permission: 'read' },
  { name: 'rss_mark', labelKey: 'assistant.tool.rss_mark', permission: 'write' },
  { name: 'scriptshub_search', labelKey: 'assistant.tool.scriptshub_search', permission: 'read' },
  { name: 'scriptshub_read', labelKey: 'assistant.tool.scriptshub_read', permission: 'read' },
  { name: 'scriptshub_create', labelKey: 'assistant.tool.scriptshub_create', permission: 'write' },
  { name: 'scriptshub_publish', labelKey: 'assistant.tool.scriptshub_publish', approvalKey: 'assistant.approval.scriptshub_publish', permission: 'destructive' },
  { name: 'scriptshub_stats', labelKey: 'assistant.tool.scriptshub_stats', permission: 'read' },
  { name: 'compare_texts', labelKey: 'assistant.tool.compare_texts', permission: 'read' },
  { name: 'list_comparisons', labelKey: 'assistant.tool.list_comparisons', permission: 'read' },
  { name: 'project_list_boards', labelKey: 'assistant.tool.project_list_boards', permission: 'read' },
  { name: 'project_list_cards', labelKey: 'assistant.tool.project_list_cards', permission: 'read' },
  { name: 'project_create_card', labelKey: 'assistant.tool.project_create_card', permission: 'write' },
  { name: 'project_create_card_from_note', labelKey: 'assistant.tool.project_create_card_from_note', permission: 'write' },
  { name: 'project_update_card', labelKey: 'assistant.tool.project_update_card', permission: 'write' },
  { name: 'project_schedule_card', labelKey: 'assistant.tool.project_schedule_card', permission: 'write' },
  { name: 'project_delete_card', labelKey: 'assistant.tool.project_delete_card', approvalKey: 'assistant.approval.project_delete_card', permission: 'destructive' },
]

export const ASSISTANT_TOOL_BY_NAME: ReadonlyMap<string, AssistantToolSpec> = new Map(
  ASSISTANT_TOOL_SPECS.map((spec) => [spec.name, spec]),
)
