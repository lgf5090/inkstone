/** Assistant settings shape, defaults, shortcuts and normalizers. */
import { assertRelayableEndpoint } from './ai-proxy-guard'
import { isValidTimeZone } from './time-zone'
import { DEFAULT_WEB_SEARCH_ENGINE_ID, webSearchEngineValue } from './web-search-engines'
import { DEFAULT_LIMITS, DEFAULT_SEMANTIC_MODEL, LIMIT_RANGES, semanticModelValue } from './assistant-models'
import { LOG_CLEANUP_STATUSES, LOG_MAX_ROWS_LIMIT, LOG_RETENTION_MAX_DAYS, LOG_RETENTION_MIN_DAYS, MAX_CUSTOM_INSTRUCTIONS_CHARS, MAX_REQUEST_TIMEOUT_MS, MAX_TITLE_PROMPT_CHARS, MIN_REQUEST_TIMEOUT_MS, record } from './assistant-primitives'
import type { AssistantLimits } from './assistant-models'
import type { ToolPermission } from './assistant-tools'
/**
 * What the reader allows a tool to do: never offered to the model, offered but held for an approval
 * press, or run on the model's own say-so.
 *
 * One vocabulary for the assistant's own tools and for the servers it calls out to, because a reader who
 * has learned what "ask" means in one place should not have to learn a second meaning in the other.
 */
export const ASSISTANT_TOOL_MODES = ['off', 'ask', 'auto'] as const

export type AssistantToolMode = (typeof ASSISTANT_TOOL_MODES)[number]

/**
 * What the assistant may do unattended, one answer per kind of tool.
 *
 * The kind is what the reader is really deciding about, not the individual tool: "ask before writing to
 * my notes" and "never delete anything" are policies about classes of action, and a reader who wanted to
 * enumerate thirty-five tools by hand would be doing the registry's job for it. The defaults are what
 * this app has always done — reads and most writes run; deletions and calendar writes wait for a press.
 */
export type AssistantToolModes = Record<ToolPermission, AssistantToolMode>

export const DEFAULT_TOOL_MODES: AssistantToolModes = { read: 'auto', write: 'auto', destructive: 'ask' }

/** What the reader allows this kind of tool to do. */
export function toolModeFor(settings: Pick<AssistantSettings, 'toolModes'>, permission: ToolPermission): AssistantToolMode {
  return settings.toolModes[permission]
}

