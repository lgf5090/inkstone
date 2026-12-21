import type { AssistantMemory } from '@shared/assistant'
import type { ResolvedModel } from './model-config'

import type { AssistantArtifact, AssistantConversationSettings, AssistantMessage, AssistantModelModality, AssistantPageContext, AssistantProtocol, AssistantSettings, AssistantSource, AssistantToolMode, ChatStreamEvent, Project, ToolActivity } from '@shared/assistant'
import { type AssistantTurnScope } from '@shared/assistant'
import { type AttachmentPayload } from './attachments'
import type { EmailAssistantContext } from '@shared/email/assistant-context'
import type { NavAssistantContext } from '@shared/nav/assistant-context'
import type { DatabaseAssistantContext } from '@shared/development/database/assistant-context'
import type { MusicAssistantContext } from '@shared/music/assistant-context'
import type { InknoteAssistantContext } from '@shared/inknote/assistant-context'
import type { TodoAssistantContext } from '@shared/todos/assistant-context'
import { promptCatalog } from '@shared/assistant-prompt'
import type { AssistantStore, MemoryScope, ProviderRow } from './store'
import { MemoryHistoryService, type ConflictJudge } from './memory-service'
import { AutomationService } from './automations'
import { type NoteScope } from './note-scope'
import { ToolExecutor } from './tools'
import { type ToolContext } from './tool-contract'
import { streamUpstream, type ToolCallRecord, type UpstreamRequest, type UpstreamRetry, type UpstreamStopReason } from './upstream'
import { loadModelAndProvider, modelEndpoint } from './model-config'
import { CONFLICT_JUDGE_DEADLINE_MS } from './assistant-runner-config'
import { parseVerdict } from './assistant-runner-helpers'
import type { ContextWindow } from './assistant-runner-helpers'
import type { HistoryEntry, ResolvedCall, RunnerDeps, TurnInput } from './assistant-runner-types'
export abstract class AssistantRunnerBase {

  protected readonly memoryHistory: MemoryHistoryService

  protected readonly automations: AutomationService

  protected scopePromise: Promise<NoteScope> | null = null

  protected turnTools: string[] = []

  /** Set when this turn was asked to answer without tools, which outranks every tool rule below it. */
  protected turnNoTools = false

  /** The model named on this turn's request, or null when the account's own rules choose. */
  protected turnModelId: string | null = null

  /** This conversation's overrides; empty for a thread that has none, which is every old row. */
  protected conversationSettings: AssistantConversationSettings = {}

  protected turnAllowedTools: readonly string[] | null = null

  protected turnIsSubagent = false

  protected readonly turnUntrustedContent = { seen: false }

  protected readonly turnAllowedUrls = new Set<string>()

  protected webSearchRequested = false

  protected webSearchNative = false

  /**
   * Whether this turn can be searched by the worker's own tool.
   *
   * Three states matter to the wire, not two: a vendor-side search (which carries the name `web_search`
   * itself on Anthropic), a first-party tool the reader configured, or neither. The last of these decides
   * both whether the tool is offered and whether the name is free to take.
   */
  protected webSearchFirstParty = false

  protected turnScopes: AssistantTurnScope[] = []

  /**
   * What this turn's answer was built on, by url, in the order it was found.
   *
   * Two kinds share the map: pages a web search named, and notes the note tools read. They are one list
   * because they are one thing to the reader — where the answer came from — and because a failover that
   * rolls back an attempt has to roll both back with it.
   */
  protected readonly turnSources = new Map<string, AssistantSource>()

  /** What the reader had on screen, held for the turn so the prompt and the scope agree. */
  protected contextNoteId: string | null = null

  protected contextFolderId: string | null = null

  protected contextSubscriptionId: string | null = null

  protected contextTodo: TodoAssistantContext | null = null

  protected contextEmail: EmailAssistantContext | null = null

  protected contextNav: NavAssistantContext | null = null

  protected contextDatabase: DatabaseAssistantContext | null = null

  protected contextMusic: MusicAssistantContext | null = null

  protected contextInknote: InknoteAssistantContext | null = null

  /** The generic screen this turn was asked beside; rendered into the system prompt, not the user turn. */
  protected contextPage: AssistantPageContext | null = null

  protected contextPromise: Promise<{ openNote: { id: string, title: string } | null, browsingFolder: string | null }> | null = null

  /** The draft the reader has open, read once after the conversation it must belong to is known. */
  protected contextArtifactId: string | null = null

  protected contextArtifact: AssistantArtifact | null = null

  /** Set with the conversation, before anything asks for the scope or the prompt. */
  protected conversationProjectId: string | null = null

