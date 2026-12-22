import type { StoreApi } from 'zustand'
/** Shared types, state interfaces, and constants for the chat assistant. */
import type { AssistantArtifact, AssistantArtifactVersion, AssistantConversation, AssistantConversationOrigin, AssistantConversationSettings, AssistantQuestionAnswers, AssistantQuestionRow, AssistantCursorCommand, ChatFolderNode, ChatProjectNode, ConversationTag, AssistantMemory, AssistantMessage, AssistantAnswerVersion, AssistantContextBreakdown, KnowledgeBase, AssistantMcpCatalogEntry, AssistantMcpProblem, AssistantMcpServerDetail, AssistantMcpServer, AssistantModel, AssistantNotification, AssistantProvider, AssistantSettings, AssistantSource, AssistantVendorModel, Automation as AssistantAutomation, AutomationRun as AssistantAutomationRun, ChatStreamEvent, MemoryReview, Project, ToolActivity, MessageFeedback, AssistantDockSurface, AssistantPageContext } from '@shared/assistant'
import type { AssistantSkill } from '@shared/assistant'
import type { TodoAssistantContext } from '@shared/todos/assistant-context'
import type { EmailAssistantContext } from '@shared/email/assistant-context'
import type { NavAssistantContext } from '@shared/nav/assistant-context'
import type { DatabaseAssistantContext } from '@shared/development/database/assistant-context'
import type { MusicAssistantContext } from '@shared/music/assistant-context'
import type { InknoteAssistantContext } from '@shared/inknote/assistant-context'
import { type AssistantTurnScope, type ChatAttachment, type AssistantSkillInput, type SkillImportResult, type AssistantMcpToolMode } from '@shared/assistant'
export type AssistantView = 'chat' | 'memory' | 'tasks' | 'automations' | 'skills' | 'projects' | 'stats' | 'logs' | 'settings'

export const ASSISTANT_VIEWS: readonly AssistantView[] = ['chat', 'memory', 'tasks', 'automations', 'skills', 'projects', 'stats', 'logs', 'settings']

/** The picks the conversation list's tab strip offers, in the order it draws them. */
export type ConversationListTab = 'folders' | 'projects' | 'tags' | 'starred' | 'pinned' | 'archived' | 'saved'

export const CONVERSATION_LIST_TABS: readonly ConversationListTab[] = ['folders', 'projects', 'tags', 'starred', 'pinned', 'archived', 'saved']

/**
 * A paste at least this long is turned into a text file instead of being pasted into the box.
 *
 * The reader pasted it as context, not as something to scroll past for the next three turns.
 */
export const PASTE_FILE_MIN_CHARS = 2000

/** Whether a file's own words can be read here: only a PDF has a parser in the browser today. */
export function isPdfFile(file: File): boolean {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
}

/** One file on its way to the server, or waiting there for the reader to press send. */
export interface PendingAttachment {
  localId: string
  /**
   * Empty until the upload lands; the server's id is what the turn names.
   *
   * A row refused before it was ever uploaded stays empty, because there is nothing on the server to name.
   */
  id: string
  filename: string
  mime: string
  size: number
  kind: 'image' | 'file'
  /** 0..1 of the bytes the browser has handed over. */
  progress: number
  status: 'uploading' | 'ready' | 'error'
  /** Why this row is not in the turn: the line a refused upload gave, or the reason a file was never sent. */
  error?: string
  /**
   * The file as the browser handed it over, kept only so a failed upload can be tried again.
   *
   * Memory only: the bytes are already the browser's, and a retry that asked the reader to pick the
   * file again would lose the context the failure happened in. A row refused before its first byte left
   * keeps it as well, so that every door into `retryAttachment` meets the same answer there.
   */
  sourceFile?: File
}

