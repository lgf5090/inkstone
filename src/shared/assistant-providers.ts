/** Provider, key, request log and usage-stat record shapes plus their pure helpers. */
import { ASSISTANT_PROTOCOLS } from './assistant-primitives'
import type { AssistantProtocol, ReasoningDialect } from './assistant-primitives'
/**
 * What the assistant's provider records look like. `apiKey` never appears: the ciphertext lives in the
 * `chat_providers` row and the plaintext only ever exists inside the worker call that signs the
 * upstream request, so no route can echo a key back to a browser.
 */
export interface AssistantProvider {
  id: string
  label: string
  /** A stored mark (`brand:…`, `emoji:…`, `lucide:…`, or an uploaded data URL), or '' to infer one. */
  icon: string
  protocol: AssistantProtocol
  baseUrl: string
  /**
   * A second address per protocol, for the gateway that answers on more than one wire.
   *
   * Only the protocols the reader filled in are here; a model that asks for a protocol this map carries is
   * called through that address instead of `baseUrl`.
   */
  endpoints: Partial<Record<AssistantProtocol, string>>
  hasKey: boolean
  /** Last four characters, for the settings row that has to prove which key is stored. */
  keyHint: string
  /**
   * When this provider's own key last signed a call, or null if it never has.
   *
   * The ring's first key has no row of its own, so without this the panel could say 'never used' about
   * a key that answers every turn — which reads as 'my primary key is not being used'.
   */
  keyLastUsedAt: number | null
  /**
   * The thinking shape the reader pinned for this address, or null to let it be read off the address.
   *
   * A service that announces itself in its hostname and model names needs no pin; a gateway, a proxy or a
   * vendor whose naming is guesswork is exactly what this is for.
   */
  reasoningDialect: ReasoningDialect | null
  /**
   * Keep one key on every turn instead of rotating through the ring.
   *
   * Rotation spreads a rate limit across keys, which is why it is the default. A vendor's prompt cache is
   * keyed on the request prefix and is per account, so rotating throws that cache away on every turn — a
   * provider whose ring is about a quota rather than a limit may prefer to sit on one key and pay less.
   */
  sticky: boolean
  createdAt: number
  updatedAt: number
}

/**
 * One extra key a provider rotates through, as the settings screen reads it back.
 *
 * The plaintext never leaves the worker: this carries the same last-four hint the provider's own key
 * does, plus what the rotation has learned about it — when it last answered and what it last said when
 * it did not.
 */
export interface AssistantProviderKey {
  id: string
  providerId: string
  label: string
  hasKey: boolean
  keyHint: string
  enabled: boolean
  lastUsedAt: number | null
  errorCount: number
  lastError: string | null
  /** Unix ms the key becomes usable again, or null when it is not resting. Set by a refusal. */
  coolingUntil: number | null
  createdAt: number
  updatedAt: number
}

/**
 * What a probe of one stored key concluded.
 *
 * "Cannot tell" is a result, not a failure. A 429 or a timeout says nothing about whether the credential
 * works, and reporting those as invalid is how a good key gets thrown away — so the third outcome exists
 * and the screen has to name it.
 */
export type AssistantKeyProbeOutcome = 'passed' | 'failed' | 'inconclusive'

/**
 * Why a probe reached its outcome.
 *
 * `invalid_credential` is the only reason that blames the key. Everything else blames the moment, the
 * model or the probe itself, and the screen says so.
 */
export type AssistantKeyProbeReason =
  | 'invalid_credential'
  | 'model_unavailable'
  | 'rate_limited'
  | 'timeout'
  | 'upstream_error'
  | 'probe_incompatible'
  | 'unknown'

/** One key's last probe. */
export interface AssistantKeyProbe {
  /** The empty string for the provider's own key, which has no row of its own to hang this on. */
  keyId: string
  outcome: AssistantKeyProbeOutcome
  reason: AssistantKeyProbeReason | null
  /** Round-trip time of the probe request, which is how a reader tells two working keys apart. */
  latencyMs: number | null
  probedAt: number
}

/**
 * One attempt at the provider, as the log table keeps it.
 *
 * An attempt rather than a turn: a turn that rotated through two keys wrote two lines, which is the
 * only way the log can answer "which key was refused".
 */
