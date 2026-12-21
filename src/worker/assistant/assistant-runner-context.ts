
import { webSearchEngineFor } from '@shared/web-search-engines'
import type { AssistantModelModality, AssistantProtocol } from '@shared/assistant'
import { ARTIFACT_CONTEXT_HEAD_CHARS, ARTIFACT_CONTEXT_TAIL_CHARS, MAX_ARTIFACT_CONTEXT_CHARS } from '@shared/assistant'
import { hasHistoricalIntent } from '@shared/assistant-memory'
import { ATTACHMENT_MARKER, expandChatAttachments } from './attachments'
import { resolveNoteMentions } from './note-mentions'
import { resolveSubscriptionMentions, subscriptionContextById } from './subscription-mentions'
import { renderTodoContext } from './todo-context'
import { renderEmailContext } from './email-context'
import { renderNavContext } from './nav-context'
import { renderDatabaseContext } from './database-context'
import { renderMusicContext } from '../music/assistant-context'
import { renderInknoteContext } from '../inknote/context'
import { localDayBounds } from '@shared/assistant-time'
import type { McpWriteContext } from '../mcp/writes'
import type { AssistantStore, MemoryScope } from './store'
import { resolveNoteScope, turnNoteIds, type NoteScope } from './note-scope'
import { matchVaultFolders, noteTitleIfLive } from './vault'
import { type ToolContext } from './tool-contract'
import { fuseMemoryRecall, rankMemoriesByVector, semanticModel } from './semantic'
import { ALWAYS_INCLUDE_PREFERENCES, CONTEXT_HISTORY_MESSAGES, IMAGE_RECENT_TURNS, MAX_RELEVANT_MEMORIES, PROJECT_INSTRUCTIONS_CHAR_CAP, PROJECT_SKILLS_CHAR_CAP } from './assistant-runner-config'
import { fitToBudget, historyToolResult, syntheticContext, withApprovalOutcomes, withEntryAttachments } from './assistant-runner-helpers'
import type { ContextWindow } from './assistant-runner-helpers'
import type { HistoryEntry } from './assistant-runner-types'
import { AssistantRunnerTools } from './assistant-runner-tools'
export abstract class AssistantRunnerContext extends AssistantRunnerTools {