export interface AssistantSettings {
  agentName: string
  language: 'en-US' | 'zh-CN'
  timezone: string
  activeModelId: string | null
  /**
   * The cheap model that names a conversation and offers follow-ups.
   *
   * Null follows the model that answered the turn, which is what every account did before this field
   * existed. A naming pass is a short structured call; pointing it at a small model is the whole reason
   * it is separate from the chat model.
   */
  namingModelId: string | null
  /** The system prompt for the naming pass; empty uses the built-in one. */
  titlePrompt: string
  /** Retry a failed streaming request once without streaming, before walking the failover chain. */
  autoRecover: boolean
  /** How long a primary request may take before it is treated as timed out. */
  requestTimeoutMs: number
  /**
   * Whether the request log keeps the prompt that was sent.
   *
   * Off by default. The log is a debugging tool, and a prompt is the reader's own writing: keeping it
   * turns a table meant to answer "which key failed" into a second copy of the conversation. The reader
   * who wants to inspect bodies can turn it on for a while and clear the log afterwards.
   */
  logRequestBodies: boolean
  /** Delete log rows older than this many days; 0 keeps them by age. Starred rows are never deleted. */
  logRetentionDays: number
  /** Keep at most this many rows after a write; 0 removes the ceiling. Starred rows are never deleted. */
  logMaxRows: number
  /** Which rows the age-based cleanup may take: everything, only failures, or only successes. */
  logCleanupStatus: 'all' | 'ok' | 'failed'
  /**
   * Keep stored keys visible instead of showing four characters.
   *
   * Off by default, and the only setting that puts a secret on screen without an action behind it: a
   * reader who turns it on has decided their screen is not looked at by anyone else. Every panel that
   * respects it says so, because a key on screen is a key in the next screenshot.
   */
  revealKeysAlways: boolean
  /**
   * The model a realtime voice session is opened with.
   *
   * Kept apart from `activeModelId` because a realtime model cannot answer a text turn: it speaks
   * audio, has no note tools, and is billed by audio tokens. Null means the voice screen picks the
   * first enabled realtime model, so adding one is enough to make the entry usable.
   */
  realtimeModelId: string | null
  temperature: number
  limits: AssistantLimits
  /** Recall memories by vector as well as by shared words; needs the deployment's AI binding. */
  semanticMemory: boolean
  /**
   * Which Workers AI embedding model the memory vectors come from. Any text-embedding model id works,
   * but a change orphans every stored vector until the index is rebuilt, because a vector from one
   * encoder is not comparable with one from another.
   */
  semanticModel: string
  /** Let the assistant store a lasting preference without being asked. */
  autoMemory: boolean
  /** Notice when a new memory replaces or contradicts an older one. Rule-based, no AI. */
  conflictReview: boolean
  /** Ask the model to double-check an ambiguous conflict. One request per check. */
  aiConflictCheck: boolean
  /**
   * What the assistant may do without asking, by kind of tool. Reads and most writes run unattended by
   * default; deletions and calendar writes wait for the reader's press. The composer's own chip is the same setting, seen
   * one class at a time, so there is one answer to "may it delete this?" rather than two that can drift.
   */
  toolModes: AssistantToolModes
  /**
   * A reader's decision to always allow one named tool, made at its approval card.
   *
   * It sits above the class policy but below an Agent's own switch: approval never widens what the
   * account or the Agent allows, it only stops asking again for this one tool.
   */
  toolGrants: Record<string, AssistantToolMode>
  /** Per-tool on/off and approval, the settings page's finer gate than the three classes. */
  toolSettings: Record<string, { enabled: boolean, mode?: AssistantToolMode }>
  /**
   * Whether every tool schema goes out on every request, or only a resident set plus the ones the model
   * loads. On demand trades a catalog line per tool for the full schema of tools the turn never uses.
   */
  toolDisclosure: 'all' | 'on_demand'
  /** How a turn that needs the reader (an approval, a finished answer) announces itself. */
  notifyChannel: 'off' | 'sound' | 'browser' | 'both'
  /** Keep quiet while the reader is looking at this tab; the notification centre still records it. */
  notifyOnlyUnfocused: boolean
  notifyApproval: boolean
  notifyFinish: boolean
  /** When the thread is compacted without the reader asking, measured in tokens or in window share. */
  autoCompactMode: 'off' | 'absolute' | 'ratio'
  autoCompactTokens: number
  autoCompactRatio: number
  /** Log request shape (model, protocol, bucket counts) without content or credentials. */
  llmDebug: boolean
  /** Keep the passage that was quoted into the chat marked in the editor until the note is left. */
  keepQuotedHighlight: boolean
  /** Where a quoted passage sits beside the instruction that uses it. */
  quotePlacement: 'before' | 'after'
  /** Whether an editor AI write is applied at once or shown as a diff first. */
  editApplyMode: 'preview' | 'direct'
  /** How many semantic neighbours a meaning search may return. */
  semanticTopK: number
  /** The cosine floor a neighbour must clear to be returned. */
  semanticScoreFloor: number
  /** How many characters one indexed PDF chunk holds when a book is added to the knowledge base. */
  kbChunkChars: number
  /** How many embedding batches the reader index keeps in flight at once (1 is sequential). */
  kbChunkConcurrency: number
  /** Whether a turn may delegate a self-contained subtask to a child agent. Off by default. */
  subagentEnabled: boolean
  /** Whether a child may run after the parent turn has returned, reporting by notification. */
  subagentAsyncEnabled: boolean
  /** The model child agents use; null follows the parent turn's model. */
  subagentModelId: string | null
  /** Answer from the offline stub instead of a provider, so the app is usable with no key. */
  offlineMode: boolean
  /** Which of the assistant's surfaces the container opens on. */
  startView: 'chat' | 'memory' | 'tasks' | 'automations' | 'settings'
  /** Folders the assistant may read notes from; empty means the whole vault. */
  noteScope: string[]
  sendOnEnter: boolean
  /**
   * How much of a mentioned note the turn carries.
   *
   * `full` is the old behavior: the whole note up to the mention cap. `light` carries its identity,
   * headings and a short excerpt, and leaves the model to call `read_note` for the body — the setting
   * exists because a long note named with `@` used to spend a large part of the window before the
   * question was read.
   */
  mentionMode: 'full' | 'light'
  /** The whole chat interface's scale, 0.7–1.5. */
  chatScale: number
  /** Whether inline Tab completion is offered in the note editor. Off by default. */
  tabCompletionEnabled: boolean
  /** The model completion uses; null follows the answering model. */
  tabCompletionModelId: string | null
  /** Extra instruction sent with a completion request. */
  tabCompletionConstraint: string
  /** Whether typing the trigger at the start of an empty line opens Quick Ask. */
  quickAskEnabled: boolean
  /** The 1–3 character trigger for Quick Ask. */
  quickAskTrigger: string
  /** Shrink pictures before uploading them to the model. */
  imageCompressEnabled: boolean
  /** Fetch images linked from a text/Markdown attachment into the turn. Off by default. */
  fetchExternalImages: boolean
  /** One value for both dimensions and JPEG quality, 1–100. */
  imageCompressQuality: number
  /** Include reasoning blocks in a Markdown export. */
  exportReasoning: boolean
  /** Include tool calls and their results in a Markdown export. */
  exportToolCalls: boolean
  /**
   * Standing instructions the reader wants every answer to follow.
   *
   * Sent as its own section of the system prompt, after the built-in rules and before anything about the
   * turn — so it is the reader's voice, not a way to overwrite what the assistant is allowed to do.
   */
  customInstructions: string
  /** Per-action keyboard overrides; an absent action inherits the chord in CHAT_SHORTCUTS. */
  shortcuts: AssistantShortcuts
  /**
   * Let the assistant choose which of the reader's models answers each turn.
   *
   * Off by default: a reader who picked a model expects that model, and a switch that silently changed
   * the voice would be the kind of setting nobody reads until it surprises them.
   */
  autoRoute: boolean
  /**
   * The address the built-in `web_search` tool queries, for a provider whose protocol has no search of its own.
   *
   * It is read only by the engine named in `webSearchEngine`, and only when that engine is a self-hosted
   * one: a vendor's API has its own fixed address and takes a key instead, and the key lives in its own
   * encrypted row rather than in this blob. Empty means a self-hosted search is off — the tool is not
   * offered at all — because a search that cannot be asked for is worse than no search.
   */
  webSearchEndpoint: string
  /**
   * Which engine the built-in `web_search` tool asks: one of the ids in `@shared/web-search-engines`.
   *
   * Self-hosted is the default, which is what every setup already in the field is, and what a reader who
   * configured nothing keeps. A hosted engine is not usable from this field alone — it needs the reader's
   * key, which is deliberately not a setting: see `webSearchConfigured`.
   */
  webSearchEngine: string
  /**
   * Whether a key is stored for the engine named above. Written by the server on the way out, never read in.
   *
   * Not a setting: it is deliberately absent from `DEFAULT_ASSISTANT_SETTINGS`, so `ASSISTANT_SETTING_KEYS`
   * does not name it, a PATCH cannot claim it, and the stored blob never holds it. It exists because the
   * composer's chip has to say *why* search is off, and one honest answer is "the engine you picked is
   * waiting for a key" — a fact no settings blob can carry, since the key itself lives in its own encrypted
   * row and is never handed to a browser.
   */
  webSearchKeyStored?: boolean
}

