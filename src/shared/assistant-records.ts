/** Memory, task, project, knowledge-base, automation and notification records. */
import { parseScheduleSpec, type ScheduleSpec } from './assistant-schedule'
import type { AssistantCustomParam } from './assistant-models'
import type { AssistantMemoryCategory, AssistantMemorySource, AssistantMemoryStatus, AutomationKind, AutomationStatus, TaskPriority, TaskStatus } from './assistant-primitives'
import type { AssistantToolMode } from './assistant-settings'
export interface AssistantMemory {
  id: string
  content: string
  category: AssistantMemoryCategory
  source: AssistantMemorySource
  status: AssistantMemoryStatus
  supersededBy: string | null
  /** Only when the text stated one: `YYYY`, `YYYY-MM` or `YYYY-MM-DD`. Never guessed. */
  validFrom: string | null
  validUntil: string | null
  /**
   * The project this fact belongs to, or null for one that belongs to the account.
   *
   * A project is a context — a client, an engagement, a piece of work — and what is true inside one is
   * not automatically true in the next. So a fact is filed where it was learned, and a turn answering
   * inside a project recalls that project's facts plus the account's own, never another project's.
   */
  projectId: string | null
  /**
   * The note this fact was written out as, when the reader asked for one.
   *
   * A pointer rather than a copy: the memory stays the fact, and the note is where it can be edited as
   * prose. Null means it has not been written out — not that it was written out and lost — so the list
   * offers "save as a note" only while it is null.
   */
  noteId: string | null
  createdAt: number
  updatedAt: number
}

export interface MemoryReview {
  id: string
  memory: AssistantMemory
  other: AssistantMemory
  relationship: 'contradiction' | 'possible_update'
  reason: string
  createdAt: number
}

export interface Task {
  id: string
  title: string
  description: string
  status: TaskStatus
  priority: TaskPriority
  dueAt: number | null
  projectId: string | null
  createdAt: number
  updatedAt: number
  completedAt: number | null
}

export const PROJECT_MCP_MODES = ['off', 'auto', 'manual'] as const

export type ProjectMcpMode = (typeof PROJECT_MCP_MODES)[number]

export interface Project {
  id: string
  name: string
  description: string
  /** The Agent's mark, in the same stored forms a provider or model icon uses. Empty means inferred. */
  icon: string
  /**
   * What every conversation inside this project is answered under.
   *
   * It rides in the system prompt beside the reader's own instructions, so it is a standing brief rather
   * than a per-turn one — the reason a project exists at all, as opposed to a folder that only files.
   */
  instructions: string
  /**
   * The folders this project reads its knowledge from, as folder ids.
   *
   * Empty is "the account's own scope answers", not "nothing": a project that names no folders has not
   * said anything, and saying nothing cannot narrow what the reader already allowed.
   */
  noteScope: string[]
  /**
   * Folders this project must not read, even when a parent folder is in `noteScope`.
   *
   * Exclusion wins over inclusion, and the account's own scope is the ceiling both are applied to.
   */
  excludeScope: string[]
  /**
   * The pages this project reads by name, as note ids.
   *
   * Beside `noteScope` rather than inside it, because the two select at a different grain and one merged
   * list could not say which: a folder says "everything in here", this says "these three pages, wherever
   * they sit". Only ids this account owns reach the column — the route refuses the rest rather than
   * dropping them, because a project that quietly kept a third of a selection would report a knowledge
   * base the reader never chose.
   */
  noteIds: string[]
  /** The model this project prefers, when the reader has said so. */
  modelId: string | null
  /**
   * Names of the built-in tools this Agent may use.
   *
   * Empty with `toolsLimited` off means "inherit the account's tool policy". An explicit empty list with
   * `toolsLimited` on means "no tools"; the second boolean exists because those two states cannot be told
   * apart in a JSON array otherwise.
   */
  tools: string[]
  toolsLimited: boolean
  /** Per-tool approval overrides for this Agent; tools not named follow the account's class policy. */
  toolOverrides: Record<string, AssistantToolMode>
  /** The reader's saved skills this Agent injects or may load. */
  skillIds: string[]
  /** How the assistant list groups this Agent; empty is the ungrouped section. */
  group: string
  /** One assistant's own sampling, when it has said anything. Null follows the model. */
  temperature: number | null
  topP: number | null
  /** A ceiling for one answer; null keeps the model's own. */
  maxOutputTokens: number | null
  /** Whether a turn with no tools may answer in one request instead of streaming. */
  stream: boolean
  /** The most model requests one turn may make; null is the account's own bound. */
  maxToolRounds: number | null
  /** How many recent turns the assistant keeps; null keeps the whole thread. */
  keepRecentMessages: number | null
  /** Whether this assistant overrides the account's automatic-compaction thresholds. */
  contextCustom: boolean
  autoCompactMode: 'off' | 'absolute' | 'ratio'
  autoCompactTokens: number
  autoCompactRatio: number
  /** Extra request-body fields this assistant adds, beyond its model's. */
  customParams: AssistantCustomParam[]
  /** Whether MCP tools are off, follow the reader's per-tool modes, or wait for a press on every call. */
  mcpMode: ProjectMcpMode
  /** The servers this assistant may use; empty means every enabled server. */
  mcpServerIds: string[]
  /** The knowledge bases this assistant answers from; empty means the whole notebook. */
  knowledgeBaseIds: string[]
  /** Whether the note on screen rides in the prompt. */
  focusSync: boolean
  /** Whether the current time rides in the prompt. */
  timeAware: boolean
  /** Whether a root `AGENTS.md` / `CLAUDE.md` note is read as project instructions. */
  readProjectInstructions: boolean
  /** Order in the Agent picker; lower first, ties fall back to name. */
  position: number
  createdAt: number
  updatedAt: number
}