export interface AssistantRequestLog {
  id: string
  at: number
  providerId: string
  providerLabel: string
  /** Empty for the provider's own key, the same way every other surface names it. */
  keyId: string
  keyLabel: string
  keyHint: string
  modelLabel: string
  /** `chat`, `title`, `summarize`, `compile`, `probe`, … — which door the attempt went through. */
  operation: string
  ok: boolean
  httpStatus: number | null
  errorKind: string | null
  errorMessage: string | null
  inputTokens: number
  outputTokens: number
  cachedInputTokens: number
  latencyMs: number | null
  /** Present only when the reader turned body logging on; null otherwise, never a truncated body. */
  requestBody: string | null
  /** Empty when the attempt did not belong to a conversation, as with a title or a probe. */
  conversationId: string
  /** The model id as sent upstream; the label above is what the reader named it. */
  modelId: string
  /** 1-based position in the retry chain for this turn. */
  attempt: number
  /** The reader's own annotation, written from the log screen. */
  note: string
  /** Kept by the reader for a later look; never removed by automatic cleanup. */
  starred: boolean
}

/** The columns a reader may sort by; the worker maps each to a column it owns. */
export const LOG_SORT_KEYS = ['at', 'provider', 'model', 'key', 'operation', 'status', 'latency', 'tokens', 'attempt'] as const

export type AssistantLogSortKey = (typeof LOG_SORT_KEYS)[number]

/** `none` puts the list back in its own newest-first order instead of a column's. */
export type AssistantLogSortDir = 'asc' | 'desc' | 'none'

/** Every knob the log screen can turn. All boundaries are validated again on the worker. */
export interface AssistantLogQuery {
  q?: string
  providerId?: string
  keyId?: string
  model?: string
  operation?: string
  status?: 'all' | 'ok' | 'failed'
  errorKind?: string
  starred?: boolean
  /** Inclusive lower bound on `at`, as unix ms. */
  from?: number
  /** Inclusive upper bound on `at`, as unix ms. */
  to?: number
  /** A relative window in ms; the worker turns it into a `from` boundary. */
  sinceMs?: number
  minLatencyMs?: number
  minInputTokens?: number
  page?: number
  pageSize?: number
  order?: 'desc' | 'asc'
  sortBy?: AssistantLogSortKey
  sortDir?: AssistantLogSortDir
}

export interface AssistantLogPage {
  logs: AssistantRequestLog[]
  total: number
  page: number
  pageSize: number
}

/** What the filter menus can offer, read from the rows the account actually has. */
export interface AssistantLogFacets {
  providers: Array<{ id: string, label: string }>
  keys: Array<{ id: string, label: string, providerId: string, keyHint: string }>
  models: string[]
  operations: string[]
  errorKinds: string[]
}

/** The two writable fields of a log line: an annotation and a bookmark. */
export interface AssistantLogPatch {
  note?: string
  starred?: boolean
}

/** A manual cleanup, or a preview of one. */
export interface AssistantLogCleanup {
  days?: number
  rows?: number
  status?: 'all' | 'ok' | 'failed'
  providerId?: string
  dryRun?: boolean
  /** The preview's clock, passed back on apply so the two runs cannot disagree about "older than". */
  cutoff?: number
}

export interface AssistantLogCleanupResult {
  matched: number
  deleted: number
  /** Reuse this timestamp for the apply call; the preview and the delete then share one clock. */
  cutoff: number
}

export type AssistantStatsDimension = 'provider' | 'key' | 'model' | 'operation' | 'status' | 'day'

export interface AssistantStatsQuery extends Omit<AssistantLogQuery, 'q' | 'starred' | 'page' | 'pageSize' | 'order' | 'minLatencyMs' | 'minInputTokens' | 'errorKind'> {
  dimension?: AssistantStatsDimension
}

export interface AssistantStatsSummary {
  requests: number
  succeeded: number
  failed: number
  successRate: number
  inputTokens: number
  outputTokens: number
  cachedInputTokens: number
  avgLatencyMs: number | null
  p95LatencyMs: number | null
  lastAt: number | null
}

/** One point on the trend, in the bucket the time window chose. */
export interface AssistantStatsBucket {
  at: number
  requests: number
  failed: number
  inputTokens: number
  outputTokens: number
  avgLatencyMs: number | null
}

/** One row of the "by …" table, whatever dimension the reader picked. */
export interface AssistantStatsBreakdown {
  id: string
  label: string
  requests: number
  succeeded: number
  failed: number
  inputTokens: number
  outputTokens: number
  avgLatencyMs: number | null
}

