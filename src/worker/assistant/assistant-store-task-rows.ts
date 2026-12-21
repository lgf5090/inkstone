/** Task, project and knowledge-base row mappers. */
import { ASSISTANT_TOOL_MODES, PROJECT_MCP_MODES, parseCustomParams } from '@shared/assistant'
import type { AssistantCustomParam, ProjectMcpMode, AssistantSettings, AssistantToolMode, Project, TaskStatus , KnowledgeBase } from '@shared/assistant'
import { parseRepeatRule, type TaskRef, type TaskStep, type TaskTag, type TodoTask } from '@shared/todos/model'
import { TASK_PRIORITY_VALUES } from './assistant-store-constants'
import { decodeStringList, num, parseJson, pickEnum } from './assistant-store-core'
import type { TaskListEntry } from './assistant-store-task-contracts'
/**
 * One row of `todos_tasks` as the task reads bind against it.
 *
 * Exported because the sync stream now answers with the same shape through the same serializer, rather
 * than carrying a second, hand-maintained column list of its own — which is how N-05 happened.
 */
export interface TaskRow {
  id: string
  title: string
  description: string | null
  status: string
  priority: string
  /** The reader's Eisenhower answers, or null while the matrix derives them. */
  matrix_important: number | null
  matrix_urgent: number | null
  /** The reader's place among the list's rows, or null while nobody has moved it. */
  position: number | null
  due_at: number | null
  due_all_day: number | null
  due_on: string | null
  start_at: number | null
  project_id: string | null
  list_id: string | null
  /** The task this one is a step of, or null for a row that stands on its own. */
  parent_id: string | null
  /** The task's own icon, or null while it wears its list's. */
  icon: string | null
  /** The task's own colour, or null while it wears its list's. */
  color: string | null
  starred: number | null
  repeat_rule: string | null
  spawned_next_id: string | null
  /** `TASK_REMINDER_TIMES`: the pending instants, comma-separated, or null when there are none. */
  reminder_times: string | null
  planned_for: string | null
  note_id: string | null
  conversation_id: string | null
  created_at: number
  updated_at: number
  completed_at: number | null
  /** What the reader planned for this task, in milliseconds, or null while nobody estimated one. */
  time_estimate_ms: number | null
  /** `TASK_TIME_ROLLUP`: the task's closed ledger total, in milliseconds. */
  time_spent_ms: number | null
  /** `TASK_TIME_ROLLUP`: the instant of this task's open interval, or null while none is running. */
  running_since: number | null
  /** The row's version: 1 when written, moved on by every write path. */
  rev: number
  /** When the row was moved to the trash, or null while it is live. */
  deleted_at: number | null
  /** When the reader put the row away, or null while it is on a working surface. */
  archived_at: number | null
}

export interface TaskListRow {
  id: string
  name: string
  icon: string | null
  color: string | null
  position: number
  /** When the reader put the list away; null while it is in use. */
  archived_at: number | null
  /** The container this list sits under, or null for a top-level list. */
  parent_id: string | null
  created_at: number
  updated_at: number
}

/** The two facts one step of a parent chain has to answer: where it goes on, and whether it is live. */
export interface ParentStepRow {
  parent_id: string | null
  deleted_at: number | null
}

export interface TaskTagRow {
  id: string
  name: string
  color: string | null
  created_at: number
  updated_at: number
}

/** How many tasks one task may wait on. A screen can say that many; more is a list, not a dependency. */
export const MAX_DEPS_PER_TASK = 20

/**
 * How deep one task may sit inside another, counted from a top-level row down.
 *
 * The cap is a reading limit, not a storage one: a listing indents this many levels and a row below the
 * last one would be shown as if it were the last. Four is what the grouped listings can mark out at the
 * narrowest supported width without the indent eating the title. Refusing at the door is what keeps the
 * promise the indentation makes.
 */
export const MAX_TASK_TREE_DEPTH = 4

/**
 * A dependency set this account may not be given.
 *
 * Its own type so the HTTP boundary can answer 400 with the sentence rather than mapping every thrown
 * Error in the store to a 500 — which would tell a reader their edit was bad by lying about it.
 */
