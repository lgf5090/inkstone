
import { type AssistantResearchRun } from '@shared/assistant-research'
import type { AssistantArtifact, AssistantArtifactVersion, AssistantConversation, AssistantConversationOrigin, AssistantConversationSettings, AssistantCursorCommand, CursorCommandExecution, AssistantQuestion, AssistantQuestionAnswers, AssistantQuestionRow, AssistantMemory, AssistantMemoryCategory, AssistantMemorySource, AssistantMemoryStatus, AssistantMessage, AssistantModel, AssistantSource, AssistantTurnScope, AssistantSkill, MessageFeedback, AssistantCustomParam, ProjectMcpMode, AssistantNotification, AssistantProvider, AssistantProviderKey, AssistantKeyProbe, AssistantKeyProbeOutcome, AssistantKeyStats, AssistantRequestLog, AssistantLogQuery, AssistantLogPage, AssistantLogFacets, AssistantLogPatch, AssistantLogCleanup, AssistantLogCleanupResult, AssistantStatsQuery, AssistantStatsReport, AssistantStatsScope, AssistantKeyProbeReason, AssistantSearchKey, AssistantReasoning, AssistantSettings, AssistantToolMode, Automation, AutomationKind, AutomationRun, AutomationStatus, KnowledgeBase, ChatFolderNode, ChatProjectNode, ConversationTag, UsageFilter, PendingAction, Project, TaskStatus, ToolActivity, UsageCounters, ReasoningDialect, SavedMessage } from '@shared/assistant'
import { type RepeatRule, type TaskCounts, type TaskRef, type TaskStep, type TaskTag, type TodoTask, type TodoTimeEntry } from '@shared/todos/model'
import type { McpOAuthSecrets, McpOAuthStatus } from './mcp-oauth'
import { type AssistantAnswerVersion, type AssistantMcpServer, type AssistantMcpToolMode, type AssistantMcpTransport, type ChatAttachment } from '@shared/assistant'
import { type AssistantProtocol, type MemoryReview, type PendingActionStatus } from '@shared/assistant'
import { type ScheduleSpec } from '@shared/assistant-schedule'
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { type TodoTimeEntryRow } from '../todos/schema'
import { Query } from './assistant-store-core'
import type { AssistantPushSubscription, MemoryScope, RunLease } from './assistant-store-constants'
import type { ConversationCursor } from './assistant-store-core'
import type { ActivityRow, MemoryReviewRow, ProviderRow } from './assistant-store-provider-rows'
import type { ModelPatch, NewNotification, NewTask, TaskListEntry, TaskQuery, UsageSeriesRow } from './assistant-store-task-contracts'
import type { TaskDeps, TaskRow } from './assistant-store-task-rows'
export abstract class AssistantStoreBase {

  constructor(
    protected readonly db: D1Database,
    readonly userId: string,
    readonly env: Env,
  ) {}

  /**
   * One decrypt per ciphertext per request. A failover chain can read the same key several times, and
   * HKDF + AES-GCM is the expensive part of each read; the store itself is created per request, so a
   * plaintext never outlives the turn that needed it.
   */
  protected readonly decryptedKeys = new Map<string, string>()

  // ------------------------------------------------------------------- usage