/** What a reader has typed but the assistant has not answered yet. */
export interface LiveTurn {
  /**
   * The identity of this turn in this tab.
   *
   * Every stream event carries the token of the send that asked for it, and only the turn with that
   * token may be written by it. Without it a reply still arriving from a conversation the reader has
   * left would append its words to whichever turn is on screen now — two threads' sentences in one
   * bubble, and the older stream ending the newer turn.
   */
  token?: number
  /**
   * The run lease this turn holds on the worker, distinct from `token` above.
   *
   * `token` identifies the send inside this tab; this is the server's claim on the conversation, which is
   * what a stop has to name. Releasing the claim without naming it unlocks whatever turn is running now —
   * so a stop pressed a second before a new send claimed released the *new* answer's claim, and that answer
   * was then filed as stopped although nobody had asked it to stop.
   */
  runToken?: number
  conversationId: string | null
  userText: string
  /** The files the reader hung on this turn, so the bubble can show them before the row exists. */
  attachments: string[]
  assistantId: string | null
  text: string
  reasoning: string
  tools: ToolActivity[]
  stage: ChatStreamEvent['stage']
  error: string | null
  /** The worker's code for `error`, which the diagnosis card turns into a cause and an action. */
  errorCode?: string | null
  /**
   * Whether the failure in `error` is the reading loop's own news that the bytes stopped arriving.
   *
   * Kept as a fact rather than folded into the sentence, because the sentence a broken stream may print
   * depends on something the store cannot see when it writes: whether the transcript is drawing the
   * continue control for this answer right now. `ChatView.tsx` reads this next to the row's own
   * `canContinueAnswer` and asks for the line — see `streamInterruptedLine`.
   */
  streamInterrupted?: boolean
  done: boolean
  streamClosed?: boolean
  /** When this send started, so the composer's comparison column can say how long the answer took. */
  startedAt?: number
  /** What the model reported spending, once the `usage` frame landed. Null while it has not said. */
  usage?: { inputTokens: number, outputTokens: number } | null
  /** Where this turn's prompt tokens went, once the worker estimated them. */
  contextBreakdown?: AssistantContextBreakdown | null
  /**
   * The pages a web search consulted, copied from the row the worker filed at the end of the turn.
   *
   * The citations are drawn from here, so a turn that searched has to carry them the moment it settles —
   * otherwise the answer looks unsourced until the reader leaves the thread and comes back to it.
   */
  sources?: AssistantSource[]
  /** When the turn settled; absent while it is still arriving. */
  finishedAt?: number | null
  /** Send-to-first-token; held for this session's footline, not written back to the worker. */
  ttftMs?: number | null
}

/** A message the reader sent while a turn was still running, waiting for that turn to settle. */
export interface QueuedTurn {
  id: string
  conversationId: string | null
  text: string
  modelId?: string
}

export interface ComposerDraft {
  pending: PendingAttachment[]
  turnTools: string[]
  turnScopes: AssistantTurnScope[]
}

/** The reader's own models that can answer a chat turn: enabled, and for conversation. */
export function chatModels(models: readonly AssistantModel[]): AssistantModel[] {
  return models.filter((model) => model.enabled && model.purpose === 'chat')
}

/** A model as a reader names it in a sentence. */
export function modelLabelOf(model: AssistantModel | null | undefined): string {
  if (!model) return ''
  return model.label || model.model
}

/**
 * What `POST /automations` reads, written down rather than left as a loose record.
 *
 * The two target fields are the reason this exists: the route asks for `folderId` and `noteId`, while the
 * row it answers with calls them `targetFolderId` and `targetNoteId`. A client body that sent the row's
 * names would be accepted — and read as no target at all, because a field the route does not look at is a
 * field the route does not have. Naming them here is what keeps that mismatch from coming back as a
 * schedule that silently writes nowhere.
 *
 * A target is settable only at create: `PATCH /automations/:id` whitelists the words and the timing, so a
 * routine cannot be repointed at another page after the reader has learned to trust its name.
 *
 * A type alias and not an interface on purpose: `api` takes the body as `Record<string, unknown>`, and an
 * interface has no implicit index signature, so the call below would need a cast to say the same thing.
 */
export type AutomationCreateInput = {
  name: string
  kind: AssistantAutomation['kind']
  message: string
  schedule: AssistantAutomation['schedule']
  enabled: boolean
  folderId?: string
  noteId?: string
}

export interface AssistantState {
  view: AssistantView
  loaded: boolean
  loading: boolean
  error: string | null

