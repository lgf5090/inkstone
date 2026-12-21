/** Message, MCP and answer-version row types and decoders. */
import { SAVED_MESSAGE_EXCERPT_CHARS } from '@shared/assistant'
import type { AssistantMessage, MessageFeedback } from '@shared/assistant'
import type { McpOAuthSecrets, McpOAuthStatus } from './mcp-oauth'
import { ASSISTANT_MCP_TOOL_MODES, ASSISTANT_MCP_TRANSPORTS, DEFAULT_MCP_TIMEOUT_SECONDS, MAX_MCP_DESCRIPTION_CHARS, MAX_MCP_TOOL_OVERRIDES, MAX_MCP_HEADER_VALUE_CHARS, MAX_MCP_TOOL_NAME_CHARS, MAX_MCP_TIMEOUT_SECONDS, MIN_MCP_TIMEOUT_SECONDS, MAX_FEEDBACK_REASON_CHARS, isMcpHeaderName, type AssistantAnswerVersion, type AssistantMcpServer, type AssistantMcpToolMode } from '@shared/assistant'
import { MESSAGE_STATUSES } from './assistant-store-constants'
import { bool, decodeScopes, decodeSources, decodeStringList, decodeSuggestions, decodeTools, num, pickEnum } from './assistant-store-core'
export interface MessageRow {
  id: string
  conversation_id: string
  role: string
  content: string
  tools: string | null
  attachments: string | null
  status: string
  error: string | null
  source: string | null
  input_tokens: number | null
  output_tokens: number | null
  cached_input_tokens: number | null
  duration_ms: number | null
  model_label: string | null
  reasoning: string | null
  feedback: string | null
  sources: string | null
  scopes: string | null
  suggestions: string | null
  saved_at: number | null
  created_at: number
  version_count?: number | null
}

export const MESSAGE_COLUMNS
  = `id, conversation_id, role, content, reasoning, tools, attachments, status, error, source, input_tokens, output_tokens, cached_input_tokens, duration_ms, model_label, feedback, sources, scopes, suggestions, saved_at, created_at`

/** How many answers this turn has already displaced; only the transcript list pays for it. */
export const MESSAGE_VERSION_COUNT
  = `(SELECT COUNT(*) FROM chat_answer_versions v WHERE v.user_id = chat_messages.user_id AND v.message_id = chat_messages.id) AS version_count`

/**
 * Two messages written in the same millisecond are common — a turn saves the reader's line and the
 * reply within one tick — and a ULID id says nothing about which came first. The rowid does, so
 * every read of a conversation orders by it rather than by `id`.
 */
export const MESSAGE_ORDER = `created_at ASC, seq ASC`

/** One row of the kept answers, as {@link AssistantStore.listSavedMessages} reads it. */
export interface SavedMessageRow {
  id: string
  conversation_id: string
  role: string
  created_at: number
  saved_at: number
  excerpt: string | null
}

/**
 * How much of a kept answer the read takes out of the row.
 *
 * Wider than the shelf shows, because the whitespace flattening below folds a paragraph onto one line and a
 * reply that opens with blank lines or a fence would otherwise arrive short of what the row has room for.
 * It is still a slice, not the column: the shelf is a pointer into a thread, and a page of twenty full
 * answers is the transcript paid for twice.
 */
export const SAVED_MESSAGE_EXCERPT_READ_CHARS = SAVED_MESSAGE_EXCERPT_CHARS * 3

/** The read slice as the shelf shows it: whitespace folded, then bounded to the row's own length. */
export function excerptOf(value: string | null): string {
  return (value ?? '').replace(/\s+/g, ' ').trim().slice(0, SAVED_MESSAGE_EXCERPT_CHARS)
}

/** The reader's verdict on one answer, read back from what the column stores. */
export interface FeedbackVerdict {
  verdict: MessageFeedback
  reason: string
}

