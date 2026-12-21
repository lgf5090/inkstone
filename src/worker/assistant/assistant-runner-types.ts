/** Assistant runner dependency, turn input and history contracts. */
import type { AssistantConversationOrigin, AssistantModel, AssistantPageContext, AssistantSettings } from '@shared/assistant'
import { estimateTokens, type AssistantTurnScope } from '@shared/assistant'
import type { EmailAssistantContext } from '@shared/email/assistant-context'
import type { NavAssistantContext } from '@shared/nav/assistant-context'
import type { DatabaseAssistantContext } from '@shared/development/database/assistant-context'
import type { MusicAssistantContext } from '@shared/music/assistant-context'
import type { InknoteAssistantContext } from '@shared/inknote/assistant-context'
import type { TodoAssistantContext } from '@shared/todos/assistant-context'
import type { Env } from '../env'
import type { AssistantStore, ProviderRow } from './store'
import { type ChatAudioPart, type ModelTurn, type ToolCallRecord, type ToolSchema } from './upstream'
import { type ModelEndpoint } from './model-config'
import { TOOL_RESULT_RESERVE_TOKENS } from './assistant-runner-config'
export interface RunnerDeps {
  store: AssistantStore
  env: Env
  ftsEnabled: boolean
  origin: string
  executionCtx?: ExecutionContext
  settings: AssistantSettings
  /** The run lease the caller already claimed, so this turn renews and never steals another run's. */
  runToken?: number | null
}

export interface TurnInput {
  conversationId?: string
  message: string
  /** Attachment ids the reader added to this turn. */
  attachments?: string[]
  /** Tool names the reader pinned to this turn with `/`. */
  tools?: string[]
  /** Note tags and folders the reader pinned to this turn with `#`. */
  scopes?: AssistantTurnScope[]
  /**
   * What the reader had on screen when they asked: the note they were reading and the folder the
   * notebook was filtered to.
   *
   * The note is the stronger of the two — "summarise this" has to work without the reader naming the
   * note — so it is made readable for this turn, which is the one place a turn may reach past the
   * reader's standing folder scope. The folder is only a hint: it says which list they were looking at,
   * and every listing tool still filters by the scope.
   */
  contextNoteId?: string
  contextFolderId?: string
  /** The subscription the reader has open in the money app, when the question is asked beside it. */
  contextSubscriptionId?: string
  /**
   * The draft the reader has open in the canvas.
   *
   * It is a turn's working document rather than a note: the prompt carries its text, and the artifact
   * tools are what change it. The id is validated against the conversation before the first frame, so a
   * caller cannot point the model at another thread's draft.
   */
  activeArtifactId?: string
  contextTodo?: TodoAssistantContext
  contextEmail?: EmailAssistantContext
  contextNav?: NavAssistantContext
  /** The database the reader is looking at, when the question is asked beside the Studio. */
  contextDatabase?: DatabaseAssistantContext
  /** The music screen the reader has open, when the question is asked beside it. */
  contextMusic?: MusicAssistantContext
  /** The hand-written note on screen, already re-read against this account by the route. */
  contextInknote?: InknoteAssistantContext
  /** The generic page the dock is beside, already bounded by the route. */
  contextPage?: AssistantPageContext
  /**
   * The note this thread began beside.
   *
   * Separate from `contextNoteId`, which is per-turn: this one is written onto the conversation the first
   * time it is known, so coming back to the thread still says where it came from.
   */
  originNoteId?: string
  /** The composer's web-search switch: ask this model for a live web search. */
  webSearch?: boolean
  /**
   * The model the caller named for this turn.
   *
   * Absent means today's behaviour: the reader's own pick, or the router's. Present, it answers the whole
   * turn — primary call, the chain of spares behind it, and the counters filed against whichever of them
   * replied — because a turn that quietly used the account default instead of the model it was asked for
   * is indistinguishable from one that was answered correctly. Checked against ownership and against the
   * `chat` purpose where the request is read; a runner that cannot resolve it answers as an unconfigured
   * turn rather than reaching for the reader's standing pick.
   */
  modelId?: string | null
  /**
   * Answer this turn without tools.
   *
   * No schema goes out — the same path a model with `supportsTools` turned off already takes — and a call
   * the model invents anyway is refused rather than run, because a turn asked to compare two answers must
   * not write to the vault a second time after the thread's own answer already did. The refusal is filed on
   * the row, so a reader who opens the answer later can see why it cites nothing.
   */
  noTools?: boolean
  /**
   * Start the conversation this turn needs as a temporary one.
   *
   * Only read when the turn creates its own conversation: a temporary thread is one the reader started
   * that way, and a later turn cannot turn a kept conversation into one — or the reverse — because the
   * promise is about the whole thread.
   */
  ephemeral?: boolean
  /** Where a conversation this turn creates came from; absent means the reader started it. */
  origin?: AssistantConversationOrigin
  /** A child turn: it may not ask the reader or delegate again, and its approval policy is read-only. */
  subagent?: boolean
  /** When present, only these tools exist for the turn. */
  allowedTools?: readonly string[]
  retry?: boolean
  /**
   * Pick up the last answer where it stopped.
   *
   * Not a retry: nothing is thrown away and nothing is asked again. The model is handed the answer it
   * had written and told to go on, and the row is rewritten with the whole of it.
   */
  continueTurn?: boolean
  /**
   * The answer to ask again, when it is not the newest one.
   *
   * A turn in the middle of a thread is re-answered by removing it and everything after it — the later
   * turns were drawn from the answer being replaced — and the answer itself is filed as a version first,
   * so the words are recoverable even though the row is not.
   */
  retryFromMessageId?: string
  signal: AbortSignal
}