  conversations: AssistantConversation[]
  /** Where the next page of the list starts; null means this page is all of it. */
  conversationsCursor: string | null
  conversationsHasMore: boolean
  conversationsLoadingMore: boolean
  conversationsLoading: boolean
  conversationsError: string | null
  /**
   * The conversations the reader is picking out of the list, or null when not picking.
   *
   * An empty set is "picking with nothing chosen yet", which is a different state from "not picking" —
   * the same pair the message selection uses, and for the same reason: a mode has to exist before its
   * first choice does.
   */
  conversationPicks: ReadonlySet<string> | null
  conversationQuery: string
  /** 'all', 'none' (unfiled), or a folder id from the notebook's tree. */
  folderFilter: string
  tagFilter: string | null
  /** 'all' or one source: the reader's own threads, a routine's, a sub-agent's, an import's. */
  originFilter: 'all' | AssistantConversationOrigin
  folderNodes: ChatFolderNode[]
  /** Conversations with no folder; the tree counts the rest. */
  unfiledCount: number
  /** 'all', 'none' (under no brief), or a project id. */
  projectFilter: string
  projectNodes: ChatProjectNode[]
  /** Conversations under no project; the projects list counts the rest. */
  unfiledProjectCount: number
  tagNodes: (ConversationTag & { count: number })[]
  /** Which of the four pickers the list column's tab panel currently shows. */
  listTab: ConversationListTab
  /** The shortlists two of the tabs jump to; kept apart from the filtered main list. */
  flagged: { starred: AssistantConversation[], pinned: AssistantConversation[], archived: AssistantConversation[] }
  /** The composer's live-web-search switch, kept between turns like the other per-composer settings. */
  webSearch: boolean
  setWebSearch: (value: boolean) => void
  /**
   * Whether the note the reader has open rides along as context with the next turn.
   *
   * The notebook's own pointer is what makes "summarise this" work without naming the note, but a
   * pointer the reader cannot see is a pointer they cannot correct — so it is drawn as a chip the reader
   * can take off, and these two flags are what the chip and the send path both read.
   */
  noteContextOn: boolean
  /** The plan the money app has on screen, pushed by the dock that sits beside it. Null means nothing is attached. */
  subscriptionContext: { id: string, name: string } | null
  /**
   * Which app the assistant is docked beside right now.
   *
   * A mount effect that switches the notebook's pointers off is a race: opening, switching or starting a
   * conversation puts noteContextOn back to true, and the reader is left with a note chip for a page
   * that has no note on it. The surface is therefore checked where the chips are drawn and where the turn
   * is sent, not only when the dock appears.
   */
  dockSurface: AssistantDockSurface
  /**
   * The generic page the reader is on, for every surface that does not have a bespoke context type.
   *
   * It is the fallback the dock fills in from whatever the page did hand over (a to-do screen's view,
   * a mailbox message's subject, a database table's name), and the seam a new app page uses directly.
   * Notebook pages do not send it: their note and folder pointers already say what is on screen.
   */
  pageContext: AssistantPageContext | null
  pageContextOn: boolean
  folderContextOn: boolean
  /**
   * Whether the draft open in the canvas rides along with the next turn.
   *
   * The same rule as the note chip: a context the reader cannot see is one they cannot correct. The
   * canvas being open is not enough; the chip is the visible promise, and taking it off leaves the
   * draft on screen without sending it to the model.
   */
  canvasContextOn: boolean
  todoContext: TodoAssistantContext | null
  todoContextOn: boolean
  projectContext: AssistantPageContext | null
  emailContext: EmailAssistantContext | null
  emailContextOn: boolean
  navContext: NavAssistantContext | null
  navContextOn: boolean
  databaseContext: DatabaseAssistantContext | null
  databaseContextOn: boolean
  /** The music screen the dock beside the player is carrying, and whether the chip is attached. */
  musicContext: MusicAssistantContext | null
  musicContextOn: boolean
  /** The hand-written note the dock beside it is carrying, and whether the chip is attached. */
  inknoteContext: InknoteAssistantContext | null
  inknoteContextOn: boolean
  setNoteContext: (on: boolean) => void
  setSubscriptionContext: (value: { id: string, name: string } | null) => void
  setDockSurface: (surface: AssistantDockSurface) => void
  setPageContext: (value: AssistantPageContext | null) => void
  setPageContextOn: (on: boolean) => void
  setFolderContext: (on: boolean) => void
  setCanvasContext: (on: boolean) => void
  setTodoContext: (value: TodoAssistantContext | null) => void
  setTodoContextOn: (on: boolean) => void
  setProjectContext: (value: AssistantPageContext | null) => void
  setEmailContext: (value: EmailAssistantContext | null) => void
  setEmailContextOn: (on: boolean) => void
  setNavContext: (value: NavAssistantContext | null) => void
  setNavContextOn: (on: boolean) => void
  setDatabaseContext: (value: DatabaseAssistantContext | null) => void
  setDatabaseContextOn: (on: boolean) => void
  setMusicContext: (value: MusicAssistantContext | null) => void
  setMusicContextOn: (on: boolean) => void
  setInknoteContext: (value: InknoteAssistantContext | null) => void
  setInknoteContextOn: (on: boolean) => void
  /**
   * Text the composer has been asked to start from — a quote of a turn.
   *
   * The draft lives in the composer's own state, so a menu elsewhere on screen cannot reach it. This is
   * the one-way handover: the menu writes a block here, the composer takes it once and clears it, and
   * nothing else reads it.
   */
  composerSeed: string | null
  /**
   * Counts every hand-over.
   *
   * The text alone cannot tell a composer that it already took this seed from one that is being asked
   * again with the same words, and `StrictMode` runs a mount's effects twice — so the hand-over carried
   * an identity and each composer consumes it once.
   */
  composerSeedId: number
  seedComposer: (text: string) => void
  clearComposerSeed: () => void
  /** The composer's queue: files uploaded for a turn that has not been sent yet. */
  pending: PendingAttachment[]
  /** Attachment rows behind the open conversation, by id, so a bubble can name what it carries. */
  fileIndex: Record<string, ChatAttachment>
  activeId: string | null
  messages: AssistantMessage[]
  messagesReady: boolean
  /**
   * Why the open thread could not be read, and null while nothing is outstanding.
   *
   * `messagesReady` alone cannot tell a refused thread from an empty one, and the reader's own history
   * disappearing into the "say something to start" screen is the worse failure: it looks like their
   * conversation is gone. The view draws this instead of that screen.
   */
  messagesError: string | null
  /**
   * The page boundary above the oldest message on screen, and whether there is more above it.
   *
   * A thread is read from its end. The turns above the first page are fetched when the reader scrolls
   * up, so opening a conversation with a thousand messages costs one page rather than all of them.
   */
  messagesBefore: string | null
  messagesHasMore: boolean
  messagesLoadingMore: boolean
  /** Whether the window was opened at an older hit, with newer turns still below it. */
  messagesHasNewer: boolean
  /** The turn a search asked the thread to land on, cleared once it has been scrolled to. */
  focusMessageId: string | null
  /**
   * The displaced answers of a turn, by message id; absent until the reader opens that turn's pager.
   * A transcript of forty turns does not need forty histories fetched up front.
   */
  answerVersions: Record<string, AssistantAnswerVersion[] | undefined>
  remoteStreaming: boolean
  /**
   * The half answer of a turn the server no longer claims, and whether the ceiling on the run lease cut it.
   *
   * A Worker isolate killed by its CPU limit never runs `finish`: it files no assistant row, and the lease it
   * held goes on claiming the thread for the rest of its window. The renewal it did perform carried the words
   * it had written, so the conversation read hands them back beside `streaming: false` — the only shape in
   * which a reader can be told that an answer stopped because the writer was interrupted rather than because
   * the model had said what it meant.
   *
   * Deliberately not filled while a turn is still being held: a draft of an answer somebody is writing belongs
   * to the waiting placeholder, and putting it on the screen as a reply would say the writer is gone when the
   * only evidence is a lease nobody has let go of yet.
   */
  remotePartial: string | null
  /** Whether `remotePartial` filled the ceiling the lease can carry, so more was written than is shown. */
  remotePartialTruncated: boolean
  turn: LiveTurn | null
  /** Messages sent while `turn` was still running; the first is sent when it settles. */
  queued: QueuedTurn[]