/**
 * The `feedback` column as it is stored: `''` for nothing, `up`/`down` for a bare verdict, or a small JSON
 * object carrying a downvote's reason. Written back as a plain `down` when there is no reason, so the value
 * stays what every row before this was — the JSON form only appears once a reader says what was wrong.
 *
 * The read is lenient by design: the same string is what a backup file can hand back, and an unparseable or
 * unexpected value resolves to "no verdict" rather than throwing — an answer's rating is never worth failing
 * a whole transcript read over.
 */
export function decodeFeedback(raw: unknown): FeedbackVerdict | null {
  if (typeof raw !== 'string' || raw === '') return null
  if (raw === 'up') return { verdict: 'up', reason: '' }
  if (raw === 'down') return { verdict: 'down', reason: '' }
  if (raw[0] !== '{') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const verdict = (parsed as { v?: unknown }).v
  if (verdict !== 'up' && verdict !== 'down') return null
  // An upvote has no reason by contract, so one that somehow carries it reads back as a plain upvote.
  if (verdict === 'up') return { verdict: 'up', reason: '' }
  const reason = (parsed as { r?: unknown }).r
  return { verdict: 'down', reason: typeof reason === 'string' ? reason.slice(0, MAX_FEEDBACK_REASON_CHARS) : '' }
}

/** The value the `feedback` column stores for one verdict, with a downvote's reason folded in. */
export function encodeFeedback(verdict: MessageFeedback | null, reason?: string): string {
  if (!verdict) return ''
  if (verdict === 'up') return 'up'
  const text = (reason ?? '').slice(0, MAX_FEEDBACK_REASON_CHARS)
  return text ? JSON.stringify({ v: 'down', r: text }) : 'down'
}

export function toMessage(r: MessageRow): AssistantMessage {
  const verdict = decodeFeedback(r.feedback)
  // A `[]`, a null and a row predating the column all mean "no suggestions", and all are dropped rather than
  // surfaced as an empty array: the footline renders the group only when it has something to put in it, and a
  // transcript where every answer carries `suggestions: []` would be a transcript that promises chips it does
  // not show. Read through the same clip the write used, so a backup that overfilled the row cannot overfill it here.
  const suggestions = decodeSuggestions(r.suggestions)
  return {
    id: r.id,
    conversationId: r.conversation_id,
    role: r.role === 'assistant' ? 'assistant' : 'user',
    content: r.content ?? '',
    reasoning: r.reasoning ?? '',
    tools: decodeTools(r.tools),
    attachments: decodeStringList(r.attachments),
    status: pickEnum(r.status, MESSAGE_STATUSES, 'complete'),
    error: r.error,
    source: r.source === 'import' ? 'import' : 'chat',
    createdAt: r.created_at,
    usage: { inputTokens: r.input_tokens ?? 0, outputTokens: r.output_tokens ?? 0, ...(r.cached_input_tokens ? { cachedInputTokens: r.cached_input_tokens } : {}) },
    durationMs: r.duration_ms ?? 0,
    modelLabel: r.model_label ?? '',
    ...(verdict ? { feedback: verdict.verdict } : {}),
    ...(verdict?.reason ? { feedbackReason: verdict.reason } : {}),
    ...(r.sources ? { sources: decodeSources(r.sources) } : {}),
    ...(r.scopes ? { scopes: decodeScopes(r.scopes) } : {}),
    ...(suggestions.length ? { suggestions } : {}),
    versionCount: r.version_count ?? undefined,
    savedAt: r.saved_at ?? null,
  }
}

export interface McpServerRow {
  id: string
  label: string
  url: string
  description?: string | null
  transport?: string | null
  timeout_seconds?: number | null
  has_key?: number | null
  oauth_meta?: string | null
  enabled: number | null
  tool_mode: string | null
  tool_modes?: string | null
  created_at: number
  updated_at: number
}

/**
 * The plain half of one server's authorization, decoded rather than trusted.
 *
 * The column is written by this app and read by this app, but a restore from a backup file and a boot onto
 * a database another branch spent are both in this program's future, so an unusable value means "no
 * authorization started here" rather than a broken settings screen.
 */
