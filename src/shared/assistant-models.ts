/** Assistant model, pricing, reasoning and limit contracts. */
import type { AssistantProtocol } from './assistant-primitives'
import type { AssistantProvider } from './assistant-providers'
/**
 * The wire a model is called on: the protocol it names, and that protocol's address.
 *
 * A gateway can answer on more than one wire with one key, so a model may name its protocol and the
 * provider supplies the matching address; a protocol with no address of its own falls back to the
 * provider's base URL, which is what every provider written before the per-protocol map had. The worker
 * builds the request out of this pair and the settings screens read the model's thinking dialect off it, so
 * the rule is stated once instead of twice with room to disagree.
 */
export function modelWire(
  model: Pick<AssistantModel, 'protocol'>,
  provider: Pick<AssistantProvider, 'protocol' | 'baseUrl' | 'endpoints'>,
): { protocol: AssistantProtocol, baseUrl: string } {
  const protocol = model.protocol ?? provider.protocol
  return { protocol, baseUrl: provider.endpoints[protocol] || provider.baseUrl }
}

/**
 * One row of a vendor's own listing: what this key can call, named the way the vendor names it.
 *
 * The two token numbers are what that row said about the model, and they are absent — not zero — for the
 * services whose `/v1/models` answers with ids alone, which is OpenAI's own, Anthropic's and DeepSeek's.
 * Reading a missing one as a guess is how a provider ceiling that never existed would start shortening
 * somebody's answers.
 */
export interface AssistantVendorModel {
  id: string
  label: string
  ownedBy: string | null
  created: number | null
  contextTokens?: number | null
  maxOutputTokens?: number | null
}

/** What a model is asked to do, so the picker only offers the ones that answer. */
export const ASSISTANT_MODEL_PURPOSES = ['chat', 'image_generate', 'image_edit', 'realtime'] as const

export type AssistantModelPurpose = (typeof ASSISTANT_MODEL_PURPOSES)[number]

/**
 * How a browser reaches a realtime voice session.
 *
 * OpenAI hands the browser a short-lived secret and the audio goes to the vendor directly. ModelBest
 * authenticates the browser socket with the long-lived key itself, so that provider is reached through
 * this deployment's relay and the browser is handed a same-origin path instead of a credential.
 */
export type AssistantRealtimeSession =
  | {
    transport: 'calls' | 'legacy'
    clientSecret: string
    model: string
    baseUrl: string
    expiresAt: number | null
  }
  | {
    transport: 'modelbest'
    model: string
    relayPath: string
    expiresAt: null
  }

/** The kind of endpoint behind the id: only `text` models can hold a conversation. */
export const ASSISTANT_MODEL_KINDS = ['text', 'image', 'embedding', 'rerank'] as const

export type AssistantModelKind = (typeof ASSISTANT_MODEL_KINDS)[number]

/**
 * What the reader says the model can be *given*.
 *
 * `image` is deliberately absent: the older `vision` switch already owns that fact, the runner and its
 * tests read it, and a second column saying the same thing is a future disagreement.
 *
 * `video` was here and is gone. A tick is a promise this app has to keep, and nothing kept it: no request
 * builder in `worker/assistant/upstream.ts` has a field for a clip on any of the three protocols, and no
 * local decoder exists that could turn one into words. So a marked model was handed the clip's *name*, the
 * composer said the file could not be read, and the two disagreed about what the tick meant. A switch with
 * nobody to honour it is worse than no switch, and the stored values of the models that had it ticked are
 * dropped by `parseModelModalities` on the way out rather than migrated.
 *
 * `audio` stays because it is now kept: the OpenAI-compatible branch puts `input_audio` in the same part
 * list that already carries a picture, for the two containers a provider decodes. Read
 * `protocolCarriesAudio` with that sentence — the tick means *this model, on this wire*, and the composer
 * refuses the other two wires before the reader pays for them.
 */
export const ASSISTANT_MODEL_MODALITIES = ['audio'] as const

export type AssistantModelModality = (typeof ASSISTANT_MODEL_MODALITIES)[number]

/**
 * What a file asks for that a turn cannot otherwise answer: the two kinds of bytes a reader can hand the
 * composer that are neither decoded as text nor shown as a picture.
 *
 * Wider than `AssistantModelModality` by exactly `video`, the one thing no protocol in this app can be
 * given. Every refusal the composer and the transcript print is judged against this list, so a clip can
 * still be explained even while no switch claims to accept one.
 */