export interface HistoryEntry {
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  /**
   * The row's own id, kept because a millisecond is not an order.
   *
   * Two turns written in the same one are told apart by the rowid the store sorts on, which an id cannot
   * recover — so this is an identity, used to name the row a summary was cut at, and not a comparison.
   * Absent on an entry assembled by hand rather than read from a row.
   */
  id?: string
  calls?: ToolCallRecord[]
  images?: { mime: string, dataUrl: string }[]
  /** Recordings the turn plays with its text; set only for a wire that has the field. */
  audio?: ChatAudioPart[]
  /** The files this turn carried, named here so the bytes are read only if the window keeps the turn. */
  attachmentIds?: string[]
}

/**
 * One model a turn may be answered by, with everything needed to call it already read.
 *
 * The provider is carried beside the model because the fallback chain crosses providers — a spare model
 * is usually another service's — and re-reading it per call would make the chain and the request disagree
 * about which key and address belong to which model.
 */
export interface ResolvedCall {
  model: AssistantModel
  provider: ProviderRow
  call: ModelEndpoint
}

/**
 * What a turn cost, worked out from the prompt it was built on instead of from what the wire said.
 *
 * The provider's own numbers are preferred wherever they exist: this is what stands in when a stream ends
 * before it reports any, which is what a stopped or failed turn almost always looks like. Tool results are
 * counted because they are most of what a tool-heavy turn sends back, and they sit on the calls rather
 * than in any turn's text — leaving them out under-charged exactly the turns that cost the reader most.
 */
export function estimateTurnUsage(system: string, turns: ModelTurn[], answer: string): { inputTokens: number, outputTokens: number } {
  const inputTokens = turns.reduce(
    (total, turn) => total
      + estimateTokens(turn.content)
      + (turn.calls ?? []).reduce((sum, call) => sum + estimateTokens(call.result), 0),
    estimateTokens(system),
  )
  return { inputTokens, outputTokens: estimateTokens(answer) }
}

/**
 * What the thread may spend once the prompt has paid for itself.
 *
 * The tool block is part of the request on every protocol that takes one, and a disclosure catalog is
 * text on the turn message; both were omitted here, so a tool-heavy turn could budget a window for
 * words that the tools then pushed over the model's ceiling. The floor stays: a history with nothing
 * left is still shown a little, because an empty window is a worse answer than a slightly over-budget
 * prompt.
 */
export function historyBudgetFor(input: {
  contextTokens: number
  system: string
  turnContext: string
  tools: readonly ToolSchema[]
  catalog: string
  outputCap: number
}): number {
  const toolTokens = input.tools.reduce((total, schema) => total + estimateTokens(JSON.stringify(schema)), 0)
    + estimateTokens(input.catalog)
  return Math.max(
    500,
    input.contextTokens
      - estimateTokens(input.system)
      - estimateTokens(input.turnContext)
      - toolTokens
      - input.outputCap
      - TOOL_RESULT_RESERVE_TOKENS,
  )
}
