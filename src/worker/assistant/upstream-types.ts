/** Assistant upstream contracts, stop reasons, requests, retries and error types. */
import { type AssistantReasoning, type ChatAudioFormat, type ReasoningDialect } from '@shared/assistant'
export interface ToolSchema {
  name: string
  description: string
  /** A JSON Schema object, built by `toolSchemaFor` from the tool's own declared parameters. */
  parameters: Record<string, unknown>
}

export interface ToolCallRecord {
  id: string
  name: string
  args: unknown
  result: string
  error: boolean
  /**
   * Gemini's opaque signature for the function call, echoed back verbatim on the next request.
   *
   * Google rejects a follow-up tool turn without it, so it is carried with the call rather than
   * discarded at the wire; the other protocols ignore the field.
   */
  signature?: string
}

/**
 * One recording the model is handed with this turn.
 *
 * `base64` is the encoded bytes with no `data:` prefix in front of them — the field wants the bare string —
 * and `format` is the container name the provider agrees to decode, decided by `audioFormatFor` in the
 * shared module rather than guessed here. Only the OpenAI-compatible builder reads this; the other two have
 * no field for it, which is what `protocolCarriesAudio` exists to keep the turn and the wire agreeing on.
 */
export interface ChatAudioPart {
  mime: string
  base64: string
  format: ChatAudioFormat
}

/** One turn of history as the providers need it: text, plus the calls an assistant turn made. */
export interface ModelTurn {
  role: 'user' | 'assistant'
  content: string
  calls?: ToolCallRecord[]
  /**
   * Images the model is shown with this turn, as data URLs. The reader's text stays in `content`; these
   * ride beside it, which is what each protocol's own multi-part shape expects.
   */
  images?: { mime: string, dataUrl: string }[]
  /**
   * Recordings the model is played with this turn.
   *
   * Set only for a wire that has the field, so a turn that carries audio never arrives on a protocol that
   * would answer it with a refusal.
   */
  audio?: ChatAudioPart[]
}

export type UpstreamEvent
  = | { type: 'text', delta: string }
    | { type: 'reasoning', delta: string }
    | { type: 'tool-call', id: string, name: string, args: unknown, signature?: string }
    /** Pages the vendor reported as consulted, named the way the vendor names them. */
    | { type: 'sources', sources: UpstreamSource[] }
    | { type: 'usage', inputTokens: number, outputTokens: number, cachedInputTokens?: number }
    /** The model was cut off at the output cap rather than stopping by itself. */
    | { type: 'truncated' }
    /** The provider stopped the answer under one of its own rules. */
    | { type: 'stop-reason', reason: UpstreamStopReason }

/**
 * A finish that is not the model having simply run out of things to say.
 *
 * All three mean "what you are reading was cut short by a rule", and a stream that ends on one otherwise
 * looks exactly like a reply that arrived whole. `stop`, `stop_sequence` and `tool_calls` are deliberately
 * absent: a model that ended on its own marker answered as much as it meant to.
 */
export type UpstreamStopReason = 'refusal' | 'content_filter' | 'safety'

/**
 * The names the vendors give a rule-driven stop, as they spell them.
 *
 * One table rather than a branch per wire, because the vendors borrow each other's vocabulary: a relay
 * that imitates OpenAI may answer `refusal` where OpenAI would answer `content_filter`.
 */
export const STOP_REASONS: Record<string, UpstreamStopReason> = {
  refusal: 'refusal',
  content_filter: 'content_filter',
  // Gemini names the same block several ways, and upper-cases everything.
  SAFETY: 'safety',
  IMAGE_SAFETY: 'safety',
  RECITATION: 'safety',
  PROHIBITED_CONTENT: 'content_filter',
  BLOCKLIST: 'content_filter',
  SPII: 'content_filter',
}

/** The rule a vendor's finish name stands for, or null when the model stopped for no rule at all. */
export function stopReasonFor(value: unknown): UpstreamStopReason | null {
  return typeof value === 'string' ? STOP_REASONS[value] ?? null : null
}

