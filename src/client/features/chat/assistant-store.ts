/**
 * The chat app's state.
 *
 * One store rather than one per surface, because the surfaces share more than they differ: the
 * settings decide how a chat turn is assembled, the memory list has to refresh after a turn that
 * called `remember`, and the unread badge is read from two places. Splitting it would mean keeping
 * three stores in step by hand, which is the kind of thing that shows up as a stale panel rather than
 * as an error.
 *
 * A streamed turn lives here and not in React state on purpose: the reader can navigate to another
 * surface mid-reply and come back to find it still arriving, because the generator keeps writing into
 * the same record the view reads.
 */
import { create } from 'zustand'
import type { AssistantState } from './assistant-store-types'
import { bindAssistantStore } from './assistant-store-ref'
import { createConversationActions } from './assistant-store-actions-conversation'
import { createMcpActions } from './assistant-store-actions-mcp'
import { createMessagesActions } from './assistant-store-actions-messages'
import { createLifecycleActions } from './assistant-store-actions-lifecycle'
import { createAttachmentsActions } from './assistant-store-actions-attachments'
import { createSkillsActions } from './assistant-store-actions-skills'
import { createSendActions } from './assistant-store-actions-send'
import { createArtifactsActions } from './assistant-store-actions-artifacts'
import { createMemoriesActions } from './assistant-store-actions-memories'
import { createWorkspaceActions } from './assistant-store-actions-workspace'
import { createSettingsActions } from './assistant-store-actions-settings'

import { PERSISTED_DEFAULTS, loadPersisted, schedulePersist, syncPersistedBaseline } from './assistant-store-support'
export * from './assistant-store-types'
export * from './assistant-store-support'
export const useAssistant = create<AssistantState>()((set, get) => ({
  view: 'chat',
  loaded: false,
  loading: false,
  error: null,

  conversations: [],
  conversationPicks: null,
  conversationsCursor: null,
  conversationsHasMore: false,
  conversationsLoadingMore: false,
  conversationsLoading: false,
  conversationsError: null,
  conversationQuery: '',
  ...PERSISTED_DEFAULTS,
  ...loadPersisted(),
  folderNodes: [],
  unfiledCount: 0,
  projectNodes: [],
  unfiledProjectCount: 0,
  tagNodes: [],
  webSearch: false,
  noteContextOn: true,
  subscriptionContext: null,
  dockSurface: 'notebook',
  pageContext: null,
  pageContextOn: true,
  folderContextOn: true,
  canvasContextOn: true,
  todoContext: null,
  todoContextOn: true,
  projectContext: null,
  emailContext: null,
  emailContextOn: true,
  navContext: null,
  navContextOn: true,
  databaseContext: null,
  databaseContextOn: true,
  musicContext: null,
  musicContextOn: true,
  inknoteContext: null,
  inknoteContextOn: true,
  composerSeed: null,
  composerSeedId: 0,
  pending: [],
  skills: [],
  cursorCommands: [],
  turnTools: [],
  turnScopes: [],
  questions: [],
  fileIndex: {},
  flagged: { starred: [], pinned: [], archived: [] },
  activeId: null,
  messages: [],
  messagesReady: false,
  messagesError: null,
  messagesBefore: null,
  messagesHasMore: false,
  messagesLoadingMore: false,
  messagesHasNewer: false,
  focusMessageId: null,
  answerVersions: {},
  remoteStreaming: false,
  remotePartial: null,
  remotePartialTruncated: false,
  turn: null,
  queued: [],
  artifacts: [],
  artifactsReady: false,
  artifactVersions: {},
  canvasOpen: false,
  activeArtifactId: null,
  ephemeral: false,

  memories: [],
  memoryCounts: { active: 0, historical: 0, review: 0 },
  memoryTotal: 0,
  memoryQuery: '',
  memoryStatus: 'all',
  memoryCategory: '',
  reviews: [],

  tasks: [],
  projects: [],
  knowledgeBases: [],

  automations: [],
  runs: [],

  notifications: [],
  unread: 0,

  settings: null,
  providers: [],
  models: [],
  mcpServers: [],
  mcpProblems: [],
  mcpCatalog: [],
  mcpCatalogLoading: false,
  vendorModels: [],
  vendorModelsError: null,
  vendorModelsLoading: false,


  ...createConversationActions(set, get),
  ...createMcpActions(set, get),
  ...createMessagesActions(set, get),
  ...createLifecycleActions(set, get),
  ...createAttachmentsActions(set, get),
  ...createSkillsActions(set, get),
  ...createSendActions(set, get),
  ...createArtifactsActions(set, get),
  ...createMemoriesActions(set, get),
  ...createWorkspaceActions(set, get),
  ...createSettingsActions(set, get),
}))

bindAssistantStore(useAssistant)

syncPersistedBaseline(useAssistant.getState())

useAssistant.subscribe(schedulePersist)