export class TaskRefusal extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TaskRefusal'
  }
}

/** One end of a `todos_task_links` row, joined to the task it points at. */
export interface DepRow {
  id: string
  title: string
  status: TaskStatus
}

/** Both directions of the dependency graph, keyed by the row that was asked about. */
export interface TaskDeps {
  dependsOn: Map<string, TaskRef[]>
  blocks: Map<string, TaskRef[]>
}

export interface TaskStepRow {
  id: string
  task_id: string
  text: string
  done: number
  position: number
  created_at: number
}

/**
 * The status column read back as the value the row actually carries.
 *
 * A status is reported verbatim rather than re-checked against a list of acceptable words and clamped.
 * The reason is the same one that put `TASK_OPEN_STATUSES` behind the count queries: every downstream
 * reader — `isTaskOpen`, `isTaskDone`, the badge SQL — decides open/finished/done by set membership, so
 * a value that is in none of those sets (an abandoned row, or one a newer build wrote straight to the
 * column) is neither owed nor finished there. If this decoder instead collapsed that same unknown value
 * to `todo`, the row would read as a debt here while the counts still excluded it — one row, two
 * answers, and the divergence is invisible until someone compares a badge with the list it summarizes.
 *
 * Only a status that is genuinely absent falls back to `todo`, which is the state a fresh task begins
 * in. The column is `NOT NULL` with a default today, so that branch is a guard, not a live path.
 */
export function decodeTaskStatus(value: unknown): TaskStatus {
  return typeof value === 'string' && value !== '' ? (value as TaskStatus) : 'todo'
}

/** A nullable answer column as two booleans and an absence, never collapsing null to false. */
export function nullableFlag(value: unknown): boolean | null {
  if (value === null || value === undefined) return null
  return value === 1 || value === true || value === '1'
}

/** The column value for a tri-state flag: null is "not answered", false is 0, true is 1. */
export function flagValue(value: boolean | null | undefined): number | null {
  if (value === null || value === undefined) return null
  return value ? 1 : 0
}

/**
 * A task row plus the page's own side reads, into the one shape every task answer uses.
 *
 * The route listing and the sync stream both serialise through here. They used to be two functions, and
 * the sync one carried a hand-written column list that had quietly lost `position`, `start_at`,
 * `time_estimate_ms` and the ledger's two rollups — so an offline device was told a task had no start
 * date, no place in the reader's order, and no running stopwatch. One serializer means one set of fields.
 */
export function toTask(
  r: TaskRow,
  extras: { tags: TaskTag[]; dependsOn: TaskRef[]; blocks: TaskRef[]; stepTotal: number; stepDone: number; reminders: number[] },
): TodoTask {
  return {
    id: r.id,
    title: r.title,
    description: r.description ?? '',
    status: decodeTaskStatus(r.status),
    priority: pickEnum(r.priority, TASK_PRIORITY_VALUES, 'medium'),
    important: nullableFlag(r.matrix_important),
    urgent: nullableFlag(r.matrix_urgent),
    position: num(r.position),
    dueAt: num(r.due_at),
    dueAllDay: (r.due_all_day ?? 0) === 1,
    dueOn: r.due_on ?? null,
    startAt: num(r.start_at),
    projectId: r.project_id,
    listId: r.list_id,
    parentId: r.parent_id,
    icon: r.icon,
    color: r.color,
    tags: extras.tags,
    dependsOn: extras.dependsOn,
    blocks: extras.blocks,
    starred: (r.starred ?? 0) === 1,
    repeat: parseRepeatRule(parseJson(r.repeat_rule)),
    spawnedNextId: r.spawned_next_id,
    reminders: extras.reminders,
    // The single reminder the quick-add preview and the assistant's task tool read: the next one to
    // fire, or none. `remindedAt` is always null now — delivery lives on the reminder row itself.
    remindAt: extras.reminders[0] ?? null,
    remindedAt: null,
    plannedFor: r.planned_for ?? null,
    noteId: r.note_id,
    conversationId: r.conversation_id,
    stepTotal: extras.stepTotal,
    stepDone: extras.stepDone,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    completedAt: num(r.completed_at),
    // The ledger's two readings ride in on the page's own select (`TASK_TIME_ROLLUP`); the estimate is
    // the row's own column. All three are absent — not zero — on a row read without those columns, so a
    // caller that never asked cannot be handed a number the database did not answer.
    timeEstimateMs: num(r.time_estimate_ms),
    timeSpentMs: num(r.time_spent_ms) ?? 0,
    runningSince: num(r.running_since),
    rev: r.rev,
    deletedAt: num(r.deleted_at),
    archivedAt: num(r.archived_at),
  }
}