export const ASSISTANT_START_VIEWS = ['chat', 'memory', 'tasks', 'automations', 'settings'] as const

/** The chords a reader may rebind; the names are the ones CHAT_SHORTCUTS answers to. */
export const ASSISTANT_SHORTCUT_KEYS = [
  'find', 'stop', 'closePanel', 'send', 'newLine',
  'pickerPrevious', 'pickerNext', 'pickerPick', 'pickerPickAlternate',
] as const

export type AssistantShortcutName = (typeof ASSISTANT_SHORTCUT_KEYS)[number]

export type AssistantShortcuts = Partial<Record<AssistantShortcutName, string>>

export const SHORTCUT_COMBO = /^[a-z0-9]+(?:\+[a-z0-9]+){0,3}$/

/** Only known actions and syntactically valid chords are kept; anything else inherits the built-in. */
export function normalizeShortcuts(value: unknown): AssistantShortcuts {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const raw = value as Record<string, unknown>
  const out: AssistantShortcuts = {}
  for (const key of ASSISTANT_SHORTCUT_KEYS) {
    const combo = raw[key]
    if (typeof combo === 'string' && combo.length <= 40 && SHORTCUT_COMBO.test(combo.trim().toLowerCase())) {
      out[key] = combo.trim().toLowerCase()
    }
  }
  return out
}