  /**
   * The drafts the open conversation keeps, and which of them the side panel is showing.
   *
   * Read with the thread and held here rather than fetched by the panel itself, for the same reason the
   * messages are: the panel is one of the conversation's surfaces, so leaving it for the memory tab and
   * coming back must not re-fetch a document the reader is in the middle of editing.
   */
  artifacts: AssistantArtifact[]
  /** False until the first read lands, so the panel can tell "none yet" from "not yet known". */
  artifactsReady: boolean
  /** Whether the side panel is open. Kept here so it survives a switch of surface, like the thread does. */
  canvasOpen: boolean
  /** The draft the panel is editing; null means it is showing the list of them. */
  activeArtifactId: string | null

  /**
   * Whether the thread on screen is a temporary one.
   *
   * Not read off the conversation list, which by design never carries a temporary conversation — this is
   * the store's own memory of what the reader asked for, kept until they leave the thread.
   */
  ephemeral: boolean
  /** Start a conversation the reader asked not to keep. */
  startTemporaryConversation: () => void

  memories: AssistantMemory[]
  memoryCounts: { active: number, historical: number, review: number }
  memoryTotal: number
  memoryQuery: string
  memoryStatus: string
  memoryCategory: string
  reviews: MemoryReview[]

  projects: Project[]
  knowledgeBases: KnowledgeBase[]

  automations: AssistantAutomation[]
  runs: AssistantAutomationRun[]

  notifications: AssistantNotification[]
  unread: number