export interface AssistantStatsReport {
  summary: AssistantStatsSummary
  series: AssistantStatsBucket[]
  breakdown: AssistantStatsBreakdown[]
}

/**
 * One key's place in the order the next turn would walk the ring.
 *
 * Position one is the key a turn takes. The flags say why a key sits where it does, which is the question
 * a reader has when their fastest key is not the one being used.
 */
export interface AssistantKeyRotation {
  /** Empty for the provider's own key. */
  keyId: string
  label: string
  keyHint: string
  /** 1-based: 1 is the key the next turn signs with. */
  position: number
  lastUsedAt: number | null
  coolingUntil: number | null
  /** Resting after a refusal, so the ring moves past it. */
  cooling: boolean
  /** Resting for this model only; the key still answers every other model. */
  modelBlocked: boolean
}

/** Totals over one slice of the ring: one key, one provider, or the whole account. */
export interface AssistantKeyStats {
  /** The key id, the provider id, or `all` — whatever the scope that produced this row was. */
  id: string
  label: string
  keyHint: string
  providerId: string
  requests: number
  succeeded: number
  failed: number
  inputTokens: number
  outputTokens: number
  cachedInputTokens: number
  toolCalls: number
  /** Mean attempt latency, or null when nothing in this slice was timed. */
  avgLatencyMs: number | null
  lastAttemptAt: number | null
}

/** Which slice of the ring a stats question is about. */
export type AssistantStatsScope = 'key' | 'provider' | 'all'

/**
 * One hosted web-search engine's key, as a listing is allowed to describe it.
 *
 * There is no key field and no ciphertext field here, and that is the whole design: the only thing a screen
 * may show about a stored credential is that one exists and what its last four characters are. The secret
 * itself is read by one server-side call that signs one outbound search.
 */
export interface AssistantSearchKey {
  engine: string
  hasKey: boolean
  keyHint: string
  updatedAt: number
}

/** Tolerant by design: a backup written by an older build must not lose the rest of the provider. */
export function parseProviderEndpoints(value: unknown): Partial<Record<AssistantProtocol, string>> {
  let record: unknown = value
  if (typeof value === 'string') {
    try {
      record = JSON.parse(value)
    } catch {
      return {}
    }
  }
  if (typeof record !== 'object' || record === null) return {}
  const out: Partial<Record<AssistantProtocol, string>> = {}
  for (const [protocol, url] of Object.entries(record as Record<string, unknown>)) {
    if (!(ASSISTANT_PROTOCOLS as readonly string[]).includes(protocol)) continue
    if (typeof url !== 'string' || !url.trim()) continue
    out[protocol as AssistantProtocol] = url.trim().slice(0, 300)
  }
  return out
}

/**
 * Provider presets the settings form offers. A preset is only a starting point: the base URL and the
 * key are editable, and any other OpenAI-compatible endpoint works by picking that protocol.
 */