  /**
   * The turns the model is shown, with their files named but not yet read.
   *
   * Two phases on purpose. The window is decided from cheap text first, and only the turns that survive
   * it have their attachments expanded — a thread with twenty pictures used to read and base64-encode
   * every one of them before the budget threw most of them away, on every single turn.
   */
  async contextHistory(conversationId: string): Promise<HistoryEntry[]> {
    const messages = await this.store.messages(conversationId, CONTEXT_HISTORY_MESSAGES)
    const actions = await this.store.actionStatesForConversation(conversationId)
    const entries: HistoryEntry[] = messages
      // A cut-off answer is the model's own unfinished words, and the follow-up that asks about them —
      // "put the above into a table" — is a question about a text the reader can still see. Leaving the
      // row out made that follow-up answer a question about nothing. A failed turn that wrote nothing
      // stays out: what such a turn says about itself is one sentence in `error`, and a model handed its
      // own failure as its last answer reads it as an answer it had already finished.
      .filter((entry) => entry.role === 'user'
        || entry.status === 'complete'
        || (entry.status === 'error' && entry.content.trim().length > 0))
      .map((entry) => {
        const ids = entry.role === 'user' ? entry.attachments ?? [] : []
        return {
          role: entry.role,
          // A placeholder per file, so the window's estimate knows the turn carries attachments without
          // the worker having read a byte of them. Hydration replaces this with the real block below.
          content: withEntryAttachments(withApprovalOutcomes(entry, actions), entry.role, ids.length
            ? { block: ids.map(() => `${ATTACHMENT_MARKER}]`).join('\n'), images: [], audio: [] }
            : undefined),
          ...(ids.length ? { attachmentIds: ids } : {}),
          createdAt: entry.createdAt,
          id: entry.id,
          ...(entry.role === 'assistant'
            ? {
                calls: entry.tools.filter((tool) => tool.status !== 'running').map((tool) => ({
                  id: tool.id,
                  name: tool.name,
                  args: {},
                  result: historyToolResult(tool),
                  error: tool.status === 'error',
                  ...(tool.signature ? { signature: tool.signature } : {}),
                })),
              }
            : {}),
        }
      })
    // The mentions in the turn being asked are resolved here, once, so the model is handed the note's
    // words rather than a title it would have to guess a lookup for. Only the last user turn: an older
    // one's mentions were answered when it was asked, and re-reading them would spend the budget twice.
    let lastUser: HistoryEntry | undefined
    for (let index = entries.length - 1; index >= 0; index--) {
      if (entries[index]!.role === 'user') { lastUser = entries[index]; break }
    }
    if (lastUser) {
      const block = await resolveNoteMentions(this.deps.env.DB, this.store.userId, lastUser.content, await this.noteScope(), this.settings.mentionMode)
      const subscriptionBlock = await resolveSubscriptionMentions(this.deps.env.DB, this.store.userId, lastUser.content)
      // The plan on screen is carried even when the sentence names nothing: "what will this cost me
      // this year" is a question about the row the reader is looking at, not a mention of one.
      const screen = this.contextSubscriptionId
        ? await subscriptionContextById(this.deps.env.DB, this.store.userId, this.contextSubscriptionId)
        : ''
      const todo = this.contextTodo ? renderTodoContext(this.contextTodo) : ''
      const email = this.contextEmail ? renderEmailContext(this.contextEmail) : ''
      const nav = this.contextNav ? renderNavContext(this.contextNav) : ''
      const database = this.contextDatabase ? renderDatabaseContext(this.contextDatabase) : ''
      const music = this.contextMusic ? renderMusicContext(this.contextMusic) : ''
      const inknote = this.contextInknote ? renderInknoteContext(this.contextInknote) : ''
      const carried = [block, subscriptionBlock, screen, todo, email, nav, database, music, inknote].filter(Boolean).join('\n\n')
      if (carried) lastUser.content = `${lastUser.content}\n\n${carried}`
    }
    return entries
  }

  /**
   * Reads the files of the turns that survived the window, and fits the result back into the budget.
   *
   * Pictures ride only on the most recent turns: a screenshot from forty messages ago is context, not a
   * question, and re-uploading it on every turn is the cost the reader pays for nothing. Anything the
   * hydration pushed past the budget is handed back as overflow, so it is summarised rather than lost.
   */
  async hydrateWindow(
    window: ContextWindow,
    vision: boolean,
    modalities: readonly AssistantModelModality[],
    budget: number,
    protocol: AssistantProtocol,
  ): Promise<ContextWindow> {
    if (!window.messages.some((entry) => entry.attachmentIds?.length)) return window
    let turnsFromEnd = 0
    const recent = new Set<number>()
    for (let index = window.messages.length - 1; index >= 0; index--) {
      const entry = window.messages[index]!
      if (entry.role !== 'user') continue
      turnsFromEnd++
      if (turnsFromEnd <= IMAGE_RECENT_TURNS) recent.add(entry.createdAt)
    }
    // Two turns that name the same files — a reader asking about the same picture twice — share one read,
    // and the summary pass below reuses the ones the first window already read.
    const memo = this.attachmentPayloads
    const hydrated: HistoryEntry[] = []
    for (const entry of window.messages) {
      const ids = entry.attachmentIds ?? []
      if (!ids.length) {
        hydrated.push(entry)
        continue
      }
      const withImages = recent.has(entry.createdAt)
      const key = `${withImages ? 'recent' : 'older'}:${ids.join(',')}`
      let payload = memo.get(key)
      if (!payload) {
        payload = await expandChatAttachments(this.store, this.deps.env, ids, vision, modalities, withImages, protocol, this.settings.fetchExternalImages)
        memo.set(key, payload)
      }
      hydrated.push({
        ...entry,
        content: withEntryAttachments(entry.content, 'user', payload),
        ...(payload.images.length ? { images: payload.images } : {}),
        ...(payload.audio.length ? { audio: payload.audio } : {}),
      })
    }
    const { kept, dropped } = fitToBudget(hydrated, budget)
    return { messages: kept, overflow: [...window.overflow, ...dropped] }
  }