  settings: AssistantSettings | null
  providers: AssistantProvider[]
  models: AssistantModel[]

  /** The reader's external MCP servers, and the tools each of them currently offers. */
  mcpServers: AssistantMcpServer[]
  mcpProblems: AssistantMcpProblem[]
  /** One entry per server, switched-off tools included, so the screen can draw every switch it needs. */
  mcpCatalog: AssistantMcpCatalogEntry[]
  /** True while the listing is in flight: a switch flipped against a stale list would be a lie. */
  mcpCatalogLoading: boolean
  loadMcp: () => Promise<void>
  addMcpServer: (body: Record<string, unknown>, report?: ReportFailure) => Promise<boolean>
  /** One server as its editor opens it: the row plus the header names it stores, never the values. */
  /**
   * Just the server rows.
   *
   * The transcript names a past call's third party from them (`context7: query-docs` rather than
   * `mcp_rzmbk9_query-docs`), which is a label and not a listing: `loadMcp` would ask every configured
   * server for its tools to draw a chip, which is a network round trip per thread open.
   */
  loadMcpServers: () => Promise<void>

  /**
   * Run one stored third-party call again with what it was handed.
   *
   * The answer comes back to the caller and is never written into the thread: what the model was given is
   * a record of the turn, and a call made now is a new observation.
   */
  replayMcpTool: (conversationId: string, messageId: string, toolId: string) => Promise<{ ok: boolean, error: string, result: string }>

  loadMcpServer: (id: string) => Promise<AssistantMcpServerDetail | null>
  /**
   * A server the reader changed, as the form that changed it says whether it worked.
   *
   * The route reads every field it was given, and true is said only once the row has been read back, so a
   * form that keeps its own "saved" note can trust it rather than the absence of a failure.
   */
  patchMcpServer: (id: string, body: Record<string, unknown>, report?: ReportFailure) => Promise<boolean>
  /**
   * One press on a tool's switch, or on the card's all-of-them pair.
   *
   * The whole off-list is written every time rather than a delta: the row holds a list, so a request that
   * added one name would race the request that removed another, and the loser would silently win.
   */
  /**
   * Answer for some of one server's tools at once.
   *
   * The map is written whole rather than one key at a time because the server's own mode is the default
   * a tool is measured against, and that comparison only happens where the whole map is in hand.
   */
  setMcpToolModes: (server: AssistantMcpServer, modes: Record<string, AssistantMcpToolMode>) => Promise<void>
  removeMcpServer: (id: string) => Promise<void>
  /** Opens the third party's own login in a popup and waits for the reader to come back. */
  authorizeMcp: (id: string) => Promise<boolean>
  revokeMcp: (id: string) => Promise<void>
  /** Withdraw the client registration itself, at the issuer when it can be; false means only cleared here. */
  revokeMcpClient: (id: string) => Promise<boolean>
  testMcpServer: (id: string, headers?: Record<string, string>) => Promise<{ ok: boolean, error: string, count: number }>