export function parseMcpOAuthMeta(value: string | null | undefined): McpOAuthStatus | null {
  if (!value) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  const text = (key: string, max: number) => (typeof record[key] === 'string' ? (record[key] as string).slice(0, max) : '')
  const issuer = text('issuer', 512)
  const authorizationEndpoint = text('authorizationEndpoint', 2048)
  const tokenEndpoint = text('tokenEndpoint', 2048)
  // Half a discovered document is worse than none: an authorize press would build a URL out of guesses.
  if (!issuer || !authorizationEndpoint || !tokenEndpoint) return null
  return {
    issuer,
    authorizationEndpoint,
    tokenEndpoint,
    registrationEndpoint: text('registrationEndpoint', 2048),
    scopes: Array.isArray(record.scopes)
      ? record.scopes.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0).slice(0, 16)
      : [],
    clientId: text('clientId', 512),
    dynamic: record.dynamic === true || record.dynamic === 1,
    authorized: record.authorized === true || record.authorized === 1,
    expiresAt: Number.isFinite(Number(record.expiresAt)) ? Math.max(0, Math.trunc(Number(record.expiresAt))) : 0,
  }
}

/** The three columns that make a stored authorization unusable, kept in one place so the two agree. */
export const MCP_OAUTH_COLUMNS = 'oauth_ciphertext, oauth_meta'

/**
 * The stored secret half of an authorization, read back as the shape this app writes.
 *
 * A vault blob is somebody's bytes: it may have been written by an older build, or restored from a file that
 * predates a field. Anything missing reads as "nothing there" rather than as a half-token, because a call
 * made with half a bearer fails at the third party in a way the reader cannot diagnose from here.
 */
export function normaliseMcpOAuthSecrets(value: unknown): McpOAuthSecrets {
  const record = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>
  const text = (field: unknown, max: number) => (typeof field === 'string' ? field.slice(0, max) : '')
  const tokens = record.tokens
  const shape = tokens && typeof tokens === 'object' && !Array.isArray(tokens) ? tokens as Record<string, unknown> : null
  const access = text(shape?.access, 8192)
  // The registration address and its token are only ever useful together, so they are read back as a pair
  // or not at all — a lone half would draw a button whose press could not delete anything.
  const registration = record.registration && typeof record.registration === 'object' && !Array.isArray(record.registration)
    ? record.registration as Record<string, unknown>
    : null
  const clientUri = text(registration?.clientUri, 2048)
  const registrationToken = text(registration?.accessToken, 2048)
  return {
    clientId: text(record.clientId, 512),
    clientSecret: text(record.clientSecret, 2048),
    registration: clientUri && registrationToken ? { clientUri, accessToken: registrationToken } : null,
    tokens: shape && access ? {
      access,
      refresh: text(shape.refresh, 8192),
      expiresAt: Number.isFinite(Number(shape.expiresAt)) ? Math.max(0, Math.trunc(Number(shape.expiresAt))) : 0,
      tokenType: text(shape.tokenType, 32) || 'Bearer',
    } : null,
    pending: (() => {
      const pending = record.pending
      if (!pending || typeof pending !== 'object' || Array.isArray(pending)) return null
      const entry = pending as Record<string, unknown>
      const verifier = text(entry.verifier, 128)
      const state = text(entry.state, 256)
      if (!verifier || !state) return null
      return { verifier, state, startedAt: Number.isFinite(Number(entry.startedAt)) ? Number(entry.startedAt) : 0 }
    })(),
  }
}

/**
 * The stored headers, from the ciphertext's own plaintext.
 *
 * A row written before this was a map holds one bearer token, so a plaintext that is not a JSON object is
 * read as exactly that: one `Authorization` header. That keeps an already-working server working without a
 * second code path anywhere else.
 */
export function clampTimeout(value: unknown): number {
  const numeric = num(value)
  if (numeric === null) return DEFAULT_MCP_TIMEOUT_SECONDS
  return Math.min(Math.max(Math.round(numeric), MIN_MCP_TIMEOUT_SECONDS), MAX_MCP_TIMEOUT_SECONDS)
}