  /**
   * Which memories this turn may see: the account's own, plus the project the thread belongs to.
   *
   * Read from the conversation rather than the request, because it is a property of where the thread
   * lives. A thread outside every project sees the account's memories and nothing else — narrower than
   * "no filter", which is why this is a scope and not an optional argument.
   */
  get memoryScope(): MemoryScope {
    return { projectId: this.conversationProjectId }
  }

  async recallMemories(query: string): Promise<Awaited<ReturnType<AssistantStore['searchMemories']>>> {
    const past = hasHistoricalIntent(query)
    const selected = new Map<string, Awaited<ReturnType<AssistantStore['searchMemories']>>[number]>()
    for (const memory of await this.fusedMemoryRecall(query, past)) selected.set(memory.id, memory)
    if (past) {
      for (const memory of [...selected.values()]) {
        for (const parent of await this.store.predecessors(memory.id)) {
          if (selected.size >= MAX_RELEVANT_MEMORIES) break
          selected.set(parent.id, parent)
        }
      }
    }
    for (const memory of await this.store.listMemories({
      category: 'preference',
      status: 'active',
      limit: ALWAYS_INCLUDE_PREFERENCES,
      scope: this.memoryScope,
    })) {
      if (selected.size >= MAX_RELEVANT_MEMORIES) break
      selected.set(memory.id, memory)
    }
    return [...selected.values()]
  }

  /**
   * The words the reader used, and the vectors that agree with them.
   *
   * Word overlap is exact and free, so it stays the base list; the vector list adds the memory that
   * says the same thing in other words, which is the case the reference project's LIKE search missed.
   * A failed or absent embedding leaves the word list standing, so a Workers AI outage costs recall
   * quality rather than the answer.
   */
  async fusedMemoryRecall(query: string, past: boolean) {
    const lexical = await this.store.searchMemories(query, MAX_RELEVANT_MEMORIES, past ? 'all' : 'current', this.memoryScope)
    if (!this.settings.semanticMemory || !this.deps.env.AI) return lexical
    try {
      const semantic = await rankMemoriesByVector(
        this.store,
        this.deps.env,
        query,
        past ? ['active', 'uncertain', 'historical'] : ['active', 'uncertain'],
        MAX_RELEVANT_MEMORIES,
        semanticModel(this.settings),
        this.memoryScope,
      )
      return fuseMemoryRecall(lexical, semantic, MAX_RELEVANT_MEMORIES)
    } catch {
      // Best-effort by design, and said so in the doc comment above: an embedding that would not come back
      // costs the reader the memories phrased differently from their words, not the answer. Failing the
      // turn over it would make a Workers AI outage look like a broken assistant, and the word list it
      // falls back to is still the reader's own recall.
      return lexical
    }
  }

  /** Resolved once per turn: every note tool consults it, and a second read would be a second answer. */
  async noteScope(): Promise<NoteScope> {
    if (!this.scopePromise) {
      const project = await this.project()
      const base = this.settings.noteScope
      // The project's folders narrow, never widen: where they and the account's scope do not meet, the
      // account's own permission stands and the project contributes no folder of its own.
      const effective = project && project.scopeIds.length
        ? base.filter((id) => project.scopeIds.includes(id))
        : base
      this.scopePromise = resolveNoteScope(this.deps.env.DB, this.store.userId, effective, {
        excludeFolderIds: project?.excludeIds ?? [],
        folderIds: this.turnScopes.filter((entry) => entry.kind === 'folder').map((entry) => entry.id),
        tagIds: this.turnScopes.filter((entry) => entry.kind === 'tag').map((entry) => entry.id),
        // The note the reader had open and the chips they pinned are additions to this turn. The pages a
        // project names are a different channel: they are the project's own scope when it names no folder,
        // so they travel as pins rather than as another turn addition.
        noteIds: turnNoteIds(this.contextNoteId, this.turnScopes),
        pinIds: project?.pinIds ?? [],
      })
    }
    return this.scopePromise
  }

