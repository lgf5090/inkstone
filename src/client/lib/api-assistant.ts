/** Assistant API methods. */
import { downloadChatFileWithProgress, logQueryParams, request, shareScopeQuery, toQuery, uploadChatFileWithProgress } from './api-core'
import type { LogQuery, PushConfig, PushSubscriptionPayload, PushSubscriptionRow, SessionImportSummary } from './api-core'
import type { AssistantAnswerVersion, AssistantArtifact, AssistantArtifactVersion, AssistantConversation, AssistantConversationSettings, AssistantCursorCommand, AssistantCustomParam, AssistantImportSummary, AssistantKeyProbe, AssistantKeyRotation, AssistantKeyStats, AssistantLimits, AssistantLogCleanupResult, AssistantLogFacets, AssistantLogPage, AssistantLogPatch, AssistantMcpCatalogEntry, AssistantMcpProblem, AssistantMcpServer, AssistantMcpServerDetail, AssistantMemory, AssistantMessage, AssistantModel, AssistantNotification, AssistantProvider, AssistantProviderKey, AssistantQuestionAnswers, AssistantQuestionRow, AssistantRealtimeSession, AssistantRequestLog, AssistantSearchKey, AssistantSettings, AssistantSkill, AssistantSkillBundle, AssistantSkillInput, AssistantStats, AssistantStatsDimension, AssistantStatsReport, AssistantUsage, AssistantUsageOverview, AssistantVendorModel, Automation as AssistantAutomation, AutomationRun as AssistantAutomationRun, ChatAttachment, ChatFolderNode, ChatProjectNode, ChatStreamEvent, ConversationShareInfo, ConversationTag, KnowledgeBase, MemoryReview, MessageFeedback, PendingAction, Project as AssistantProject, ProjectMcpMode, SavedMessage, SkillImportResult } from '@shared/assistant'
import type { AssistantResearchRun } from '@shared/assistant-research'
import type { ProviderBalanceAnswer } from '@shared/provider-balance'

