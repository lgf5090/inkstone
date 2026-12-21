/** Main chat turn loop, steps and attempt failover. */
import { MAX_MESSAGE_CHARS, SEARCH_NATIVE_PROTOCOLS, WEB_SEARCH_TOOL_NAME, looksLikeSearchTool, toolModeFor, toolPayloadText, webSearchConfigured } from '@shared/assistant'
import type { AssistantMessage, AssistantProtocol, AssistantSource, ChatStreamEvent, ToolActivity } from '@shared/assistant'
import { renderAssistantPageContext } from '@shared/assistant'
import { contextBudgetFor, customParamBody, MAX_CHAT_ATTACHMENTS, MAX_TURN_SCOPES, MAX_TURN_TOOLS, estimateTokens, titleFromMessage } from '@shared/assistant'
import { memoryTokenBudget } from '@shared/assistant-memory'
import { loadExternalTools, type ExternalToolsResult } from './mcp-tools'
import { buildPromptParts } from '@shared/assistant-prompt'
import { describeLocalTime } from '@shared/assistant-time'
import { ApiError } from '../lib/errors'
import { newId, isValidId } from '../lib/id'
import { parametersSchema, ToolExecutor } from './tools'
import { AbortError, fetchOnce, streamUpstream, type ModelTurn, type ToolCallRecord, type ToolSchema, type UpstreamRequest, type UpstreamStopReason } from './upstream'
import { modelEndpoint } from './model-config'
import { LEASE_RENEW_INTERVAL_MS, LEASE_RENEW_MIN_CHARS, MAX_SOURCE_URL_CHARS, MAX_TOOL_SIGNATURE_CHARS, MAX_TURN_SOURCES, RAISE_ACCOUNT_OUTPUT_CAP, RAISE_OUTPUT_CAP, SUMMARIZE_THRESHOLD, SUMMARY_UNAVAILABLE, TURN_FILTERED, TURN_REFUSED, collectAllowedUrls } from './assistant-runner-config'
import { buildContextWindow, describeUpstreamFailure, errorCode, worthAnotherModel } from './assistant-runner-helpers'
import { estimateTurnUsage, historyBudgetFor } from './assistant-runner-types'
import type { ResolvedCall, TurnInput } from './assistant-runner-types'
import { AssistantRunnerBase } from './assistant-runner-base'
export abstract class AssistantRunnerChat extends AssistantRunnerBase {