export const ATTACHMENT_SENSES = ['audio', 'video'] as const

export type AttachmentSense = (typeof ATTACHMENT_SENSES)[number]

export function parseModelModalities(value: unknown): AssistantModelModality[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((entry): entry is AssistantModelModality =>
    ASSISTANT_MODEL_MODALITIES.includes(entry as AssistantModelModality)))]
}

/**
 * Quick picks, so the reader is not typing 1048576 into a number field to get 1M.
 *
 * One ladder for every field that holds a token count — an output ceiling, an input ceiling, the context
 * window a model publishes, and the context one turn is fed. They are the same setting as far as the reader
 * is concerned and are read off the same scale, so two screens offering two sets of picks that barely
 * overlap made one number look like two different choices: 32K was pickable in the composer and unreachable
 * in the model editor, while 400K was the other way round.
 *
 * Every step counts in the unit a token is counted in: 1K is 1024, and the label under the button is the
 * same division, so the number the button saves is the number it says. A round thousand would print
 * 32_768 as 33K and read like a different setting than the one it is. The rungs above 128K are the windows
 * vendors actually publish — 192K, the 200K class, 400K, 512K and 1M — written the same way.
 */
export const TOKEN_STEPS: readonly number[] = [
  1024, 4096, 8192, 16_384, 32_768, 65_536, 131_072, 196_608, 204_800, 262_144, 409_600, 524_288, 1_048_576,
]

/**
 * One token count as the reader reads it: `256K` for a number on the ladder, `~6K` for one that is not.
 *
 * A value off the ladder is either a default the reader never chose — `DEFAULT_LIMITS.maxContextTokens` is
 * 6000 — or a number they typed, and the screen still has to say something about it. Printing the raw digits
 * of a four-million ceiling is a wall of text with no unit, so an off-ladder count gets the rounded label
 * with a `~` that admits it is approximate. Exact ladder values keep the bare label they always had.
 */
export function formatTokenStep(tokens: number): string {
  if (tokens >= 1_048_576 && tokens % 1_048_576 === 0) return `${tokens / 1_048_576}M`
  if (tokens >= 1024 && tokens % 1024 === 0) return `${tokens / 1024}K`
  // Under a K the number is already the shortest honest answer: 512 reads better as 512 than as ~1K.
  if (tokens >= 1_048_576) return `~${Math.round(tokens / 1_048_576)}M`
  if (tokens >= 1024) return `~${Math.round(tokens / 1024)}K`
  return `${tokens}`
}

/** One extra field spliced into the upstream request body, typed so a number is not sent as a string. */
export const ASSISTANT_PARAM_TYPES = ['string', 'number', 'boolean'] as const

export type AssistantParamType = (typeof ASSISTANT_PARAM_TYPES)[number]

export interface AssistantCustomParam {
  name: string
  type: AssistantParamType
  value: string
}

/**
 * How many ids a new provider may be seeded with, in one create call.
 *
 * The form can offer a vendor's whole list, which is hundreds of rows for some accounts, and creating a
 * model row per id is a write each. The cap is shared so the picker can refuse the extra ticks where the
 * reader makes them instead of the route dropping them after the fact.
 */
export const MAX_PROVIDER_MODELS = 20

/**
 * How many keys one provider may rotate through, counting the one on its own row.
 *
 * The form is one line the reader pastes a whole ring into, and every extra key is a vault write, so the
 * ceiling belongs on the parsed list rather than on the store that would otherwise write an unbounded
 * number of rows for one request.
 */
export const MAX_PROVIDER_KEYS = 10

/**
 * Splits a pasted ring into keys: commas or line breaks, trimmed, blanks and repeats dropped.
 *
 * Shared by the form (which counts what it is about to send) and the route (which is the trust boundary),
 * so the number the reader saw is the number the worker stores. The cap is enforced by the route, which
 * can refuse a list too long to store rather than quietly dropping the keys at its end.
 */
export function parseProviderKeys(raw: string): string[] {
  const parts = raw.split(/[,\r\n]/).map((entry) => entry.trim()).filter(Boolean)
  return [...new Set(parts)]
}

export const MAX_CUSTOM_PARAMS = 12

