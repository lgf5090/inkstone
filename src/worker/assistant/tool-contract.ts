import type { AssistantSettings, AssistantToolMode } from '@shared/assistant'
import type { Env } from '../env'
import type { McpWriteContext } from '../mcp/writes'
import type { AutomationService } from './automations'
import type { MemoryHistoryService } from './memory-service'
import type { NoteScope } from './note-scope'
import type { AssistantStore, MemoryScope } from './store'

export type FieldKind = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array'

export interface FieldSpec {
  type: FieldKind
  description?: string
  enum?: readonly string[]
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
  /** `array`: entries of one type. A step list and a tag list are strings; database rows are objects. */
  items?: 'string' | 'object'
  maxItems?: number
  optional?: boolean
  /**
   * An explicit `null` is a value the tool acts on, not a missing argument.
   *
   * Only the fields whose description says "null clears it" set this. Everywhere else a null is read
   * as "the model left this out", because a model that sends null for a field it has nothing to say
   * about must not be told its call was malformed.
   */
  nullable?: boolean
}

export interface ToolContext {
  store: AssistantStore
  env: Env
  ftsEnabled: boolean
  origin: string
  settings: AssistantSettings
  timezone: string
  /** End of the reader's local day, so 'today' means the same thing in every tool. */
  dayEnd: number
  /**
   * The turn's clock. Production sets it once when the context is built so every tool in a turn
   * agrees on "now"; tests set it so a case about a fixed day does not change meaning with the hour
   * the suite happens to run at. Absent means the wall clock.
   */
  now?: number
  mode: 'chat' | 'scheduled'
  conversationId?: string
  signal?: AbortSignal
  /** Renews the turn's lease while a tool waits on the reader; false means the turn was stopped. */
  keepAlive?: () => Promise<boolean>
  /** Present only on a parent chat turn: runs one isolated child turn and returns what it produced. */
  runSubagent?: (input: { description: string, prompt: string, modelId?: string | null }) => Promise<{ text: string, toolCalls: number, tokens: number }>
  /** Starts a child that outlives this turn and reports by notification. */
  runSubagentAsync?: (input: { description: string, prompt: string, modelId?: string | null }) => Promise<{ taskId: string, status: 'running' }>
  /** The only tools a turn may reach, when it is a child; absent means the account policy alone decides. */
  allowedTools?: readonly string[]
  /** The knowledge bases the Agent linked; empty means every base the reader has. */
  knowledgeBaseIds?: readonly string[]
  /** The provider's own id for this call, reused as the note write's idempotency key. */
  callId?: string
  /** The saved database connection the reader is looking at, so the tools can default to it. */
  databaseConnectionId?: string
  navUnlockTokens?: readonly string[]
  memoryHistory: MemoryHistoryService
  /**
   * Which memories this turn may recall, edit or forget.
   *
   * The account's own, plus the project the conversation belongs to. It is one value rather than a
   * project id so that "not in a project" is a scope of its own — the account's memories and nothing
   * else — rather than the absence of a filter.
   */
  memoryScope: MemoryScope
  automations: AutomationService
  /**
   * The Agent's tool narrowing, resolved by the runner.
   *
   * `projectToolsLimited` is what tells an explicit empty list apart from "no Agent restriction"; without
   * it an Agent that meant "no tools" would look exactly like one that said nothing.
   */
  projectTools?: readonly string[]
  projectToolsLimited?: boolean
  projectToolOverrides?: Readonly<Record<string, AssistantToolMode>>
  /** Resolved once per turn by the runner: the note tools all ask it, and a second answer would be a race. */
  noteScope: () => Promise<NoteScope>
  /**
   * The key the reader stored for the web-search engine the settings name, resolved once per turn.
   *
   * `null` when the engine needs none, and `undefined` when nobody resolved it — which the search tool reads
   * as "no key", because a tool offered without the credential it must send is a call that can only fail and
   * a reader who then distrusts the engine. The value never leaves this isolate: it is written into one
   * outbound request's headers and into nothing else, and it is not a settings field, so it is not in a
   * backup, not in a listing and not in a log.
   */
  webSearchKey?: string | null
  /** Present in chat mode: the note tools write through the same path the MCP server does. */
  writeContext?: McpWriteContext
  /**
   * The draft the reader has open, so the artifact tools can default to it.
   *
   * Only the id: the tools read the row again before writing, which is what keeps a draft changed
   * between two calls from being overwritten with the copy the model last saw.
   */
  artifactContext?: { id: string }
  /**
   * This reader's external tools by their namespaced name, loaded again for the approval replay.
   *
   * The card was raised by a listing taken a minute earlier; approving runs against a fresh one, so a
   * server the reader removed in between simply has no entry here and the action reads as gone.
   */
  externalByName?: Map<string, ToolDefinition>
  /**
   * Where a tool that makes a file leaves it.
   *
   * The turn owns one of these arrays, so what `image_generate` drew is attached to the answer that
   * produced it rather than to the tool call that ran mid-stream: the reader sees the picture in the
   * reply, and reopening the thread tomorrow shows it again without the model having to be asked.
   */
  generatedAttachments?: string[]
  untrustedContent?: { seen: boolean }
  allowedUrls?: Set<string>
}

export interface PreparedTarget {
  targetId: string
  /** What the approval card names, taken from the target's own title. */
  targetLabel: string
}

interface BaseTool {
  name: string
  description: string
  permission: 'read' | 'write' | 'destructive'
  approvalByDefault?: boolean
  fields: Record<string, FieldSpec>
  maxCallsPerTurn?: number
  /**
   * A protocol tool the model uses to reach the rest of the catalog.
   *
   * It has no reader-facing label spec and never appears in the tool manager: it is not something the
   * reader grants, it is the door the deferred disclosure mode opens.
   */
  internal?: boolean
  /**
   * A tool the reader added through an external MCP server. Its arguments are validated by that server, not
   * by this file, so the schema the server sent is what the model sees and the object it sends back is
   * passed through as-is.
   */
  external?: boolean
  /**
   * A condition outside the reader's policy that has to hold before this tool is offered at all.
   *
   * A deployment capability this tool cannot work without, checked before the tool is offered: the app runs
   * on a laptop as well as on a full deployment, so a binding is often optional — and a tool whose binding
   * is missing is left out of the list rather than offered and then failing. The model would otherwise spend
   * a turn on a call that cannot succeed, and the reader would read the resulting error as their app being
   * broken. It is not a settings problem they can fix, so it is not raised as one.
   *
   * The second half is a setting the *reader* controls and cannot see from the tool list: a search tool whose
   * engine has no address, or no key, is the same silent failure, and answered the same way — not offered.
   * That is why the turn's resolved context is handed over too: whether a key exists is not a setting, and a
   * predicate with only settings to read cannot answer the question.
   */
  requires?: (env: Env, settings: AssistantSettings, ctx: ToolContext) => boolean
}

export interface ImmediateTool extends BaseTool {
  permission: 'read' | 'write'
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>
}

export interface DestructiveTool extends BaseTool {
  permission: 'destructive'
  keepArgs?: boolean
  prepare: (args: Record<string, unknown>, ctx: ToolContext) => Promise<PreparedTarget>
  /**
   * `args` is what the model proposed, replayed from the approved row. The notebook's own destructive tools
   * ignore it — deleting a note needs only its id — but an external tool call cannot be re-derived from a
   * target, so the arguments have to come back through the approval.
   */
  commit: (targetId: string, ctx: ToolContext, args: Record<string, unknown>) => Promise<unknown>
}

export type ToolDefinition = ImmediateTool | DestructiveTool

export class ToolError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ToolError'
  }
}