export const DEFAULT_ASSISTANT_SETTINGS: AssistantSettings = {
  agentName: 'Inkstone Assistant',
  language: 'en-US',
  timezone: 'UTC',
  activeModelId: null,
  namingModelId: null,
  titlePrompt: '',
  autoRecover: true,
  requestTimeoutMs: 60_000,
  logRequestBodies: false,
  logRetentionDays: 7,
  logMaxRows: 2_000,
  logCleanupStatus: 'all',
  revealKeysAlways: false,
  realtimeModelId: null,
  temperature: 0.4,
  limits: { ...DEFAULT_LIMITS },
  semanticMemory: true,
  semanticModel: DEFAULT_SEMANTIC_MODEL,
  autoMemory: false,
  conflictReview: true,
  aiConflictCheck: false,
  toolModes: { ...DEFAULT_TOOL_MODES },
  toolGrants: {},
  toolSettings: {},
  toolDisclosure: 'all',
  notifyChannel: 'browser',
  notifyOnlyUnfocused: true,
  notifyApproval: true,
  notifyFinish: true,
  autoCompactMode: 'off',
  autoCompactTokens: 100_000,
  autoCompactRatio: 0.8,
  llmDebug: false,
  keepQuotedHighlight: true,
  quotePlacement: 'before',
  editApplyMode: 'preview',
  semanticTopK: 40,
  semanticScoreFloor: 0.55,
  kbChunkChars: 1_500,
  kbChunkConcurrency: 1,
  subagentEnabled: false,
  subagentAsyncEnabled: false,
  subagentModelId: null,
  offlineMode: false,
  startView: 'chat',
  noteScope: [],
  sendOnEnter: true,
  mentionMode: 'full',
  chatScale: 1,
  tabCompletionEnabled: false,
  tabCompletionModelId: null,
  tabCompletionConstraint: '',
  quickAskEnabled: true,
  quickAskTrigger: '@',
  imageCompressEnabled: true,
  fetchExternalImages: false,
  imageCompressQuality: 85,
  exportReasoning: false,
  exportToolCalls: false,
  customInstructions: '',
  shortcuts: {},
  autoRoute: false,
  webSearchEndpoint: '',
  webSearchEngine: DEFAULT_WEB_SEARCH_ENGINE_ID,
}