  project() {
    if (!this.projectPromise) {
      this.projectPromise = (async () => {
        const projectId = this.conversationProjectId
        if (!projectId) return null
        const project = await this.store.getProject(projectId)
        if (!project) return null
        const brief = project.instructions.trim()
        // A project that only carries a name or a description changes nothing about a turn; returning it
        // would make the prompt and the tool filter walk a row whose every field is empty.
        if (
          !brief && !project.noteScope.length && !project.excludeScope.length && !project.noteIds.length
          && !project.modelId && !project.tools.length && !project.skillIds.length
          && !project.knowledgeBaseIds.length && project.temperature === null && project.topP === null
          && project.maxOutputTokens === null && project.stream && project.maxToolRounds === null
          && project.keepRecentMessages === null && !project.contextCustom && !project.customParams.length
          && project.mcpMode === 'auto' && !project.mcpServerIds.length
          && project.focusSync && project.timeAware && !project.readProjectInstructions
        ) return null
        return {
          name: project.name,
          instructions: brief,
          scopeIds: project.noteScope,
          excludeIds: project.excludeScope,
          pinIds: project.noteIds,
          modelId: project.modelId,
          tools: project.tools,
          toolsLimited: project.toolsLimited,
          toolOverrides: project.toolOverrides,
          skillIds: project.skillIds,
          temperature: project.temperature,
          topP: project.topP,
          maxOutputTokens: project.maxOutputTokens,
          stream: project.stream,
          maxToolRounds: project.maxToolRounds,
          keepRecentMessages: project.keepRecentMessages,
          contextCustom: project.contextCustom,
          autoCompactMode: project.autoCompactMode,
          autoCompactTokens: project.autoCompactTokens,
          autoCompactRatio: project.autoCompactRatio,
          customParams: project.customParams,
          mcpMode: project.mcpMode,
          mcpServerIds: project.mcpServerIds,
          knowledgeBaseIds: project.knowledgeBaseIds,
          focusSync: project.focusSync,
          timeAware: project.timeAware,
          readProjectInstructions: project.readProjectInstructions,
        }
      })()
    }
    return this.projectPromise
  }

  projectSkills() {
    if (!this.projectSkillsPromise) {
      this.projectSkillsPromise = (async () => {
        const project = await this.project()
        if (!project?.skillIds.length) return []
        const out: Array<{ title: string, content: string }> = []
        let used = 0
        for (const id of project.skillIds) {
          const skill = await this.store.getSkill(id)
          if (!skill || skill.enabled === false) continue
          const body = skill.content.trim()
          if (!body) continue
          const room = PROJECT_SKILLS_CHAR_CAP - used
          if (room <= 0) break
          // An on-demand Skill is named, not injected. Its description is what lets the model decide
          // whether the body is worth a call; `read_skill` is the only way to get the rest.
          if (skill.kind === 'skill' && skill.loadMode === 'on_demand') {
            const description = ((skill.description ?? '').trim() || body.slice(0, 200)).slice(0, 400)
            const content = `${description}\n\n[Call read_skill with id "${skill.id}" to load the full instructions.]`
            out.push({ title: skill.title || 'Skill', content })
            used += content.length
            continue
          }
          const clipped = body.slice(0, room)
          out.push({ title: skill.title || 'Skill', content: clipped })
          used += clipped.length
        }
        return out
      })()
    }
    return this.projectSkillsPromise
  }

