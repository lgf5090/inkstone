/** Conversation, tag, folder, cursor-command and share contracts. */
import { MAX_TITLE_SUGGESTIONS, MAX_TITLE_SUGGESTION_CHARS } from './assistant-primitives'
import type { AssistantSource } from './assistant-messages'
/**
 * Clause-final marks, in both the half- and the full-width shape, that a long first line may be cut
 * after. Han is written without spaces, so the mark is the only boundary available.
 */
export const TITLE_BREAK_PUNCTUATION = ['，', '。', '、', '；', ',', '.']

/**
 * The first line of a conversation, shortened the way a reader would shorten it.
 *
 * A word boundary only exists in scripts that use spaces, so cutting an unspaced title at the last
 * space would run to the full 60 characters and then some; the Han case just takes the first clause
 * and marks the cut. An empty answer is deliberate: the row keeps no title and the client prints the
 * localized "New conversation" for it, instead of an English string frozen into the reader's database.
 */
export function titleFromMessage(message: string): string {
  const clean = message.replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  const limit = 48
  if (clean.length <= limit) return clean
  const cut = clean.slice(0, limit)
  const lastSpace = cut.lastIndexOf(' ')
  let lastClause = -1
  for (const mark of TITLE_BREAK_PUNCTUATION) lastClause = Math.max(lastClause, cut.lastIndexOf(mark))
  const breakAt = Math.max(lastSpace > 20 ? lastSpace : -1, lastClause > 8 ? lastClause : -1)
  return breakAt > 0 ? cut.slice(0, breakAt) : cut
}

/**
 * A follow-up list made safe to store and to show: trimmed, empties dropped, each line bounded, duplicates
 * removed, and the whole thing capped to {@link MAX_TITLE_SUGGESTIONS}.
 *
 * This is the one shape both sides of the column share. The naming pass runs it on what the model volunteered
 * before writing — a list of five, or of three long sentences, is trimmed to three short ones rather than
 * thrown out whole, because a partial answer is worth more than none — and the transcript read runs it again
 * on the stored value, because the same column is what a backup hands back, and a file is not held to the
 * limits the live turn was. An input that is not an array, or an array of nothing usable, becomes `[]`, which
 * is what lets the row stay absent-keyed rather than carry a field nobody renders.
 */
export function clipSuggestionList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    const clean = entry.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_SUGGESTION_CHARS)
    if (!clean || out.includes(clean)) continue
    out.push(clean)
    if (out.length >= MAX_TITLE_SUGGESTIONS) break
  }
  return out
}

/**
 * One of the reader's own tags, as the chat list shows it. Tags live in the note tag table.
 *
 * `isPinned` is optional because the two producers are different reads of that table: the filter list
 * carries it so the assistant can pin like the notebook sidebar does, while the chips shown on a
 * conversation are just its labels. A consumer that has to sort or group on it should treat a missing
 * value as unpinned rather than guess.
 */
export interface ConversationTag {
  id: string
  name: string
  color: string | null
  isPinned?: boolean
}

/** Ceilings for one turn's inline picks, so a composer cannot ask for the whole vault. */
export const MAX_TURN_TOOLS = 6

export const MAX_TURN_SCOPES = 6

/**
 * How many pages one project may name as its knowledge base.
 *
 * One number for both sides of the wire: the editor stops offering a pick past it and the route refuses a
 * body that carries more, because the list travels in the system prompt on every turn under the project.
 * Past this many, the folder scope is the right tool rather than a longer list.
 */
export const MAX_PROJECT_NOTES = 24