export interface UpstreamSource {
  url: string
  title: string
  cited?: string
}

export interface UpstreamRequest {
  baseUrl: string
  apiKey: string
  model: string
  system: string
  turns: ModelTurn[]
  tools: ToolSchema[]
  maxOutputTokens: number
  /** Null leaves the vendor's own sampling default untouched. */
  temperature: number | null
  /** Null means the same for Top-P. */
  topP?: number | null
  /** Extra fields the reader typed into the model's own parameter list. */
  extraBody?: Record<string, string | number | boolean>
  /** How much the model is asked to think. `auto` sends nothing and lets the vendor decide. */
  reasoning: AssistantReasoning
  /**
   * The vendor's thinking shape when the reader pinned it on the provider.
   *
   * Null leaves the decision to `reasoningDialect`, which reads the address and the model's own name —
   * right for every service that announces itself and no help at all for a gateway that does not.
   */
  reasoningDialect?: ReasoningDialect | null
  /**
   * The reader asked for a live web search this turn.
   *
   * Only two of the three protocols have a vendor-side search tool to say that with; where there is none,
   * the runner does something else rather than sending a field that would be ignored.
   */
  webSearch?: boolean
  /**
   * Ask for the answer as one JSON object rather than as prose.
   *
   * This is a request, not a guarantee: two of the three wires have a field for it, and a relay is free to
   * ignore the one it has. So the caller still has to read JSON out of text — this only makes the answer
   * likely to *be* JSON, which is what turns a parser that guesses into a parser that rarely has to.
   */
  structured?: boolean
  /** Absent means one attempt: the caller is the one that knows whether repeating a failure is useful. */
  retry?: UpstreamRetry
  signal: AbortSignal
}

/**
 * How a failed attempt is followed up.
 *
 * A provider that rate-limits, goes down for a moment, or refuses one key is usually answering fine a
 * second later, so the same request is worth sending again. `attempts` is how many extra tries are
 * allowed, and `rotateKey` is what makes a retry worth anything on an account holding several keys: a
 * 429 or a 401 is the one failure a different key fixes, and the ring hands the next attempt the least
 * recently used one.
 */
export interface UpstreamRetry {
  /** Extra attempts after the first. */
  attempts: number
  /** The first backoff in ms, doubled per attempt. Overridable so a test does not sit on the clock. */
  baseMs?: number
  /** The key for the next attempt. Absent leaves the same key on the wire. */
  rotateKey?: () => Promise<string>
  /**
   * Told about each attempt that failed, before anything is decided about retrying.
   *
   * The caller is the only one that knows which of the reader's keys was on the wire — the request carries
   * a key, not a row id — and "which key is broken" is a thing the settings screen has to be able to say.
   * Awaited, so a key that failed twice in one turn is counted twice rather than once.
   */
  onAttemptFailed?: (error: UpstreamError, apiKey: string, request?: UpstreamRequest) => void | Promise<void>
  /**
   * Told once, when an attempt starts producing rather than when it finishes.
   *
   * This is the earliest proof that the key works, and the caller is the only one that can turn that into
   * "the cooldown this key earned is no longer true". Waiting for the turn to end would keep a recovered
   * key at the back of the ring for the rest of the answer.
   */
  onAttemptSucceeded?: (apiKey: string, request?: UpstreamRequest) => void | Promise<void>
}

export class UpstreamError extends Error {
  constructor(
    readonly kind: 'auth' | 'rate' | 'quota' | 'unreachable' | 'unsupported' | 'bad-request' | 'timeout',
    message: string,
    readonly status?: number,
    /**
     * How long the provider asked the caller to wait, in ms, when it said so.
     *
     * A 429 usually names a number, and guessing shorter than it only earns another 429 — so this is
     * believed over the caller's own backoff when it is present.
     */
    readonly retryAfterMs?: number,
  ) {
    super(message)
    this.name = 'UpstreamError'
  }
}