  setView: (view: AssistantView) => void
  bootstrap: (force?: boolean) => Promise<void>
  loadProviders: () => Promise<void>
  /** A turn can have written memories, tasks and schedules, so the other surfaces re-read once. */
  refreshAfterTurn: () => Promise<void>
  loadConversations: () => Promise<void>
  /** Enters the list's picking mode, optionally with one row already ticked. */
  startPickingConversations: (id?: string) => void
  toggleConversationPick: (id: string) => void
  cancelConversationPicks: () => void
  /** Files every picked conversation away at once. */
  archivePickedConversations: () => Promise<void>
  /** Deletes every picked conversation, after the caller has asked. */
  deletePickedConversations: () => Promise<void>
  /** The next page of the sidebar list, appended to what is already there. */
  loadMoreConversations: () => Promise<void>
  /** The page of turns above the oldest one on screen, prepended to the transcript. */
  loadEarlierMessages: () => Promise<void>
  /** The answers one turn displaced, fetched once per message and kept for the session. */
  loadAnswerVersions: (messageId: string) => Promise<AssistantAnswerVersion[]>
  /** Make one of those answers the turn's live one again. */
  activateAnswerVersion: (messageId: string, versionId: string) => Promise<void>
  /**
   * Retype one of the reader's own messages, then answer it again.
   *
   * The turn the server removed is the one this replaces, so the words land first, the thread is
   * re-read, and the same turn is asked for once more — the reader edited a question, not a transcript.
   */
  editMessage: (messageId: string, content: string, options?: { keepBranch?: boolean }) => Promise<void>
  /** Take one turn back: the reader's message and the answer that was drawn from it. */
  removeMessage: (messageId: string) => Promise<void>
  /** Records or takes back the reader's verdict on one answer. */
  rateAnswer: (messageId: string, feedback: MessageFeedback) => Promise<void>
  /**
   * Keep one turn, or take it back off the shelf.
   *
   * Nothing is painted before the write answers: a keep is a row on the server, and a bubble that goes on
   * looking kept after the route refused is a mark the reader believes. The local row is set from what came
   * back, not from what was asked for. `false` means the shelf is unchanged, and the refusal — the route's
   * own line about the field it disliked — goes to `report` when the caller can show one, and to a toast
   * when it cannot.
   */
  toggleMessageSaved: (messageId: string, report?: ReportFailure) => Promise<boolean>
  /** Starts a new conversation that carries this one up to the given message. */
  forkFrom: (messageId: string) => Promise<void>
  /** Make an exchange that happened outside the thread into a real conversation. */
  promoteConversation: (body: { title?: string, noteId?: string | null, messages: Array<{ role: 'user' | 'assistant', content: string }> }) => Promise<string | null>
  /** Deletes exactly the turns a reader selected. */
  removeMessages: (ids: readonly string[]) => Promise<void>
  setConversationQuery: (query: string) => Promise<void>
  /** The folder tree and the tag list, both counted for conversations. */
  loadTaxonomy: () => Promise<void>
  setFolderFilter: (value: string) => Promise<void>
  setProjectFilter: (value: string) => Promise<void>
  setTagFilter: (tagId: string | null) => Promise<void>
  setOriginFilter: (origin: 'all' | AssistantConversationOrigin) => Promise<void>
  setListTab: (tab: ConversationListTab) => Promise<void>
  loadFlagged: () => Promise<void>
  starConversation: (id: string, starred: boolean) => Promise<void>
  moveConversation: (id: string, folderId: string | null) => Promise<void>
  setConversationProject: (id: string, projectId: string | null) => Promise<void>
  setConversationNote: (id: string, noteId: string | null) => Promise<void>
  /** Replace this thread's model/temperature/search overrides. */
  setConversationSettings: (id: string, settings: AssistantConversationSettings) => Promise<boolean>
  toggleConversationTag: (id: string, tagId: string, on: boolean) => Promise<void>
  /**
   * File a conversation under a tag `createTag` has only just asked the server for.
   *
   * `createTag` is optimistic by design — it validates, dedupes, seeds the local cache and posts the row
   * without waiting — so its id is in hand a round trip before the row exists, and the attach route
   * refuses an unknown tag. Waiting for the row is what turns "click new tag, nothing happens" into
   * either the label appearing or a word about why it did not.
   */
  attachNewTag: (id: string, tagId: string) => Promise<void>
  /**
   * Opens a thread, at its newest page unless a message is named.
   *
   * `focusMessageId` comes from a search hit: the page is read around that turn rather than at the end,
   * and the thread scrolls to it once the rows are on screen.
   */
  openConversation: (id: string | null, options?: { focusMessageId?: string }) => Promise<void>
  /** Takes the "land here" mark off once the thread has scrolled to it. */
  clearFocusMessage: () => void
  newConversation: () => void
  /**
   * Asks the assistant, and answers whether the worker took the turn.
   *
   * False means the request never reached the worker — a refused route or a connection that never
   * formed — so the composer can hand the reader their words back instead of swallowing them. True
   * covers a turn that ran and a turn the reader stopped: either way the question itself was sent.
   */
  send: (text: string, opts?: {
    retry?: boolean
    messageId?: string
    continue?: boolean
    activeArtifactId?: string
    /** A model named by a canvas action or a skill; absent uses the reader's standing pick. */
    modelId?: string | null
    noTools?: boolean
    /** A whitelist from a caller that owns the turn's tools (a template's capability declaration). */
    allowedTools?: readonly string[]
    /** Called once the worker's first frame proves the turn was accepted, before the stream ends. */
    onAccepted?: () => void
  }) => Promise<boolean>
  /** Drop one message that was queued while a turn was running. */
  removeQueued: (id: string) => void
  /**
   * Queue files the reader picked, dragged or pasted, and send the ones a turn could read.
   *
   * A clip, and a recording the model on screen cannot be handed, are turned away here without an upload:
   * see `unreadableAttachmentReason`.
   */
  attachFiles: (files: File[]) => Promise<void>
  /** Uploads one failed attachment again, from the file the browser still holds. */
  retryAttachment: (localId: string) => Promise<void>
  attachUrl: (url: string) => Promise<void>
  attachPastedText: (text: string) => Promise<boolean>
  /** Tools the reader pinned to this turn with `/`, and note scopes pinned with `#`. */
  turnTools: string[]
  turnScopes: AssistantTurnScope[]
  /** The questions this thread's running turn is waiting on, oldest first. */
  questions: AssistantQuestionRow[]
  loadQuestions: (conversationId?: string) => Promise<void>
  answerQuestion: (questionId: string, answers: AssistantQuestionAnswers) => Promise<boolean>
  cancelQuestion: (questionId: string) => Promise<boolean>
  addTurnTool: (name: string) => void
  dropTurnTool: (name: string) => void
  addTurnScope: (scope: AssistantTurnScope) => void
  dropTurnScope: (id: string) => void
  dropAttachment: (localId: string) => Promise<void>
  clearAttachments: () => void
  skills: AssistantSkill[]
  loadSkills: (query?: string) => Promise<void>
  createSkill: (input: AssistantSkillInput) => Promise<AssistantSkill | null>
  importGithubSkill: (url: string) => Promise<AssistantSkill | null>
  saveSkill: (id: string, input: AssistantSkillInput) => Promise<void>
  removeSkill: (id: string) => Promise<void>
  /** The reader's reusable editor instructions, loaded once with the settings surface. */
  cursorCommands: AssistantCursorCommand[]
  loadCursorCommands: () => Promise<void>
  createCursorCommand: (input: { label: string, instruction: string, execution: AssistantCursorCommand['execution'] }) => Promise<boolean>
  updateCursorCommand: (id: string, patch: Partial<Pick<AssistantCursorCommand, 'label' | 'instruction' | 'execution' | 'enabled'>>) => Promise<boolean>
  removeCursorCommand: (id: string) => Promise<void>
  /** Fetch the whole library and hand it to the reader as a file. */
  exportSkills: () => Promise<void>
  /**
   * Send a bundle's entries in, and say what came of them.
   *
   * The list is not patched here the way the single-skill actions patch it: an import may add hundreds of
   * rows, and the caller is the one that knows which search is on screen, so it re-reads with its own.
   */
  importSkills: (entries: unknown[]) => Promise<SkillImportResult | null>
  /**
   * Arm the turn with everything one saved skill stands for, not only its words.
   *
   * The text is the composer's business — it appends to what the reader was already typing — so this
   * covers the other three: the tools and knowledge the skill wants are added to this turn's pins, and
   * its model becomes the one that answers.
   */
  applySkill: (skill: AssistantSkill) => void
  stop: () => void
  renameConversation: (id: string, title: string) => Promise<void>
  pinConversation: (id: string, pinned: boolean) => Promise<void>
  /** Put a conversation away without deleting it, or bring it back into the everyday list. */
  archiveConversation: (id: string, archived: boolean) => Promise<void>
  deleteConversation: (id: string) => Promise<void>