export interface AssistantConversation {
  id: string
  title: string
  pinned: boolean
  /** The reader's own shortlist, separate from the pinned order the list opens in. */
  starred: boolean
  /**
   * Put away without being deleted: still searchable, still backed up, but out of the everyday list.
   *
   * Distinct from the two flags above because it is the one that hides a row rather than marking it.
   */
  archived: boolean
  /**
   * A conversation the reader asked not to keep.
   *
   * It is stored all the same — a thread that vanished on a reload would lose the thought the reader was
   * in the middle of — but it is kept out of every listing, out of search and out of a backup, and the
   * hourly sweep deletes it once it has gone untouched for {@link EPHEMERAL_CONVERSATION_RETENTION_DAYS}.
   * That is the promise the UI makes, so it is the one the queries keep.
   */
  ephemeral: boolean
  /**
   * The conversation this one was forked from; null for one that started its own thread.
   *
   * A label on the tree and nothing more: a fork copies its turns, so deleting either side leaves the
   * other whole and the id is allowed to point at a conversation that no longer exists.
   */
  parentId?: string | null
  /** Source message where a fork diverged; null for an unanchored conversation fork. */
  forkSourceMessageId?: string | null
  /** Copied message in this fork that corresponds to the source anchor. */
  forkTargetMessageId?: string | null
  /** A folder from the notebook's own tree; null means the conversation is unfiled. */
  folderId: string | null
  /** The project this conversation belongs to, whose instructions and knowledge it inherits. */
  projectId?: string | null
  /**
   * The note this thread was started from.
   *
   * A label, like the parent id: it is what lets the thread say where it came from when the reader comes
   * back to it. It is not a search key — the list endpoint filters by text, folder, project and tag, and
   * nothing reads this one.
   */
  noteId?: string | null
  createdAt: number
  updatedAt: number
  messageCount: number
  /** Only the list endpoints fill these in, so the thread view stays cheap. */
  tags?: ConversationTag[]
  /** Rolling summary of the messages that no longer fit the context window. */
  summary?: string | null
  summaryUpto?: number | null
  /**
   * The first message that matched a list search, with a short excerpt around the hit.
   *
   * Only a search fills this in. It is what turns "this thread contains the word" into a row the reader
   * can judge without opening it, and what the click scrolls to once the thread is open.
   */
  match?: { messageId: string, snippet: string } | null
  /** Search relevance tier: exact title, title substring, source note, then message body. */
  matchRank?: number
  /**
   * This thread's own overrides, read before the Agent's standing choice and the model's defaults.
   *
   * Absent fields mean "inherit": an empty conversation setting is not the same as a value equal to the
   * account default, because changing that default later should move this thread with it.
   */
  settings?: AssistantConversationSettings
  /** Where the thread came from, so a routine's or a sub-agent's thread can be picked out of the list. */
  origin?: AssistantConversationOrigin
}

/** Longest per-thread instruction, kept short enough that one thread cannot crowd out the built-in rules. */
export const MAX_CONVERSATION_SYSTEM_PROMPT_CHARS = 8_000

/** The places a conversation can come from; a thread started by the reader is `chat`. */
export const CONVERSATION_ORIGINS = ['chat', 'automation', 'subagent', 'import'] as const

export type AssistantConversationOrigin = (typeof CONVERSATION_ORIGINS)[number]

/**
 * What one conversation may override.
 *
 * Temperature and top-p are nullable on purpose: a reader can pin a value without clearing it, and
 * clearing it restores the model's own default rather than writing today's default into the row.
 */
export interface AssistantConversationSettings {
  modelId?: string | null
  temperature?: number | null
  topP?: number | null
  webSearch?: boolean
  /** A smaller prompt window for one thread, never larger than the model's own ceiling. */
  maxContext?: number | null
  /** A per-thread output ceiling, never larger than the model's own ceiling. */
  maxOutputTokens?: number | null
  /** A per-thread instruction appended after the account's custom instructions. */
  systemPrompt?: string | null
}

export const CONVERSATION_SETTING_KEYS = ['modelId', 'temperature', 'topP', 'webSearch', 'maxContext', 'maxOutputTokens', 'systemPrompt'] as const

/**
 * Reads a stored or submitted override, keeping only the fields this version knows.
 *
 * An unknown key is dropped here as well as refused by the route: rows restored from a newer backup
 * must not make an older build send a field its request builder has never heard of. An invalid value
 * becomes "inherit" rather than a zero, which would silently change what the model is asked.
 */
