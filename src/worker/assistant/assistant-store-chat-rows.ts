/** Conversation, cursor question and memory row mappers. */
import { CONVERSATION_ORIGINS, normalizeConversationSettings } from '@shared/assistant'
import type { AssistantArtifact, AssistantConversation, AssistantConversationOrigin, AssistantConversationSettings, AssistantCursorCommand, CursorCommandExecution, AssistantQuestion, AssistantQuestionAnswers, AssistantQuestionRow, AssistantQuestionStatus, AssistantMemory } from '@shared/assistant'
import { ASSISTANT_MEMORY_CATEGORIES } from '@shared/assistant'
import { MEMORY_SOURCES, MEMORY_STATUS_VALUES } from './assistant-store-constants'
import { bool, num, pickEnum } from './assistant-store-core'
/**
 * The draft changed since the caller read it.
 *
 * The store throws this rather than returning a conflict value because every caller has to answer it and
 * an ignored return value would silently overwrite the newer text. The route turns it into a 409; the
 * tools turn it into an error the model can read and retry after `read_artifact`.
 */
export class ArtifactVersionConflictError extends Error {
  constructor(readonly current: AssistantArtifact) {
    super('artifact_version_conflict')
    this.name = 'ArtifactVersionConflictError'
  }
}

export interface ConversationRow {
  id: string
  title: string
  summary: string | null
  summary_upto: number | null
  pinned: number
  starred: number
  archived: number
  ephemeral: number
  parent_id: string | null
  fork_source_message_id: string | null
  fork_target_message_id: string | null
  folder_id: string | null
  project_id: string | null
  note_id: string | null
  settings: string | null
  origin: string | null
  created_at: number
  updated_at: number
  message_count: number
  match_rank?: number
}

export function parseStoredConversationSettings(raw: string | null): AssistantConversationSettings {
  if (!raw) return {}
  try {
    return normalizeConversationSettings(JSON.parse(raw))
  } catch {
    // A hand-edited or half-written row falls back to "inherit everything", which is the behaviour the
    // conversation had before this column existed.
    return {}
  }
}

export function conversationOrigin(raw: string | null): AssistantConversationOrigin {
  return raw && (CONVERSATION_ORIGINS as readonly string[]).includes(raw) ? raw as AssistantConversationOrigin : 'chat'
}

export const QUESTION_COLUMNS = `id, conversation_id, call_id, questions, status, answers, created_at, expires_at`

export interface CursorCommandRow {
  id: string
  label: string
  instruction: string
  execution: string
  enabled: number
  position: number
  created_at: number
  updated_at: number
}

export function toCursorCommand(row: CursorCommandRow): AssistantCursorCommand {
  return {
    id: row.id,
    label: row.label,
    instruction: row.instruction,
    execution: (['quick-ask-ask', 'quick-ask-rewrite', 'add-to-composer', 'add-and-send'] as readonly string[]).includes(row.execution)
      ? row.execution as CursorCommandExecution
      : 'quick-ask-ask',
    enabled: bool(row.enabled),
    position: row.position,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export interface QuestionRow {
  id: string
  conversation_id: string
  call_id: string
  questions: string
  status: string
  answers: string | null
  created_at: number
  expires_at: number
}

export function questionStatus(raw: string): AssistantQuestionStatus {
  return raw === 'answered' || raw === 'cancelled' || raw === 'expired' ? raw : 'pending'
}

/** A row whose JSON cannot be read is not a question anyone can answer, so it is treated as spent. */
export function toQuestion(row: QuestionRow): AssistantQuestionRow {
  let questions: AssistantQuestion[] = []
  try {
    const parsed: unknown = JSON.parse(row.questions)
    questions = Array.isArray(parsed) ? parsed as AssistantQuestion[] : []
  } catch {
    questions = []
  }
  let answers: AssistantQuestionAnswers | null = null
  if (row.answers) {
    try {
      const parsed: unknown = JSON.parse(row.answers)
      answers = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as AssistantQuestionAnswers : null
    } catch {
      answers = null
    }
  }
  return {
    id: row.id,
    conversationId: row.conversation_id,
    callId: row.call_id,
    questions,
    status: questions.length ? questionStatus(row.status) : 'expired',
    answers,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  }
}

export function toConversation(r: ConversationRow): AssistantConversation {  return {
    id: r.id,
    title: r.title,
    pinned: bool(r.pinned),
    starred: bool(r.starred),
    archived: bool(r.archived),
    ephemeral: bool(r.ephemeral),
    parentId: r.parent_id ?? null,
    forkSourceMessageId: r.fork_source_message_id ?? null,
    forkTargetMessageId: r.fork_target_message_id ?? null,
    folderId: r.folder_id ?? null,
    ...(r.project_id ? { projectId: r.project_id } : {}),
    noteId: r.note_id ?? null,
    settings: parseStoredConversationSettings(r.settings),
    origin: conversationOrigin(r.origin),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    messageCount: r.message_count ?? 0,
    ...(r.match_rank === undefined ? {} : { matchRank: r.match_rank }),
    summary: r.summary,
    summaryUpto: num(r.summary_upto),
  }
}

export interface MemoryRow {
  id: string
  content: string
  category: string
  source: string
  status: string
  superseded_by: string | null
  valid_from: string | null
  valid_until: string | null
  project_id: string | null
  note_id: string | null
  created_at: number
  updated_at: number
}

export function toMemory(r: MemoryRow): AssistantMemory {
  return {
    id: r.id,
    content: r.content,
    category: pickEnum(r.category, ASSISTANT_MEMORY_CATEGORIES, 'other'),
    source: pickEnum(r.source, MEMORY_SOURCES, 'manual'),
    status: pickEnum(r.status, MEMORY_STATUS_VALUES, 'active'),
    supersededBy: r.superseded_by,
    validFrom: r.valid_from,
    validUntil: r.valid_until,
    projectId: r.project_id,
    noteId: r.note_id,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}