export function stringValue(value: unknown, fallback: string, max: number): string {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : fallback
}

/** A text field where blank is a real answer — a title prompt that means “use the built-in one”. */
export function stringAllowEmpty(value: unknown, fallback: string, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : fallback
}

export function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

export function numberInRange(value: unknown, min: number, max: number, fallback: number): number {
  const numeric = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(numeric)) return fallback
  return Math.min(max, Math.max(min, numeric))
}

export function integerInRange(value: unknown, min: number, max: number, fallback: number): number {
  return Math.trunc(numberInRange(value, min, max, fallback))
}

export function enumValue<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : fallback
}

export function stringList(value: unknown, max: number, itemMax: number): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    const trimmed = entry.trim().slice(0, itemMax)
    if (trimmed) seen.add(trimmed)
    if (seen.size >= max) break
  }
  return [...seen]
}

/**
 * The reader's tool policy, read class by class.
 *
 * Two shapes arrive here. One is the map this app writes today, where a class the reader has not touched
 * is simply absent and the default answers for it. The other is a config written before the map existed,
 * which carried one boolean for the whole destructive class: an account that had switched auto-approve on
 * gets it back as `destructive: 'auto'`, because a setting silently reverting to "ask me every time" is
 * a reader's preference being changed behind their back.
 */
export function toolModesValue(raw: Record<string, unknown>): AssistantToolModes {
  const stored = record(raw.toolModes)
  const legacy = booleanValue(raw.autoApproveWrites, false)
  return {
    read: enumValue(stored.read, ASSISTANT_TOOL_MODES, DEFAULT_TOOL_MODES.read),
    write: enumValue(stored.write, ASSISTANT_TOOL_MODES, DEFAULT_TOOL_MODES.write),
    destructive: enumValue(stored.destructive, ASSISTANT_TOOL_MODES, legacy ? 'auto' : DEFAULT_TOOL_MODES.destructive),
  }
}

export function toolGrantsValue(value: unknown): Record<string, AssistantToolMode> {
  const stored = record(value)
  const out: Record<string, AssistantToolMode> = {}
  for (const [name, mode] of Object.entries(stored)) {
    if (name.length <= 120 && typeof mode === 'string' && (ASSISTANT_TOOL_MODES as readonly string[]).includes(mode)) {
      out[name] = mode as AssistantToolMode
    }
  }
  return out
}

export function toolSettingsValue(value: unknown): Record<string, { enabled: boolean, mode?: AssistantToolMode }> {
  const stored = record(value)
  const out: Record<string, { enabled: boolean, mode?: AssistantToolMode }> = {}
  for (const [name, entry] of Object.entries(stored)) {
    if (name.length > 120) continue
    const row = record(entry)
    if (typeof row.enabled !== 'boolean') continue
    const mode = typeof row.mode === 'string' && (ASSISTANT_TOOL_MODES as readonly string[]).includes(row.mode)
      ? row.mode as AssistantToolMode
      : undefined
    out[name] = { enabled: row.enabled, ...(mode ? { mode } : {}) }
  }
  return out
}

/**
 * Every settings field a client may patch, as one list rather than as a route that names them.
 *
 * A hand-copied list is how a field stops saving without any test going red: the switch renders, the
 * request goes out, and the route forwards everything except the one key nobody added.
 */
export const ASSISTANT_SETTING_KEYS = Object.keys(DEFAULT_ASSISTANT_SETTINGS) as (keyof AssistantSettings)[]

export function normalizeLimits(value: unknown): AssistantLimits {
  const raw = record(value)
  const limits: AssistantLimits = { ...DEFAULT_LIMITS }
  for (const key of Object.keys(DEFAULT_LIMITS) as (keyof AssistantLimits)[]) {
    const [min, max] = LIMIT_RANGES[key]
    limits[key] = integerInRange(raw[key], min, max, DEFAULT_LIMITS[key])
  }
  return limits
}