export function toTaskList(r: TaskListRow, counts: { open: number; done: number }): TaskListEntry {
  return {
    id: r.id,
    name: r.name,
    icon: r.icon,
    color: r.color,
    position: r.position,
    archivedAt: r.archived_at ?? null,
    parentId: r.parent_id ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    openCount: counts.open,
    doneCount: counts.done,
  }
}

export function toTaskTag(r: TaskTagRow, openCount: number): TaskTag {
  return {
    id: r.id,
    name: r.name,
    color: r.color,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    openCount,
  }
}

export function toTaskStep(r: TaskStepRow): TaskStep {
  return {
    id: r.id,
    taskId: r.task_id,
    text: r.text,
    done: r.done === 1,
    position: r.position,
    createdAt: r.created_at,
  }
}

/**
 * A position strictly between two neighbours, or null when that gap has no room left.
 *
 * An undefined neighbour is an end: a run's first slot starts at 1000 and an append is a whole
 * thousand past the last, so the ordinary case does not depend on the midpoint at all. Steps and
 * tasks share the rule because both store a REAL order and both fold a drop between two rows.
 */
export function insertionPosition(previous: number | undefined, next: number | undefined): number | null {
  if (previous === undefined && next === undefined) return 1000
  if (previous === undefined) return next! - 1000
  if (next === undefined) return previous + 1000
  const position = previous + (next - previous) / 2
  return Number.isFinite(position) && position > previous && position < next ? position : null
}

export interface ProjectRow {
  id: string
  name: string
  description: string | null
  icon: string | null
  instructions: string | null
  note_scope: string | null
  exclude_scope: string | null
  note_ids: string | null
  model_id: string | null
  tools: string | null
  tools_limited: number | null
  tool_overrides: string | null
  skill_ids: string | null
  group_name: string | null
  settings_json: string | null
  knowledge_base_ids: string | null
  focus_sync: number | null
  time_aware: number | null
  read_project_instructions: number | null
  position: number | null
  created_at: number
  updated_at: number
}

export const DEFAULT_PROJECT_ASSISTANT_SETTINGS = {
  temperature: null as number | null,
  topP: null as number | null,
  maxOutputTokens: null as number | null,
  stream: true,
  maxToolRounds: null as number | null,
  keepRecentMessages: null as number | null,
  contextCustom: false,
  autoCompactMode: 'off' as AssistantSettings['autoCompactMode'],
  autoCompactTokens: 100_000,
  autoCompactRatio: 0.8,
  customParams: [] as AssistantCustomParam[],
  mcpMode: 'auto' as ProjectMcpMode,
  mcpServerIds: [] as string[],
}

export type ProjectAssistantSettings = typeof DEFAULT_PROJECT_ASSISTANT_SETTINGS

export function boundedNumber(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.min(max, Math.max(min, value))
}