export function normalizeConversationSettings(raw: unknown): AssistantConversationSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const record = raw as Record<string, unknown>
  const out: AssistantConversationSettings = {}
  if (typeof record.modelId === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(record.modelId)) out.modelId = record.modelId
  else if (record.modelId === null) out.modelId = null
  if (typeof record.temperature === 'number' && Number.isFinite(record.temperature) && record.temperature >= 0 && record.temperature <= 1.5) out.temperature = record.temperature
  else if (record.temperature === null) out.temperature = null
  if (typeof record.topP === 'number' && Number.isFinite(record.topP) && record.topP >= 0 && record.topP <= 1) out.topP = record.topP
  else if (record.topP === null) out.topP = null
  if (typeof record.webSearch === 'boolean') out.webSearch = record.webSearch
  if (typeof record.maxContext === 'number' && Number.isInteger(record.maxContext) && record.maxContext >= 1_000 && record.maxContext <= 2_000_000) out.maxContext = record.maxContext
  else if (record.maxContext === null) out.maxContext = null
  if (typeof record.maxOutputTokens === 'number' && Number.isInteger(record.maxOutputTokens) && record.maxOutputTokens >= 1 && record.maxOutputTokens <= 1_000_000) out.maxOutputTokens = record.maxOutputTokens
  else if (record.maxOutputTokens === null) out.maxOutputTokens = null
  if (typeof record.systemPrompt === 'string') out.systemPrompt = record.systemPrompt.slice(0, MAX_CONVERSATION_SYSTEM_PROMPT_CHARS)
  else if (record.systemPrompt === null) out.systemPrompt = null
  return out
}

/** Whether the caller named a key this version does not understand. */
export function unknownConversationSettingKeys(raw: unknown): string[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return []
  const known = new Set<string>(CONVERSATION_SETTING_KEYS)
  return Object.keys(raw).filter((key) => !known.has(key))
}

export const CURSOR_COMMAND_EXECUTIONS = ['quick-ask-ask', 'quick-ask-rewrite', 'add-to-composer', 'add-and-send'] as const

export type CursorCommandExecution = (typeof CURSOR_COMMAND_EXECUTIONS)[number]

/** A reusable instruction the reader can run from a selection or the command palette. */
export interface AssistantCursorCommand {
  id: string
  label: string
  instruction: string
  execution: CursorCommandExecution
  enabled: boolean
  position: number
  createdAt: number
  updatedAt: number
}

export const MAX_CURSOR_COMMAND_LABEL_CHARS = 80

export const MAX_CURSOR_COMMAND_INSTRUCTION_CHARS = 4_000

export const MAX_CURSOR_COMMANDS = 100

/**
 * How many conversations one page of the sidebar carries.
 *
 * A page rather than everything: the list is walked from the top, and a reader with a thousand threads
 * should not pay for all of them to see the ten they came back to. The next page is asked for by cursor.
 */
export const CONVERSATION_PAGE_SIZE = 30

/**
 * How many messages one page of a thread carries.
 *
 * The newest page is what opening a conversation costs; older turns arrive when the reader scrolls to
 * the top and asks for them.
 */
export const MESSAGE_PAGE_SIZE = 60

/** A folder of the note tree, with how many conversations it holds. */
export interface ChatFolderNode {
  id: string
  name: string
  parentId: string | null
  icon: string | null
  color: string | null
  count: number
}

/** A project, with how many conversations answer under its brief. */
export interface ChatProjectNode {
  id: string
  name: string
  count: number
}

/** The link a published conversation is read at, in the shape every share in this app uses. */
export interface ConversationShareInfo {
  slug: string
  url: string
  hasPassword: boolean
  expiresAt: number | null
  views: number
  createdAt: number
}

/**
 * A published conversation as a stranger reads it.
 *
 * Every field here is one somebody looking over the reader's shoulder would have seen: who spoke, what
 * they said, when, which model answered, and the pages a search consulted. Reasoning, tool rows and
 * attachments are deliberately absent — they quote the reader's own notes and files — and the worker
 * builds this shape instead of stripping a row, so nothing new can leak into it by being added to a
 * message later.
 */
export interface PublicConversation {
  title: string
  createdAt: number
  updatedAt: number
  messages: Array<{
    role: 'user' | 'assistant'
    content: string
    createdAt: number
    modelLabel: string
    sources?: AssistantSource[]
  }>
  author: { name: string, avatarUrl: string }
  site: { name: string }
  share: { slug: string }
}