  async *chat(input: TurnInput): AsyncGenerator<ChatStreamEvent> {
    const message = input.message.trim()
    this.turnSignal = input.signal
    this.turnNoTools = input.noTools === true
    this.turnModelId = input.modelId ?? null
    this.turnAllowedTools = input.allowedTools ?? null
    this.turnIsSubagent = input.subagent === true
    this.logConversationId = ''
    this.logAttemptNumber = 0
    // Read before the scope is resolved for the first time: `noteScope()` caches, so a scope pinned
    // for this turn has to be in place before anything asks for it.
    // A turn that may call nothing keeps no pins either: the prompt would otherwise promise the model tools
    // this request has already decided to refuse.
    this.turnTools = this.turnNoTools ? [] : [...new Set(input.tools ?? [])].slice(0, MAX_TURN_TOOLS)
    // The switch means different things per protocol, so it is resolved after the model is known:
    // `webSearchNative` sends the vendor's own tool, otherwise a search-capable remote tool is pinned.
    this.webSearchRequested = input.webSearch === true
    this.webSearchNative = false
    this.webSearchFirstParty = false
    this.turnUntrustedContent.seen = Boolean(input.attachments?.length)
    this.turnAllowedUrls.clear()
    collectAllowedUrls(this.turnAllowedUrls, input.message)
    this.turnScopes = (input.scopes ?? []).slice(0, MAX_TURN_SCOPES)
    // Also read before the scope is resolved: the note on screen is readable for this turn, and the
    // scope promise is what enforces that.
    // A turn's search results belong to that turn: a retry that searched again must not inherit the
    // pages the answer it replaced was built on.
    this.turnSources.clear()
    // Files are read once per turn; a summarising second pass over the window reuses what it read.
    this.attachmentPayloads.clear()
    this.signedKeyIds.clear()
    this.continueFrom = null
    this.contextNoteId = isValidId(input.contextNoteId ?? '') ? input.contextNoteId! : null
    this.originNoteId = isValidId(input.originNoteId ?? '') ? input.originNoteId! : null
    this.contextFolderId = isValidId(input.contextFolderId ?? '') ? input.contextFolderId! : null
    this.contextSubscriptionId = isValidId(input.contextSubscriptionId ?? '') ? input.contextSubscriptionId! : null
    // A malformed id is no draft at all. A well-formed one is checked against the conversation below,
    // once the turn knows which conversation that is — including one this turn is about to create.
    this.contextArtifactId = isValidId(input.activeArtifactId ?? '') ? input.activeArtifactId! : null
    this.contextArtifact = null
    this.contextTodo = input.contextTodo ?? null
    this.contextEmail = input.contextEmail ?? null
    this.contextNav = input.contextNav ?? null
    this.contextDatabase = input.contextDatabase ?? null
    this.contextMusic = input.contextMusic ?? null
    this.contextInknote = input.contextInknote ?? null
    this.contextPage = input.contextPage ?? null
    let conversation = input.conversationId ? await this.store.getConversation(input.conversationId) : null
    // The project comes from the row that was just read, so a conversation moved between projects is
    // answered under the one it is in now.
    this.conversationProjectId = conversation?.projectId ?? null
    if (input.conversationId && !conversation) throw ApiError.notFound('Conversation not found')

    // The turn's existing answer, when this is a regeneration of a turn that already has one. The row
    // keeps its id and its place in the transcript; what the model said before goes to the version table
    // so the reader can page back to it.
    // The row this turn writes into. A retry always lands on the turn's own row — including when the
    // attempt it replaces had failed — because that row is what the displaced answers are filed under.
    let reuseId: string | null = null
    // Whether this turn is the one that made the conversation. The naming pass only runs for a thread it
    // just created: a later turn cannot rename it (the reader may have titled it themselves by then), and a
    // retry that reuses a row is answering inside an already-named thread, so `complete` on its own is not
    // enough to decide "this is the first answer of a fresh conversation".
    let wasNewConversation = false
    // The caller's claim, when it made one; a turn that creates its own conversation claims below.
    this.runToken = this.deps.runToken ?? null
    if (input.retry) {
      if (!conversation) throw ApiError.badRequest('There is nothing to retry without a conversation.')
      if (input.retryFromMessageId) {
        // A turn picked out of the middle of the thread. Everything after it was written on top of the
        // answer being replaced, so it goes with that answer. The old answer is filed first and the live
        // row is replaced only when the new answer is ready.
        const target = await this.store.getMessage(input.retryFromMessageId)
        if (!target || target.conversationId !== conversation.id) throw ApiError.notFound('Message not found')
        if (target.role !== 'assistant') throw ApiError.badRequest('Only an answer can be asked again.')
        // Read from the anchor rather than from a page: a thread longer than one page has rows that no
        // page containing the newest turn will ever return.
        const later = await this.store.messagesAfter(conversation.id, target.id)
        reuseId = target.id
        await this.store.archiveAnswerVersion({
          messageId: target.id,
          conversationId: conversation.id,
          content: target.content,
          reasoning: target.reasoning,
          tools: target.tools,
          sources: target.sources,
          attachments: target.attachments,
          suggestions: target.suggestions,
          modelLabel: target.modelLabel ?? '',
          usage: target.usage,
          durationMs: target.durationMs,
          createdAt: target.createdAt,
        })
        for (const entry of later) await this.store.deleteMessage(entry.id)
        // The rollup described rows that no longer stand as they were.
        await this.store.clearSummary(conversation.id)
      } else {
        // Drop the failed reply, then answer the reader's own last message again.
        const last = await this.store.lastMessage(conversation.id)
        if (last && last.role === 'assistant' && last.status === 'complete') {
          reuseId = last.id
          await this.store.archiveAnswerVersion({
            messageId: last.id,
            conversationId: conversation.id,
            content: last.content,
            reasoning: last.reasoning,
            tools: last.tools,
            sources: last.sources,
            attachments: last.attachments,
            suggestions: last.suggestions,
            modelLabel: last.modelLabel ?? '',
            usage: last.usage,
            durationMs: last.durationMs,
            createdAt: last.createdAt,
          })
        } else if (last && last.role === 'assistant') {
          reuseId = last.id
        }
      }
      const previous = await this.store.lastUserMessage(conversation.id)
      if (!previous) throw ApiError.conflict('Nothing to retry.')
      if (previous.source === 'import') {
        throw ApiError.conflict('A message restored from a backup cannot be retried. Send a new one instead.')
      }
      collectAllowedUrls(this.turnAllowedUrls, previous.content)
    } else if (input.continueTurn) {
      if (!conversation) throw ApiError.badRequest('There is nothing to continue without a conversation.')
      const last = await this.store.lastMessage(conversation.id)
      if (!last || last.role !== 'assistant') throw ApiError.conflict('There is no answer to continue.')
      // The status is not the question a continuation has to answer. A cut-off reply is filed as an error
      // because the model ran out of output room, and the unfinished sentence above that notice is exactly
      // what the reader wants finished; only a row with no words of its own has nothing to go on from. The
      // reason a turn failed lives in `error` and never in the content, so an empty row is a failure
      // rather than a fragment, and asking again is the only thing it can be turned into.
      if (!last.content.trim()) throw ApiError.conflict('That answer has nothing to continue from; ask it again instead.')
      if (last.source === 'import') throw ApiError.conflict('A message restored from a backup cannot be continued.')
      this.continueFrom = last
      reuseId = last.id
    } else {
      if (!message) throw ApiError.badRequest('Write something first.')
      if (message.length > MAX_MESSAGE_CHARS) throw ApiError.badRequest('That message is too long for one turn.')
      // A thread started beside a note remembers which one; a later turn does not re-label it.
      if (conversation && !conversation.noteId && this.originNoteId) await this.store.setConversationNote(conversation.id, this.originNoteId)
      if (!conversation) {
        conversation = await this.store.createConversation(titleFromMessage(message), null, input.ephemeral === true, null, this.originNoteId, input.origin ?? 'chat')
        wasNewConversation = true
        // The route had no id to claim yet, so the lease is taken here: without it a second tab could
        // open a parallel turn on the conversation this one has just made.
        this.runToken = await this.store.claimRun(conversation.id)
        if (this.runToken === null) {
          throw ApiError.conflict('A reply is already being generated in this conversation.')
        }
        yield { type: 'title', conversationId: conversation.id, title: conversation.title }
      }
      const attached = (input.attachments ?? []).slice(0, MAX_CHAT_ATTACHMENTS)
      // Only the reader's own words are stored. What a file contributes is worked out on every turn,
      // against the model that is actually being used, so a row never claims a picture was shown to a
      // model that cannot see one — and switching models changes what is sent, not what was said.
      await this.store.addMessage({
        conversationId: conversation.id,
        role: 'user',
        content: message,
        attachments: attached,
        // The pins are part of the question, not a setting: stored with it so the transcript can say
        // what this turn was allowed to read after the chips are long gone.
        ...(this.turnScopes.length ? { scopes: this.turnScopes } : {}),
      })
    }
    const conversationId = conversation.id
    this.logConversationId = conversationId
    // The thread's own overrides are read before the model resolves, so a model named here beats the
    // Agent's standing choice and the account default. An explicit switch on this turn still wins.
    this.conversationSettings = conversation.settings ?? {}
    if (input.webSearch === undefined && this.conversationSettings.webSearch !== undefined) {
      this.webSearchRequested = this.conversationSettings.webSearch
    }
    if (this.contextArtifactId) {
      const artifact = await this.store.getArtifact(this.contextArtifactId)
      // The draft has to be this thread's own. A caller that names another conversation's draft is not
      // given a hint about whether it exists.
      if (!artifact || artifact.conversationId !== conversationId) throw ApiError.badRequest('Draft not found.')
      this.contextArtifact = artifact
    }
    const assistantId = reuseId ?? newId()
    const startedAt = Date.now()
    // The label is only known once the model resolves, and a turn that never got that far stores an
    // answer with no model named — which is the honest reading, not a blank one claiming a model.
    let modelLabel = ''
    // Either the request was aborted or the reader stopped taking bytes; both mean the answer
    // on screen is a fragment, and filing it as complete would let it look like the model stopped.
    const stopped = () => input.signal.aborted
    const userMessage = await this.store.lastMessage(conversationId)
    yield {
      type: 'start',
      conversationId,
      userMessageId: userMessage?.id ?? '',
      assistantMessageId: assistantId,
      // Only a turn that claimed its own conversation carries this; the route's claim is its own.
      ...(this.runToken === null ? {} : { runToken: this.runToken, runId: this.runToken }),
    }

    let text = ''
    // A continued answer starts from what the reader could already see: the model writes the rest, and
    // the row is filed with both halves.
    const initialAnswer = this.continueFrom?.content ?? ''
    let answer = initialAnswer
    // Seeded before the first event so a turn killed before it wrote a token still has the reader's words
    // available to the lease renewal.
    this.leaseDraft = answer
    this.lastLeaseWriteAt = 0
    this.lastLeaseDraft = ''
    // Everything the turn has said so far, across its steps. The step's own text is what the model is
    // handed back after a tool call; this is what the reader watched arrive, and a turn filed from its
    // last step alone would drop the words that came before the call.
    // Whether the current step's `text` has already been merged into `answer`. A stop can arrive inside
    // the step (the stream is cut off, the lease was released), and the words that reached the reader
    // have to be filed with it rather than dropped on the floor of an exception.
    let stepWordsFiled = false
    // The whole turn's thinking, kept across steps because a turn that called a tool thought twice about
    // one question. Only what the model volunteered: a protocol that does not report a trace leaves this
    // empty, and an empty trace is what the fold needs to stay away.
    let reasoning = ''
    const tools: ToolActivity[] = []
    // The files this turn's tools made — an image the reader asked for — so they hang off the answer that
    // produced them rather than only off the call that drew them. This turn owns the array; the tool
    // context carries it, so every tool the executor runs is handed the same one.
    const generatedAttachments: string[] = []
    // Counted out here rather than in the `try`, because a turn that ends in `catch` still has to be
    // metered: the tokens a stopped or a failed turn produced were bought from the provider all the same.
    const usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 }
    let system = ''
    let turns: ModelTurn[] = []
    // Which key the day's counters are filed against, and whether they have been written yet.
    let keyRef: { providerId: string, providerLabel: string } | undefined
    let usageCharged = false
    /**
     * Write this turn's counters onto the day's, once.
     *
     * The turn ends from two places — the loop it falls out of, and the `catch` that takes what it throws —
     * and a failure that lands after a good write (the row itself going wrong) must not spend the same
     * tokens twice. The request quota is not in here: it is spent by `reserve`, once per turn, and this
     * cannot become a second way to charge it.
     */
    const chargeUsage = async (counters: { inputTokens: number, outputTokens: number, cachedInputTokens?: number, toolCalls?: number, errors?: number }) => {
      if (usageCharged) return
      usageCharged = true
      await this.store.incrementUsage(counters, undefined, modelLabel, keyRef)
    }
    const finish = async (
      status: AssistantMessage['status'],
      error: string | null,
      usage: { inputTokens: number, outputTokens: number } | null,
    ) => {
      const hasNewWords = answer !== initialAnswer
      const previous = reuseId && !hasNewWords ? await this.store.getMessage(reuseId) : null
      return this.store.addMessage({
        id: assistantId,
        conversationId,
        role: 'assistant',
        content: hasNewWords ? answer : previous?.content ?? answer,
        reasoning: hasNewWords ? reasoning : previous?.reasoning ?? reasoning,
        tools: hasNewWords ? tools : previous?.tools ?? tools,
        attachments: hasNewWords ? generatedAttachments : previous?.attachments ?? generatedAttachments,
        status,
        error,
        durationMs: Math.max(0, Date.now() - startedAt),
        modelLabel,
        usage,
        sources: hasNewWords ? [...this.turnSources.values()] : previous?.sources ?? [],
      })
    }