/**
 * A stored or submitted settings blob is never trusted: an unknown timezone would make every due date
 * and schedule uncomputable, and a limit outside its range would either be rejected by the upstream or
 * spend the reader's quota. Anything unusable falls back to the default rather than being stored.
 */
export function normalizeAssistantSettings(value: unknown): AssistantSettings {
  const raw = record(value)
  const limits = normalizeLimits(raw.limits)
  const startView = enumValue(raw.startView, ASSISTANT_START_VIEWS, DEFAULT_ASSISTANT_SETTINGS.startView)
  return {
    agentName: stringValue(raw.agentName, DEFAULT_ASSISTANT_SETTINGS.agentName, 60),
    language: enumValue(raw.language, ['en-US', 'zh-CN'] as const, DEFAULT_ASSISTANT_SETTINGS.language),
    timezone: isValidTimeZone(typeof raw.timezone === 'string' ? raw.timezone : '')
      ? (raw.timezone as string)
      : DEFAULT_ASSISTANT_SETTINGS.timezone,
    activeModelId: typeof raw.activeModelId === 'string' && raw.activeModelId ? raw.activeModelId.slice(0, 26) : null,
    namingModelId: typeof raw.namingModelId === 'string' && raw.namingModelId ? raw.namingModelId.slice(0, 26) : null,
    titlePrompt: stringAllowEmpty(raw.titlePrompt, DEFAULT_ASSISTANT_SETTINGS.titlePrompt, MAX_TITLE_PROMPT_CHARS),
    autoRecover: booleanValue(raw.autoRecover, DEFAULT_ASSISTANT_SETTINGS.autoRecover),
    requestTimeoutMs: integerInRange(raw.requestTimeoutMs, MIN_REQUEST_TIMEOUT_MS, MAX_REQUEST_TIMEOUT_MS, DEFAULT_ASSISTANT_SETTINGS.requestTimeoutMs),
    logRequestBodies: booleanValue(raw.logRequestBodies, DEFAULT_ASSISTANT_SETTINGS.logRequestBodies),
    logRetentionDays: integerInRange(raw.logRetentionDays, LOG_RETENTION_MIN_DAYS, LOG_RETENTION_MAX_DAYS, DEFAULT_ASSISTANT_SETTINGS.logRetentionDays),
    logMaxRows: integerInRange(raw.logMaxRows, 0, LOG_MAX_ROWS_LIMIT, DEFAULT_ASSISTANT_SETTINGS.logMaxRows),
    logCleanupStatus: enumValue(raw.logCleanupStatus, LOG_CLEANUP_STATUSES, DEFAULT_ASSISTANT_SETTINGS.logCleanupStatus),
    revealKeysAlways: booleanValue(raw.revealKeysAlways, DEFAULT_ASSISTANT_SETTINGS.revealKeysAlways),
    realtimeModelId: typeof raw.realtimeModelId === 'string' && raw.realtimeModelId ? raw.realtimeModelId.slice(0, 26) : null,
    temperature: numberInRange(raw.temperature, 0, 1.5, DEFAULT_ASSISTANT_SETTINGS.temperature),
    limits,
    semanticMemory: booleanValue(raw.semanticMemory, DEFAULT_ASSISTANT_SETTINGS.semanticMemory),
    semanticModel: semanticModelValue(raw.semanticModel, DEFAULT_ASSISTANT_SETTINGS.semanticModel),
    autoMemory: booleanValue(raw.autoMemory, DEFAULT_ASSISTANT_SETTINGS.autoMemory),
    conflictReview: booleanValue(raw.conflictReview, DEFAULT_ASSISTANT_SETTINGS.conflictReview),
    aiConflictCheck: booleanValue(raw.aiConflictCheck, DEFAULT_ASSISTANT_SETTINGS.aiConflictCheck),
    toolModes: toolModesValue(raw),
    toolGrants: toolGrantsValue(raw.toolGrants),
    toolSettings: toolSettingsValue(raw.toolSettings),
    toolDisclosure: enumValue(raw.toolDisclosure, ['all', 'on_demand'] as const, 'all'),
    notifyChannel: enumValue(raw.notifyChannel, ['off', 'sound', 'browser', 'both'] as const, DEFAULT_ASSISTANT_SETTINGS.notifyChannel),
    notifyOnlyUnfocused: booleanValue(raw.notifyOnlyUnfocused, DEFAULT_ASSISTANT_SETTINGS.notifyOnlyUnfocused),
    notifyApproval: booleanValue(raw.notifyApproval, DEFAULT_ASSISTANT_SETTINGS.notifyApproval),
    notifyFinish: booleanValue(raw.notifyFinish, DEFAULT_ASSISTANT_SETTINGS.notifyFinish),
    autoCompactMode: enumValue(raw.autoCompactMode, ['off', 'absolute', 'ratio'] as const, DEFAULT_ASSISTANT_SETTINGS.autoCompactMode),
    autoCompactTokens: numberInRange(raw.autoCompactTokens, 10_000, 2_000_000, DEFAULT_ASSISTANT_SETTINGS.autoCompactTokens),
    autoCompactRatio: numberInRange(raw.autoCompactRatio, 0.3, 0.95, DEFAULT_ASSISTANT_SETTINGS.autoCompactRatio),
    llmDebug: booleanValue(raw.llmDebug, DEFAULT_ASSISTANT_SETTINGS.llmDebug),
    keepQuotedHighlight: booleanValue(raw.keepQuotedHighlight, DEFAULT_ASSISTANT_SETTINGS.keepQuotedHighlight),
    quotePlacement: enumValue(raw.quotePlacement, ['before', 'after'] as const, DEFAULT_ASSISTANT_SETTINGS.quotePlacement),
    editApplyMode: enumValue(raw.editApplyMode, ['preview', 'direct'] as const, DEFAULT_ASSISTANT_SETTINGS.editApplyMode),
    semanticTopK: numberInRange(raw.semanticTopK, 5, 100, DEFAULT_ASSISTANT_SETTINGS.semanticTopK),
    semanticScoreFloor: numberInRange(raw.semanticScoreFloor, 0, 1, DEFAULT_ASSISTANT_SETTINGS.semanticScoreFloor),
    kbChunkChars: numberInRange(raw.kbChunkChars, 300, 4_000, DEFAULT_ASSISTANT_SETTINGS.kbChunkChars),
    kbChunkConcurrency: numberInRange(raw.kbChunkConcurrency, 1, 4, DEFAULT_ASSISTANT_SETTINGS.kbChunkConcurrency),
    subagentEnabled: booleanValue(raw.subagentEnabled, DEFAULT_ASSISTANT_SETTINGS.subagentEnabled),
    subagentAsyncEnabled: booleanValue(raw.subagentAsyncEnabled, DEFAULT_ASSISTANT_SETTINGS.subagentAsyncEnabled),
    subagentModelId: typeof raw.subagentModelId === 'string' && raw.subagentModelId ? raw.subagentModelId.slice(0, 26) : null,
    offlineMode: booleanValue(raw.offlineMode, DEFAULT_ASSISTANT_SETTINGS.offlineMode),
    startView,
    noteScope: stringList(raw.noteScope, 12, 26),
    sendOnEnter: booleanValue(raw.sendOnEnter, DEFAULT_ASSISTANT_SETTINGS.sendOnEnter),
    mentionMode: enumValue(raw.mentionMode, ['full', 'light'] as const, DEFAULT_ASSISTANT_SETTINGS.mentionMode),
    chatScale: numberInRange(raw.chatScale, 0.7, 1.5, DEFAULT_ASSISTANT_SETTINGS.chatScale),
    tabCompletionEnabled: booleanValue(raw.tabCompletionEnabled, DEFAULT_ASSISTANT_SETTINGS.tabCompletionEnabled),
    tabCompletionModelId: typeof raw.tabCompletionModelId === 'string' && raw.tabCompletionModelId ? raw.tabCompletionModelId.slice(0, 26) : null,
    tabCompletionConstraint: stringAllowEmpty(raw.tabCompletionConstraint, '', 1_000),
    quickAskEnabled: booleanValue(raw.quickAskEnabled, DEFAULT_ASSISTANT_SETTINGS.quickAskEnabled),
    quickAskTrigger: (typeof raw.quickAskTrigger === 'string' && raw.quickAskTrigger.trim() && raw.quickAskTrigger.trim().length <= 3
      ? raw.quickAskTrigger.trim()
      : DEFAULT_ASSISTANT_SETTINGS.quickAskTrigger),
    imageCompressEnabled: booleanValue(raw.imageCompressEnabled, DEFAULT_ASSISTANT_SETTINGS.imageCompressEnabled),
    fetchExternalImages: booleanValue(raw.fetchExternalImages, DEFAULT_ASSISTANT_SETTINGS.fetchExternalImages),
    imageCompressQuality: integerInRange(raw.imageCompressQuality, 1, 100, DEFAULT_ASSISTANT_SETTINGS.imageCompressQuality),
    exportReasoning: booleanValue(raw.exportReasoning, DEFAULT_ASSISTANT_SETTINGS.exportReasoning),
    exportToolCalls: booleanValue(raw.exportToolCalls, DEFAULT_ASSISTANT_SETTINGS.exportToolCalls),
    customInstructions: stringValue(raw.customInstructions, DEFAULT_ASSISTANT_SETTINGS.customInstructions, MAX_CUSTOM_INSTRUCTIONS_CHARS),
    shortcuts: normalizeShortcuts(raw.shortcuts),
    autoRoute: booleanValue(raw.autoRoute, DEFAULT_ASSISTANT_SETTINGS.autoRoute),
    webSearchEndpoint: searchEndpointValue(raw.webSearchEndpoint),
    webSearchEngine: webSearchEngineValue(raw.webSearchEngine),
  }
}