export function decodeProjectAssistantSettings(value: string | null): ProjectAssistantSettings {
  const parsed = parseJson(value)
  const record = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? parsed as Record<string, unknown>
    : {}
  return {
    temperature: boundedNumber(record.temperature, 0, 1.5),
    topP: boundedNumber(record.topP, 0, 1),
    maxOutputTokens: record.maxOutputTokens === null || record.maxOutputTokens === undefined
      ? null
      : Math.trunc(boundedNumber(record.maxOutputTokens, 64, 200_000) ?? 0) || null,
    stream: record.stream !== false,
    maxToolRounds: record.maxToolRounds === null || record.maxToolRounds === undefined
      ? null
      : Math.trunc(boundedNumber(record.maxToolRounds, 1, 50) ?? 0) || null,
    keepRecentMessages: record.keepRecentMessages === null || record.keepRecentMessages === undefined
      ? null
      : Math.trunc(boundedNumber(record.keepRecentMessages, 1, 200) ?? 0) || null,
    contextCustom: record.contextCustom === true,
    autoCompactMode: record.autoCompactMode === 'absolute' || record.autoCompactMode === 'ratio'
      ? record.autoCompactMode
      : 'off',
    autoCompactTokens: Math.trunc(boundedNumber(record.autoCompactTokens, 10_000, 2_000_000) ?? 100_000),
    autoCompactRatio: boundedNumber(record.autoCompactRatio, 0.3, 0.95) ?? 0.8,
    customParams: parseCustomParams(record.customParams),
    mcpMode: PROJECT_MCP_MODES.includes(record.mcpMode as ProjectMcpMode)
      ? record.mcpMode as ProjectMcpMode
      : 'auto',
    mcpServerIds: decodeStringList(typeof record.mcpServerIds === 'string' ? record.mcpServerIds : JSON.stringify(record.mcpServerIds ?? [])),
  }
}

export function projectAssistantSettings(project: Pick<Project,
  'temperature' | 'topP' | 'maxOutputTokens' | 'stream' | 'maxToolRounds' | 'keepRecentMessages'
  | 'contextCustom' | 'autoCompactMode' | 'autoCompactTokens' | 'autoCompactRatio'
  | 'customParams' | 'mcpMode' | 'mcpServerIds'>): ProjectAssistantSettings {
  return {
    temperature: project.temperature,
    topP: project.topP,
    maxOutputTokens: project.maxOutputTokens,
    stream: project.stream,
    maxToolRounds: project.maxToolRounds,
    keepRecentMessages: project.keepRecentMessages,
    contextCustom: project.contextCustom,
    autoCompactMode: project.autoCompactMode,
    autoCompactTokens: project.autoCompactTokens,
    autoCompactRatio: project.autoCompactRatio,
    customParams: project.customParams,
    mcpMode: project.mcpMode,
    mcpServerIds: project.mcpServerIds,
  }
}

export function decodeToolOverrides(value: string | null): Record<string, AssistantToolMode> {
  const parsed = parseJson(value)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const out: Record<string, AssistantToolMode> = {}
  for (const [name, mode] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof name === 'string' && ASSISTANT_TOOL_MODES.includes(mode as AssistantToolMode)) {
      out[name] = mode as AssistantToolMode
    }
  }
  return out
}

export function toProject(r: ProjectRow): Project {
  const assistant = decodeProjectAssistantSettings(r.settings_json)
  return {
    id: r.id,
    name: r.name,
    description: r.description ?? '',
    icon: r.icon ?? '',
    instructions: r.instructions ?? '',
    noteScope: decodeStringList(r.note_scope),
    excludeScope: decodeStringList(r.exclude_scope),
    noteIds: decodeStringList(r.note_ids),
    modelId: r.model_id,
    tools: decodeStringList(r.tools),
    toolsLimited: Number(r.tools_limited ?? 0) === 1,
    toolOverrides: decodeToolOverrides(r.tool_overrides),
    skillIds: decodeStringList(r.skill_ids),
    group: r.group_name ?? '',
    ...assistant,
    knowledgeBaseIds: decodeStringList(r.knowledge_base_ids),
    focusSync: Number(r.focus_sync ?? 1) === 1,
    timeAware: Number(r.time_aware ?? 1) === 1,
    readProjectInstructions: Number(r.read_project_instructions ?? 0) === 1,
    position: r.position ?? 0,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

export interface KnowledgeBaseRow {
  id: string
  name: string
  description: string | null
  include_scope: string | null
  exclude_scope: string | null
  created_at: number
  updated_at: number
}

export function toKnowledgeBase(r: KnowledgeBaseRow): KnowledgeBase {
  return {
    id: r.id,
    name: r.name,
    description: r.description ?? '',
    includeScope: decodeStringList(r.include_scope),
    excludeScope: decodeStringList(r.exclude_scope),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}
