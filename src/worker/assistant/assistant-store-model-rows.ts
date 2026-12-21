/** Model, skill, chat attachment and artifact row mappers. */
import { ASSISTANT_MODEL_KINDS, ASSISTANT_MODEL_PURPOSES, parseCustomParams } from '@shared/assistant'
import { parsePricePeriods } from '@shared/price-periods'
import { parseAssistantIcon } from '@shared/assistant-icons'
import type { AssistantArtifact, AssistantArtifactVersion, AssistantArtifactVersionSource, AssistantModel, AssistantSkill, AssistantSearchKey } from '@shared/assistant'
import { parseModelModalities, reasoningValue, type ChatAttachment } from '@shared/assistant'
import { ASSISTANT_PROTOCOLS, type AssistantProtocol } from '@shared/assistant'
import { bool, decodeScopes, decodeStringList, num, parseJson, pickEnum } from './assistant-store-core'
/**
 * What a search engine's row says about its key: that one is there, and what it ends with.
 *
 * The ciphertext is read into nothing here — a row that carried it out of this file would be a secret in an
 * API response, which is the one thing this table exists to avoid. The listing computes `has_key` from its
 * length in SQL, so no statement that feeds this converter ever selects the column at all.
 */
export function toSearchKeyPresence(r: { engine: string, has_key?: unknown, key_hint?: string | null, updated_at: number }): AssistantSearchKey {
  return {
    engine: r.engine,
    hasKey: bool(r.has_key ?? false),
    keyHint: r.key_hint ?? '',
    updatedAt: r.updated_at,
  }
}

/**
 * The columns a model row is read with. One list, because two hand-copied ones are how a new column
 * ends up written but never read back: the editor saved `purpose` and the reader saw the old value.
 */
export const MODEL_SELECT_COLUMNS = `id, provider_id, model, label, icon, temperature, max_output_tokens,
  reasoning, context_tokens, vendor_context_tokens, vendor_max_output_tokens, vision, purpose, kind, supports_tools, no_tools, max_input_tokens, modalities, top_p,
  custom_params, protocol, fallback_model_id, input_price, output_price, price_currency, price_periods, enabled, position`

/**
 * The columns a skill row is read with. One list, because two hand-copied ones are how a new column ends
 * up written but never read back: the editor saved an icon and the reader saw the old blank.
 */
export const SKILL_SELECT_COLUMNS = `id, title, content, group_name, tools, scopes, model_id, icon, kind, description, load_mode, enabled, source, position, created_at, updated_at`

export interface SkillRow {
  id: string
  title: string
  content: string
  group_name: string | null
  tools: string | null
  scopes: string | null
  model_id: string | null
  icon: string | null
  kind: string | null
  description: string | null
  load_mode: string | null
  enabled: number
  source: string | null
  position: number
  created_at: number
  updated_at: number
}

export function toSkill(r: SkillRow): AssistantSkill {
  return {
    id: r.id,
    title: r.title,
    content: r.content,
    group: r.group_name ?? '',
    icon: r.icon ?? '',
    tools: decodeStringList(r.tools),
    scopes: decodeScopes(r.scopes),
    modelId: r.model_id ?? null,
    kind: r.kind === 'skill' ? 'skill' : 'prompt',
    description: r.description ?? '',
    loadMode: r.load_mode === 'on_demand' ? 'on_demand' : 'full',
    enabled: Number(r.enabled) !== 0,
    source: r.source === 'builtin' || r.source === 'github' ? r.source : 'user',
    position: Number(r.position ?? 0),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  }
}

/**
 * The knowledge a saved skill reads, decoded the forgiving way the transcript reads its tools.
 *
 * A row written before these columns existed holds nothing, and one half-written holds a shape that is
 * not a scope; both read as "no extra folders" rather than failing the list.
 */
export interface ModelRow {
  id: string
  provider_id: string
  model: string
  label: string
  icon?: string | null
  temperature: number | null
  max_output_tokens: number | null
  reasoning: string | null
  context_tokens: number | null
  vendor_context_tokens: number | null
  vendor_max_output_tokens: number | null
  vision: number | null
  purpose: string | null
  kind: string | null
  supports_tools: number | null
  no_tools: number
  max_input_tokens: number | null
  modalities: string | null
  top_p: number | null
  custom_params: string | null
  protocol: string | null
  fallback_model_id: string | null
  input_price: number | null
  output_price: number | null
  price_currency: string | null
  price_periods: string | null
  enabled: number
  position: number
}

