/** Assistant store row columns, statuses and scope constants. */
import type { TaskStatus, UsageCounters } from '@shared/assistant'
import { isTimeEntrySource, type TodoTimeEntry } from '@shared/todos/model'
import { RUN_PARTIAL_MAX_CHARS } from '@shared/assistant'
/** A stored `source` the way the shared vocabulary reads it: an unknown word is the timer's own. */
export function entrySourceOrTimer(value: string): TodoTimeEntry['source'] {
  return isTimeEntrySource(value) ? value : 'timer'
}

/** How long a reader has to approve a destructive proposal. */
export const PENDING_ACTION_TTL_MS = 30 * 60 * 1000

/**
 * How long a chat turn may hold its conversation's lease before it counts as abandoned.
 *
 * Judged against one step rather than one turn: a reasoning model can spend minutes writing a long answer
 * before the lease is next touched, and a lease that ages out while a step is still streaming is a turn
 * that has to be allowed to renew its way back in (`touchRun`). This number is the headroom over that,
 * not the mechanism that keeps a live turn alive.
 */
export const RUN_LEASE_MS = 5 * 60 * 1000

/**
 * What one conversation's claim currently says about itself, read without changing it.
 *
 * `claimed` is whether a row exists at all, which is a third state the caller has to be able to tell apart
 * from `running`: no row is a conversation nobody has run since the last answer was filed, while a row with
 * `running` false is a turn that stopped renewing — the one shape that can carry a fragment worth reading
 * back. `token` is the `started_at` of that claim, and the only thing that can take it away again safely.
 */
export interface RunLease {
  claimed: boolean
  running: boolean
  token: number | null
  /** The words the turn had written when it last renewed, cut to `RUN_PARTIAL_MAX_CHARS`. */
  text: string | null
  /** Whether that fragment filled the ceiling, so whatever is here is not the whole of what was written. */
  truncated: boolean
}

/**
 * Cut a turn's unfinished answer to what a lease row may carry.
 *
 * The ceiling is what stops the lock table becoming a place to park model output: see
 * `RUN_PARTIAL_MAX_CHARS`. Cutting is done here rather than at the caller because the column is the trust
 * boundary — a caller that forgot, or that is handed text from somewhere else, cannot make the row bigger
 * than this. An empty answer is stored as NULL, the same value a claim predating the column carries, so
 * "nothing written yet" has exactly one representation.
 */
export function clipRunPartial(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const clipped = value.slice(0, RUN_PARTIAL_MAX_CHARS)
  return clipped.length > 0 ? clipped : null
}

/** How long an automation may be claimed by a tick that never finished before another may take it. */
export const AUTOMATION_CLAIM_MS = 10 * 60 * 1000

/**
 * How many refused sends one device's subscription gets before it is dropped.
 *
 * A push service that answers 4xx/5xx without saying the endpoint is gone is usually describing a device
 * that has been wiped, uninstalled or offline past its retention — none of which a retry fixes. Five is
 * enough to ride out a service hiccup and small enough that a dead row does not linger holding a credential.
 */
export const PUSH_SUBSCRIPTION_FAILURE_LIMIT = 5

/** How much of a push service's refusal is kept, so an HTML error page cannot become the row. */
export const PUSH_SUBSCRIPTION_ERROR_CHARS = 500

/**
 * The most notification devices one account may hold.
 *
 * Each row is a credential and a fan-out target, and a push endpoint is free to mint: without a ceiling a
 * single account could fill the table and turn every notification into an unbounded walk of sends. Renewing
 * an endpoint the account already holds does not count against it.
 */
export const PUSH_SUBSCRIPTION_LIMIT = 10

/**
 * One browser device a reader has asked to be notified on, as the store holds it.
 *
 * `endpoint`, `p256dh` and `auth` together are the ability to put a notification on that device. They stay
 * server-side: this type is what `push.ts` sends with and what a route must redact before returning it, and
 * the table is deliberately outside every export path (see the comment in `assistant/schema.ts`).
 */
export interface AssistantPushSubscription {
  id: string
  /**
   * The account the device belongs to.
   *
   * Carried because a send is a request the sender makes on its own, with no caller-side store to ask which
   * account a row belongs to: the failure count and the delete have to go back to the row's own account, and
   * guessing from the endpoint would be a cross-account write. It is an id, not a secret, so a route may echo it.
   */
  userId: string
  endpoint: string
  p256dh: string
  auth: string
  createdAt: number
  failures: number
  lastError: string | null
}