  /** Set when a step's model call was cut off at the output cap instead of stopping by itself. */
  protected turnTruncated = false

  /** Set when a step's model call was stopped by a provider rule rather than by the model finishing. */
  protected turnBlocked: UpstreamStopReason | null = null

  /** Files already read for this turn, keyed by the ids and whether pictures travelled. */
  protected attachmentPayloads = new Map<string, AttachmentPayload>()

  /** Which row each key on the wire came from, so a refusal can be written onto the key that caused it. */
  protected signedKeyIds = new Map<string, string>()

  /** When each key was signed for the current attempt, so the log can carry a round-trip. */
  protected attemptStartedAt = new Map<string, number>()

  /** The pending log row of the attempt that answered, waiting for the token count the answer reports. */
  protected lastAttemptLog: Promise<string | null> | null = null

  /** The thread this turn belongs to, so every attempt of a retry chain can be read together. */
  protected logConversationId = ''

  /** 1-based position of the current attempt within this turn. */
  protected logAttemptNumber = 0

  /** The answer this turn resumes, when the reader pressed "continue" on a cut-off reply. */
  protected continueFrom: AssistantMessage | null = null

  /** The caller's cancellation, kept so each attempt can combine it with its own timeout. */
  protected turnSignal: AbortSignal | null = null

  /** The note the reader had open when the thread began, recorded on the conversation it makes. */
  protected originNoteId: string | null = null

  /** The lease this turn is running under: the caller's, or one this turn took for a new conversation. */
  protected runToken: number | null = null

  /**
   * What this turn has written so far, as the lease row should carry it.
   *
   * Only the turn's own answer, not the steps' thinking or a tool's output: the one question the row exists
   * to answer is what the reader would want back if this isolate did not reach `finish`. It is kept on the
   * instance rather than passed in because the renewal that carries it happens at two sites in the streaming
   * loop and one before a step starts, and all three go through `holdLease`.
   */
  protected leaseDraft: string | null = null

  protected lastLeaseWriteAt = 0

  protected lastLeaseDraft = ''

  constructor(protected readonly deps: RunnerDeps) {
    this.automations = new AutomationService(deps.store, deps.settings)
    this.memoryHistory = new MemoryHistoryService(
      deps.store,
      { judge: deps.settings.aiConflictCheck ? this.judgeConflict : undefined },
      deps.settings.conflictReview,
    )
  }

  /**
   * The conversation's project, resolved once per turn.
   *
   * Its brief rides in the prompt and its folders narrow what the note tools may read — the narrow
   * direction only, because a project is the reader telling the assistant what this work is about, not a
   * second permission. When the two scopes do not overlap the project's is dropped rather than left as a
   * set with nothing in it, which would make every tool answer "not found" for a reason the reader
   * cannot see.
   *
   * Its named pages go the other way, through `noteIds`: naming one is an addition to what the turn may
   * read, not a folder to filter by, and it is the same channel the reader's own chip and open page use.
   * A project that says nothing at all — no brief, no folder, no page — contributes nothing and reads as
   * absent rather than as an empty selection.
   */
  protected projectPromise: Promise<{
    name: string
    instructions: string
    scopeIds: string[]
    excludeIds: string[]
    pinIds: string[]
    modelId: string | null
    tools: string[]
    toolsLimited: boolean
    toolOverrides: Record<string, AssistantToolMode>
    skillIds: string[]
    temperature: number | null
    topP: number | null
    maxOutputTokens: number | null
    stream: boolean
    maxToolRounds: number | null
    keepRecentMessages: number | null
    contextCustom: boolean
    autoCompactMode: AssistantSettings['autoCompactMode']
    autoCompactTokens: number
    autoCompactRatio: number
    customParams: Project['customParams']
    mcpMode: Project['mcpMode']
    mcpServerIds: string[]
    knowledgeBaseIds: string[]
    focusSync: boolean
    timeAware: boolean
    readProjectInstructions: boolean
  } | null> | null = null

  /**
   * The saved skills this Agent carries, as prompt text.
   *
   * A skill is the reader's own words plus an arrangement; the arrangement (tools, folders, model) is
   * applied by the composer, and the words are what belong in the standing prompt. The total is capped
   * so an Agent with a dozen long skills does not spend the whole window before the question is read.
   */
  protected projectSkillsPromise: Promise<Array<{ title: string, content: string }>> | null = null

  /**
   * A root `AGENTS.md` / `CLAUDE.md` note, when the Agent asked to read project instructions.
   *
   * This deployment has no filesystem; the project convention is carried by a root note instead. Only the
   * exact root title is read, never a folder search, so enabling the switch cannot quietly pull an
   * unrelated note with the same name into every prompt.
   */
  protected projectInstructionsPromise: Promise<string | null> | null = null