  projectInstructionsFile() {
    if (!this.projectInstructionsPromise) {
      this.projectInstructionsPromise = (async () => {
        const project = await this.project()
        if (!project?.readProjectInstructions) return null
        const row = await this.deps.env.DB.prepare(
          `SELECT content FROM notes
            WHERE user_id = ?1 AND folder_id IS NULL AND deleted_at IS NULL AND is_encrypted = 0
              AND lower(title) IN ('agents.md', 'claude.md')
            ORDER BY updated_at DESC LIMIT 1`,
        ).bind(this.store.userId).first<{ content: string }>()
        const body = row?.content?.trim()
        return body ? body.slice(0, PROJECT_INSTRUCTIONS_CHAR_CAP) : null
      })()
    }
    return this.projectInstructionsPromise
  }

  /**
   * The open draft, reduced to the part a prompt can afford.
   *
   * The head and tail keep the beginning and the current end of a long document — where a request like
   * "continue this" needs the most — and the model is told to call `read_artifact` for the middle. The
   * whole draft on every turn would spend the context on text nobody asked about.
   */
  artifactPromptContext(): { title: string, version: number, content: string, truncated: boolean } | null {
    const artifact = this.contextArtifact
    if (!artifact) return null
    const content = artifact.content
    if (content.length <= MAX_ARTIFACT_CONTEXT_CHARS) {
      return { title: artifact.title, version: artifact.version, content, truncated: false }
    }
    return {
      title: artifact.title,
      version: artifact.version,
      content: `${content.slice(0, ARTIFACT_CONTEXT_HEAD_CHARS)}\n\n[…]\n\n${content.slice(-ARTIFACT_CONTEXT_TAIL_CHARS)}`,
      truncated: true,
    }
  }

  /**
   * The note and folder the reader had on screen, named for the prompt.
   *
   * Both are read rather than taken from the request: the note has to be one they own and have not
   * deleted, and the folder's name is this vault's — a caller that named its own folder would be
   * writing a line of the system prompt.
   */
  contextLabels() {
    if (!this.contextPromise) {
      this.contextPromise = (async () => {
        const openNote = this.contextNoteId
          ? await noteTitleIfLive(this.deps.env.DB, this.store.userId, this.contextNoteId)
          : null
        const folderMatch = this.contextFolderId
          ? (await matchVaultFolders(this.deps.env.DB, this.store.userId, this.contextFolderId))[0]
          : undefined
        return {
          openNote: openNote ? { id: this.contextNoteId!, title: openNote } : null,
          browsingFolder: folderMatch?.label ?? null,
        }
      })()
    }
    return this.contextPromise
  }

  /** The tags this turn was narrowed to, spelled the way the reader named them. */
  scopeTagLabels(): string[] {
    return this.turnScopes.filter((entry) => entry.kind === 'tag').map((entry) => entry.name).slice(0, 8)
  }

  pinnedNotes(): Promise<Array<{ id: string, title: string }>> {
    if (!this.pinnedNotesPromise) {
      this.pinnedNotesPromise = (async () => {
        // The turn's own chips and the pages the project names are one list here: both are the reader
        // pointing at a page and asking about it, and the prompt must not name a page the scope refused.
        const project = await this.project()
        const ids = [...new Set([
          ...this.turnScopes.filter((entry) => entry.kind === 'note').map((entry) => entry.id),
          ...(project?.pinIds ?? []),
        ])]
        if (!ids.length) return []
        const placeholders = ids.map((_, index) => `?${index + 2}`).join(', ')
        const { results } = await this.deps.env.DB.prepare(
          `SELECT id, title FROM notes WHERE user_id = ?1 AND deleted_at IS NULL AND id IN (${placeholders})`,
        ).bind(this.store.userId, ...ids).all<{ id: string, title: string }>()
        return (results ?? []).map((row) => ({ id: row.id, title: row.title.slice(0, 120) || 'Untitled' }))
      })()
    }
    return this.pinnedNotesPromise
  }