/** Parses the stored JSON, dropping anything malformed rather than sending half a request body. */
export function parseCustomParams(value: unknown): AssistantCustomParam[] {
  if (!Array.isArray(value)) return []
  return value
    .map((entry): AssistantCustomParam | null => {
      if (typeof entry !== 'object' || entry === null) return null
      const record = entry as Record<string, unknown>
      if (typeof record.name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_.]{0,40}$/.test(record.name)) return null
      const type = ASSISTANT_PARAM_TYPES.includes(record.type as AssistantParamType)
        ? record.type as AssistantParamType : 'string'
      return { name: record.name, type, value: typeof record.value === 'string' ? record.value.slice(0, 400) : '' }
    })
    .filter((entry): entry is AssistantCustomParam => entry !== null)
    .slice(0, MAX_CUSTOM_PARAMS)
}

/**
 * The body fragment the reader's own parameters add, with values coerced to the type they declared.
 *
 * The request's own skeleton is off limits: a parameter named `stream` or `messages` would otherwise
 * turn the streaming parser into a silent failure, and `tools` would let the box take back the tool
 * list the reader just switched off.
 */
export const RESERVED_PARAM_NAMES = new Set([
  'model', 'messages', 'prompt', 'contents', 'systemInstruction', 'stream', 'stream_options',
  'tools', 'tool_choice', 'generationConfig', 'max_tokens', 'max_output_tokens', 'stop', 'input',
])

export function customParamBody(params: readonly AssistantCustomParam[]): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {}
  for (const param of params) {
    if (!param.value || RESERVED_PARAM_NAMES.has(param.name)) continue
    if (param.type === 'number') {
      const numeric = Number(param.value)
      if (Number.isFinite(numeric)) out[param.name] = numeric
    } else if (param.type === 'boolean') {
      out[param.name] = param.value === 'true'
    } else out[param.name] = param.value
  }
  return out
}

/**
 * One window of a model's time-of-day pricing.
 *
 * A provider that charges by the clock publishes windows instead of one rate: DeepSeek's peak hours are
 * a different price from the rest of the day. A window overrides the model's base price for the tokens
 * recorded while it is in force; a null side inherits that side's base price, which is what lets a peak
 * window change only its output rate.
 *
 * `start` and `end` are local wall-clock times in the assistant's timezone. `end < start` is one window
 * that crosses midnight, and its weekdays belong to the day it starts on. Empty `days` means every day.
 */
export interface AssistantPricePeriod {
  id: string
  label: string
  /** ISO weekdays, 1 = Monday … 7 = Sunday. Empty means every day. */
  days: number[]
  /** `HH:MM`, local to the assistant's timezone. */
  start: string
  /** `HH:MM`, local to the assistant's timezone; earlier than `start` crosses midnight. */
  end: string
  inputPrice: number | null
  outputPrice: number | null
}

/** How many windows one model may carry; a pricing page with more than this is a table, not a model. */
export const MAX_PRICE_PERIODS = 12

/** The long edge of a period's name in the editor. */
export const MAX_PRICE_PERIOD_LABEL_CHARS = 40