/**
 * A named slice of the notebook's AI index.
 *
 * It owns no vectors: the same account-wide embeddings answer every knowledge base, and the scope below
 * decides which hits may be returned. That is what lets a reader split "work" from "reading" without
 * paying for a second index, and why changing a scope never requires a rebuild.
 */
export interface KnowledgeBase {
  id: string
  name: string
  description: string
  /** Folders whose notes belong to this knowledge base. Empty means the whole notebook. */
  includeScope: string[]
  /** Folders excluded even when a parent is included. */
  excludeScope: string[]
  createdAt: number
  updatedAt: number
}

export interface Automation {  id: string
  name: string
  kind: AutomationKind
  message: string
  schedule: ScheduleSpec
  enabled: boolean
  status: AutomationStatus
  nextRun: number | null
  lastRun: number | null
  lastResult: string | null
  lastError: string | null
  runCount: number
  /**
   * The folder a `note_write` routine files its answer into.
   *
   * Kept beside `targetNoteId` rather than merged into one "target" union because the two are read by
   * different questions: one says "make a page in here every time", the other says "rewrite this page".
   * Exactly one of them is set for a `note_write`, and both are null for every other kind — the create
   * refuses any other combination, because a schedule that quietly lost its folder would run forever and
   * write nothing. The id is only ever one this account owns; a stranger's is refused where it is set.
   */
  targetFolderId: string | null
  /** The page a `note_write` routine rewrites instead of making a new one. */
  targetNoteId: string | null
  createdAt: number
  updatedAt: number
}

export interface AutomationRun {
  id: string
  automationId: string
  automationName: string
  startedAt: number
  finishedAt: number | null
  status: 'running' | 'success' | 'error' | 'skipped'
  result: string | null
  error: string | null
  /**
   * The page this run wrote, when it wrote one.
   *
   * The receipt has to name the note, not only say that something succeeded: the reader looking at a
   * schedule that rewrote a page every morning wants to open that page. Null for every run that did not
   * file a note, including the failed ones — a pointer at nothing would be worse than none.
   */
  noteId: string | null
}

export interface AssistantNotification {
  id: string
  title: string
  body: string
  automationId: string | null
  /** The plan this delivery was about, when it was about one. See the in-app channel. */
  subscriptionId: string | null
  /**
   * Where the notice is about, as `<app>:<id>` — `todo:<task id>` first.
   *
   * Not a URL, and not the caller's to shape: the client resolves the pair inside its own origin, so a
   * writer cannot aim a reader's press somewhere this deployment never chose. Null is a notice that
   * points nowhere — a digest, a finished run — which the notification centre expands instead of
   * navigating on.
   */
  link: string | null
  readAt: number | null
  createdAt: number
}

/** What an assistant backup reported after a merge, so the toast can say what arrived. */
export interface AssistantImportSummary {
  conversations: number
  /** The drafts those conversations were carrying, restored with them. */
  artifacts: number
  /** The snapshots those drafts were carrying, restored with them. */
  artifactVersions: number
  messages: number
  /** Answers the reader had paged away from, restored with their threads. */
  answerVersions: number
  attachments: number
  memories: number
  tasks: number
  projects: number
  automations: number
  notifications: number
  skipped: string[]
}

export function normalizeScheduleForStorage(value: unknown): ScheduleSpec | null {
  return parseScheduleSpec(value)
}