/** The longest web-search address the settings will hold: one address, not a query string someone pasted. */
export const MAX_SEARCH_ENDPOINT_CHARS = 2_048

/**
 * The configured web-search address, as stored text: blank, or a public http(s) URL.
 *
 * The worker fetches this address with its own network position, on the model's say-so, which makes it the
 * same class of input as a provider's base URL — so it is vetted by the same guard, and a value that fails
 * is dropped to blank rather than stored. Blank is a real answer here: the tool is then simply not offered,
 * and the composer says so instead of running a search that returns nothing.
 */
export function searchEndpointValue(value: unknown, fallback = ''): string {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  if (!trimmed) return ''
  if (trimmed.length > MAX_SEARCH_ENDPOINT_CHARS) return fallback
  try {
    assertRelayableEndpoint(trimmed)
  } catch {
    return fallback
  }
  return trimmed
}

/**
 * Rough token counts for budgeting.
 *
 * The four-characters-per-token rule the reference project used is about right for English and wrong
 * by a factor of three for Chinese: a Han character carries roughly a whole word, so 600 Han
 * characters are near 600 tokens, not 150. Budgeting English at 4 chars/token and counting every Han
 * character (and each Japanese kana, which behaves the same way) as one token is what keeps a Chinese
 * vault from sending four times the content a Chinese reader's setting appeared to allow.
 */
export const CJK_TOKEN_PATTERN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu

export function estimateTokens(text: string): number {
  if (!text) return 0
  let cjk = 0
  CJK_TOKEN_PATTERN.lastIndex = 0
  while (CJK_TOKEN_PATTERN.exec(text) !== null) cjk++
  const other = text.length - cjk
  return cjk + Math.ceil(other / 4)
}