export function parseMcpHeaderBlob(plaintext: string): Record<string, string> {
  const trimmed = plaintext.trim()
  if (!trimmed) return {}
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, string> = {}
      for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === 'string' && isMcpHeaderName(name)) out[name] = value.slice(0, MAX_MCP_HEADER_VALUE_CHARS)
      }
      return out
    }
  } catch {
    // Not a map: the token an older row holds.
  }
  return { Authorization: `Bearer ${trimmed}` }
}

/**
 * The stored off-list, as names.
 *
 * A row written by an older version has no column and a hand-edited row can hold anything, so this is the
 * one place the JSON is trusted: a value that is not a list of strings reads as "nothing is off", which is
 * what the server did before this existed.
 */
/**
 * One server's per-tool exceptions, decoded rather than trusted.
 *
 * A row written before this column existed holds nothing, and one written by another branch could hold
 * anything at all; both read as "the server's own answer stands for every tool" rather than failing the
 * list. Names are capped and trimmed the way the rest of the row is, because they are the server's own
 * spelling and a name this app invented would never match the tool it was meant to govern.
 */
export function parseToolModes(value: string | null | undefined): Record<string, AssistantMcpToolMode> {
  if (!value) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return {}
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const modes: Record<string, AssistantMcpToolMode> = {}
  for (const [name, mode] of Object.entries(parsed as Record<string, unknown>)) {
    const trimmed = name.trim().slice(0, MAX_MCP_TOOL_NAME_CHARS)
    if (!trimmed || !(ASSISTANT_MCP_TOOL_MODES as readonly string[]).includes(mode as string)) continue
    modes[trimmed] = mode as AssistantMcpToolMode
    if (Object.keys(modes).length >= MAX_MCP_TOOL_OVERRIDES) break
  }
  return modes
}

export function toMcpServer(r: McpServerRow): AssistantMcpServer {
  const status = parseMcpOAuthMeta(r.oauth_meta)
  return {
    id: r.id,
    label: r.label,
    url: r.url,
    description: (r.description ?? '').slice(0, MAX_MCP_DESCRIPTION_CHARS),
    transport: pickEnum(r.transport, ASSISTANT_MCP_TRANSPORTS, 'streamableHttp'),
    timeoutSeconds: clampTimeout(r.timeout_seconds),
    enabled: bool(r.enabled),
    toolMode: pickEnum(r.tool_mode, ASSISTANT_MCP_TOOL_MODES, 'ask'),
    toolModes: parseToolModes(r.tool_modes),
    hasKey: bool(r.has_key),
    authorization: status
      ? {
          issuer: status.issuer,
          scopes: status.scopes,
          authorized: status.authorized,
          expiresAt: status.expiresAt,
          clientId: status.clientId,
          dynamic: status.dynamic,
        }
      : null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

export interface AnswerVersionRow {
  id: string
  message_id: string
  conversation_id: string
  content: string
  reasoning: string | null
  tools: string | null
  sources: string | null
  attachments: string | null
  suggestions: string | null
  model_label: string | null
  input_tokens: number | null
  output_tokens: number | null
  duration_ms: number | null
  created_at: number
}

export const ANSWER_VERSION_COLUMNS
  = `id, message_id, conversation_id, content, reasoning, tools, sources, attachments, suggestions, model_label, input_tokens, output_tokens, duration_ms, created_at`

export function toAnswerVersion(r: AnswerVersionRow): AssistantAnswerVersion {
  return {
    id: r.id,
    messageId: r.message_id,
    conversationId: r.conversation_id,
    content: r.content ?? '',
    reasoning: r.reasoning ?? '',
    tools: decodeTools(r.tools),
    sources: decodeSources(r.sources),
    attachments: decodeStringList(r.attachments),
    suggestions: decodeSuggestions(r.suggestions),
    modelLabel: r.model_label ?? '',
    usage: { inputTokens: r.input_tokens ?? 0, outputTokens: r.output_tokens ?? 0 },
    durationMs: r.duration_ms ?? 0,
    createdAt: r.created_at,
  }
}