export interface AssistantModel {
  id: string
  providerId: string
  model: string
  label: string
  /** Overrides the mark inferred from the model id or provider; '' means infer. */
  icon: string
  /** Null leaves the vendor default alone: the composer temperature switch off means exactly that. */
  temperature: number | null
  /**
   * What this model's answer may spend.
   *
   * This model's own number is the one that is sent; the account's ceiling answers only for a model the
   * reader has not set. Null is that "not set" — it is not a second way of writing 1024, and the two
   * used to be taken as a minimum of one another, so a model set to 64K still answered with 1024.
   */
  maxOutputTokens: number | null
  enabled: boolean
  /** How much the model is asked to think before answering; `auto` leaves the vendor's choice alone. */
  reasoning: AssistantReasoning
  /** This model's own context budget, so a 1M model is not fed like a 4K one. Null uses the global limit. */
  contextTokens: number | null
  /**
   * What the vendor's own listing said about this model, learned when the row was created.
   *
   * Kept apart from the two fields above because the two nulls mean opposite things: for `contextTokens`
   * and `maxOutputTokens` null is the reader's "inherit the account's ceiling", while here it is "nobody
   * has said". Neither column overwrites a reader's own value — detection is what the editor's ladder is
   * cut by and what its warning names, not a setting the request reads.
   */
  vendorContextTokens?: number | null
  vendorMaxOutputTokens?: number | null
  /** Whether the model may be shown a picture. On by default; a text-only upstream is turned off here. */
  vision: boolean
  /** Only a `chat` model answers the composer; the rest are listed for their own callers. */
  purpose: AssistantModelPurpose
  kind: AssistantModelKind
  /** False stops the tool schemas going out at all, which is what a model that hallucinates calls needs. */
  supportsTools: boolean
  /**
   * The account's standing refusal to let this model call anything.
   *
   * `supportsTools` says what the vendor claims the model can do; this says what the reader will have it
   * do, and the two are asked together — a model capable of writing a note is still refused when this is
   * on. The row always answers with a boolean; absent reads as off, which is every model written before
   * the switch existed and every one the editor has never touched.
   */
  noTools?: boolean
  /** Null means the reader has not said: the global limit answers for it. */
  maxInputTokens: number | null
  /** What the reader says may be given to it, beyond a picture — see ASSISTANT_MODEL_MODALITIES. */
  modalities: AssistantModelModality[]
  /** Null leaves the vendor default alone, which is what the Top-P switch off means. */
  topP: number | null
  customParams: AssistantCustomParam[]
  /**
   * Which wire this model is called on. Null follows the provider; a value is what lets one gateway key
   * serve an Anthropic-shaped model beside an OpenAI-shaped one.
   */
  protocol: AssistantProtocol | null
  /**
   * The model to try when this one cannot answer at all.
   *
   * Null is "no spare", which is what most models are. Only a failure that says something about this
   * model's own door is followed — a retired model, a provider that is down, a key out of quota — because
   * a request the provider refused on its own terms would be refused by the next model too.
   */
  fallbackModelId: string | null
  /**
   * What a million tokens of this model costs, as the provider publishes it.
   *
   * Null is "not priced" rather than free — a local model and an unpriced one look the same in a total,
   * and the statistics say which models they could not price instead of counting them as zero. Prices
   * are per million of the side they name, which is the unit every provider quotes in. These are the
   * base rates: a window in `pricePeriods` stamps the tokens it was in force for and overrides them.
   */
  inputPrice: number | null
  outputPrice: number | null
  /** The currency those two numbers are in, free text: `USD`, `CNY`, whatever the bill is in. */
  priceCurrency: string
  /**
   * Time-of-day rates. Empty means the base prices above are the whole story.
   *
   * The usage record files a turn's tokens under the window that was in force when it was written, and
   * the statistics price each bucket at that window's rate. A window whose price is null inherits the
   * matching base rate, so a provider that only changes its output rate needs one number.
   */
  pricePeriods: AssistantPricePeriod[]
}

/**
 * How much thinking a model is asked for.
 *
 * The scale runs from `off` to `max` and is the app's own, because the services do not agree on one: Claude
 * publishes five rungs of effort, a 3.x Gemini three levels, DeepSeek four, and Qwen only a switch. A model
 * is therefore offered the rungs its own service has (`reasoningRungs` in `reasoning.ts`) rather than all of
 * these, and `auto` — leaving the decision to the model — is the one value every service shares.
 */
export type AssistantReasoning = 'auto' | 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export const ASSISTANT_REASONING_LEVELS: readonly AssistantReasoning[] = [
  'auto', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max',
]

/** Token budgets a rung means for the protocols that take a number rather than a name. */
export const REASONING_BUDGET_TOKENS: Record<Exclude<AssistantReasoning, 'auto' | 'off'>, number> = {
  minimal: 512,
  low: 1024,
  medium: 4096,
  high: 10_240,
  xhigh: 32_768,
  max: 65_536,
}

/**
 * The largest number any of the three token fields will store — the context window, the input ceiling and
 * the output ceiling alike. A ceiling on the number, not a menu: it is past every window a vendor
 * publishes, so it is what "no smaller ceiling than that" is written as.
 */
export const MAX_TOKEN_CEILING = 4_000_000

/**
 * The history budget one turn is fed.
 *
 * Both ceilings in it behave the same way: the model's own number when it has one, the assistant's when it
 * does not. The smaller of the two wins, because one is the window the model publishes and the other is
 * what the reader says may be sent to it — reading the second as "no ceiling" for a model that left it
 * unset made the account's setting unreachable for every one of them.
 */
export function contextBudgetFor(
  model: Pick<AssistantModel, 'contextTokens' | 'maxInputTokens'>,
  limits: AssistantLimits,
): number {
  return Math.min(model.contextTokens ?? limits.maxContextTokens, model.maxInputTokens ?? limits.maxInputTokens)
}