  webSearchKey(): Promise<string | null> {
    if (!this.searchKeyPromise) {
      this.searchKeyPromise = (async () => {
        const engine = webSearchEngineFor(this.settings.webSearchEngine)
        if (!engine.requiresKey) return null
        return await this.store.searchApiKey(engine.id) || null
      })()
    }
    return this.searchKeyPromise
  }

  async scopeLabels(): Promise<string[]> {
    if (!this.settings.noteScope.length) return []
    const placeholders = this.settings.noteScope.map((_, index) => `?${index + 2}`).join(', ')
    const { results } = await this.deps.env.DB.prepare(
      `SELECT name FROM folders WHERE user_id = ?1 AND id IN (${placeholders})`,
    ).bind(this.store.userId, ...this.settings.noteScope).all<{ name: string }>()
    return (results ?? []).map((row) => row.name)
  }

  async toolContext(conversationId?: string, generatedAttachments?: string[]): Promise<ToolContext> {
    const bounds = localDayBounds(this.settings.timezone)
    const store = this.store
    const project = await this.project()
    return {
      store,
      env: this.deps.env,
      ftsEnabled: this.deps.ftsEnabled,
      origin: this.deps.origin,
      settings: this.settings,
      timezone: this.settings.timezone,
      dayEnd: bounds.end,
      now: Date.now(),
      mode: conversationId ? 'chat' : 'scheduled',
      ...(conversationId ? { conversationId } : {}),
      ...(this.turnAllowedTools ? { allowedTools: this.turnAllowedTools } : {}),
      // A child turn has no reader to ask, and a read-only child needs no approval card nobody can press;
      // both are expressed by leaving the callbacks it would reach for out of its context.
      ...(conversationId && !this.turnIsSubagent && this.settings.subagentEnabled
        ? {
            runSubagent: (input: { description: string, prompt: string, modelId?: string | null }) => this.runSubagent(input, conversationId),
            ...(this.settings.subagentAsyncEnabled ? { runSubagentAsync: (input: { description: string, prompt: string, modelId?: string | null }) => this.startAsyncSubagent(input, conversationId) } : {}),
          }
        : {}),
      // A tool that waits on the reader has to stop when the turn does, and its wait has to keep the
      // run claim alive or a long question would look like a dead request and be reaped mid-question.
      ...(conversationId
        ? {
            ...(this.turnSignal ? { signal: this.turnSignal } : {}),
            keepAlive: () => this.holdLease(conversationId),
          }
        : {}),
      ...(project
        ? {
            projectTools: project.tools,
            projectToolsLimited: project.toolsLimited,
            projectToolOverrides: project.toolOverrides,
            ...(project.knowledgeBaseIds.length ? { knowledgeBaseIds: project.knowledgeBaseIds } : {}),
          }
        : {}),
      memoryHistory: this.memoryHistory,
      memoryScope: this.memoryScope,
      automations: this.automations,
      ...(this.contextNav?.unlockTokens.length ? { navUnlockTokens: this.contextNav.unlockTokens } : {}),
      noteScope: () => this.noteScope(),
      webSearchKey: await this.webSearchKey(),
      ...(this.contextDatabase?.connectionId ? { databaseConnectionId: this.contextDatabase.connectionId } : {}),
      ...(this.contextArtifact ? { artifactContext: { id: this.contextArtifact.id } } : {}),
      untrustedContent: this.turnUntrustedContent,
      allowedUrls: this.turnAllowedUrls,
      ...(generatedAttachments ? { generatedAttachments } : {}),
      ...(conversationId
        ? {
            writeContext: {
              env: this.deps.env,
              userId: store.userId,
              ftsEnabled: this.deps.ftsEnabled,
              executionCtx: this.deps.executionCtx ?? syntheticContext(),
            } satisfies McpWriteContext,
          }
        : {}),
    }
  }
}