  /** Open or close the side panel; the reader's own toggle, kept for the session. */
  setCanvasOpen: (open: boolean) => void
  /** Show one draft in the panel, or the list of them when the id is null. */
  selectArtifact: (id: string | null) => void
  /** Re-read the open conversation's drafts. */
  loadArtifacts: () => Promise<void>
  /**
   * Keep a reply as a draft and open the panel on it.
   *
   * The reply is copied, never moved: the message stays the record of what was said, and the draft is the
   * copy that is meant to change. The title is the reply's own first line, so the list reads as documents
   * rather than as timestamps.
   */
  createArtifactFromReply: (text: string) => Promise<void>
  /**
   * Start an empty draft, creating the conversation it needs when there is none.
   *
   * A draft belongs to a thread, so the panel opened on an empty screen has to make one before it can
   * make the draft. The empty conversation is a real thread the reader can leave or delete; it is not a
   * second kind of draft storage.
   */
  createDraft: () => Promise<void>
  /**
   * The snapshots of each draft that has been asked for, keyed by draft id.
   *
   * Loaded on demand rather than with the draft list: a conversation with fifty drafts would otherwise
   * pay for fifty histories the reader may never open.
   */
  artifactVersions: Record<string, AssistantArtifactVersion[] | undefined>
  loadArtifactVersions: (artifactId: string) => Promise<void>
  /** One snapshot with its body. Throws when the read fails, so the history view can say so and retry. */
  readArtifactVersion: (artifactId: string, versionId: string) => Promise<AssistantArtifactVersion>
  /** Bring an old snapshot back as a new head; returns the draft as it now stands. */
  restoreArtifactVersion: (artifactId: string, versionId: string) => Promise<AssistantArtifact>
  /** Rewrite a draft's name or body. The server stores what it is sent and keeps the rest. */
  saveArtifact: (
    id: string,
    patch: { title?: string, content?: string, noteId?: string | null },
    options?: { baseVersion?: number, source?: 'user' | 'assistant', messageId?: string | null },
  ) => Promise<AssistantArtifact>
  removeArtifact: (id: string) => Promise<void>
  decideAction: (actionId: string, approve: boolean, always?: boolean, args?: Record<string, unknown>) => Promise<void>