  /**
   * The notes pinned to this turn, read back from the vault rather than from the request.
   *
   * The client sends ids, and the titles are this vault's — a caller that supplied its own title would
   * be writing a line of the system prompt, which is the same reason folders are resolved here. A note
   * that has been deleted since the chip was added is dropped instead of named: the prompt must not
   * point at something the reader can no longer read.
   */
  protected pinnedNotesPromise: Promise<Array<{ id: string, title: string }>> | null = null

  /**
   * The key this reader stored for the web-search engine the settings name, resolved once per turn.
   *
   * Two doors ask the same question — whether the built-in search tool may be offered at all, and what it
   * signs its request with — and an engine's key must not be read twice from the vault in one turn, both
   * because the second read is a duplicate round trip and because the two answers could then disagree
   * about whether the reader has a key at all. An engine that needs no key never reaches the database.
   */
  protected searchKeyPromise: Promise<string | null> | null = null

  protected judgeConflict: ConflictJudge = async (older, newer) => {
    const resolved = await loadModelAndProvider(this.store, this.settings)
    if (!resolved.model || !resolved.provider) return null
    const call = modelEndpoint(resolved.model, resolved.provider)
    if (!(await this.reserve(1, this.settings.limits.maxRequestsPerDay))) return null
    const catalog = promptCatalog(this.settings.language)
    const signal = AbortSignal.timeout(CONFLICT_JUDGE_DEADLINE_MS)
    let text = ''
    try {
      for await (const event of streamUpstream(call.protocol, {
        baseUrl: call.baseUrl,
        apiKey: await this.signKey(resolved.provider, resolved.model.model),
        model: resolved.model.model,
        system: catalog.conflict_system,
        turns: [{
          role: 'user',
          content: catalog.conflict_user
            .replace('{older}', JSON.stringify(older.slice(0, 500)))
            .replace('{newer}', JSON.stringify(newer.slice(0, 500))),
        }],
        tools: [],
        maxOutputTokens: 600,
        temperature: 0,
        // The judgement is read as an object, so the wire is asked for one. It is an ask and not a
        // guarantee — plenty of relays drop the field, and Anthropic has none — which is why `parseVerdict`
        // below still takes the object out of prose rather than trusting the answer to be bare JSON.
        // The prompt is also the half that makes the ask safe: a server that honours `json_object` refuses
        // one whose messages never mention JSON, and both language catalogs say "Reply with JSON only".
        structured: true,
        reasoning: 'off',
        reasoningDialect: call.reasoningDialect,
        retry: this.retryFor(resolved.provider, resolved.model.model),
        signal,
      })) {
        if (event.type === 'text') text += event.delta
      }
    } catch {
      // Best-effort, and metered rather than silent: the judgement is an extra opinion on two paragraphs
      // the writer's own rule already has a way to handle, so a dead summariser model must not fail the
      // write the reader asked for. The count is what makes the absence visible on the cost screen, and
      // `null` is the answer "no opinion", which is what the caller was built to take.
      await this.store.incrementUsage({ errors: 1 })
      return null
    }
    return parseVerdict(text)
  }
  abstract toolsRefused(entry: ResolvedCall): boolean;
  abstract get store(): AssistantStore;
  abstract get settings(): AssistantSettings;
  abstract chat(input: TurnInput): AsyncGenerator<ChatStreamEvent>;
  abstract collectSource(source: AssistantSource): void;
  abstract step(protocol: AssistantProtocol, request: UpstreamRequest, calls: ToolCallRecord[], usage: { inputTokens: number, outputTokens: number, cachedInputTokens: number }): AsyncGenerator<ChatStreamEvent>;
  abstract stepWithFailover(candidates: readonly ResolvedCall[], served: { current: ResolvedCall }, requestFor: (entry: ResolvedCall, apiKey: string, signal: AbortSignal) => UpstreamRequest, calls: ToolCallRecord[], usage: { inputTokens: number, outputTokens: number, cachedInputTokens: number }, preferOnce?: boolean): AsyncGenerator<ChatStreamEvent>;
  abstract attemptSignal(): { signal: AbortSignal, clear: () => void, timedOut: () => boolean };
  abstract rollbackAttempt(sourcesBefore: Set<string>, truncatedBefore: boolean, blockedBefore: UpstreamStopReason | null): void;
  abstract runCalls(executor: ToolExecutor, calls: ToolCallRecord[], tools: ToolActivity[], stopped: () => boolean): AsyncGenerator<ChatStreamEvent>;
  abstract modelChain(primary: ResolvedCall): Promise<ResolvedCall[]>;
  abstract signKey(provider: ProviderRow, model?: string, refused?: ReadonlySet<string>): Promise<string>;
  abstract elapsedFor(apiKey: string): number | null;
  abstract logAttempt(entry: {
    provider: ProviderRow, model?: string, apiKey: string, keyId: string, ok: boolean,
    httpStatus?: number | null, errorKind?: string | null, errorMessage?: string | null,
    latencyMs?: number | null, request?: UpstreamRequest,
  }): Promise<string | null>;
  abstract describeRequest(request?: UpstreamRequest): string | null;
  abstract finishAttemptLog(usage: {
    inputTokens: number, outputTokens: number, cachedInputTokens?: number,
  }): Promise<void>;
  abstract retryFor(provider: ProviderRow, model?: string): UpstreamRetry;
  abstract holdLease(conversationId: string): Promise<boolean>;
  abstract reserve(count: number, maxPerDay: number, keyRef?: { providerId: string, providerLabel: string }, modelLabel?: string): Promise<boolean>;
  abstract summarize(conversationId: string, previous: string | null, overflow: HistoryEntry[]): Promise<{ upto: number, uptoId?: string, summary: string } | null>;
  abstract nameThreadAndSuggest(args: {
    conversationId: string
    messageId: string
    question: string
    answer: string
    /** The model that answered the turn; the extra call travels on the same one and the same bill. */
    modelId: string
    /** Whether this turn made the conversation, and therefore whether it may name it. */
    wantTitle: boolean
    derivedTitle: string
    signal: AbortSignal
  }): Promise<{ title: string | null, suggestions: string[] } | null>;
  abstract resolveModel(input: TurnInput): Promise<ResolvedModel>;
  abstract contextHistory(conversationId: string): Promise<HistoryEntry[]>;
  abstract hydrateWindow(window: ContextWindow, vision: boolean, modalities: readonly AssistantModelModality[], budget: number, protocol: AssistantProtocol): Promise<ContextWindow>;
  abstract get memoryScope(): MemoryScope;
  abstract recallMemories(query: string): Promise<Awaited<ReturnType<AssistantStore['searchMemories']>>>;
  abstract fusedMemoryRecall(query: string, past: boolean): Promise<AssistantMemory[]>;
  abstract noteScope(): Promise<NoteScope>;
  abstract project(): Promise<{ name: string; instructions: string; scopeIds: string[]; excludeIds: string[]; pinIds: string[]; modelId: string | null; tools: string[]; toolsLimited: boolean; toolOverrides: Record<string, AssistantToolMode>; skillIds: string[]; temperature: number | null; topP: number | null; maxOutputTokens: number | null; stream: boolean; maxToolRounds: number | null; keepRecentMessages: number | null; contextCustom: boolean; autoCompactMode: AssistantSettings["autoCompactMode"]; autoCompactTokens: number; autoCompactRatio: number; customParams: Project["customParams"]; mcpMode: Project["mcpMode"]; mcpServerIds: string[]; knowledgeBaseIds: string[]; focusSync: boolean; timeAware: boolean; readProjectInstructions: boolean; } | null>;
  abstract projectSkills(): Promise<{ title: string; content: string; }[]>;
  abstract projectInstructionsFile(): Promise<string | null>;
  abstract artifactPromptContext(): { title: string, version: number, content: string, truncated: boolean } | null;
  abstract contextLabels(): Promise<{ openNote: { id: string; title: string; } | null; browsingFolder: string | null; }>;
  abstract scopeTagLabels(): string[];
  abstract pinnedNotes(): Promise<Array<{ id: string, title: string }>>;
  abstract webSearchKey(): Promise<string | null>;
  abstract scopeLabels(): Promise<string[]>;
  abstract startAsyncSubagent(input: { description: string, prompt: string, modelId?: string | null }, parentConversationId: string): Promise<{ taskId: string, status: 'running' }>;
  abstract runSubagent(input: { description: string, prompt: string, modelId?: string | null }, parentConversationId: string, existingTaskId?: string): Promise<{ text: string, toolCalls: number, tokens: number }>;
  abstract toolContext(conversationId?: string, generatedAttachments?: string[]): Promise<ToolContext>;
  abstract runScheduledPrompt(prompt: string, signal: AbortSignal, options?: { tools?: readonly string[] | 'none' }): Promise<string>;
  abstract offlineTurn(conversationId: string, content: string, scopes?: AssistantTurnScope[], attachments?: readonly string[]): Promise<AssistantMessage>;
}