export const PROVIDER_PRESETS: readonly { id: string, label: string, icon: string, protocol: AssistantProtocol, baseUrl: string, models: readonly string[] }[] = [
  { id: 'deepseek', label: 'DeepSeek', icon: 'brand:deepseek', protocol: 'openai', baseUrl: 'https://api.deepseek.com', models: ['deepseek-chat', 'deepseek-reasoner'] },
  { id: 'openai', label: 'OpenAI', icon: 'brand:openai', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', models: ['gpt-4o-mini', 'gpt-4.1-mini'] },
  { id: 'anthropic', label: 'Anthropic', icon: 'brand:anthropic', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', models: ['claude-sonnet-4-5', 'claude-haiku-4-5'] },
  { id: 'gemini', label: 'Google Gemini', icon: 'brand:gemini', protocol: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', models: ['gemini-2.5-flash', 'gemini-2.5-pro'] },
  { id: 'groq', label: 'Groq', icon: 'brand:groq', protocol: 'openai', baseUrl: 'https://api.groq.com/openai/v1', models: ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b'] },
  { id: 'mistral', label: 'Mistral AI', icon: 'brand:mistral', protocol: 'openai', baseUrl: 'https://api.mistral.ai/v1', models: ['mistral-large-latest', 'mistral-small-latest'] },
  { id: 'xai', label: 'xAI', icon: 'brand:xai', protocol: 'openai', baseUrl: 'https://api.x.ai/v1', models: ['grok-4.7', 'grok-4.6'] },
  { id: 'kimi', label: 'Kimi (Moonshot)', icon: 'brand:kimi', protocol: 'openai', baseUrl: 'https://api.moonshot.cn/v1', models: ['moonshot-v1-8k', 'kimi-latest'] },
  { id: 'qwen', label: 'Qwen (DashScope)', icon: 'brand:qwen', protocol: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['qwen-plus', 'qwen-turbo'] },
  { id: 'openrouter', label: 'OpenRouter', icon: 'brand:openrouter', protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1', models: ['deepseek/deepseek-chat'] },
  // The eight below were added after checking each vendor's own documentation for the address and the
  // ids; a preset whose address was guessed is worse than no preset, because the reader has no reason to
  // doubt it.
  //
  // Groq, Mistral and xAI sit above that line because their own pages could not be opened from a build
  // machine (403 or a timeout), so only what those pages say about themselves in the search index could be
  // read: Groq's OpenAI-compatibility page names `https://api.groq.com/openai/v1` as its base URL and the
  // same page's `…/openai/v1/models` as the listing, Mistral's reference answers under `/v1`, and x.ai's
  // own API page names `https://api.x.ai/v1`. The ids beside them come from a public catalogue of the same
  // listings rather than from a page this machine could read. The address is the half a preset has to get
  // right — the listing, which the add form can ask for before anything is saved, is what replaces the
  // ids — so a wrong address is the one mistake worth refusing to guess at.
  { id: 'siliconflow', label: 'SiliconFlow', icon: 'brand:siliconflow', protocol: 'openai', baseUrl: 'https://api.siliconflow.com/v1', models: ['Qwen/Qwen3-32B', 'deepseek-ai/DeepSeek-V4-Flash'] },
  { id: 'zhipu', label: 'Zhipu GLM', icon: 'brand:zhipu', protocol: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: ['glm-5.3'] },
  { id: 'minimax', label: 'MiniMax', icon: 'brand:minimax', protocol: 'openai', baseUrl: 'https://api.minimax.io/v1', models: ['MiniMax-M3', 'MiniMax-M2.7'] },
  { id: 'together', label: 'Together AI', icon: 'brand:together', protocol: 'openai', baseUrl: 'https://api.together.xyz/v1', models: ['zai-org/GLM-5.3', 'deepseek-ai/DeepSeek-V4-Pro-0813'] },
  { id: 'cerebras', label: 'Cerebras', icon: 'brand:cerebras', protocol: 'openai', baseUrl: 'https://api.cerebras.ai/v1', models: ['gpt-oss-120b', 'qwen-3.8-27b'] },
  { id: 'fireworks', label: 'Fireworks AI', icon: 'brand:fireworks', protocol: 'openai', baseUrl: 'https://api.fireworks.ai/inference/v1', models: ['accounts/fireworks/models/kimi-k2p5', 'accounts/fireworks/models/deepseek-v3p2'] },
  { id: 'deepinfra', label: 'DeepInfra', icon: 'brand:deepinfra', protocol: 'openai', baseUrl: 'https://api.deepinfra.com/v1/openai', models: ['deepseek-ai/DeepSeek-V4-Flash-0731'] },
  { id: 'ollama-cloud', label: 'Ollama Cloud', icon: 'brand:ollama', protocol: 'openai', baseUrl: 'https://ollama.com/v1', models: ['gemma4:31b'] },
  { id: 'other', label: 'Gateway / other (https)', icon: '', protocol: 'openai', baseUrl: 'https://', models: [''] },
]

/**
 * What one address field says, before anybody tries to reach it.
 *
 * The form and the route share this so the reader is told "that is not an address" beside the box they
 * typed it in, instead of through a 400 that names nothing. Reachability is deliberately not judged here:
 * a private host has the right shape and the route is what refuses it, so splitting the two rules keeps
 * each one in the place that can enforce it.
 */
export function endpointFieldState(value: string): 'empty' | 'invalid' | 'ok' {
  const trimmed = (value ?? '').trim()
  // A bare scheme is what the preset seeds and what an autofill can leave behind: nothing was entered.
  if (!trimmed || /^https?:\/{0,2}$/i.test(trimmed)) return 'empty'
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return 'invalid'
  }
  // Only the two schemes the request path can speak. A host is not checked separately because a WHATWG
  // parser refuses an http(s) URL without one, so `https:///` is already caught above.
  return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? 'ok' : 'invalid'
}

/** A model id the settings form will accept, so a stray space cannot poison a request. */
export function normalizeModelId(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, '').slice(0, 120) : ''
}