/**
 * The counter a caller names, as the column it is stored in.
 *
 * `UsageCounters` is camelCase because it crosses the API, `chat_usage_daily` is snake_case
 * because it is a table, and the two are only safe to join through a list like this one.
 */
export const USAGE_COLUMNS: Readonly<Record<keyof UsageCounters, string>> = {
  requests: 'requests',
  inputTokens: 'input_tokens',
  outputTokens: 'output_tokens',
  cachedInputTokens: 'cached_input_tokens',
  toolCalls: 'tool_calls',
  scheduledRuns: 'scheduled_runs',
  embeddings: 'embeddings',
  errors: 'errors',
}

export const MESSAGE_STATUSES = ['complete', 'error', 'cancelled'] as const

export const MEMORY_SOURCES = ['manual', 'assistant', 'import'] as const

export const MEMORY_STATUS_VALUES = ['active', 'historical', 'uncertain'] as const

export const ACTION_STATUSES = ['pending', 'approved', 'cancelled', 'expired', 'failed'] as const

export const AUTOMATION_STATUS_VALUES = ['scheduled', 'running', 'paused', 'completed', 'failed'] as const

export const RUN_STATUSES = ['running', 'success', 'error', 'skipped'] as const

export const TASK_PRIORITY_VALUES = ['low', 'medium', 'high', 'urgent'] as const

// The two terminal states the completed page shows. Named here, not derived from the open set, so the
// page lists what the app can put on it and nothing a stray column value might smuggle in.
export const COMPLETED_VIEW_STATUSES: readonly TaskStatus[] = ['done', 'cancelled']

export const MEMORY_COLUMNS
  = `id, content, category, source, status, superseded_by, valid_from, valid_until, project_id, note_id, created_at, updated_at`

/**
 * Which memories a turn may see: the account's own, plus the project it is answering in.
 *
 * A fact filed under one project is not automatically true in the next, so a turn recalls the account's
 * own memories and its project's, and never a third project's. `projectId: null` is a turn that is not
 * inside a project — it sees the account's memories and nothing else, which is narrower than "no filter"
 * and is why this is a scope rather than an optional argument.
 */
export interface MemoryScope {
  projectId: string | null
}

/**
 * The provider columns a listing may read.
 *
 * `length(key_ciphertext) > 0` answers "is a key stored" without the ciphertext ever leaving the row,
 * so no provider listing can carry a key out even if a route is added carelessly later.
 */
export const PROVIDER_COLUMNS = `id, label, icon, protocol, base_url, endpoints, reasoning_dialect, key_hint, key_last_used_at, length(key_ciphertext) > 0 AS has_key, sticky, created_at, updated_at`

/** A provider key row, ciphertext included: read only by the rotation, never by a listing. */
export const PROVIDER_KEY_COLUMNS = `id, provider_id, label, key_ciphertext, key_hint, enabled, last_used_at, error_count, last_error, cooling_until, created_at, updated_at`

/**
 * How long a refused key rests, at the rate the compiler decides.
 *
 * Short at the bottom on purpose: a 429 is about the moment, not the credential, and a long first window
 * would take a working key out of rotation on one bad answer. The caller passes the base — a rate limit's
 * own `Retry-After` when the vendor gave one, a longer figure for a refusal that names the key — and this
 * constant is only the floor used by callers that have nothing better to say.
 */
export const KEY_COOLDOWN_MS = 60_000

/** How long a plaintext reveal ticket may be redeemed; it is one use regardless. */
export const REVEAL_TICKET_TTL_MS = 30_000

export const REQUEST_LOG_COLUMNS = `id, at, provider_id, provider_label, key_id, key_label, key_hint,
  model_label, operation, ok, http_status, error_kind, error_message, input_tokens,
  output_tokens, cached_input_tokens, latency_ms, request_body, conversation_id, model_id,
  attempt, note, starred`

/** Each consecutive failure doubles the window, up to this many doublings (1 min ~= 32 min). */
export const KEY_COOLDOWN_STEPS = 5

/** The ceiling of that doubling, so a key that keeps failing is still retried once an hour. */
export const KEY_COOLDOWN_CAP_MS = 60 * 60_000

/**
 * A search engine's key, ciphertext included.
 *
 * The listing version asks for `length(key_ciphertext) > 0` instead of the ciphertext, the same way a
 * provider listing does, so a route that only wants to say whether a key exists cannot read one out.
 */
export const SEARCH_KEY_COLUMNS = `engine, key_ciphertext, key_hint, created_at, updated_at`