export function toModel(r: ModelRow): AssistantModel {
  return {
    id: r.id,
    providerId: r.provider_id,
    model: r.model,
    label: r.label || r.model,
    icon: parseAssistantIcon(r.icon),
    // Null is the reader's own choice — "leave the vendor default alone" — so it must not be turned
    // back into a number on the way out.
    temperature: num(r.temperature),
    // Null is "the reader has not set one", which the runner answers for; turning it into the account's
    // number here made every model look hand-set and froze the fallback at whatever it was that day.
    maxOutputTokens: num(r.max_output_tokens),
    reasoning: reasoningValue(r.reasoning),
    contextTokens: num(r.context_tokens),
    // Null here is "nobody has said", not the reader's "inherit the account's ceiling" that the two fields
    // above it mean; the editor's ladder and its warning are the only things that read them.
    vendorContextTokens: num(r.vendor_context_tokens),
    vendorMaxOutputTokens: num(r.vendor_max_output_tokens),
    vision: r.vision === null ? true : bool(r.vision),
    purpose: pickEnum(r.purpose, ASSISTANT_MODEL_PURPOSES, 'chat'),
    kind: pickEnum(r.kind, ASSISTANT_MODEL_KINDS, 'text'),
    supportsTools: r.supports_tools === null ? true : bool(r.supports_tools),
    // The column is `NOT NULL DEFAULT 0`, so a row that predates it reads as the switch never touched.
    noTools: bool(r.no_tools),
    maxInputTokens: num(r.max_input_tokens),
    modalities: parseModelModalities(parseJson(r.modalities)),
    topP: num(r.top_p),
    customParams: parseCustomParams(parseJson(r.custom_params)),
    // Null is "follow the provider", so an unknown value has to read back as null rather than a protocol.
    protocol: typeof r.protocol === 'string' && (ASSISTANT_PROTOCOLS as readonly string[]).includes(r.protocol)
      ? r.protocol as AssistantProtocol
      : null,
    // A dangling name — the spare has since been deleted — reads back as "no spare" rather than as an id
    // nothing can resolve, because the chain would stop there anyway.
    fallbackModelId: r.fallback_model_id ?? null,
    inputPrice: num(r.input_price),
    outputPrice: num(r.output_price),
    priceCurrency: r.price_currency ?? '',
    pricePeriods: parsePricePeriods(parseJson(r.price_periods)),
    enabled: bool(r.enabled),
  }
}

export interface ChatAttachmentRow {
  id: string
  kind: string
  filename: string
  mime: string
  size: number
  key: string
  created_at: number
}

export function toChatAttachment(r: ChatAttachmentRow): ChatAttachment {
  return {
    id: r.id,
    kind: r.kind === 'image' ? 'image' : 'file',
    filename: r.filename,
    mime: r.mime,
    size: r.size,
    key: r.key,
    createdAt: r.created_at,
  }
}

export const ARTIFACT_COLUMNS = `id, conversation_id, title, content, note_id, version, created_at, updated_at`

export const ARTIFACT_VERSION_COLUMNS = `id, artifact_id, conversation_id, version, title, content, source, message_id, created_at`

/**
 * The conversation row, as every reader of it spells it.
 *
 * One list because there were two: the thread and the list each spelled the columns out, so a column
 * added to one and not the other read back as a default in exactly one of the two surfaces — which is how
 * a flag comes to be set and still look unset.
 */
export const CONVERSATION_COLUMNS = `c.id, c.title, c.summary, c.summary_upto, c.pinned, c.starred, c.archived, c.ephemeral, c.parent_id, c.fork_source_message_id, c.fork_target_message_id, c.folder_id, c.project_id, c.note_id, c.settings, c.origin, c.created_at, c.updated_at`

export interface ArtifactRow {
  id: string
  conversation_id: string
  title: string
  content: string
  note_id: string | null
  version: number
  created_at: number
  updated_at: number
}

export function toArtifact(row: ArtifactRow): AssistantArtifact {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    title: row.title,
    content: row.content,
    noteId: row.note_id ?? null,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export interface ArtifactVersionRow {
  id: string
  artifact_id: string
  conversation_id: string
  version: number
  title: string
  content: string
  source: AssistantArtifactVersionSource
  message_id: string | null
  created_at: number
}

export function toArtifactVersion(row: ArtifactVersionRow, includeContent: boolean): AssistantArtifactVersion {
  return {
    id: row.id,
    artifactId: row.artifact_id,
    conversationId: row.conversation_id,
    version: row.version,
    title: row.title,
    ...(includeContent ? { content: row.content } : {}),
    source: row.source,
    messageId: row.message_id ?? null,
    createdAt: row.created_at,
  }
}