  /**
   * The reader's zone, resolved once per store.
   *
   * Every counter below is keyed by a calendar day, and a day only means something somewhere: the daily
   * ceiling is read as "today", so the day it rolls over is the reader's, not the deployment's. Kept here
   * rather than passed in by each caller because one writer using a different key than its readers is
   * exactly the mistake — the split would be invisible until a quota emptied eight hours early.
   */
  protected zoneRequested?: Promise<string>
  abstract decryptKey(ciphertext: string): Promise<string>;
  abstract rows<T>(sql: string, ...binds: unknown[]): Promise<T[]>;
  abstract one<T>(sql: string, ...binds: unknown[]): Promise<T | null>;
  abstract write(sql: string, ...binds: unknown[]): Promise<number>;
  abstract runScoped(sql: string, ...binds: unknown[]): Promise<number>;
  abstract partialUpdate(table: 'chat_models' | 'chat_providers' | 'chat_projects' | 'chat_knowledge_bases' | 'chat_cursor_commands' | 'todos_tasks' | 'todos_lists' | 'todos_tags', id: string, fields: readonly (readonly [column: string, value: unknown])[]): Promise<number>;
  abstract getSettings(): Promise<AssistantSettings>;
  abstract saveSettings(settings: AssistantSettings): Promise<AssistantSettings>;
  abstract listProviders(): Promise<AssistantProvider[]>;
  abstract providerRecord(id: string): Promise<ProviderRow | null>;
  abstract getProvider(id: string): Promise<AssistantProvider | null>;
  abstract createProvider(input: {
    label: string, icon?: string, protocol: AssistantProtocol, baseUrl: string, apiKey: string,
    endpoints?: Partial<Record<AssistantProtocol, string>>,
    reasoningDialect?: ReasoningDialect | null,
    sticky?: boolean,
  }): Promise<AssistantProvider>;
  abstract updateProvider(id: string, patch: {
      label?: string, icon?: string, protocol?: AssistantProtocol, baseUrl?: string, apiKey?: string | null,
      endpoints?: Partial<Record<AssistantProtocol, string>>,
      reasoningDialect?: ReasoningDialect | null,
      sticky?: boolean,
    }): Promise<AssistantProvider | null>;
  abstract deleteProvider(id: string): Promise<void>;
  abstract listProviderKeys(providerId: string): Promise<AssistantProviderKey[]>;
  abstract createProviderKey(providerId: string, input: { label: string, apiKey: string }): Promise<AssistantProviderKey>;
  abstract updateProviderKey(id: string, patch: { label?: string, enabled?: boolean, apiKey?: string | null }): Promise<AssistantProviderKey | null>;
  abstract deleteProviderKey(id: string): Promise<void>;
  abstract searchKeyEngines(): Promise<string[]>;
  abstract listSearchKeys(): Promise<AssistantSearchKey[]>;
  abstract searchApiKey(engine: string): Promise<string>;
  abstract putSearchKey(engine: string, apiKey: string): Promise<AssistantSearchKey>;
  abstract deleteSearchKey(engine: string): Promise<boolean>;
  abstract pickProviderKey(record: ProviderRow, model?: string, refused?: ReadonlySet<string>): Promise<{ keyId: string, key: string, label: string } | null>;
  abstract providerKeySecrets(providerId: string, options?: { skipUnreadable?: boolean }): Promise<{ baseUrl: string, keys: Array<{ keyId: string, key: string, label: string, keyHint: string }> }>;
  abstract markProviderKeyUsed(providerId: string, keyId: string): Promise<void>;
  abstract recordProviderKeyError(keyId: string, message: string, baseCoolingMs?: unknown): Promise<void>;
  abstract clearProviderKeyFailure(keyId: string, providerId?: string, model?: string): Promise<void>;
  abstract recordKeyModelCooldown(keyId: string, providerId: string, model: string, coolingMs: number): Promise<void>;
  abstract recordKeyProbe(providerId: string, probe: { keyId: string, outcome: AssistantKeyProbeOutcome, reason: AssistantKeyProbeReason | null, latencyMs: number | null }): Promise<AssistantKeyProbe>;
  abstract listKeyProbes(providerId: string): Promise<AssistantKeyProbe[]>;
  abstract revealProviderKey(providerId: string, keyId: string, context?: { sessionId?: string, ip?: string, userAgent?: string }): Promise<{ key: string, keyHint: string } | null>;
  abstract recordSecurityAudit(kind: string, summary: string, context?: { sessionId?: string, ip?: string, userAgent?: string }): Promise<void>;
  abstract listSecurityAudit(limit?: number): Promise<Array<{
    id: string, kind: string, summary: string, sessionId: string, ip: string, userAgent: string, createdAt: number,
  }>>;
  abstract consumeRateLimit(scope: string, limit: number, windowMs: number): Promise<boolean>;
  abstract issueRevealTicket(providerId: string, keyId: string, sessionId: string): Promise<{ ticket: string, expiresAt: number }>;
  abstract redeemRevealTicket(ticket: string, providerId: string, keyId: string, sessionId: string): Promise<boolean>;
  abstract keyRingOrder(providerId: string, model?: string): Promise<Array<{
    keyId: string, label: string, keyHint: string, position: number,
    lastUsedAt: number | null, coolingUntil: number | null, cooling: boolean, modelBlocked: boolean,
  }>>;
  abstract recordRequestLog(entry: {
    providerId: string, providerLabel: string, keyId: string, keyLabel: string, keyHint: string,
    modelLabel: string, operation: string, ok: boolean, httpStatus?: number | null,
    errorKind?: string | null, errorMessage?: string | null,
    inputTokens?: number, outputTokens?: number, cachedInputTokens?: number,
    latencyMs?: number | null, requestBody?: string | null,
    conversationId?: string, modelId?: string, attempt?: number,
  }): Promise<string>;
  abstract sweepRequestLogs(settings: AssistantSettings): Promise<void>;
  abstract finishRequestLog(id: string, usage: {
    inputTokens: number, outputTokens: number, cachedInputTokens?: number, latencyMs?: number | null,
  }): Promise<void>;
  abstract logClauses(filter: AssistantLogQuery): { where: string, binds: unknown[] };
  abstract listRequestLogs(filter?: AssistantLogQuery): Promise<AssistantLogPage>;
  abstract getRequestLog(id: string): Promise<AssistantRequestLog | null>;
  abstract patchRequestLog(id: string, patch: AssistantLogPatch): Promise<AssistantRequestLog | null>;
  abstract deleteRequestLogs(filter: {
    id?: string, ids?: string[], providerId?: string, keyId?: string, all?: boolean,
    /** Starring a row means "keep it"; only a caller that says so may delete one. */
    includeStarred?: boolean,
  }): Promise<number>;
  abstract cleanupRequestLogs(options: AssistantLogCleanup & AssistantLogQuery): Promise<AssistantLogCleanupResult>;
  abstract logFacets(): Promise<AssistantLogFacets>;
  abstract logStats(query: AssistantStatsQuery): Promise<AssistantStatsReport>;
  abstract keyStats(filter: {
    scope: AssistantStatsScope, providerId?: string, keyId?: string, sinceDay?: string,
  }): Promise<AssistantKeyStats[]>;
  abstract vendorAccess(id: string): Promise<{ protocol: AssistantProtocol, baseUrl: string, apiKey: string } | null>;
  abstract listModels(): Promise<AssistantModel[]>;
  abstract getModel(id: string): Promise<AssistantModel | null>;
  abstract createModel(input: {
    providerId: string
    model: string
    label?: string
    icon?: string
    temperature?: number | null
    maxOutputTokens?: number | null
    reasoning?: AssistantReasoning
    contextTokens?: number | null
    vision?: boolean
    protocol?: AssistantProtocol | null
    /** What the vendor's own listing said this model can hold, when it published a number. */
    vendorContextTokens?: number | null
    vendorMaxOutputTokens?: number | null
  }): Promise<AssistantModel>;
  abstract updateModel(id: string, patch: ModelPatch): Promise<AssistantModel | null>;
  abstract deleteModel(id: string): Promise<void>;
  abstract attachmentsFor(ids: readonly string[]): Promise<{ id: string, user_id: string, filename: string, mime: string, size: number, storage: string }[]>;
  abstract chatAttachmentUsage(): Promise<{ bytes: number, count: number }>;
  abstract createChatAttachment(input: {
    id: string
    kind: 'image' | 'file'
    filename: string
    mime: string
    size: number
    key: string
    /** The words the bytes carry but the worker cannot read — a PDF's text layer, read in the browser. */
    extractedText?: string
  }): Promise<ChatAttachment>;
  abstract chatAttachmentTexts(ids: readonly string[]): Promise<Map<string, string>>;
  abstract chatAttachments(ids: readonly string[]): Promise<ChatAttachment[]>;
  abstract deleteChatAttachment(id: string): Promise<{ removed: ChatAttachment | null, strippedTurns: number }>;
  abstract listSkills(options?: { query?: string, group?: string, limit?: number }): Promise<AssistantSkill[]>;
  abstract getSkill(id: string): Promise<AssistantSkill | null>;
  abstract insertSkill(input: {
    title: string, content: string, group?: string, icon?: string,
    tools?: string[], scopes?: AssistantTurnScope[], modelId?: string | null,
    kind?: 'prompt' | 'skill', description?: string, loadMode?: 'full' | 'on_demand',
    enabled?: boolean, source?: 'user' | 'builtin' | 'github',
  }): Promise<AssistantSkill>;
  abstract updateSkill(id: string, patch: {
    title?: string, content?: string, group?: string, icon?: string,
    tools?: string[], scopes?: AssistantTurnScope[], modelId?: string | null,
    kind?: 'prompt' | 'skill', description?: string, loadMode?: 'full' | 'on_demand',
    enabled?: boolean, source?: 'user' | 'builtin' | 'github',
  }): Promise<AssistantSkill | null>;
  abstract deleteSkill(id: string): Promise<boolean>;
  abstract listCursorCommands(): Promise<AssistantCursorCommand[]>;
  abstract createCursorCommand(input: {
    label: string
    instruction: string
    execution: CursorCommandExecution
    enabled?: boolean
    position?: number
  }): Promise<AssistantCursorCommand>;
  abstract updateCursorCommand(id: string, patch: {
    label?: string
    instruction?: string
    execution?: CursorCommandExecution
    enabled?: boolean
    position?: number
  }): Promise<AssistantCursorCommand | null>;
  abstract deleteCursorCommand(id: string): Promise<boolean>;
  abstract createSubagentTask(input: {
    parentConversationId: string
    parentMessageId: string | null
    callId: string | null
    description: string
    prompt: string
    modelId: string | null
  }): Promise<string>;
  abstract finishSubagentTask(id: string, result: { status: 'success' | 'error' | 'cancelled', result: string | null, error: string | null, toolCalls: number, tokens: number }): Promise<void>;
  abstract listChatAttachments(limit?: number): Promise<ChatAttachment[]>;
  abstract readerBookTitle(bookId: string): Promise<string | null>;
  abstract replaceReaderPages(bookId: string, title: string, pages: Array<{ page: number, chunks: Array<{ text: string, vector: ArrayBuffer, norm: number }> }>): Promise<number>;
  abstract searchReaderChunks(vector: Float32Array, norm: number, limit?: number): Promise<Array<{ bookId: string, title: string, page: number, text: string, score: number }>>;
  abstract deleteReaderChunks(bookId: string): Promise<void>;
  abstract listConversations(query?: string, filter?: {
      folderId?: string | null
      projectId?: string | null
      /** Narrows to the threads started from one note; an exact id match, bounded by the account. */
      noteId?: string
      tagId?: string
      /** Narrows to one source: a routine's threads, a sub-agent's, an import's, or the reader's own. */
      origin?: AssistantConversationOrigin
      starred?: boolean
      pinned?: boolean
      archived?: boolean
      limit?: number
      /**
       * Where the previous page stopped. Absent means the first page; the caller passes the cursor it
       * was handed rather than an offset, because a row written between two requests would shift every
       * offset by one and the reader would see a conversation twice or not at all.
       */
      cursor?: ConversationCursor | null
    }): Promise<AssistantConversation[]>;
  abstract firstMatchingMessages(conversationIds: readonly string[], query: string): Promise<Map<string, { messageId: string, snippet: string }>>;
  abstract conversationFolderSummary(): Promise<{ folders: ChatFolderNode[], unfiled: number }>;
  abstract conversationProjectSummary(): Promise<{ projects: ChatProjectNode[], unfiled: number }>;
  abstract folderSubtree(rootId: string): Promise<string[]>;
  abstract setConversationProject(id: string, projectId: string | null): Promise<boolean>;
  abstract setConversationFolder(id: string, folderId: string | null): Promise<void>;
  abstract tagsForConversations(ids: readonly string[]): Promise<Map<string, ConversationTag[]>>;
  abstract addConversationTag(conversationId: string, tagId: string): Promise<void>;
  abstract removeConversationTag(conversationId: string, tagId: string): Promise<void>;
  abstract conversationTags(): Promise<ConversationTag[]>;
  abstract knownFolder(folderId: string): Promise<boolean>;
  abstract knownNote(noteId: string): Promise<boolean>;
  abstract assertTaskReferences(input: { noteId?: string | null, conversationId?: string | null }): Promise<void>;
  abstract knownTag(tagId: string): Promise<boolean>;
  abstract tagName(tagId: string): Promise<string | null>;
  abstract conversationTagCounts(): Promise<Map<string, number>>;
  abstract getConversation(id: string): Promise<AssistantConversation | null>;
  abstract createConversation(title: string, folderId?: string | null, ephemeral?: boolean, parentId?: string | null, noteId?: string | null, origin?: AssistantConversationOrigin, forkSourceMessageId?: string | null, forkTargetMessageId?: string | null): Promise<AssistantConversation>;
  abstract setConversationNote(id: string, noteId: string): Promise<void>;
  abstract setConversationSettings(id: string, settings: AssistantConversationSettings): Promise<void>;
  abstract createQuestion(input: {
    conversationId: string
    callId: string
    questions: AssistantQuestion[]
    expiresAt: number
  }): Promise<AssistantQuestionRow>;
  abstract getQuestion(id: string): Promise<AssistantQuestionRow | null>;
  abstract pendingQuestions(conversationId: string): Promise<AssistantQuestionRow[]>;
  abstract answerQuestion(id: string, answers: AssistantQuestionAnswers): Promise<AssistantQuestionRow | null>;
  abstract cancelQuestion(id: string): Promise<AssistantQuestionRow | null>;
  abstract clearConversationNote(id: string): Promise<void>;
  abstract conversationBranches(id: string): Promise<{
    parent: { id: string, title: string, messageId: string | null } | null,
    siblings: Array<{ id: string, title: string, updatedAt: number, messageId: string | null }>,
  } | null>;
  abstract messageBranches(conversationId: string, messageIds: readonly string[]): Promise<Map<string, Array<{ id: string, title: string, targetMessageId: string }>>>;
  abstract forkConversation(from: string, uptoMessageId: string, title: string, ephemeral?: boolean, sourceMessageId?: unknown): Promise<AssistantConversation | null>;
  abstract renameConversation(id: string, title: string): Promise<void>;
  abstract setConversationStarred(id: string, starred: boolean): Promise<void>;
  abstract setConversationPinned(id: string, pinned: boolean): Promise<void>;
  abstract setConversationArchived(id: string, archived: boolean): Promise<void>;
  abstract setSummary(id: string, summary: string, upto: number): Promise<void>;
  abstract clearSummary(id: string): Promise<void>;
  abstract recordNoteWrite(noteId: string, conversationId: string): Promise<void>;
  abstract noteWriteOrigins(noteId: string, limit?: number): Promise<Array<{ id: string, title: string, updatedAt: number }>>;
  abstract conversationAttachmentIds(id: string): Promise<string[]>;
  abstract allChatAttachments(): Promise<Array<{ id: string, key: string }>>;
  abstract chatAttachmentRows(ids: readonly string[]): Promise<Array<{ id: string, key: string }>>;
  abstract deleteChatAttachments(ids: readonly string[]): Promise<void>;
  abstract deleteConversation(id: string): Promise<void>;
  abstract deleteAllConversations(): Promise<number>;
  abstract purgeEphemeral(before: number, limit?: number): Promise<number>;
  abstract listArtifacts(conversationId: string): Promise<AssistantArtifact[]>;
  abstract getArtifact(id: string): Promise<AssistantArtifact | null>;
  abstract countArtifacts(conversationId: string): Promise<number>;
  abstract createArtifact(input: {
    conversationId: string
    title: string
    content: string
    noteId?: string | null
    source?: 'user' | 'assistant'
    messageId?: string | null
  }): Promise<AssistantArtifact>;
  abstract updateArtifact(id: string, patch: { title?: string, content?: string, noteId?: string | null }, options?: { source?: 'user' | 'assistant', baseVersion?: number, messageId?: string | null }): Promise<AssistantArtifact | null>;
  abstract listArtifactVersions(artifactId: string): Promise<AssistantArtifactVersion[]>;
  abstract getArtifactVersion(artifactId: string, versionId: string): Promise<AssistantArtifactVersion | null>;
  abstract restoreArtifactVersion(artifactId: string, versionId: string): Promise<AssistantArtifact | null>;
  abstract deleteArtifact(id: string): Promise<boolean>;
  abstract messages(conversationId: string, limit?: unknown, page?: {
      /**
       * The oldest message already on screen. Absent reads the newest page; present reads the page just
       * before it, so "load earlier" walks backwards without an offset that a new turn would shift.
       */
      before?: { createdAt: number, id: string } | null
      /**
       * Read the page that *ends* at this message instead of the newest one.
       *
       * A search hit can be hundreds of turns up. Opening the thread at the newest page and walking back
       * would take as many round trips as the hit is old, so the window is asked for around the hit.
       */
      upto?: { createdAt: number, id: string } | null
    }): Promise<AssistantMessage[]>;
  abstract allMessages(conversationId: string, page?: unknown): Promise<AssistantMessage[]>;
  abstract messagesAfter(conversationId: string, messageId: string, limit?: number): Promise<AssistantMessage[]>;
  abstract addMessage(input: {
    conversationId: string
    role: 'user' | 'assistant'
    content: string
    reasoning?: string
    tools?: ToolActivity[]
    attachments?: string[]
    status?: AssistantMessage['status']
    error?: string | null
    id?: string
    usage?: { inputTokens: number, outputTokens: number, cachedInputTokens?: number } | null
    durationMs?: number
    modelLabel?: string
    source?: 'chat' | 'import'
    sources?: AssistantSource[]
    /** What this turn was allowed to read, kept so the transcript can say why an answer knew so little. */
    scopes?: AssistantTurnScope[]
    /** Follow-up chips the naming pass volunteered for this answer, clipped to the same shape the read uses. */
    suggestions?: string[]
    createdAt?: number
  }): Promise<AssistantMessage>;
  abstract getMessage(id: string): Promise<AssistantMessage | null>;
  abstract deleteMessages(conversationId: string, ids: readonly string[]): Promise<string[]>;
  abstract setMessageFeedback(id: string, feedback: MessageFeedback | null, reason?: string): Promise<boolean>;
  abstract setMessageSuggestions(id: string, suggestions: readonly string[]): Promise<boolean>;
  abstract toggleMessageSaved(id: string, now?: unknown): Promise<{ saved: boolean, savedAt: number | null } | null>;
  abstract listSavedMessages(options: {
    limit: number
    /** Where the previous page stopped: the last kept row it showed, as the caller was given it. */
    before?: { savedAt: number, id: string } | null
  }): Promise<SavedMessage[]>;
  abstract conversationTitles(ids: readonly string[]): Promise<Map<string, string>>;
  abstract deleteMessage(id: string): Promise<void>;
  abstract updateMessageContent(id: string, content: string): Promise<void>;
  abstract deleteMessageRow(id: string): Promise<void>;
  abstract lastMessage(conversationId: string): Promise<AssistantMessage | null>;
  abstract lastUserMessage(conversationId: string): Promise<AssistantMessage | null>;
  abstract archiveAnswerVersion(input: {
    messageId: string
    conversationId: string
    content: string
    reasoning?: string
    tools?: ToolActivity[]
    sources?: AssistantSource[]
    attachments?: string[]
    suggestions?: string[]
    modelLabel?: string
    usage?: { inputTokens: number, outputTokens: number, cachedInputTokens?: number } | null
    durationMs?: number
    createdAt?: number
  }): Promise<AssistantAnswerVersion | null>;
  abstract listAnswerVersions(messageId: string): Promise<AssistantAnswerVersion[]>;
  abstract swapAnswerVersion(messageId: string, versionId: string): Promise<AssistantMessage | null>;
  abstract deleteAnswerVersionsForConversation(conversationId: string): Promise<void>;
  abstract listMcpServers(): Promise<AssistantMcpServer[]>;
  abstract mcpServerRecord(id: string): Promise<{ row: AssistantMcpServer, headers: Record<string, string>, ciphertext: string } | null>;
  abstract mcpAuthorization(id: string): Promise<{ status: McpOAuthStatus, secrets: McpOAuthSecrets } | null>;
  abstract setMcpAuthorization(id: string, status: McpOAuthStatus, secrets: McpOAuthSecrets): Promise<void>;
  abstract revokeMcpTokens(id: string): Promise<void>;
  abstract forgetMcpClient(id: string): Promise<void>;
  abstract createMcpServer(input: {
    label: string
    url: string
    description?: string
    transport?: AssistantMcpTransport
    timeoutSeconds?: number
    headers?: Record<string, string> | null
    toolMode?: AssistantMcpToolMode
    enabled?: boolean
  }): Promise<AssistantMcpServer>;
  abstract updateMcpServer(id: string, patch: {
      label?: string
      url?: string
      description?: string
      transport?: AssistantMcpTransport
      timeoutSeconds?: number
      headers?: Record<string, string> | null
      enabled?: boolean
      toolMode?: AssistantMcpToolMode
      toolModes?: Record<string, AssistantMcpToolMode>
    }): Promise<AssistantMcpServer | null>;
  abstract deleteMcpServer(id: string): Promise<boolean>;
  abstract enabledMcpServers(): Promise<AssistantMcpServer[]>;
  abstract statusClause(status: string): string;
  abstract upsertMemoryEmbedding(memoryId: string, model: string, vector: ArrayBuffer, norm: number): Promise<void>;
  abstract memoryEmbeddingCount(): Promise<number>;
  abstract memoriesWithoutEmbedding(model: string, limit?: number): Promise<{ id: string, content: string }[]>;
  abstract memoryEmbeddingsWithMemory(model: string, statuses: readonly string[], limit?: number, scope?: MemoryScope): Promise<{ memory: AssistantMemory, vector: ArrayBuffer, norm: number | null }[]>;
  abstract deleteMemoryEmbedding(memoryId: string): Promise<void>;
  abstract clearMemoryEmbeddings(): Promise<number>;
  abstract listMemories(opts?: { query?: string, category?: string, status?: string, noteId?: string, limit?: number, scope?: MemoryScope }): Promise<AssistantMemory[]>;
  abstract countMemories(status?: string, noteId?: string): Promise<number>;
  abstract searchMemories(query: string, limit?: number, status?: 'current' | 'all', scope?: MemoryScope): Promise<AssistantMemory[]>;
  abstract getMemory(id: string): Promise<AssistantMemory | null>;
  abstract getManyMemories(ids: string[]): Promise<AssistantMemory[]>;
  abstract insertMemory(input: {
    content: string
    category: AssistantMemoryCategory
    source: AssistantMemorySource
    validFrom?: string | null
    status?: AssistantMemoryStatus
    /** The project the fact was learned in; null for one that belongs to the account. */
    projectId?: string | null
  }): Promise<AssistantMemory>;
  abstract findDuplicateMemory(content: string, scope?: MemoryScope): Promise<AssistantMemory | null>;
  abstract updateMemoryContent(id: string, content: string, category: AssistantMemoryCategory): Promise<AssistantMemory | null>;
  abstract setMemoryNote(id: string, noteId: string | null): Promise<AssistantMemory | null>;
  abstract setMemoryLifecycle(id: string, fields: { status?: AssistantMemoryStatus, supersededBy?: string | null, validFrom?: string | null, validUntil?: string | null }): Promise<AssistantMemory | null>;
  abstract predecessors(id: string): Promise<AssistantMemory[]>;
  abstract supersedePair(oldId: string, newId: string, validUntil: string | null): Promise<AssistantMemory | null>;
  abstract embedQuietly(memoryId: string, content: string): Promise<void>;
  abstract deleteMemory(id: string): Promise<void>;
  abstract deleteAllMemories(): Promise<number>;
  abstract createReview(input: {
    memoryId: string
    otherId: string
    relationship: 'contradiction' | 'possible_update'
    reason: string
  }): Promise<MemoryReviewRow | null>;
  abstract listReviews(limit?: number): Promise<MemoryReview[]>;
  abstract getReview(id: string): Promise<MemoryReviewRow | null>;
  abstract deleteReview(id: string): Promise<void>;
  abstract deleteReviewsBetween(a: string, b: string): Promise<void>;
  abstract taskQuery(): Query;
  abstract visibleTaskQuery(): Query;
  abstract taskFilter(query?: TaskQuery): Promise<Query>;
  abstract taskRows(query?: TaskQuery): Promise<TaskRow[]>;
  abstract countTasks(query?: TaskQuery): Promise<number>;
  abstract stepCounts(ids: readonly string[]): Promise<Map<string, { total: number; done: number }>>;
  abstract tagsForTasks(ids: readonly string[]): Promise<Map<string, TaskTag[]>>;
  abstract depsForTasks(ids: readonly string[]): Promise<TaskDeps>;
  abstract replaceTaskDeps(taskId: string, dependsOn: readonly string[]): Promise<void>;
  abstract checkedTaskDeps(taskId: string, dependsOn: readonly string[]): Promise<string[]>;
  abstract dependsReaches(start: string, target: string): Promise<boolean>;
  abstract checkedTaskParent(taskId: string, parentId: string): Promise<string>;
  abstract tasksWithDetails(rows: TaskRow[]): Promise<TodoTask[]>;
  abstract listTasks(query?: TaskQuery): Promise<TodoTask[]>;
  abstract getTask(id: string): Promise<TodoTask | null>;
  abstract getTasks(ids: readonly string[]): Promise<Map<string, TodoTask>>;
  abstract taskDay(at: number, timeZone?: string): Promise<string>;
  abstract taskEvent(taskId: string, at: number, onDay: string, kind: 'born' | 'status', fromStatus: TaskStatus | null, toStatus: TaskStatus): D1PreparedStatement;
  abstract taskStatusEventStatement(taskId: string, at: number, onDay: string, fromStatus: TaskStatus, toStatus: TaskStatus): D1PreparedStatement;
  abstract updateTaskRow(id: string, fields: readonly (readonly [column: string, value: unknown])[], expectedRev?: number, also?: readonly D1PreparedStatement[]): Promise<number>;
  abstract taskConflict(id: string, current: TodoTask): ApiError;
  abstract missingOrConflict(id: string): Promise<null>;
  abstract taskInsertStatement(input: NewTask, id: string, at: number, createdOn: string, parentId: string | null, status: TaskStatus, repeat: RepeatRule | null, guard?: { currentId: string, nextId: string }): D1PreparedStatement;
  abstract createTask(input: NewTask, timeZone?: string): Promise<TodoTask>;
  abstract readNewTask(id: string, extras: { tags: TaskTag[]; dependsOn: TaskRef[]; blocks: TaskRef[]; stepTotal: number; stepDone: number }): Promise<TodoTask | null>;
  abstract replaceTaskReminders(taskId: string, times: readonly number[]): Promise<void>;
  abstract reminderInsertStatement(taskId: string, times: readonly number[], at: number, guardTaskId?: string): D1PreparedStatement;
  abstract snoozeTask(id: string, remindAt: number, expectedRev?: number): Promise<TodoTask | null>;
  abstract shiftTaskReminders(taskId: string, delta: number): Promise<void>;
  abstract updateTask(id: string, patch: Partial<NewTask>, timeZone?: string, expectedRev?: number): Promise<TodoTask | null>;
  abstract applyTaskPatch(id: string, existing: TodoTask, patch: Partial<NewTask>, timeZone?: string, expectedRev?: number): Promise<TodoTask | null>;
  abstract writeTaskPatch(id: string, patch: Partial<NewTask>, timeZone?: string, expectedRev?: number, existing?: TodoTask): Promise<boolean>;
  abstract patchTaskRow(id: string, existing: TodoTask, patch: Partial<NewTask>, timeZone?: string, expectedRev?: number): Promise<boolean>;
  abstract moveTask(id: string, placement: { beforeId: string | null; listId?: string | null }, expectedRev?: number): Promise<TodoTask | null>;
  abstract materializeTaskPositions(rows: { id: string; position: number | null }[]): Promise<void>;
  abstract deleteTask(id: string, expectedRev?: number): Promise<boolean>;
  abstract restoreTask(id: string): Promise<{ task: TodoTask | null; droppedReminders: number }>;
  abstract listTrash(options?: { limit?: number, offset?: number }): Promise<{ tasks: TodoTask[], total: number }>;
  abstract purgeTask(id: string): Promise<boolean>;
  abstract planTask(id: string, date: string | null, expectedRev?: number): Promise<TodoTask | null>;
  abstract completeTask(id: string, timeZone: string, expectedRev?: number, existing?: TodoTask): Promise<{ task: TodoTask; next: TodoTask | null } | null>;
  abstract resolveTask(ref: string): Promise<TodoTask | null>;
  abstract taskCounts(dayEnd: number, today?: string, zone?: string): Promise<TaskCounts>;
  abstract listTaskLists(options?: { archived?: boolean }): Promise<TaskListEntry[]>;
  abstract getTaskList(id: string): Promise<TaskListEntry | null>;
  abstract findTaskListByName(name: string): Promise<TaskListEntry | null>;
  abstract resolveTaskList(ref: string): Promise<TaskListEntry | null>;
  abstract createTaskList(input: { name: string; icon?: string | null; color?: string | null }): Promise<TaskListEntry>;
  abstract updateTaskList(id: string, patch: { name?: string; icon?: string | null; color?: string | null; position?: number; archivedAt?: number | null; parentId?: string | null }): Promise<TaskListEntry | null>;
  abstract countTaskListChildren(id: string): Promise<number>;
  abstract deleteTaskList(id: string): Promise<void>;
  abstract nextListPosition(): Promise<number>;
  abstract listTaskTags(): Promise<TaskTag[]>;
  abstract getTaskTag(id: string): Promise<TaskTag | null>;
  abstract findTaskTagByName(name: string): Promise<TaskTag | null>;
  abstract resolveTaskTag(ref: string): Promise<TaskTag | null>;
  abstract createTaskTag(input: { name: string; color?: string | null }): Promise<TaskTag>;
  abstract touchTagTasksStatement(tagId: string, at: number): D1PreparedStatement;
  abstract updateTaskTag(id: string, patch: { name?: string; color?: string | null }): Promise<TaskTag | null>;
  abstract deleteTaskTag(id: string): Promise<void>;
  abstract setTaskTags(taskId: string, names: readonly string[], expectedRev?: number): Promise<TaskTag[]>;
  abstract replaceTaskTags(taskId: string, names: readonly string[]): Promise<TaskTag[]>;
  abstract linkTaskTags(taskId: string, names: readonly string[], clearLinks?: boolean): Promise<TaskTag[]>;
  abstract tagInsertStatement(names: readonly string[], at: number): D1PreparedStatement;
  abstract tagLinkStatement(taskId: string, names: readonly string[], at: number): D1PreparedStatement;
  abstract tagsNamed(names: readonly string[]): Promise<TaskTag[]>;
  abstract listSteps(taskId: string): Promise<TaskStep[]>;
  abstract stepInsertStatement(taskId: string, texts: readonly string[], at: number, guardTaskId?: string): D1PreparedStatement;
  abstract addStep(taskId: string, text: string): Promise<TaskStep | null>;
  abstract updateStep(taskId: string, stepId: string, patch: { text?: string; done?: boolean }): Promise<TaskStep | null>;
  abstract moveStep(taskId: string, stepId: string, placement: { beforeStepId: string | null } | { position: number }): Promise<TaskStep | null>;
  abstract deleteStep(taskId: string, stepId: string): Promise<boolean>;
  abstract openTimeEntryRow(): Promise<TodoTimeEntryRow | null>;
  abstract timeEntryByIdRow(entryId: string): Promise<TodoTimeEntryRow | null>;
  abstract insertTimeEntryStatement(input: {
    id: string, taskId: string, startAt: number, endAt: number | null, day: string, source: string,
  }, at: number): D1PreparedStatement;
  abstract touchTaskStatement(taskId: string, at: number): D1PreparedStatement;
  abstract closeEntryWrite(open: TodoTimeEntryRow, endAt: number, timeZone: string, at: number): { entries: TodoTimeEntry[], statements: D1PreparedStatement[] };
  abstract openTimeEntry(taskId: string, startAt: number): Promise<TodoTimeEntry | null>;
  abstract closeTimeEntry(taskId: string, endAt: number): Promise<TodoTimeEntry[] | null>;
  abstract addManualTime(taskId: string, startAt: number, endAt: number): Promise<TodoTimeEntry[] | null>;
  abstract removeTimeEntry(entryId: string): Promise<TodoTimeEntry | null>;
  abstract listTimeEntries(filter?: { taskId?: string, from?: string, to?: string }): Promise<TodoTimeEntry[]>;
  abstract taskTimeSpent(taskId: string): Promise<number>;
  abstract timeByDay(from: string, to: string): Promise<{ day: string, ms: number }[]>;
  abstract timeByTask(from: string, to: string): Promise<{ taskId: string, ms: number }[]>;
  abstract assertDayBudget(segments: readonly { day: string, startAt: number, endAt: number }[]): Promise<void>;
  abstract listProjects(): Promise<Project[]>;
  abstract getProject(id: string): Promise<Project | null>;
  abstract findProjectByName(name: string): Promise<Project | null>;
  abstract createProject(input: {
    name: string
    description?: string
    icon?: string
    instructions?: string
    noteScope?: string[]
    excludeScope?: string[]
    noteIds?: string[]
    modelId?: string | null
    tools?: string[]
    toolsLimited?: boolean
    toolOverrides?: Record<string, AssistantToolMode>
    skillIds?: string[]
    group?: string
    temperature?: number | null
    topP?: number | null
    maxOutputTokens?: number | null
    stream?: boolean
    maxToolRounds?: number | null
    keepRecentMessages?: number | null
    contextCustom?: boolean
    autoCompactMode?: Project['autoCompactMode']
    autoCompactTokens?: number
    autoCompactRatio?: number
    customParams?: AssistantCustomParam[]
    mcpMode?: ProjectMcpMode
    mcpServerIds?: string[]
    knowledgeBaseIds?: string[]
    focusSync?: boolean
    timeAware?: boolean
    readProjectInstructions?: boolean
    position?: number
  }): Promise<Project>;
  abstract updateProject(id: string, patch: {
    name?: string
    description?: string
    icon?: string
    instructions?: string
    noteScope?: string[]
    excludeScope?: string[]
    noteIds?: string[]
    modelId?: string | null
    tools?: string[]
    toolsLimited?: boolean
    toolOverrides?: Record<string, AssistantToolMode>
    skillIds?: string[]
    group?: string
    temperature?: number | null
    topP?: number | null
    maxOutputTokens?: number | null
    stream?: boolean
    maxToolRounds?: number | null
    keepRecentMessages?: number | null
    contextCustom?: boolean
    autoCompactMode?: Project['autoCompactMode']
    autoCompactTokens?: number
    autoCompactRatio?: number
    customParams?: AssistantCustomParam[]
    mcpMode?: ProjectMcpMode
    mcpServerIds?: string[]
    knowledgeBaseIds?: string[]
    focusSync?: boolean
    timeAware?: boolean
    readProjectInstructions?: boolean
    position?: number
  }): Promise<Project | null>;
  abstract deleteProject(id: string): Promise<void>;
  abstract resolveProject(ref: string): Promise<Project | null>;
  abstract listKnowledgeBases(): Promise<KnowledgeBase[]>;
  abstract getKnowledgeBase(id: string): Promise<KnowledgeBase | null>;
  abstract findKnowledgeBaseByName(name: string): Promise<KnowledgeBase | null>;
  abstract createKnowledgeBase(input: {
    name: string
    description?: string
    includeScope?: string[]
    excludeScope?: string[]
  }): Promise<KnowledgeBase>;
  abstract updateKnowledgeBase(id: string, patch: {
    name?: string
    description?: string
    includeScope?: string[]
    excludeScope?: string[]
  }): Promise<KnowledgeBase | null>;
  abstract deleteKnowledgeBase(id: string): Promise<void>;
  abstract listAutomations(): Promise<Automation[]>;
  abstract getAutomation(id: string): Promise<Automation | null>;
  abstract insertAutomation(input: {
    name: string
    kind: AutomationKind
    message: string
    schedule: ScheduleSpec
    enabled: boolean
    status: AutomationStatus
    nextRun: number | null
    targetFolderId: string | null
    targetNoteId: string | null
  }): Promise<Automation>;
  abstract updateAutomation(id: string, patch: Partial<{
      name: string
      message: string
      schedule: ScheduleSpec
      enabled: boolean
      status: AutomationStatus
      nextRun: number | null
      lastRun: number | null
      lastResult: string | null
      lastError: string | null
      runCount: number
      claimedAt: number | null
    }>): Promise<void>;
  abstract deleteAutomation(id: string): Promise<void>;
  abstract startRun(automation: Automation): Promise<string>;
  abstract finishRun(runId: string, status: AutomationRun['status'], result: string | null, error: string | null, noteId?: string | null): Promise<void>;
  abstract listRuns(limit?: number): Promise<AutomationRun[]>;
  abstract pruneRuns(keep?: number): Promise<void>;
  abstract listNotifications(opts?: { unreadOnly?: boolean, limit?: number }): Promise<AssistantNotification[]>;
  abstract notificationInsertStatement(input: NewNotification, at?: unknown, guard?: { reminderId: string }): {
    statement: D1PreparedStatement
    notification: AssistantNotification
  };
  abstract createNotification(input: NewNotification): Promise<AssistantNotification>;
  abstract unreadCount(): Promise<number>;
  abstract listUnpushedNotificationIds(sinceAt: number, limit: number): Promise<string[]>;
  abstract markNotificationsPushed(ids: readonly string[], at?: unknown): Promise<number>;
  abstract markRead(id?: string): Promise<void>;
  abstract deleteNotification(id: string): Promise<void>;
  abstract upsertPushSubscription(input: { endpoint: string, p256dh: string, auth: string }): Promise<AssistantPushSubscription>;
  abstract listPushSubscriptions(): Promise<AssistantPushSubscription[]>;
  abstract deletePushSubscription(endpoint: string): Promise<boolean>;
  abstract deletePushSubscriptionById(id: string): Promise<boolean>;
  abstract notePushFailure(endpoint: string, error: string): Promise<{ failures: number, dropped: boolean }>;
  abstract createPendingAction(input: {
    conversationId: string, tool: string, targetId: string, targetLabel: string,
    /** Kept so an external call can be replayed after the reader approves it. */
    args?: Record<string, unknown>
  }): Promise<PendingAction>;
  abstract getPendingAction(id: string): Promise<PendingAction | null>;
  abstract claimPendingAction(id: string, status: 'approved' | 'cancelled'): Promise<boolean>;
  abstract resolvePendingAction(id: string, patch: { status: PendingActionStatus, error?: string | null }): Promise<void>;
  abstract actionStatesForConversation(conversationId: string): Promise<Map<string, PendingAction>>;
  abstract attachActionToMessage(messageId: string, toolId: string, action: PendingAction, result?: string): Promise<void>;
  abstract pruneToolResults(conversationId: string, keepRecent: number): Promise<number>;
  abstract appendMessageAttachments(messageId: string, ids: readonly string[]): Promise<void>;
  abstract messageForAction(actionId: string): Promise<{ messageId: string, toolId: string } | null>;
  abstract currentUsageDay(at?: unknown): Promise<string>;
  abstract usageZone(): Promise<string>;
  abstract incrementUsage(counters: Partial<UsageCounters>, day?: string, modelLabel?: string, keyRef?: { providerId: string, providerLabel: string, keyId?: string, keyLabel?: string }, chargeDay?: boolean, at?: unknown): Promise<void>;
  abstract reserveRequests(count: number, maxPerDay: number, modelLabel?: string, keyRef?: { providerId: string, providerLabel: string, keyId?: string, keyLabel?: string }): Promise<boolean>;
  abstract backfillModelUsage(today?: unknown): Promise<number>;
  abstract keyUsageRange(from: string, to: string): Promise<Array<{
    providerId: string
    providerLabel: string
    keyId: string
    keyLabel: string
    modelLabel: string
  } & UsageCounters>>;
  abstract modelUsageRange(from: string, to: string): Promise<Array<{ modelLabel: string, modelId: string } & UsageCounters>>;
  abstract periodUsageRange(from: string, to: string): Promise<Array<{
    day: string
    modelLabel: string
    modelId: string | null
    periodId: string
    providerId: string
    keyId: string
    inputTokens: number
    outputTokens: number
    cachedInputTokens: number
  }>>;
  abstract dimensionWhere(filter: UsageFilter, binds: unknown[]): string;
  abstract modelDimensionOnly(filter: UsageFilter): boolean;
  abstract dimensionCounters(row: Record<string, number | string | null> | null | undefined): UsageCounters;
  abstract dimensionDays(rows: Array<Record<string, number | string>> | null | undefined): Array<{ day: string } & UsageCounters>;
  abstract dimensionModels(rows: Array<Record<string, number | string>> | null | undefined): Array<{ modelLabel: string, modelId: string } & UsageCounters>;
  abstract dimensionSeries(rows: Array<Record<string, number | string>> | null | undefined, keyed: boolean): UsageSeriesRow[];
  abstract usageRangeIn(from: string, to: string, filter: UsageFilter): Promise<UsageCounters>;
  abstract usageDaysIn(from: string, to: string, filter: UsageFilter): Promise<Array<{ day: string } & UsageCounters>>;
  abstract modelUsageRangeIn(from: string, to: string, filter: UsageFilter): Promise<Array<{ modelLabel: string, modelId: string } & UsageCounters>>;
  abstract usageSeries(from: string, to: string, filter: UsageFilter): Promise<UsageSeriesRow[]>;
  abstract keyedSeries(from: string, to: string, filter: UsageFilter): Promise<UsageSeriesRow[]>;
  abstract keylessSeries(from: string, to: string, modelLabel: string | undefined, rebuiltOnly?: boolean): Promise<Array<Record<string, number | string>>>;
  abstract usageOverview(): Promise<{
    totalTokens: number
    peakDay: string | null
    peakTokens: number
    longestTurnMs: number
    currentStreak: number
    longestStreak: number
    activity: Array<{ day: string, tokens: number }>
  }>;
  abstract firstUsageDay(): Promise<string | null>;
  abstract usageByConversation(from: string, to: string, limit?: number): Promise<Array<{
    id: string
    title: string
    requests: number
    inputTokens: number
    outputTokens: number
    updatedAt: number
  }>>;
  abstract usageDays(from: string, to: string): Promise<Array<{ day: string } & UsageCounters>>;
  abstract usageRange(from: string, to: string): Promise<UsageCounters>;
  abstract todayUsage(): Promise<UsageCounters>;
  abstract recordActivity(type: string, summary: string): Promise<void>;
  abstract listActivity(limit?: number): Promise<ActivityRow[]>;
  abstract deleteActivityQuoting(type: string, summary: string): Promise<void>;
  abstract claimRun(conversationId: string, now?: unknown): Promise<number | null>;
  abstract renewRun(conversationId: string, token?: number, now?: unknown, partialText?: string | null): Promise<void>;
  abstract touchRun(conversationId: string, token: number, now?: unknown, partialText?: string | null): Promise<boolean>;
  abstract appendRunEvents(conversationId: string, runId: number, events: readonly { seq: number, event: unknown }[]): Promise<void>;
  abstract listRunEvents(conversationId: string, runId: number, after: number, limit?: number): Promise<{ seq: number, event: unknown }[]>;
  abstract runReplayState(conversationId: string, runId: number, now?: number): Promise<{ finished: boolean, active: boolean }>;
  abstract getResearchRun(): Promise<AssistantResearchRun | null>;
  abstract saveResearchRun(value: unknown): Promise<AssistantResearchRun>;
  abstract deleteResearchRun(): Promise<void>;
  abstract readRunLease(conversationId: string, now?: unknown): Promise<RunLease>;
  abstract adoptRunPartial(conversationId: string, lease: RunLease, now?: unknown): Promise<AssistantMessage | null>;
  abstract releaseRun(conversationId: string, token?: number): Promise<void>;
  abstract isRunning(conversationId: string, now?: unknown): Promise<boolean>;
  abstract importColumns(table: string): readonly string[];
  abstract importInsert(table: string, columns: readonly string[], row: Record<string, unknown>): D1PreparedStatement;
  abstract importPatch(table: string, columns: readonly string[], id: string, row: Record<string, unknown>): D1PreparedStatement | null;
  abstract importRow(table: string, row: Record<string, unknown>): Promise<void>;
  abstract importUpdate(table: string, id: string, row: Record<string, unknown>): Promise<void>;
  abstract importedSessionThreads(threadIds: readonly string[]): Promise<Set<string>>;
  abstract markSessionThreadImported(threadId: string, messageCount: number): Promise<void>;
  abstract importRows(table: string, rows: readonly Record<string, unknown>[], onLanded?: (landed: number) => void): Promise<void>;
  abstract importTaskReminders(rows: readonly Record<string, unknown>[]): Promise<void>;
  abstract importUpdates(table: string, patches: readonly { id: string, row: Record<string, unknown> }[], onLanded?: (landed: number) => void): Promise<void>;
  abstract runImportBatch(statements: readonly D1PreparedStatement[], onLanded?: (landed: number) => void): Promise<void>;
  abstract hasRows(table: string, ids: readonly string[]): Promise<Set<string>>;
  abstract storedUpdatedAts(table: string, ids: readonly string[]): Promise<Map<string, number>>;
  abstract conversationIds(): Promise<string[]>;
  abstract exportTables(): Promise<Record<string, Record<string, unknown>[]>>;
}