export const assistantApi = {
  assistant: {
    /** The conversations that wrote one note: the note's own "from a conversation" backlinks. */
    noteWrites: (noteId: string, signal?: AbortSignal) =>
      request<{ conversations: { id: string, title: string, updatedAt: number }[] }>(
        `/api/assistant/note-writes${toQuery({ noteId })}`, { signal },
      ),
    /** A note the browser wrote from a reply: the worker cannot see that save, so the client reports it. */
    recordNoteWrite: (noteId: string, conversationId: string) =>
      request<{ ok: true }>('/api/assistant/note-writes', { method: 'POST', body: { noteId, conversationId } }),
    conversations: (params: { q?: string, folder?: string, project?: string, tag?: string, origin?: string, noteId?: string, starred?: string, pinned?: string, archived?: string, limit?: string, cursor?: string } = {}, signal?: AbortSignal) =>
      request<{ conversations: AssistantConversation[], nextCursor: string | null }>(`/api/assistant/conversations${toQuery(params)}`, { signal }),
    createConversation: (title?: string, folderId?: string | null, ephemeral = false) =>
      request<{ conversation: AssistantConversation }>('/api/assistant/conversations', {
        method: 'POST',
        body: { title, ...(folderId === undefined ? {} : { folderId }), ...(ephemeral ? { ephemeral: true } : {}) },
      }),
    promoteConversation: (body: { title?: string, noteId?: string | null, messages: Array<{ role: 'user' | 'assistant', content: string }> }) =>
      request<{ conversation: AssistantConversation, messages: AssistantMessage[] }>('/api/assistant/conversations/promote', { method: 'POST', body }),
    /** A folder from the notebook's tree; null files the conversation back to unfiled. */
    setConversationProject: (id: string, projectId: string | null) =>
      request<{ conversation: AssistantConversation }>(`/api/assistant/conversations/${id}`, { method: 'PATCH', body: { projectId } }),
    /**
     * Which note this thread was started from.
     *
     * An id is the label the chat's origin chip carries, and the worker keeps the first answer, so naming a
     * second note cannot move it under the reader. Null is the reader taking the label off — the one write
     * that is allowed to overwrite it, because a thread mislabelled at creation is otherwise stuck there.
     */
    setConversationNote: (id: string, noteId: string | null) =>
      request<{ conversation: AssistantConversation }>(`/api/assistant/conversations/${id}`, { method: 'PATCH', body: { noteId } }),
    /** This thread's own overrides; the object replaces the stored one rather than merging into it. */
    setConversationSettings: (id: string, settings: AssistantConversationSettings) =>
      request<{ conversation: AssistantConversation }>(`/api/assistant/conversations/${id}`, { method: 'PATCH', body: { settings } }),
    pendingQuestions: (conversationId: string, signal?: AbortSignal) =>      request<{ questions: AssistantQuestionRow[] }>(`/api/assistant/conversations/${conversationId}/questions`, { signal }),
    answerQuestion: (conversationId: string, questionId: string, answers: AssistantQuestionAnswers) =>
      request<{ question: AssistantQuestionRow }>(
        `/api/assistant/conversations/${conversationId}/questions/${questionId}/answer`,
        { method: 'POST', body: { answers } },
      ),
    cancelQuestion: (conversationId: string, questionId: string) =>
      request<{ question: AssistantQuestionRow }>(
        `/api/assistant/conversations/${conversationId}/questions/${questionId}/cancel`,
        { method: 'POST' },
      ),
    moveConversation: (id: string, folderId: string | null) =>
      request<{ conversation: AssistantConversation }>(`/api/assistant/conversations/${id}`, { method: 'PATCH', body: { folderId } }),
    /** Put a conversation away or take it back out. Not a delete: the thread stays whole and searchable. */
    setConversationArchived: (id: string, archived: boolean) =>
      request<{ conversation: AssistantConversation }>(`/api/assistant/conversations/${id}`, { method: 'PATCH', body: { archived } }),
    conversationShare: (id: string, messageIds: readonly string[] = [], signal?: AbortSignal) =>
      request<{ share: ConversationShareInfo | null }>(`/api/assistant/conversations/${id}/share${shareScopeQuery(messageIds)}`, { signal }),
    createConversationShare: (id: string, body: { password?: string | null, expiresIn?: number | null, rotate?: boolean, messageIds?: readonly string[] }) =>
      request<{ share: ConversationShareInfo }>(`/api/assistant/conversations/${id}/share`, { method: 'POST', body }),
    removeConversationShare: (id: string, messageIds: readonly string[] = []) =>
      request<{ ok: true }>(`/api/assistant/conversations/${id}/share${shareScopeQuery(messageIds)}`, { method: 'DELETE' }),
    conversationFolders: () =>
      request<{ folders: ChatFolderNode[], unfiled: number }>('/api/assistant/folders'),
    conversationProjects: () =>
      request<{ projects: ChatProjectNode[], unfiled: number }>('/api/assistant/projects/summary'),
    conversationTags: () =>
      request<{ tags: (ConversationTag & { count: number })[] }>('/api/assistant/tags'),
    addConversationTag: (id: string, tagId: string) =>
      request<{ ok: true }>(`/api/assistant/conversations/${id}/tags`, { method: 'POST', body: { tagId } }),
    removeConversationTag: (id: string, tagId: string) =>
      request<{ ok: true }>(`/api/assistant/conversations/${id}/tags/${tagId}`, { method: 'DELETE' }),
    conversation: (id: string, params: { limit?: string, before?: string, upto?: string } = {}) =>
      request<{
        conversation: AssistantConversation,
        messages: AssistantMessage[],
        attachments: ChatAttachment[],
        streaming: boolean,
        runId: number | null,
        /**
         * What a turn that stopped renewing had already written, and whether the ceiling on the run lease
         * cut it short. Present while `streaming` is true as well as after it turns false, which is the only
         * way the words a killed Worker wrote can reach the screen at all.
         */
        partialText: string | null,
        partialTruncated: boolean,
        /** Whether earlier turns exist above this page, and the cursor that asks for them. */
        hasMore: boolean,
        nextBefore: string | null,
        /** Whether the window opened at a search hit has newer turns below it. */
        hasNewer: boolean
      }>(`/api/assistant/conversations/${id}${toQuery(params)}`),
    runEvents: (conversationId: string, runId: number, after: number) =>
      request<{ events: { seq: number, event: ChatStreamEvent }[], done: boolean }>(
        `/api/assistant/chat/runs/${encodeURIComponent(conversationId)}/${runId}/events?after=${after}`,
      ),
    /**
     * Whether a thread has a live run, its frames after a cursor, and the draft on its lease.
     *
     * This is the read a watching device polls while another device writes: it touches only the run lease
     * and the replay log rather than the thread, its rows and its attachments.
     */
    runProgress: (conversationId: string, after: number) =>
      request<{ active: boolean, runId: number | null, events: { seq: number, event: ChatStreamEvent }[], partialText: string | null, partialTruncated: boolean }>(
        `/api/assistant/conversations/${encodeURIComponent(conversationId)}/run?after=${after}`,
      ),
    /** One conversation as a file: the row, every turn, and the answers a turn displaced. */
    conversationExport: (id: string) =>
      request<Record<string, unknown>>(`/api/assistant/conversations/${id}/export`),
    /**
     * The drafts a conversation keeps in its side panel.
     *
     * Fetched with the thread rather than stored on it: a draft is a document, and a listing that carried
     * every one of them would make opening a conversation pay for work the reader may not do.
     */
    conversationArtifacts: (id: string) =>
      request<{ artifacts: AssistantArtifact[] }>(`/api/assistant/conversations/${id}/artifacts`),
    /** The branch a conversation sits on: the thread it came from, and the threads forked off the same point. */
    conversationBranches: (id: string) =>
      request<{
        parent: { id: string, title: string, messageId: string | null } | null,
        siblings: Array<{ id: string, title: string, updatedAt: number, messageId: string | null }>,
      }>(`/api/assistant/conversations/${id}/branches`),
    createConversationArtifact: (id: string, body: { title?: string, content: string }) =>
      request<{ artifact: AssistantArtifact }>(`/api/assistant/conversations/${id}/artifacts`, { method: 'POST', body }),
    updateConversationArtifact: (id: string, artifactId: string, body: {
      title?: string
      content?: string
      noteId?: string | null
      baseVersion?: number
      source?: 'user' | 'assistant'
      messageId?: string | null
    }) =>
      request<{ artifact: AssistantArtifact }>(
        `/api/assistant/conversations/${id}/artifacts/${artifactId}`, { method: 'PATCH', body },
      ),
    removeConversationArtifact: (id: string, artifactId: string) =>
      request<{ ok: true }>(`/api/assistant/conversations/${id}/artifacts/${artifactId}`, { method: 'DELETE' }),
    /** The snapshots of one draft, newest first and without their bodies. */
    conversationArtifactVersions: (id: string, artifactId: string) =>
      request<{ versions: AssistantArtifactVersion[] }>(`/api/assistant/conversations/${id}/artifacts/${artifactId}/versions`),
    conversationArtifactVersion: (id: string, artifactId: string, versionId: string) =>
      request<{ version: AssistantArtifactVersion }>(`/api/assistant/conversations/${id}/artifacts/${artifactId}/versions/${versionId}`),
    restoreConversationArtifact: (id: string, artifactId: string, versionId: string) =>
      request<{ artifact: AssistantArtifact }>(
        `/api/assistant/conversations/${id}/artifacts/${artifactId}/versions/${versionId}/restore`, { method: 'POST' },
      ),
    renameConversation: (id: string, title: string) =>
      request<{ conversation: AssistantConversation }>(`/api/assistant/conversations/${id}`, { method: 'PATCH', body: { title } }),
    // ------------------------------------------------------------ external MCP servers
    mcpServers: () => request<{ servers: AssistantMcpServer[] }>('/api/assistant/mcp'),
    mcpServer: (id: string) => request<AssistantMcpServerDetail>(`/api/assistant/mcp/${id}`),
    createMcpServer: (body: Record<string, unknown>) =>
      request<{ server: AssistantMcpServer }>('/api/assistant/mcp', { method: 'POST', body }),
    patchMcpServer: (id: string, body: Record<string, unknown>) =>
      request<{ server: AssistantMcpServer }>(`/api/assistant/mcp/${id}`, { method: 'PATCH', body }),
    removeMcpServer: (id: string) => request<{ ok: true }>(`/api/assistant/mcp/${id}`, { method: 'DELETE' }),
    testMcpServer: (id: string, headers?: Record<string, string>) =>
      request<{ ok: boolean, error: string, tools: { name: string, remoteName: string, description: string }[] }>(
        `/api/assistant/mcp/${id}/test`, { method: 'POST', body: headers === undefined ? {} : { headers } },
      ),
    /** The names the composer's / picker can offer, with the servers that failed to list. */
    mcpTools: () => request<{ servers: AssistantMcpCatalogEntry[], problems: AssistantMcpProblem[] }>('/api/assistant/mcp/tools'),
    /**
     * Run one stored third-party call again, with what it was handed the first time.
     *
     * The arguments travel as the ids of the row they are on, never as text: the worker reads them back
     * out of the message, so a client cannot ask for a call that never happened.
     */
    replayMcpTool: (conversationId: string, messageId: string, toolId: string) =>
      request<{ ok: boolean, error: string, result: string }>(
        '/api/assistant/mcp/replay', { method: 'POST', body: { conversationId, messageId, toolId } },
      ),
    /**
     * Ask the worker to start a login at this server's own identity provider.
     *
     * The answer is an address rather than a redirect on purpose: this call is a `fetch`, and a redirect to
     * an external site would drag the session cookie along with it. The caller opens the address itself.
     */
    authorizeMcpServer: (id: string, clientId?: string) =>
      request<{ url: string }>(`/api/assistant/mcp/${id}/authorize`, { method: 'POST', body: clientId ? { clientId } : {} }),
    revokeMcpServer: (id: string) => request<{ ok: true }>(`/api/assistant/mcp/${id}/authorize`, { method: 'DELETE' }),
    /**
     * Withdraw the client registration itself, at the issuer when it can be and here always.
     *
     * A different press from the one above: that one logs the reader out, this one uninstalls the app. The
     * answer carries whether the issuer was actually told, because a client registered by hand has nothing
     * at the far end to delete.
     */
    revokeMcpClient: (id: string) =>
      request<{ ok: true, revokedAtIssuer: boolean }>(`/api/assistant/mcp/${id}/client`, { method: 'DELETE' }),

    /** The answers one turn displaced, oldest first. */
    answerVersions: (conversationId: string, messageId: string) =>
      request<{ versions: AssistantAnswerVersion[] }>(`/api/assistant/conversations/${conversationId}/messages/${messageId}/versions`),
    /** Exchange the turn's live answer for one of its earlier ones. */
    activateAnswerVersion: (conversationId: string, messageId: string, versionId: string) =>
      request<{ message: AssistantMessage }>(
        `/api/assistant/conversations/${conversationId}/messages/${messageId}/versions/${versionId}/activate`,
        { method: 'POST' },
      ),
    /**
     * Retype a turn, and optionally keep the thread it truncates as a branch.
     *
     * `branchTitle` is only read when `keepBranch` is set: the name is interface copy, so the browser
     * names it and the worker clamps it like every other stored title.
     */
    editMessage: (conversationId: string, messageId: string, content: string, branchTitle?: string) =>
      request<{ message: AssistantMessage, removed: number, branch: AssistantConversation | null }>(
        `/api/assistant/conversations/${conversationId}/messages/${messageId}`,
        { method: 'PATCH', body: branchTitle === undefined ? { content } : { content, keepBranch: true, branchTitle } },
      ),
    /** Deletes the turns a reader selected, without the pairing a single delete applies. */
    deleteMessages: (conversationId: string, ids: readonly string[]) =>
      request<{ removed: string[], messages: AssistantMessage[] }>(
        `/api/assistant/conversations/${conversationId}/messages/delete`,
        { method: 'POST', body: { ids } },
      ),
    /** A new conversation carrying this one up to and including one message. */
    forkConversation: (conversationId: string, messageId: string, title: string, ephemeral = false) =>
      request<{ conversation: AssistantConversation, messages: AssistantMessage[] }>(
        `/api/assistant/conversations/${conversationId}/fork`,
        { method: 'POST', body: { messageId, title, ...(ephemeral ? { ephemeral: true } : {}) } },
      ),
    /** The reader's verdict on one answer, or null to take it back. Grounds travel with a downvote only. */
    rateAnswer: (conversationId: string, messageId: string, feedback: MessageFeedback | null, reason?: string) =>
      request<{ message: AssistantMessage }>(
        `/api/assistant/conversations/${conversationId}/messages/${messageId}/feedback`,
        { method: 'PATCH', body: { feedback, ...(reason === undefined || reason === '' ? {} : { reason }) } },
      ),
    /**
     * Keep one turn, or take it back off the shelf.
     *
     * The press toggles and there is nothing to send: the answer is what the row holds once the write has
     * landed, which is the only state the caller is allowed to paint.
     */
    setMessageSaved: (conversationId: string, messageId: string) =>
      request<{ conversationId: string, messageId: string, saved: boolean, savedAt: number | null }>(
        `/api/assistant/conversations/${conversationId}/messages/${messageId}/saved`,
        { method: 'POST' },
      ),
    /**
     * The answers the reader kept, most recently kept first, each with the thread it belongs to.
     *
     * `cursor` is the opaque one the previous page handed back: the route refuses a caller that composes
     * its own rather than answering it with the first page again, so this method only ever forwards what it
     * was given. `SavedMessage` and `nextCursor` are the worker's own shape (`listSavedMessages` in
     * `src/worker/assistant/store.ts`), and `tests/assistant-saved-message.test.ts` is what keeps the two
     * agreeing — it reads this route's answer and asserts every row and both page bounds.
     */
    savedMessages: (params: { cursor?: string, limit?: number } = {}, signal?: AbortSignal) =>
      request<{ items: SavedMessage[], nextCursor: string | null }>(
        `/api/assistant/saved-messages${toQuery(params)}`,
        { signal },
      ),
    /** Take a turn back: the message and, under a reader's own row, the answer it drew. */
    removeMessage: (conversationId: string, messageId: string) =>
      request<{ removed: string[], messages: AssistantMessage[] }>(
        `/api/assistant/conversations/${conversationId}/messages/${messageId}`,
        { method: 'DELETE' },
      ),
    pinConversation: (id: string, pinned: boolean) =>
      request<{ conversation: AssistantConversation }>(`/api/assistant/conversations/${id}`, { method: 'PATCH', body: { pinned } }),
    uploadChatFile: (file: File, onProgress: (sent: number, total: number) => void, extractedText?: string, signal?: AbortSignal) =>
      uploadChatFileWithProgress(file, onProgress, extractedText, signal),
    chatFileUrl: (id: string) => `/api/assistant/files/${id}`,
    downloadChatFile: (id: string, onProgress: (received: number, total: number) => void) =>
      downloadChatFileWithProgress(id, onProgress),
    addChatFileFromUrl: (url: string) =>
      request<{ attachment: ChatAttachment }>('/api/assistant/files/url', { method: 'POST', body: { url } }),
    skills: (query?: string) =>
      request<{ skills: AssistantSkill[] }>(`/api/assistant/skills${query ? `?q=${encodeURIComponent(query)}` : ''}`),
    createSkill: (body: AssistantSkillInput) =>
      request<{ skill: AssistantSkill }>('/api/assistant/skills', { method: 'POST', body }),
    updateSkill: (id: string, body: AssistantSkillInput) =>
      request<{ skill: AssistantSkill }>(`/api/assistant/skills/${id}`, { method: 'PATCH', body }),
    removeSkill: (id: string) => request<{ deleted: boolean }>(`/api/assistant/skills/${id}`, { method: 'DELETE' }),
    cursorCommands: () => request<{ commands: AssistantCursorCommand[] }>('/api/assistant/cursor-commands'),
    createCursorCommand: (body: { label: string, instruction: string, execution: string }) =>
      request<{ command: AssistantCursorCommand }>('/api/assistant/cursor-commands', { method: 'POST', body }),
    updateCursorCommand: (id: string, body: Partial<Pick<AssistantCursorCommand, 'label' | 'instruction' | 'execution' | 'enabled'>>) =>
      request<{ command: AssistantCursorCommand }>(`/api/assistant/cursor-commands/${id}`, { method: 'PATCH', body }),
    removeCursorCommand: (id: string) => request<{ deleted: true }>(`/api/assistant/cursor-commands/${id}`, { method: 'DELETE' }),
    exportSkills: () => request<{ bundle: AssistantSkillBundle }>('/api/assistant/skills/export'),
    importSkills: (skills: unknown[]) =>
      request<SkillImportResult>('/api/assistant/skills/import', { method: 'POST', body: { skills } }),
    importGithubSkill: (url: string) =>
      request<{ skill: AssistantSkill }>('/api/assistant/skills/github', { method: 'POST', body: { url } }),
    chatFiles: () => request<{ files: ChatAttachment[] }>('/api/assistant/files'),
    deleteChatFile: (id: string) => request<{ deleted: boolean }>(`/api/assistant/files/${id}`, { method: 'DELETE' }),
    starConversation: (id: string, starred: boolean) =>
      request<{ conversation: AssistantConversation }>(`/api/assistant/conversations/${id}`, { method: 'PATCH', body: { starred } }),
    deleteConversation: (id: string) =>
      request<{ deleted: true }>(`/api/assistant/conversations/${id}`, { method: 'DELETE' }),
    deleteConversations: () =>
      request<{ deleted: number }>('/api/assistant/conversations', { method: 'DELETE', body: { confirm: 'DELETE' } }),
    cancel: (conversationId: string, runToken?: number) =>
      request<{ cancelled: true }>('/api/assistant/chat/cancel', { method: 'POST', body: { conversationId, ...(runToken === undefined ? {} : { runToken }) } }),
    approveAction: (id: string, always = false, args?: Record<string, unknown>) =>
      request<{ action: PendingAction, result?: string }>(`/api/assistant/actions/${id}/approve`, { method: 'POST', body: { always, ...(args ? { args } : {}) } }),
    declineAction: (id: string) =>
      request<{ action: PendingAction, result?: string }>(`/api/assistant/actions/${id}/cancel`, { method: 'POST', body: {} }),
    memories: (params: { q?: string, status?: string, category?: string, noteId?: string } = {}) =>
      request<{ memories: AssistantMemory[], total: number, counts: { active: number, historical: number, review: number } }>(
        `/api/assistant/memories${toQuery(params)}`,
      ),
    createMemory: (content: string, category: string) =>
      request<{ memory: AssistantMemory, superseded: AssistantMemory[], reviews: number }>('/api/assistant/memories', {
        method: 'POST',
        body: { content, category },
      }),
    updateMemory: (id: string, patch: { content?: string, category?: string }) =>
      request<{ memory: AssistantMemory, superseded: AssistantMemory[], reviews: number }>(`/api/assistant/memories/${id}`, {
        method: 'PATCH',
        body: patch,
      }),
    correctMemory: (id: string, content: string, category?: string) =>
      request<{ memory: AssistantMemory, superseded: AssistantMemory[], reviews: number }>(`/api/assistant/memories/${id}/correct`, {
        method: 'POST',
        body: { content, category },
      }),
    memoryStatus: (id: string, status: string) =>
      request<{ memory: AssistantMemory }>(`/api/assistant/memories/${id}/status`, { method: 'POST', body: { status } }),
    /** Link a memory to the note it was written out as, or unlink it after the note is gone. */
    memoryNote: (id: string, noteId: string | null) =>
      request<{ memory: AssistantMemory }>(`/api/assistant/memories/${id}/note`, { method: 'POST', body: { noteId } }),
    semantic: () => request<{
      enabled: boolean, available: boolean, model: string, vectors: number, pending: number, today: number, cap: number
    }>('/api/assistant/semantic'),
    reindexSemantic: () => request<{ embedded: number, capped: boolean }>('/api/assistant/semantic/reindex', { method: 'POST' }),
    clearSemantic: () => request<{ deleted: number }>('/api/assistant/semantic', { method: 'DELETE' }),
    memoryHistory: (id: string) =>
      request<{ memory: AssistantMemory, previous: AssistantMemory[], next: AssistantMemory[] }>(`/api/assistant/memories/${id}/history`),
    deleteMemory: (id: string) => request<{ deleted: true }>(`/api/assistant/memories/${id}`, { method: 'DELETE' }),
    clearMemories: () => request<{ deleted: number }>('/api/assistant/memories', { method: 'DELETE', body: { confirm: 'DELETE' } }),
    reviews: () => request<{ reviews: MemoryReview[] }>('/api/assistant/memories/reviews'),
    resolveReview: (id: string, action: string) =>
      request<{ kept: number, deleted: boolean }>(`/api/assistant/memories/reviews/${id}`, { method: 'POST', body: { action } }),
    projects: () => request<{ projects: AssistantProject[] }>('/api/assistant/projects'),
    createProject: (body: {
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
      toolOverrides?: Record<string, string>
      skillIds?: string[]
      group?: string
      temperature?: number | null
      topP?: number | null
      maxOutputTokens?: number | null
      stream?: boolean
      maxToolRounds?: number | null
      keepRecentMessages?: number | null
      contextCustom?: boolean
      autoCompactMode?: 'off' | 'absolute' | 'ratio'
      autoCompactTokens?: number
      autoCompactRatio?: number
      customParams?: AssistantCustomParam[]
      mcpMode?: ProjectMcpMode
      mcpServerIds?: string[]
      knowledgeBaseIds?: string[]
      focusSync?: boolean
      timeAware?: boolean
      readProjectInstructions?: boolean
    }) =>
      request<{ project: AssistantProject }>('/api/assistant/projects', { method: 'POST', body }),
    updateProject: (id: string, body: {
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
      toolOverrides?: Record<string, string>
      skillIds?: string[]
      group?: string
      temperature?: number | null
      topP?: number | null
      maxOutputTokens?: number | null
      stream?: boolean
      maxToolRounds?: number | null
      keepRecentMessages?: number | null
      contextCustom?: boolean
      autoCompactMode?: 'off' | 'absolute' | 'ratio'
      autoCompactTokens?: number
      autoCompactRatio?: number
      customParams?: AssistantCustomParam[]
      mcpMode?: ProjectMcpMode
      mcpServerIds?: string[]
      knowledgeBaseIds?: string[]
      focusSync?: boolean
      timeAware?: boolean
      readProjectInstructions?: boolean
    }) =>
      request<{ project: AssistantProject }>(`/api/assistant/projects/${id}`, { method: 'PATCH', body }),
    deleteProject: (id: string) => request<{ deleted: true }>(`/api/assistant/projects/${id}`, { method: 'DELETE' }),
    knowledgeBases: () => request<{ knowledgeBases: KnowledgeBase[] }>('/api/assistant/knowledge-bases'),
    createKnowledgeBase: (body: { name: string, description?: string, includeScope?: string[], excludeScope?: string[] }) =>
      request<{ knowledgeBase: KnowledgeBase }>('/api/assistant/knowledge-bases', { method: 'POST', body }),
    updateKnowledgeBase: (id: string, body: { name?: string, description?: string, includeScope?: string[], excludeScope?: string[] }) =>
      request<{ knowledgeBase: KnowledgeBase }>(`/api/assistant/knowledge-bases/${id}`, { method: 'PATCH', body }),
    deleteKnowledgeBase: (id: string) =>
      request<{ deleted: true }>(`/api/assistant/knowledge-bases/${id}`, { method: 'DELETE' }),
    indexReaderBook: (bookId: string, pages: Array<{ page: number, text: string }>) =>
      request<{ indexed: number, pages: number }>('/api/assistant/reader-index', { method: 'POST', body: { bookId, pages } }),
    similarNotes: (noteId: string) =>
      request<{ status: 'ok' | 'unavailable', hits: Array<{ id: string, title: string, excerpt: string, score: number }> }>(
        `/api/assistant/similar-notes?noteId=${encodeURIComponent(noteId)}`,
      ),
    oneShot: (body: { user: string, system?: string, modelId?: string, maxOutputTokens?: number, timeoutMs?: number }, options?: { signal?: AbortSignal }) =>
      request<{ text: string }>('/api/assistant/one-shot', { method: 'POST', body, ...(options?.signal ? { signal: options.signal } : {}) }),
    compactConversation: (id: string) =>
      request<{ summary: string, upto: number }>(`/api/assistant/conversations/${id}/compact`, { method: 'POST', body: {} }),
    automations: () =>
      request<{ automations: AssistantAutomation[], runs: AssistantAutomationRun[], timezone: string }>('/api/assistant/automations'),
    createAutomation: (body: Record<string, unknown>) =>
      request<{ automation: AssistantAutomation }>('/api/assistant/automations', { method: 'POST', body }),
    updateAutomation: (id: string, body: Record<string, unknown>) =>
      request<{ automation: AssistantAutomation }>(`/api/assistant/automations/${id}`, { method: 'PATCH', body }),
    deleteAutomation: (id: string) => request<{ deleted: true }>(`/api/assistant/automations/${id}`, { method: 'DELETE' }),
    notifications: (unreadOnly?: boolean) =>
      request<{ notifications: AssistantNotification[], unread: number }>(`/api/assistant/notifications${unreadOnly ? '?unread=1' : ''}`),
    markNotificationsRead: (id?: string) =>
      request<{ unread: number }>('/api/assistant/notifications/read', { method: 'POST', body: id ? { id } : {} }),
    deleteNotification: (id: string) => request<{ unread: number }>(`/api/assistant/notifications/${id}`, { method: 'DELETE' }),
    /** Whether this deployment can push, and with which public key. Nothing here invents an answer. */
    pushConfig: () => request<PushConfig>('/api/assistant/push/config'),
    /**
     * The account's devices, read without writing anything first.
     *
     * This is what lets a settings screen open with the truth on it instead of with nothing: the write routes
     * answer with the same list, but only once a device has been added or removed. The rows are the redacted
     * view — endpoint digest and row id — so nothing here carries a credential.
     */
    pushSubscriptions: () => request<{ subscriptions: PushSubscriptionRow[] }>('/api/assistant/push/subscriptions'),
    /**
     * Hands this browser's subscription to the account.
     *
     * The answer is the account's whole device list plus `deviceId`, the row this endpoint resolves to. The
     * id is the only handle that can point at "my row" once the list carries digests instead of path heads,
     * so the write reports it rather than leaving the screen to compare endpoint text.
     */
    subscribePush: (body: PushSubscriptionPayload) =>
      request<{ subscriptions: PushSubscriptionRow[], deviceId: string }>('/api/assistant/push/subscriptions', { method: 'POST', body }),
    /**
     * Takes one row out of the account's device list, by the id the list gave.
     *
     * Not by its endpoint: the list only ever carries a digest of one, and the path behind it is the
     * credential. The row id is the handle the reader's own screen holds, and the answer is the list that
     * remains.
     */
    unsubscribePush: (id: string) =>
      request<{ removed: boolean, subscriptions: PushSubscriptionRow[] }>(`/api/assistant/push/subscriptions/${id}`, { method: 'DELETE' }),
    settings: () => request<{ settings: AssistantSettings, models: AssistantModel[] }>('/api/assistant/settings'),
    saveSettings: (patch: Record<string, unknown>) =>
      request<{ settings: AssistantSettings }>('/api/assistant/settings', { method: 'PATCH', body: patch }),
    providers: () => request<{ providers: AssistantProvider[] }>('/api/assistant/providers'),
    createProvider: (body: Record<string, unknown>) =>
      request<{ provider: AssistantProvider }>('/api/assistant/providers', { method: 'POST', body }),
    updateProvider: (id: string, body: Record<string, unknown>) =>
      request<{ provider: AssistantProvider }>(`/api/assistant/providers/${id}`, { method: 'PATCH', body }),
    deleteProvider: (id: string) => request<{ deleted: true }>(`/api/assistant/providers/${id}`, { method: 'DELETE' }),
    /** The extra keys a provider rotates through, with what the last probe concluded about each. */
    providerKeys: (id: string) =>
      request<{ keys: AssistantProviderKey[], probes: AssistantKeyProbe[], primaryLastUsedAt: number | null }>(`/api/assistant/providers/${id}/keys`),
    /** Asks the provider whether each stored key still works. Free: it reads the model listing. */
    probeProviderKeys: (id: string) =>
      request<{ results: Array<AssistantKeyProbe & { label: string, keyHint: string }> }>(
        `/api/assistant/providers/${id}/keys/probe`,
        { method: 'POST', body: {} },
      ),
    /** The ring in the order a turn would walk it, so the screen can name the next key. */
    keyRotation: (id: string, model?: string) =>
      request<{ order: AssistantKeyRotation[] }>(
        `/api/assistant/providers/${id}/rotation${model ? `?model=${encodeURIComponent(model)}` : ''}`,
      ),

    /** A short-lived single-use ticket precedes every reveal; the worker binds it to this session. */
    revealTicket: (id: string, keyId?: string) =>
      request<{ ticket: string, expiresAt: number }>(
        keyId
          ? `/api/assistant/providers/${id}/keys/${encodeURIComponent(keyId)}/reveal-ticket`
          : `/api/assistant/providers/${id}/reveal-ticket`,
        { method: 'POST', body: {} },
      ),

    /** The one call that answers with a plaintext key after current-password step-up. */
    revealProviderKey: (id: string, ticket: string | undefined, password: string) =>
      request<{ key: string, keyHint: string }>(`/api/assistant/providers/${id}/reveal`, { method: 'POST', body: { ticket, password } }),
    revealExtraKey: (id: string, keyId: string, ticket: string | undefined, password: string) =>
      request<{ key: string, keyHint: string }>(
        `/api/assistant/providers/${id}/keys/${encodeURIComponent(keyId)}/reveal`,
        { method: 'POST', body: { ticket, password } },
      ),

    /** Totals for one slice: this key, its provider, or the whole account. */
    keyStats: (query: { scope: 'key' | 'provider' | 'all', providerId?: string, keyId?: string }) => {
      const params = new URLSearchParams({ scope: query.scope })
      if (query.providerId !== undefined) params.set('providerId', query.providerId)
      if (query.keyId !== undefined) params.set('keyId', query.keyId)
      return request<{ rows: AssistantKeyStats[] }>(`/api/assistant/stats/keys?${params.toString()}`)
    },
    /** The attempts behind the current filters, with the total behind the pager. */
    requestLogs: (query: LogQuery) =>
      request<AssistantLogPage>(`/api/assistant/logs?${logQueryParams(query).toString()}`),
    patchRequestLog: (id: string, patch: AssistantLogPatch) =>
      request<{ entry: AssistantRequestLog }>(`/api/assistant/logs/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch }),
    logFacets: () => request<AssistantLogFacets>('/api/assistant/logs/facets'),
    /** The long-retained security timeline: plaintext disclosures, tickets and denials. */
    securityAudit: () => request<{ events: Array<{
      id: string, kind: string, summary: string, sessionId: string, ip: string, userAgent: string, createdAt: number,
    }> }>('/api/assistant/security-audit'),
    requestStats: (query: LogQuery, dimension: AssistantStatsDimension) => {
      const params = logQueryParams(query)
      params.set('dimension', dimension)
      return request<AssistantStatsReport>(`/api/assistant/stats/requests?${params.toString()}`)
    },
    cleanupRequestLogs: (query: LogQuery, options: { days: number, rows: number, dryRun: boolean, cutoff?: number }) =>
      request<AssistantLogCleanupResult>(`/api/assistant/logs/cleanup?${logQueryParams(query).toString()}`, { method: 'POST', body: options }),
    deleteRequestLogs: (ids: string[], includeStarred = false) =>
      request<{ deleted: number }>('/api/assistant/logs/delete', { method: 'POST', body: { ids, includeStarred } }),
    deleteRequestLog: (id: string) =>
      request<{ deleted: number }>(`/api/assistant/logs/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    clearRequestLogs: (query: { providerId?: string, keyId?: string, all?: boolean, includeStarred?: boolean }) => {
      const params = new URLSearchParams()
      if (query.providerId !== undefined) params.set('providerId', query.providerId)
      if (query.keyId !== undefined) params.set('keyId', query.keyId)
      if (query.all) params.set('all', '1')
      if (query.includeStarred) params.set('includeStarred', '1')
      return request<{ deleted: number }>(`/api/assistant/logs?${params.toString()}`, { method: 'DELETE' })
    },

    /** The same question about keys the reader has typed and not saved yet. Nothing is stored. */
    probeDraftKeys: (body: { protocol: string, baseUrl: string, apiKeys: string[], providerId?: string }) =>
      request<{ results: Array<Omit<AssistantKeyProbe, 'keyId' | 'probedAt'> & { keyHint: string }> }>(
        '/api/assistant/providers/probe',
        { method: 'POST', body },
      ),
    createProviderKey: (id: string, body: { label?: string, apiKey: string }) =>
      request<{ key: AssistantProviderKey }>(`/api/assistant/providers/${id}/keys`, { method: 'POST', body }),
    updateProviderKey: (id: string, keyId: string, body: { label?: string, enabled?: boolean, apiKey?: string | null }) =>
      request<{ key: AssistantProviderKey }>(`/api/assistant/providers/${id}/keys/${keyId}`, { method: 'PATCH', body }),
    resetExtraKey: (id: string, keyId: string) =>
      request<{ ok: true }>(`/api/assistant/providers/${id}/keys/${keyId}/reset`, { method: 'POST', body: {} }),
    deleteProviderKey: (id: string, keyId: string) =>
      request<{ deleted: true }>(`/api/assistant/providers/${id}/keys/${keyId}`, { method: 'DELETE' }),
    /**
     * What is left in each of a provider's keys.
     *
     * The worker asks the vendor and hands back a reading per key row; no credential travels in either
     * direction, and `supported: false` is the answer for a provider that does not report one.
     */
    providerBalance: (id: string) => request<ProviderBalanceAnswer>(`/api/assistant/providers/${id}/balance`),
    /**
     * The key one hosted web-search engine is queried with, and its state.
     *
     * `hasKey` and the last four characters are the whole of what comes back — the same bargain a provider's
     * key makes. Writing is a `PUT` rather than a `POST` because an engine holds exactly one key: writing it
     * again replaces it, and there is no second credential a vendor would have to guess between.
     */
    searchKeys: () => request<{ keys: AssistantSearchKey[] }>('/api/assistant/search-keys'),
    putSearchKey: (engine: string, body: { apiKey: string }) =>
      request<{ key: AssistantSearchKey }>(`/api/assistant/search-keys/${encodeURIComponent(engine)}`, { method: 'PUT', body }),
    deleteSearchKey: (engine: string) =>
      request<{ deleted: true }>(`/api/assistant/search-keys/${encodeURIComponent(engine)}`, { method: 'DELETE' }),
    /** A short-lived credential for a realtime voice session; the long-lived provider key stays server-side. */
    realtimeSession: (modelId?: string) =>
      request<{ session: AssistantRealtimeSession }>(
        '/api/assistant/realtime/session', { method: 'POST', body: modelId ? { modelId } : {} },
      ),
    /** The vendor's own list, asked through the worker so the key never reaches the browser. */
    vendorModels: (id: string) =>
      request<{ ok: boolean, error: string | null, models: AssistantVendorModel[] }>(`/api/assistant/providers/${id}/vendor-models`),
    /** The same listing for a provider that has not been saved: nothing is stored, the key is passed in. */
    previewVendorModels: (body: Record<string, unknown>) =>
      request<{ ok: boolean, error: string | null, models: AssistantVendorModel[] }>('/api/assistant/providers/model-list', { method: 'POST', body }),
    createModel: (body: Record<string, unknown>) =>
      request<{ model: AssistantModel }>('/api/assistant/models', { method: 'POST', body }),
    updateModel: (id: string, body: Record<string, unknown>) =>
      request<{ model: AssistantModel }>(`/api/assistant/models/${id}`, { method: 'PATCH', body }),
    deleteModel: (id: string) => request<{ deleted: true }>(`/api/assistant/models/${id}`, { method: 'DELETE' }),
    usage: () =>
      request<{ day: string, today: AssistantUsage, last7Days: AssistantUsage, limits: AssistantLimits }>('/api/assistant/usage'),
    /** One window of spending, per day, per model and per conversation. */
    stats: (range: '7' | '30' | 'all', filter: { model?: string, key?: string } = {}) =>
      request<AssistantStats>(`/api/assistant/stats${toQuery({ range, model: filter.model, key: filter.key })}`),
    /** The account's own totals, which no range narrows — see the type for why. */
    usageOverview: () =>
      request<{ overview: AssistantUsageOverview }>('/api/assistant/stats/overview'),
    /**
     * The backup as data rather than as a download.
     *
     * The settings screen has to know how big the file is before it tells the reader it is safe: the
     * import reads a bounded file, and a backup past that bound is one that cannot come back.
     */
    researchRun: () => request<{ run: AssistantResearchRun | null }>('/api/assistant/research/run'),
    saveResearchRun: (run: AssistantResearchRun) =>
      request<{ run: AssistantResearchRun }>('/api/assistant/research/run', { method: 'PUT', body: run }),
    deleteResearchRun: () => request<{ deleted: true }>('/api/assistant/research/run', { method: 'DELETE' }),
    exportBackup: () => request<Record<string, unknown>>('/api/assistant/export'),
    exportAssistantConfig: () => request<Record<string, unknown>>('/api/assistant/config/export'),
    importAssistantConfig: (payload: unknown) =>
      request<{ imported: { settings: boolean, providers: number, models: number, knowledgeBases: number, mcpServers: number, skills: number, projects: number, skipped: number } }>(
        '/api/assistant/config/import', { method: 'POST', body: payload },
      ),
    importBackup: (payload: unknown) =>
      request<{ imported: AssistantImportSummary }>('/api/assistant/import', { method: 'POST', body: payload }),
    /**
     * One chat log exported somewhere else, read in as threads of this account.
     *
     * The text rather than the `File`: the route reads a bounded JSON body the same way the backup import
     * beside it does, and the byte ceiling that counts is the one the worker applies to the text.
     */
    importSessionFile: (payload: { filename: string, text: string }) =>
      request<{ imported: SessionImportSummary }>('/api/assistant/sessions/import', { method: 'POST', body: payload }),
  },
}
