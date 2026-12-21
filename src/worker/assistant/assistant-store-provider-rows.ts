/** Memory review, activity, provider and request-log row mappers. */
import { parseAssistantIcon } from '@shared/assistant-icons'
import type { AssistantProvider, AssistantProviderKey, AssistantRequestLog, ReasoningDialect } from '@shared/assistant'
import { dialectsForProtocol } from '@shared/reasoning'
import { parseProviderEndpoints, reasoningDialectValue } from '@shared/assistant'
import { ASSISTANT_PROTOCOLS, type AssistantProtocol } from '@shared/assistant'
import { bool, pickEnum } from './assistant-store-core'
export interface MemoryReviewRow {
  id: string
  memory_id: string
  other_id: string
  relationship: string
  reason: string
  created_at: number
}

export interface ActivityRow {
  id: string
  type: string
  summary: string
  created_at: number
}

export interface ProviderRow {
  id: string
  label: string
  icon?: string | null
  protocol: AssistantProtocol
  base_url: string
  endpoints?: string | null
  reasoning_dialect?: string | null
  key_ciphertext?: string | null
  /** The last four characters of the stored key, written when the key is; never derived by decrypting. */
  key_hint?: string | null
  /** When the provider's own key last signed a call; null until it has been used once. */
  key_last_used_at?: number | null
  has_key?: number | null
  /** 1 when this provider should keep one key for every turn rather than rotating. */
  sticky?: number | null
  created_at: number
  updated_at: number
}

/**
 * A pin that can be honoured on this wire, or null.
 *
 * The dialects are not interchangeable across protocols — an effort shape means nothing to a Gemini body —
 * so a value that does not belong to the protocol is dropped rather than stored and then ignored at the
 * far end of a request.
 */
export function compatibleDialect(protocol: AssistantProtocol, value: ReasoningDialect | null | undefined): ReasoningDialect | null {
  if (!value) return null
  return dialectsForProtocol(protocol).includes(value) ? value : null
}

export function toProvider(r: ProviderRow): AssistantProvider {
  return {
    id: r.id,
    label: r.label,
    icon: parseAssistantIcon(r.icon),
    protocol: pickEnum(r.protocol, ASSISTANT_PROTOCOLS, 'openai'),
    baseUrl: r.base_url,
    endpoints: parseProviderEndpoints(r.endpoints),
    reasoningDialect: reasoningDialectValue(r.reasoning_dialect),
    hasKey: bool(r.has_key ?? Boolean(r.key_ciphertext)),
    // Stored beside the ciphertext, so the listing proves which key it holds without decrypting it.
    keyHint: r.key_hint ?? '',
    keyLastUsedAt: r.key_last_used_at ?? null,
    sticky: bool(r.sticky ?? 0),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

export interface RequestLogRow {
  id: string
  at: number
  provider_id: string
  provider_label: string
  key_id: string
  key_label: string
  key_hint: string
  model_label: string
  operation: string
  ok: number
  http_status: number | null
  error_kind: string | null
  error_message: string | null
  input_tokens: number
  output_tokens: number
  cached_input_tokens: number
  latency_ms: number | null
  request_body: string | null
  conversation_id: string | null
  model_id: string | null
  attempt: number | null
  note: string | null
  starred: number | null
}

export function toRequestLog(row: RequestLogRow): AssistantRequestLog {
  return {
    id: row.id,
    at: row.at,
    providerId: row.provider_id,
    providerLabel: row.provider_label,
    keyId: row.key_id,
    keyLabel: row.key_label,
    keyHint: row.key_hint,
    modelLabel: row.model_label,
    operation: row.operation,
    ok: Boolean(row.ok),
    httpStatus: row.http_status,
    errorKind: row.error_kind,
    errorMessage: row.error_message,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    cachedInputTokens: row.cached_input_tokens,
    latencyMs: row.latency_ms,
    requestBody: row.request_body,
    conversationId: row.conversation_id ?? '',
    modelId: row.model_id ?? '',
    attempt: row.attempt ?? 1,
    note: row.note ?? '',
    starred: Boolean(row.starred),
  }
}

export interface ProviderKeyRow {
  id: string
  provider_id: string
  label: string
  key_ciphertext?: string | null
  key_hint?: string | null
  enabled: number
  last_used_at?: number | null
  error_count: number
  last_error?: string | null
  cooling_until?: number | null
  created_at: number
  updated_at: number
}

export function toProviderKey(r: ProviderKeyRow): AssistantProviderKey {
  return {
    id: r.id,
    providerId: r.provider_id,
    label: r.label,
    hasKey: Boolean(r.key_ciphertext),
    keyHint: r.key_hint ?? '',
    enabled: bool(r.enabled),
    lastUsedAt: r.last_used_at ?? null,
    errorCount: r.error_count ?? 0,
    lastError: r.last_error ?? null,
    coolingUntil: r.cooling_until ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

export interface SearchKeyRow {
  engine: string
  key_ciphertext?: string | null
  key_hint?: string | null
  created_at: number
  updated_at: number
}