  loadMemories: () => Promise<void>
  setMemoryFilter: (patch: { query?: string, status?: string, category?: string }) => Promise<void>
  addMemory: (content: string, category: string) => Promise<void>
  editMemory: (id: string, content: string, category: string) => Promise<void>
  correctMemory: (id: string, content: string) => Promise<void>
  setMemoryStatus: (id: string, status: string) => Promise<void>
  /** Write a memory out as a note in the vault, and remember which note it became. */
  saveMemoryAsNote: (id: string, folderId: string | null, title: string) => Promise<string | null>
  removeMemory: (id: string) => Promise<void>
  resolveReview: (id: string, action: string) => Promise<void>

  loadProjects: () => Promise<void>
  addProject: (name: string) => Promise<void>
  removeProject: (id: string) => Promise<void>

  loadKnowledgeBases: () => Promise<void>
  createKnowledgeBase: (body: { name: string, description?: string, includeScope?: string[], excludeScope?: string[] }) => Promise<KnowledgeBase | null>
  updateKnowledgeBase: (id: string, body: { name?: string, description?: string, includeScope?: string[], excludeScope?: string[] }) => Promise<KnowledgeBase | null>
  deleteKnowledgeBase: (id: string) => Promise<void>

  loadAutomations: () => Promise<void>
  addAutomation: (body: AutomationCreateInput) => Promise<boolean>
  toggleAutomation: (automation: AssistantAutomation) => Promise<void>
  updateAutomation: (id: string, body: Record<string, unknown>) => Promise<void>
  removeAutomation: (id: string) => Promise<void>

  loadNotifications: () => Promise<void>
  markRead: (id?: string) => Promise<void>
  removeNotification: (id: string) => Promise<void>

  loadSettings: () => Promise<void>
  saveSettings: (patch: Record<string, unknown>) => Promise<void>
  /**
   * The created row, so a caller can go straight on to the models of the provider it just made — the
   * vendor listing needs an id, and asking for the settings again to find it would be a second race.
   * `null` when the route refused it.
   */
  addProvider: (body: Record<string, unknown>, report?: ReportFailure) => Promise<AssistantProvider | null>
  updateProvider: (id: string, body: Record<string, unknown>, report?: ReportFailure) => Promise<boolean>
  removeProvider: (id: string) => Promise<void>
  addModel: (body: Record<string, unknown>, report?: ReportFailure) => Promise<boolean>
  /** Any subset of the model's own fields; the route validates each one it recognises. */
  updateModel: (id: string, body: Partial<AssistantModel>, report?: ReportFailure) => Promise<boolean>
  removeModel: (id: string) => Promise<void>
  activateModel: (id: string) => Promise<void>
  /** The vendor's own list for one provider, asked when the picker opens. */
  vendorModels: AssistantVendorModel[]
  vendorModelsError: string | null
  vendorModelsLoading: boolean
  loadVendorModels: (providerId: string) => Promise<void>
  /**
   * The same listing for a provider the form has not saved yet. It fills the same two fields the dialog
   * already reads, so a listing looks the same whether the row exists or is still being typed.
   */
  loadDraftVendorModels: (input: { protocol: string, baseUrl: string, apiKey: string }) => Promise<void>
  /**
   * Makes this provider's vendor-listed models match exactly what was ticked: the ids that are missing are
   * created, and the ones the vendor listed but the reader unticked are deleted.
   *
   * A model the reader typed in by hand is not the dialog's to delete — it is not in the vendor's listing,
   * so an untick cannot name it — and it is left alone even when it is not in the ticked set.
   */
  syncVendorModels: (providerId: string, ids: string[]) => Promise<{ added: number, removed: number }>
}

export type AssistantStoreSet = StoreApi<AssistantState>['setState']
export type AssistantStoreGet = StoreApi<AssistantState>['getState']


export interface WriteFailure {
  headline: string
  detail: string | null
}

export type ReportFailure = (failure: WriteFailure) => void