    try {
      const resolved = await this.resolveModel(input)
      if (!resolved.model || !resolved.provider) {
        throw ApiError.badRequest('No model is configured yet. Pick one under Assistant settings, or turn on offline mode.')
      }
      const primary: ResolvedCall = {
        model: resolved.model,
        provider: resolved.provider,
        call: modelEndpoint(resolved.model, resolved.provider),
      }
      // The reader's own model first, then whatever chain it names. Read once, because the model that
      // answers the first step is the one that answers the whole turn: a reply that changed voice after a
      // tool call would be two answers sold as one.
      const chain = await this.modelChain(primary)
      // The conversation's Agent, read once before the request is shaped: its sampling, streams, tool
      // limits and MCP filter are facts about this turn, not about the account.
      const project = await this.project()
      // Which of the chain is answering right now. Mutated by the failover step rather than returned from
      // it, because a generator's value is not reachable through `for await`.
      const served = { current: primary }
      let { model, provider, call } = primary
      modelLabel = model.label
      keyRef = { providerId: provider.id, providerLabel: provider.label }
      const limits = this.settings.limits
      // A 1M model and a 4K model do not get fed the same amount: the reader sets this per model on the
      // composer's context control, and the assistant-wide ceiling is what a model without one falls back
      // to — for the window and for the input ceiling over it alike.
      const contextTokens = Math.min(contextBudgetFor(model, limits), this.conversationSettings.maxContext ?? Number.POSITIVE_INFINITY)
      // What one step may spend, thinking included. The model's own ceiling is the whole answer here and
      // the account's number answers only for a model the reader has not set: taking the lower of the two
      // let the account default (1024) silently outrank a model the reader had set to 64000. Read before
      // the history is budgeted, because the answer a turn means to write is part of what the prompt has
      // to leave room for, and kept in a name because a turn cut off at it has to say the number that cut
      // it.
      const capFor = (entry: ResolvedCall) => {
        const modelCap = entry.model.maxOutputTokens ?? limits.maxOutputTokens
        const projectCap = project?.maxOutputTokens ?? Number.POSITIVE_INFINITY
        const threadCap = this.conversationSettings.maxOutputTokens ?? Number.POSITIVE_INFINITY
        // All three are ceilings, so the smallest wins; a thread can only ever ask for less.
        return Math.min(modelCap, projectCap, threadCap)
      }
      let outputCap = capFor(primary)
      if (!(await this.reserve(1, limits.maxRequestsPerDay, { providerId: provider.id, providerLabel: provider.label }, model.label))) {
        throw ApiError.conflict(`The daily limit of ${limits.maxRequestsPerDay} assistant requests is reached. It is adjustable in Assistant settings.`)
      }

      yield { type: 'stage', stage: 'reading' }
      // The reader's own third-party tools are listed once per turn, and before the prompt is written:
      // the web-search switch works on a protocol with no vendor search by naming one of these tools to
      // the model, which only lands if the prompt has not been built yet. A server that is slow or down is
      // reported to the settings screen rather than failing the answer.
      const external: ExternalToolsResult = await loadExternalTools(this.store, project
        ? {
            serverIds: project.mcpServerIds,
            forceApproval: project.mcpMode === 'manual',
            off: project.mcpMode === 'off',
            signal: this.turnSignal ?? undefined,
          }
        : { signal: this.turnSignal ?? undefined })
      // A turn that may call nothing gets no vendor search either: on the wire that one is a tool, and an
      // answer that quietly cites pages the reader never let this turn look up is the failure the flag
      // exists to prevent.
      this.webSearchNative = this.webSearchRequested && !this.toolsRefused(primary) && SEARCH_NATIVE_PROTOCOLS.has(call.protocol)
      if (this.webSearchRequested && !this.webSearchNative) {
        // No vendor-side search on this protocol. What can carry the switch, in the order of how sure the
        // answer is: the worker's own tool, which searches the engine the reader picked — an engine that
        // needs a key the reader never stored is not a channel, whatever the settings name; failing that,
        // one of the reader's remote tools whose *name* says it searches. The guess is the weaker one — a
        // tool called `query_orders` is not a web search — so it is only reached for when there is nothing
        // first-party to offer, and it stops firing the moment the reader configures an engine.
        const searchKey = await this.webSearchKey()
        this.webSearchFirstParty = !this.toolsRefused(primary)
          && webSearchConfigured(this.settings, Boolean(searchKey))
          && toolModeFor(this.settings, 'read') !== 'off'
        if (this.toolsRefused(primary)) {
          // The switch was on and this turn is forbidden every tool that could carry it out — which is
          // said with the code the client already has for a search nothing could do, rather than left as a
          // switch that silently did nothing.
          yield { type: 'notice', notice: 'web_search_unavailable' }
        } else if (this.webSearchFirstParty) {
          if (!this.turnTools.includes(WEB_SEARCH_TOOL_NAME)) this.turnTools = [...this.turnTools, WEB_SEARCH_TOOL_NAME].slice(0, MAX_TURN_TOOLS)
        } else {
          const searcher = external.definitions.find((definition) => looksLikeSearchTool(definition.name))
          if (searcher && !this.turnTools.includes(searcher.name)) this.turnTools = [...this.turnTools, searcher.name].slice(0, MAX_TURN_TOOLS)
          // The switch was on and nothing can carry it out. Saying so is the difference between a search
          // that did not happen and one the reader believes happened.
          if (!searcher) yield { type: 'notice', notice: 'web_search_unavailable' }
        }
      }
      const selected = await this.recallMemories(userMessage?.content ?? message)
      const memories = this.memoryHistory.promptMemories(selected, memoryTokenBudget(contextTokens))
      const history = await this.contextHistory(conversationId)
      // An Agent that keeps only a window of turns says so once here, before the context budget walks the
      // whole thread: the model then sees exactly the recent part its editor promised.
      const recentHistory = project?.keepRecentMessages
        ? history.slice(-project.keepRecentMessages)
        : history
      // The row being resumed was taken out of the table so it can be written back whole; its words are
      // still what the model needs to go on from, so they are put back as the newest turn.
      if (this.continueFrom) {
        history.push({
          role: 'assistant',
          content: this.continueFrom.content,
          createdAt: this.continueFrom.createdAt,
          id: this.continueFrom.id,
        })
      }
      // A threshold the reader chose is checked before the window is built, not after it overflows: the
      // point of compacting early is to keep a long thread's request small, and waiting for the ceiling
      // would spend the very tokens the setting exists to save.
      let promptSummary: string | null = conversation.summary ?? null
      let promptSummaryUpto = conversation.summaryUpto ?? null
      const autoLimit = project?.contextCustom
        ? project.autoCompactMode === 'absolute'
          ? project.autoCompactTokens
          : project.autoCompactMode === 'ratio'
            ? Math.floor(contextTokens * project.autoCompactRatio)
            : null
        : this.settings.autoCompactMode === 'absolute'
          ? this.settings.autoCompactTokens
          : this.settings.autoCompactMode === 'ratio'
            ? Math.floor(contextTokens * this.settings.autoCompactRatio)
            : null
      if (autoLimit !== null) {
        const historyTokens = recentHistory.reduce(
          (total, entry) => total + estimateTokens(entry.content) + (entry.calls ?? []).reduce((sum, call) => sum + estimateTokens(call.result), 0),
          0,
        )
        if (historyTokens > autoLimit && recentHistory.length > 6) {
          const rolled = await this.summarize(conversationId, promptSummary, recentHistory.slice(0, -6))
          if (rolled) {
            promptSummary = rolled.summary
            promptSummaryUpto = rolled.upto
          }
        }
      }
      const context = await this.contextLabels()
      const projectSkills = await this.projectSkills()
      const projectInstructionsFile = await this.projectInstructionsFile()
      const projectInstructions = [project?.instructions, projectInstructionsFile].filter(Boolean).join('\n\n')
      const prompt = buildPromptParts({
        agentName: this.settings.agentName,
        language: this.settings.language,
        timezone: this.settings.timezone,
        localTime: describeLocalTime(new Date(), this.settings.timezone),
        timeAware: project?.timeAware !== false,
        autoMemory: this.settings.autoMemory,
        memories,
        conversationSummary: promptSummary,
        noteScope: this.settings.noteScope,
        noteScopeLabels: await this.scopeLabels(),
        noteTagLabels: this.scopeTagLabels(),
        pinnedNotes: await this.pinnedNotes(),
        turnTools: this.turnTools,
        openNote: project?.focusSync === false ? null : context.openNote,
        browsingFolder: context.browsingFolder,
        artifact: this.artifactPromptContext(),
        project: projectInstructions ? { name: project?.name ?? '', instructions: projectInstructions } : null,
        skills: projectSkills,
        continuing: this.continueFrom !== null,
        // A thread's instruction is the reader's voice too, appended after the account's standing
        // rules. It rides in the same field rather than becoming a second system message that would
        // change the prompt shape for every other thread.
        customInstructions: [this.settings.customInstructions, this.conversationSettings.systemPrompt]
          .filter(Boolean).join('\n\n'),
      })
      // The standing half stays the system message, so the tool block and the rules in front of it are the
      // same bytes on every request and a cache can keep them. Everything that describes this one turn —
      // the clock, the pins, the open note, the memories, the summary, the page — rides as a tail block on
      // the turn's own message instead. The page block is already bounded, and an absent page adds nothing.
      system = prompt.system
      const turnContext = [prompt.turnContext, this.contextPage ? renderAssistantPageContext(this.contextPage) : '']
        .filter(Boolean)
        .join('\n\n')
      // Built here rather than after the window so the schemas can be paid for before the history is
      // budgeted: on the wire they are a block of the request like the system prompt, and a window that
      // measured only the words left the provider refusing a prompt that was over its own ceiling.
      const executor = new ToolExecutor(await this.toolContext(conversationId, generatedAttachments), { maxToolCalls: limits.maxToolCalls }, external.definitions)
      // Recomputed per step: a turn that loaded a schema has to see that tool in its very next request.
      const toolSchemas = (): ToolSchema[] => executor.available()
        // On a protocol that sends the vendor's own search tool, that one already carries this name, and a
        // request with two entries called `web_search` is a request the provider refuses outright. The
        // vendor's search is the better of the two wherever it exists, so the built-in one steps aside.
        .filter((definition) => !(this.webSearchNative && definition.name === WEB_SEARCH_TOOL_NAME))
        .map((definition) => ({
          name: definition.name,
          description: definition.description,
          // A remote tool's own JSON Schema, because this file has no FieldSpec list for it.
          parameters: external.schemas[definition.name] ?? parametersSchema(definition.fields),
        }))
      // The history is what is left once the prompt has paid for itself: the standing instructions, the
      // tools and their catalog, the answer the turn is going to write, and the results the steps after
      // this one read back into it.
      const historyBudget = historyBudgetFor({
        contextTokens,
        system,
        turnContext,
        tools: toolSchemas(),
        catalog: executor.catalogText(),
        outputCap,
      })
      let window = buildContextWindow(recentHistory, historyBudget, promptSummaryUpto)
      // Only now are the files read: the turns the budget dropped were never expanded at all.
      window = await this.hydrateWindow(window, model.vision, model.modalities, historyBudget, call.protocol)

      if (window.overflow.length >= SUMMARIZE_THRESHOLD) {
        const rolled = await this.summarize(conversationId, promptSummary, window.overflow)
        if (rolled) {
          // The mark is the row the roll-up ends on, named rather than timed: the newest rows of this turn
          // can share its millisecond, and a cutoff that compares times alone would drop them — including
          // the question being answered.
          window = buildContextWindow(recentHistory, historyBudget, rolled.upto, rolled.uptoId)
          window = await this.hydrateWindow(window, model.vision, model.modalities, historyBudget, call.protocol)
        } else {
          // The roll-up did not happen and nothing else about the turn says so: the answer arrives as
          // though the whole thread stood behind it. Said here, once, rather than left to a log line.
          yield { type: 'error', code: 'summary_unavailable', message: SUMMARY_UNAVAILABLE }
        }
      }

      yield { type: 'stage', stage: 'generating' }
      // A server the reader added that will not answer is their business, not a silent absence: without
      // this the tool list just looks shorter than it should be.
      for (const problem of external.problems) {
        yield { type: 'mcp_problem', server: problem.label, error: problem.error }
      }
      turns = window.messages.map((entry) => ({
        role: entry.role,
        content: entry.content,
        calls: entry.calls,
        images: entry.images,
        audio: entry.audio,
      }))
      // The turn's changing context rides on its own last user message. Its base content is kept aside so
      // each step repaints the same message rather than stacking the block once per step; the catalog of
      // not-yet-loaded tools is painted with it because it shrinks as schemas load, and a change at the end
      // of the messages is a far smaller cache miss than one inside the system message.
      let contextIndex = turns.reduce((found, entry, index) => (entry.role === 'user' ? index : found), -1)
      if (contextIndex < 0) {
        // A turn with no user message of its own (a continued answer) still has to carry the block.
        turns.push({ role: 'user', content: '' })
        contextIndex = turns.length - 1
      }
      const baseTurnContent = turns[contextIndex]!.content
      const paintTurnContext = (catalog: string): void => {
        const block = [turnContext, catalog].filter(Boolean).join('\n\n')
        if (!block) return
        turns[contextIndex] = { ...turns[contextIndex]!, content: [baseTurnContent, block].filter(Boolean).join('\n\n') }
      }
      // The catalog the last step painted, so the accounting below reads the same text the request sent
      // rather than building the 128-line list a second time.
      let lastCatalog = ''
      // Which ceiling ended the turn, when the model was cut off rather than finished. Named in the notice
      // the row is filed with, because "it stopped" and "it ran out of room to keep going" are different
      // things for the reader to act on.
      let ceiling: string | null = null
      let steps = 0
      // A step is one request; an Agent that allows N tool rounds therefore allows N + 1 requests (the
      // final answer). Zero/absent is the account's own bound, which is a tool-call budget rather than a
      // request count.
      const maxSteps = project?.maxToolRounds ? project.maxToolRounds + 1 : Number.POSITIVE_INFINITY

      for (;;) {
        steps++
        if (steps > maxSteps) break
        // A turn that walks several steps outlives the lease it was claimed with, and the row is also how
        // an explicit Stop reaches this generator after the reader disconnects without ending the run.
        if (!(await this.holdLease(conversationId))) throw new AbortError()
        const calls: ToolCallRecord[] = []
        // The catalog names what disclosure left out, and it shrinks as the turn loads schemas; the tools
        // list is rebuilt with it so a loaded schema is callable on the step that follows the load.
        const schemas = toolSchemas()
        const catalog = executor.catalogText()
        lastCatalog = catalog
        paintTurnContext(catalog)
        // Judged per step and only the last step's verdict is kept: a step cut off mid-tool-call is
        // repaired by the step after it, while a cut-off *answer* is what must not be filed as whole.
        this.turnTruncated = false
        this.turnBlocked = null
        // The first step is where a model may be swapped for one further down the chain; every step after
        // it is answered by whichever model got through, so a reply never changes voice halfway.
        const candidates = steps === 1 ? chain : [served.current]
        if (this.settings.llmDebug) {
          // Shape only: a debug line that carried the prompt would be the reader's note in a log. The
          // effective numbers are what proves a saved assistant knob reached the request rather than only
          // the form.
          const extra = { ...customParamBody(served.current.model.customParams), ...(project ? customParamBody(project.customParams) : {}) }
          console.info('[inkstone] assistant request', {
            model: served.current.model.model,
            protocol: served.current.call.protocol,
            steps,
            turns: turns.length,
            tools: schemas.length,
            systemChars: system.length,
            tailChars: turnContext.length + catalog.length,
            pageContext: this.contextPage ? `${this.contextPage.surface}:${this.contextPage.label}` : null,
            temperature: this.conversationSettings.temperature ?? project?.temperature ?? served.current.model.temperature,
            topP: this.conversationSettings.topP ?? project?.topP ?? served.current.model.topP,
            maxOutputTokens: capFor(served.current),
            transport: project?.stream === false && schemas.length === 0 ? 'once' : 'stream',
            compactLimit: autoLimit,
            extraKeys: Object.keys(extra),
          })
        }
        for await (const event of this.stepWithFailover(candidates, served, (entry, apiKey, signal) => ({
          baseUrl: entry.call.baseUrl,
          apiKey,
          model: entry.model.model,
          system,
          turns,
          // A model that invents tool calls is silenced by not sending the schemas at all, which is the
          // same door a turn asked to answer without tools, and a model switched off for tools, both go
          // through.
          tools: entry.model.supportsTools && !this.toolsRefused(entry) ? schemas : [],
          webSearch: this.webSearchNative,
          maxOutputTokens: capFor(entry),
          temperature: this.conversationSettings.temperature ?? project?.temperature ?? entry.model.temperature,
          topP: this.conversationSettings.topP ?? project?.topP ?? entry.model.topP,
          extraBody: { ...customParamBody(entry.model.customParams), ...(project ? customParamBody(project.customParams) : {}) },
          reasoning: entry.model.reasoning,
          reasoningDialect: entry.call.reasoningDialect,
          retry: this.retryFor(entry.provider, entry.model.model),
          signal,
        }), calls, usage, project?.stream === false && schemas.length === 0)) {
          if (event.type === 'text') {
            text += event.delta ?? ''
            // Everything the reader on this wire has been shown, filed steps and the step in hand. Carried
            // to the next `holdLease` rather than written here: this runs per token.
            this.leaseDraft = answer + text
          }
          if (event.type === 'reasoning') reasoning += event.delta ?? ''
          // Renew only when enough new answer text has accumulated and the time budget allows it. Reasoning
          // and tool frames do not change the recoverable draft, so they must not spend a write on their own.
          const draft = this.leaseDraft ?? ''
          const now = Date.now()
          if (now - this.lastLeaseWriteAt >= LEASE_RENEW_INTERVAL_MS
            && draft.length - this.lastLeaseDraft.length >= LEASE_RENEW_MIN_CHARS
            && !(await this.holdLease(conversationId))) throw new AbortError()
          yield event
        }
        if (this.leaseDraft !== null && this.leaseDraft !== this.lastLeaseDraft
          && !(await this.holdLease(conversationId))) throw new AbortError()
        // Everything below is about the model that actually answered, which a failover may have moved.
        model = served.current.model
        provider = served.current.provider
        call = served.current.call
        modelLabel = model.label
        outputCap = capFor(served.current)
        // The step's words go into the answer before anything can end the turn. A step that asked for no
        // tool is the one that wrote the answer, and it ends the turn right here — accumulating after this
        // point filed every plain reply as empty, which is what the reader saw as a finished turn with no
        // answer in it, and the model read back as its own last words on the next question.
        answer += text
        stepWordsFiled = true
        // A turn asked to answer without tools runs nothing the model invents, and neither does a model the
        // reader switched off for tools — the same refusal, named for whichever of the two said no. The
        // call is filed as refused rather than dropped: a row that shows no tool and no source and says
        // nothing about why leaves the reader reading a silent answer as an unpersuasive one, and the
        // turn's own answer already did whatever this second model was reaching for.
        if (this.toolsRefused(served.current) && calls.length) {
          const refusal = this.turnNoTools
            ? 'This turn was asked to answer without tools, so the call never ran.'
            : 'This model is switched off for tools, so the call never ran.'
          for (const call of calls.splice(0)) {
            const refused: ToolActivity = {
              id: call.id,
              name: call.name,
              status: 'error',
              args: toolPayloadText(call.args),
              error: refusal,
            }
            tools.push(refused)
            yield { type: 'tool', tool: { ...refused } }
          }
          break
        }
        if (!calls.length) break
        yield* this.runCalls(executor, calls, tools, stopped)
        turns.push({ role: 'assistant', content: text, calls })
        text = ''
        stepWordsFiled = false
        if (steps >= limits.maxAgentSteps || executor.budgetExhausted()) {
          // Reaching here means the model asked for another tool and there is no allowance left to run it.
          // That is a ceiling, not the model deciding it had finished, and the words above are the middle
          // of a working turn — so they are filed as one, which is what also makes them continuable.
          ceiling = steps >= limits.maxAgentSteps
            ? `the ${limits.maxAgentSteps}-step limit for one turn`
            : `the tool-call limit of ${limits.maxToolCalls} for one turn`
          break
        }
        if (!(await this.reserve(1, limits.maxRequestsPerDay, { providerId: provider.id, providerLabel: provider.label }, model.label))) {
          yield { type: 'error', code: 'rate_limited', message: 'The daily assistant request limit was reached during this turn.' }
          break
        }
      }

      if (!usage.inputTokens && !usage.outputTokens) {
        const estimate = estimateTurnUsage(system, turns, answer)
        usage.inputTokens = estimate.inputTokens
        usage.outputTokens = estimate.outputTokens
      }
      // The label travels with the counters so the day's models can be told apart: a reader with two
      // providers has two prices, and one total cannot be split after the fact. The provider rides along
      // too, so the same counters can be read back per key.
      await chargeUsage({ inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cachedInputTokens: usage.cachedInputTokens, toolCalls: executor.callCount })
      if (stopped()) {
        yield { type: 'done', finalMessage: await finish('cancelled', null, usage) }
        return
      }
      // A turn the model never finished, or never started, is an error with a reason rather than an
      // answer: storing the apology as the content made the model read it back as its own last words,
      // and filed a fragment as if the model had chosen to stop there.
      let outcome: AssistantMessage['status'] = 'complete'
      let failure: string | null = null
      // Which of the two ceilings answered for this turn, so the notice sends the reader to that field.
      const capAdvice = model.maxOutputTokens === null ? RAISE_ACCOUNT_OUTPUT_CAP : RAISE_OUTPUT_CAP
      if (this.turnBlocked) {
        outcome = 'error'
        // A stop the provider chose under its own rules is not a finished answer, and filing it as one is
        // how a refusal gets read back as the model's reply. Filed the way a cut-off answer is: the words
        // that did arrive stay, the notice says why they stop, and the reader can ask for the rest.
        failure = this.turnBlocked === 'refusal' ? TURN_REFUSED : TURN_FILTERED
      } else if (this.turnTruncated) {
        outcome = 'error'
        // The cap is a number the reader set somewhere, so it is named; a turn that stops mid-sentence and
        // says nothing leaves them guessing whether the model was finished or merely out of room.
        failure = answer.trim()
          ? `The model was cut off at its ${outputCap}-token output limit, so the answer above stops where it does. ${capAdvice}`
          : `The model spent the whole ${outputCap}-token output allowance thinking and never wrote an answer. ${capAdvice}`
      } else if (ceiling) {
        outcome = 'error'
        // Same shape as the two above: the words the reader watched arrive stay, and what stopped them is
        // said, so a turn that ran out of allowance is not mistaken for one that ran out of things to say.
        failure = answer.trim()
          ? `The assistant stopped at ${ceiling} while it was still working, so the answer above stops where it does. Ask again to carry on from here.`
          : `The assistant stopped at ${ceiling} while it was still working, and left no answer written to carry on from. Ask it again.`
      } else if (!answer.trim()) {
        outcome = 'error'
        if (tools.some((tool) => tool.status === 'success')) {
          // The tools ran and then the model said nothing. An invented "Done." was a sentence the model
          // never wrote, read back by the next turn as its own closing words and by the reader as an
          // answer; what is true is that the work happened without a report of it.
          failure = 'The assistant ran its tools, but the model wrote no answer afterwards. Try asking again.'
        } else {
          // A model that thought and then stopped writes no answer at all, and the trace is the only
          // evidence of why. Telling the reader to check the model or the key sends them to a setting that
          // was never the problem, so the trace is named and the same advice is offered.
          failure = reasoning.trim()
            ? `The model wrote only its thinking and no answer. ${capAdvice}`
            : 'I could not produce an answer this time. Try rephrasing, or check the model in Assistant settings.'
        }
      }
      const contextBreakdown = {
        system: estimateTokens(system) + estimateTokens(turnContext),
        tools: toolSchemas().reduce((total, schema) => total + estimateTokens(JSON.stringify(schema)), 0)
          + estimateTokens(lastCatalog),
        rules: estimateTokens([this.settings.customInstructions, projectInstructions].filter(Boolean).join('\n')),
        skills: projectSkills.reduce((total, skill) => total + estimateTokens(`${skill.title}\n${skill.content}`), 0),
        memory: estimateTokens(JSON.stringify(memories)),
        conversation: turns.reduce((total, turn) => total + estimateTokens(turn.content ?? '') + (turn.calls?.length ? estimateTokens(JSON.stringify(turn.calls)) : 0), 0),
        reasoning: estimateTokens(reasoning),
      }
      await this.finishAttemptLog(usage)
      yield { type: 'usage', usage: usage.cachedInputTokens ? usage : { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens }, contextBreakdown }
      // Read the signal again here: every `yield` above hands control back to the response writer, and
      // a reader who stopped the turn in the meantime must not have their half answer filed as whole.
      const finalMessage = await finish(stopped() ? 'cancelled' : outcome, failure, usage)
      yield { type: 'done', finalMessage }
      // Every kept answer that finished whole gets one cheap call to the model that just answered, asking
      // what the reader would want to ask next — and, on the turn that made the thread, what the thread is
      // called. Best-effort and self-contained: it can neither throw into the turn's `catch` nor leave the
      // reader with a title the model never gave. When it yields nothing (no budget, a dead call, an answer
      // that is not JSON), the derived title stands and the answer shows no chips, which is the honest
      // reading rather than a rename that did not happen.
      if (!input.ephemeral && finalMessage.status === 'complete') {
        const named = await this.nameThreadAndSuggest({
          conversationId,
          messageId: assistantId,
          question: message,
          answer,
          modelId: model.id,
          // Only the turn that made the conversation may name it: a later turn has no claim on a title the
          // reader may have chosen since, and the thread's own list would change under them.
          wantTitle: wasNewConversation,
          derivedTitle: conversation.title,
          signal: input.signal,
        })
        // Either half is worth a frame: a pass that offered follow-ups but named nothing — a blank title, or
        // a thread the reader renamed while the answer was being written, which this code deliberately does
        // not step on — still has chips to put under the answer. The id rides along because the row they
        // belong to is the row the reader is looking at, and the frame is what lets the transcript put them
        // there without reading the thread back.
        if (named) {
          yield {
            type: 'title',
            conversationId,
            assistantMessageId: assistantId,
            ...(named.title ? { title: named.title } : {}),
            ...(named.suggestions.length ? { suggestions: named.suggestions } : {}),
          }
        }
      }
    } catch (error) {
      // A stop stops the turn, not the record of it: the words the reader already watched arrive are
      // the half answer they chose to keep, so they are merged before the row is filed. Without this
      // a cancelled row was stored empty while the transcript on screen still showed the text.
      const cancelled = error instanceof AbortError || stopped()
      if (cancelled && !stepWordsFiled) answer += text
      // What this turn spent, however it ended. A stream that died before it priced itself is estimated —
      // an estimate is nearer the truth than the nothing that used to be filed here — but only when there
      // are words to estimate from: a turn the provider refused at the door (a spent key, a downed host)
      // was never served at all, and pricing its prompt would charge the reader for tokens no vendor sold.
      const spent = (usage.inputTokens || usage.outputTokens || !answer.trim())
        ? usage
        : estimateTurnUsage(system, turns, answer)
      if (cancelled) {
        await chargeUsage(spent)
        yield { type: 'done', finalMessage: await finish('cancelled', null, spent) }
        return
      }
      await chargeUsage({ ...spent, errors: 1 })
      const reason = describeUpstreamFailure(error)
      yield { type: 'error', code: errorCode(error), message: reason }
      yield { type: 'done', finalMessage: await finish('error', reason, spent) }
    }
  }

  /**
   * File one page this turn leaned on, first-found first-kept.
   *
   * Neither the number of citations nor the length of one is the runner's choice — a vendor names what it
   * names, and some name a chunk per paragraph — while the list is written onto the answer row and carried
   * every time the thread opens. So it is bounded where it is collected, at the same bounds the row is read
   * back under, and the pages that came first are the ones the answer was actually built on.
   */
  collectSource(source: AssistantSource): void {
    if (this.turnSources.size >= MAX_TURN_SOURCES) return
    const url = source.url.slice(0, MAX_SOURCE_URL_CHARS)
    if (!url || this.turnSources.has(url)) return
    this.turnSources.set(url, { ...source, url })
  }

  /**
   * One model call.
   *
   * Text and reasoning are yielded straight through so the reader watches the answer arrive, while the
   * calls are collected into the array the caller inspects afterwards — a tool call cannot be run in
   * the middle of its own stream, because the arguments are still arriving.
   */
  async *step(
    protocol: AssistantProtocol,
    request: UpstreamRequest,
    calls: ToolCallRecord[],
    usage: { inputTokens: number, outputTokens: number, cachedInputTokens: number },
  ): AsyncGenerator<ChatStreamEvent> {
    for await (const event of streamUpstream(protocol, request)) {
      if (event.type === 'text') {
        yield { type: 'text', delta: event.delta }
        continue
      }
      if (event.type === 'reasoning') {
        yield { type: 'reasoning', delta: event.delta }
        continue
      }
      if (event.type === 'usage') {
        // A provider reports the running total for the message it is talking about, and plenty of relays
        // repeat that total on every chunk: added up, one step would be charged once per frame. The pair
        // this step last claimed is what it spent, and the turn's total stays a sum — every step sends its
        // own prompt again, and each of those is real spend.
        usage.inputTokens = Math.max(usage.inputTokens, event.inputTokens)
        usage.outputTokens = Math.max(usage.outputTokens, event.outputTokens)
        usage.cachedInputTokens = Math.max(usage.cachedInputTokens, event.cachedInputTokens ?? 0)
        continue
      }
      // The cap signal is the runner's own business: the client has no event for it, and what the
      // reader needs to know arrives as the notice on the stored turn.
      if (event.type === 'truncated') {
        this.turnTruncated = true
        continue
      }
      // The same for a stop the provider chose: the wire names it, the stored row says why.
      if (event.type === 'stop-reason') {
        this.turnBlocked = event.reason
        continue
      }
      // What a search found. Collected as it arrives rather than at the end because the vendor reports
      // it beside the text it feeds; Gemini repeats its whole list on every frame, so the same page
      // would otherwise be listed a dozen times.
      if (event.type === 'sources') {
        for (const source of event.sources) this.collectSource(source)
        continue
      }
      calls.push({
        id: event.id,
        name: event.name,
        args: event.args,
        result: '',
        error: false,
        ...(event.signature ? { signature: event.signature.slice(0, MAX_TOOL_SIGNATURE_CHARS) } : {}),
      })
    }
  }

  /**
   * One step, walked down the chain until a model answers it.
   *
   * A model that cannot be reached at all — the vendor has retired it, the service is down, the account's
   * keys are all spent — is the case the reader's fallback exists for, and the next candidate is tried. The
   * two things that stop that are the ones that would make it dishonest: a failure *after* words have been
   * streamed, which cannot be taken back, and a failure that is about the request itself, which the next
   * model would refuse just as flatly.
   *
   * What a failed attempt produced is rolled back with it. A trace, a set of search results, a truncation
   * flag or a stop reason left behind by an attempt that never answered would be attributed to the model
   * that did, and the turn would report a cap it was never cut off at.
   */
  async *stepWithFailover(
    candidates: readonly ResolvedCall[],
    served: { current: ResolvedCall },
    requestFor: (entry: ResolvedCall, apiKey: string, signal: AbortSignal) => UpstreamRequest,
    calls: ToolCallRecord[],
    usage: { inputTokens: number, outputTokens: number, cachedInputTokens: number },
    preferOnce = false,
  ): AsyncGenerator<ChatStreamEvent> {
    let failure: unknown = null
    for (const entry of candidates) {
      const sourcesBefore = new Set(this.turnSources.keys())
      const truncatedBefore = this.turnTruncated
      const blockedBefore = this.turnBlocked
      let spoke = false
      // One recovery attempt per entry, and only before a word has been streamed: a failed request that
      // already showed text cannot be taken back, so the reader is not shown two versions of the same
      // answer. The retry is still a stream; only a third failure after both streams timed out falls
      // back to the wire's non-streaming shape, if the reader allowed recovery.
      for (let attempt = 1; attempt <= (this.settings.autoRecover ? 2 : 1); attempt++) {
        // Per-attempt, not per-entry: a retry must not inherit the calls or tokens a timed-out attempt
        // had already collected before it failed.
        const attemptCalls: ToolCallRecord[] = []
        const attemptUsage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 }
        const timed = this.attemptSignal()
        try {
          const apiKey = await this.signKey(entry.provider, entry.model.model)
          // An Agent that turned streaming off answers a tool-less step in one request. A step with tools
          // stays streamed: the non-streaming door returns words, not the calls the loop exists to run.
          if (preferOnce) {
            const once = await fetchOnce(entry.call.protocol, requestFor(entry, apiKey, timed.signal))
            if (once.text.trim()) {
              usage.inputTokens += once.inputTokens
              usage.outputTokens += once.outputTokens
              usage.cachedInputTokens += once.cachedInputTokens ?? 0
              served.current = entry
              yield { type: 'text', delta: once.text }
              if (once.inputTokens || once.outputTokens) {
                yield { type: 'usage', usage: once.cachedInputTokens ? { inputTokens: once.inputTokens, outputTokens: once.outputTokens, cachedInputTokens: once.cachedInputTokens } : { inputTokens: once.inputTokens, outputTokens: once.outputTokens } }
              }
              return
            }
          }
          for await (const event of this.step(entry.call.protocol, requestFor(entry, apiKey, timed.signal), attemptCalls, attemptUsage)) {
            spoke = true
            yield event
          }
          // Only a call that got through is charged, and only its calls and counters are kept.
          usage.inputTokens += attemptUsage.inputTokens
          usage.outputTokens += attemptUsage.outputTokens
          usage.cachedInputTokens += attemptUsage.cachedInputTokens ?? 0
          calls.push(...attemptCalls)
          served.current = entry
          return
        } catch (error) {
          failure = error
          // A reader's stop is not a failure to retry; neither is a failure after words were shown.
          if (this.turnSignal?.aborted || spoke) throw error
          if (attempt === 2 && timed.timedOut() && this.settings.autoRecover) {
            this.rollbackAttempt(sourcesBefore, truncatedBefore, blockedBefore)
            try {
              const apiKey = await this.signKey(entry.provider, entry.model.model)
              const once = await fetchOnce(entry.call.protocol, requestFor(entry, apiKey, this.turnSignal ?? new AbortController().signal))
              if (once.text.trim()) {
                usage.inputTokens += once.inputTokens
                usage.outputTokens += once.outputTokens
                usage.cachedInputTokens += once.cachedInputTokens ?? 0
                served.current = entry
                yield { type: 'text', delta: once.text }
                if (once.inputTokens || once.outputTokens) {
                  yield { type: 'usage', usage: once.cachedInputTokens ? { inputTokens: once.inputTokens, outputTokens: once.outputTokens, cachedInputTokens: once.cachedInputTokens } : { inputTokens: once.inputTokens, outputTokens: once.outputTokens } }
                }
                return
              }
            } catch {
              // The non-streaming door failed too; the model's own failure is reported below.
            }
          }
          if (attempt === 1 && timed.timedOut() && this.settings.autoRecover) {
            // The recovery attempt is the next loop iteration; the rollback happens before it so a
            // trace or source list from the timed-out attempt cannot be attributed to the retry.
            this.rollbackAttempt(sourcesBefore, truncatedBefore, blockedBefore)
            continue
          }
          if (!worthAnotherModel(error)) throw error
          this.rollbackAttempt(sourcesBefore, truncatedBefore, blockedBefore)
          break
        } finally {
          timed.clear()
        }
      }
    }
    throw failure ?? new Error('No model in the fallback chain could answer.')
  }

  /**
   * One attempt's cancellation: the reader's own stop, plus the configured request timeout.
   *
   * The two are combined by hand rather than with `AbortSignal.any` because the timeout has to be
   * distinguishable from a stop: a stop is final, a timeout may be retried once.
   */
  attemptSignal(): { signal: AbortSignal, clear: () => void, timedOut: () => boolean } {
    const controller = new AbortController()
    let timedOut = false
    const onAbort = () => controller.abort(this.turnSignal?.reason)
    if (this.turnSignal?.aborted) onAbort()
    else this.turnSignal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error('The request timed out.'))
    }, this.settings.requestTimeoutMs)
    return {
      signal: controller.signal,
      clear: () => {
        clearTimeout(timer)
        this.turnSignal?.removeEventListener('abort', onAbort)
      },
      timedOut: () => timedOut,
    }
  }

  rollbackAttempt(sourcesBefore: Set<string>, truncatedBefore: boolean, blockedBefore: UpstreamStopReason | null): void {
    for (const url of this.turnSources.keys()) if (!sourcesBefore.has(url)) this.turnSources.delete(url)
    this.turnTruncated = truncatedBefore
    this.turnBlocked = blockedBefore
  }
}