/** The two numbers a model is known to be held to, or null for a bound nobody has stated. */
export interface EffectiveModelLimits {
  contextWindow: number | null
  maxOutput: number | null
}

/**
 * The tightest bound every source that speaks puts on one model.
 *
 * Two sources say anything about a model's size: the reader, who fills in the editor's fields, and the
 * vendor, whose number was learned when the row was created. The account's ceilings are deliberately not
 * candidates. `maxContextTokens` is a budget for what to send rather than a claim about any model's
 * window, and `maxOutputTokens` only answers while a model leaves its own field empty — a reader who then
 * raises that field is raising it above the account number on purpose, so neither may cut a ladder or
 * warn about a value. `null` is the honest third answer: a bound nobody knows must not be invented, and
 * the caller has to be able to tell "no ceiling" from "a small one".
 */
export function effectiveModelLimits(
  model: Pick<AssistantModel, 'contextTokens' | 'vendorContextTokens' | 'vendorMaxOutputTokens'>,
): EffectiveModelLimits {
  const contextWindow = tightestBound([model.contextTokens, model.vendorContextTokens])
  // A reply cannot be longer than the window it is written inside, so the window bounds the output too;
  // the reader's own output number is not a bound on itself, because changing it is what the field is for.
  return { contextWindow, maxOutput: tightestBound([model.vendorMaxOutputTokens, contextWindow]) }
}

/** The smallest of the numbers a source actually gave, and null when none of them did. */
export function tightestBound(candidates: readonly (number | null | undefined)[]): number | null {
  const known = candidates.filter((entry): entry is number => typeof entry === 'number' && Number.isFinite(entry) && entry > 0)
  return known.length ? Math.min(...known) : null
}

export function reasoningValue(value: unknown): AssistantReasoning {
  return typeof value === 'string' && (ASSISTANT_REASONING_LEVELS as readonly string[]).includes(value)
    ? (value as AssistantReasoning)
    : 'auto'
}

export interface AssistantLimits {
  maxOutputTokens: number
  maxContextTokens: number
  /** The ceiling behind a model whose own input ceiling is unset, the way the two above are. */
  maxInputTokens: number
  maxToolCalls: number
  maxAgentSteps: number
  maxRequestsPerDay: number
  maxScheduledRunsPerDay: number
  maxEmbeddingsPerDay: number
}

export const LIMIT_RANGES = {
  // The same scale the per-model fields use, so a ceiling set here can be inherited by a model without
  // one — a range that stopped at 8192 could not answer for a model the reader had set to 64K.
  maxOutputTokens: [64, MAX_TOKEN_CEILING],
  maxContextTokens: [1000, MAX_TOKEN_CEILING],
  maxInputTokens: [1, MAX_TOKEN_CEILING],
  maxToolCalls: [0, 20],
  maxAgentSteps: [1, 10],
  maxRequestsPerDay: [1, 2000],
  maxScheduledRunsPerDay: [0, 48],
  maxEmbeddingsPerDay: [0, 2000],
} as const satisfies Record<keyof AssistantLimits, readonly [number, number]>

export const DEFAULT_LIMITS: AssistantLimits = {
  // An answer worth reading is longer than a thousand tokens, which is roughly a page of Chinese; a turn
  // that hits this is reported as cut off with the number, so the ceiling is a real one either way.
  maxOutputTokens: 8192,
  maxContextTokens: 6000,
  // The widest ceiling there is, because this one answers for every model that has not set its own: it is
  // the number, not a limit on it, and anything smaller here would silently cap those models.
  maxInputTokens: MAX_TOKEN_CEILING,
  maxToolCalls: 10,
  maxAgentSteps: 6,
  maxRequestsPerDay: 200,
  maxScheduledRunsPerDay: 6,
  maxEmbeddingsPerDay: 200,
}

/** A Workers AI text-embedding model id: the two hubs the binding can reach, and nothing else. */
export const SEMANTIC_MODEL_PATTERN = /^@(?:cf|hf)\/[\w./-]{1,160}$/

export const DEFAULT_SEMANTIC_MODEL = '@cf/baai/bge-m3'

/** An unusable model id is replaced by the default rather than stored, so no request can name a path. */
export function semanticModelValue(value: unknown, fallback = DEFAULT_SEMANTIC_MODEL): string {
  return typeof value === 'string' && SEMANTIC_MODEL_PATTERN.test(value.trim()) ? value.trim() : fallback
}
