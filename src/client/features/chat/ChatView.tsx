/**
 * The conversation surface: the list, the thread, and the composer.
 *
 * A reply lives in the store, not here, so switching to the memory tab mid-stream does not throw the
 * answer away — the generator keeps writing into the same record and this view re-attaches to it.
 *
 * The thread is deliberately not `.ink-prose`: that class carries the note writer's measure and its
 * 42vh tail padding, which turns a one-line reply into a screen of whitespace. `ink-chat-prose` in
 * `styles/chat.css` keeps the typography and drops the page furniture.
 */
import { Z_INDEX } from '../../lib/z-index'
import { type ClipboardEvent as ReactClipboardEvent, type DragEvent as ReactDragEvent, type KeyboardEvent, Fragment, memo, useCallback, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {Archive, ArrowUp, ArrowUpRight, AudioLines, Check, Copy, FileText, FolderOpen, Ghost, History, Link2Off, ListChecks, ListTree, MoreHorizontal, NotebookPen, PanelRight, Paperclip, Pencil, Plus, Search, Settings2, Square, Sparkles, Star, Trash2, X } from 'lucide-react'
import type { AssistantConversation, AssistantMessage, AssistantTurnScope, ChatAttachment } from '@shared/assistant'
import { EPHEMERAL_CONVERSATION_RETENTION_DAYS, RUN_PARTIAL_MAX_CHARS, SEARCH_NATIVE_PROTOCOLS, looksLikeSearchTool, mcpToolModeFor, webSearchConfigured } from '@shared/assistant'
import { webSearchEngineFor } from '@shared/web-search-engines'
import { DEBOUNCE } from '@shared/constants'
import { cn } from '../../lib/cn'
import { t, translateAssistantMessage } from '../../lib/i18n'
import { COPY_RESET_MS } from '../../lib/motion'
import { dayKey, formatDay, formatInZone } from './time-format'
import { LoadFailure, SaveFailure, modelOptionLabel, refusalFor } from './assistant-settings-shared'
import { isImeComposing } from '../../lib/ime'
import { relativeTime } from '../../lib/time'
import { useDebouncedDraft, useMediaQuery } from '../../lib/hooks'
import { compileQuery } from '../../lib/query-match'
import type { MoveMenuFolder } from '../../lib/tree'
import { Button, Divider, IconButton, Spinner } from '../../components/primitives'
import { FilterInput } from '../../components/FilterInput'
import { Input, Textarea } from '../../components/form'
import { Menu, Modal, Tooltip, confirm, hasOpenLayer, prompt, submenuFor, type MenuItem } from '../../components/overlay'
import { api } from '../../lib/api'
import { FolderMoveMenu } from '../folders/FolderMoveMenu'
import { ConversationTabStrip, ConversationTaxonomyPanel, moveMenuTree } from './ChatTaxonomy'
import { AttachmentStrip, CHAT_FOLDER_PICKER_ATTRS, MessageAttachments, chatAttachmentAccept } from './ChatAttachments'
import {
  detectTrigger,
  filterRows,
  TOOL_TRIGGER_ROWS,
  TriggerPanel,
  TurnPinRow,
  type ActiveTrigger,
  type TriggerRow,
} from './ComposerTriggers'
import {
  ApprovalMenu,
  AnswerScopeProvenance,
  ControlChip,
  ContextMenu,
  ModelMenu,
  NotePicker,
  PlusMenu,
  ProjectMenu,
  ReasoningMenu,
  WebSearchMenu,
  VoiceButton,
} from './ComposerControls'
import { ContextUsageRing } from './ContextUsageMeter'
import { DEFAULT_LAYOUT, PANEL_WIDTHS, useUi } from '../../store/ui'
import { Resizer } from '../shell/Resizer'
import { copyText } from '../../lib/clipboard'
import { useNotes } from '../../store/notes'
import { MarkdownBody } from '../preview/MarkdownBody'
import { attachmentTargetOf, chatModels, MAX_LOADED_MESSAGES, PASTE_FILE_MIN_CHARS, streamInterruptedLine, useAssistant, type AssistantView, type WriteFailure } from './assistant-store'
import { MessageMenu, useMessageMenu } from './MessageMenu'
import { saveMessageAsTask } from './save-as-task'
import { AssistantBubble, CHAT_MENTION_LINKS, MessageBranches } from './MessageParts'
import { CanvasPanel } from './CanvasPanel'
import { MultiModelMenu, MultiModelView } from './MultiModelView'
import { useMultiModel } from './multi-model-store'
import { draftScope, readDraft, writeDraft } from './chat-draft'
import { SessionResourcesPanel } from './SessionResourcesPanel'
import { VoiceMode } from './VoiceMode'
import { ConversationSettingsDialog } from './ConversationSettingsDialog'
import { AskUserQuestionPanel } from './AskUserQuestionPanel'
import { openNote } from './note-links'
import { formatNoteMention } from './note-refs'
import { SelectionBar, SelectionTick, selectedMessages, type MessageSelection } from './SelectionBar'
import { downloadTranscript } from './transcript'
import { downloadTextFile, safeFileName } from '../../lib/export-note'
import { saveConversationAsNote } from './save-to-note'
import { writeConversationDrag } from './conversation-drag'
import { FOLDER_DRAG_TYPE, isNoteDrag, readDraggedNoteIds } from '../../lib/note-drag'
import { ConversationSharePanel } from '../share/ConversationSharePanel'
import { ThreadFinder } from './ThreadFinder'
import { BranchBar } from './BranchBar'
import { fetchWholeConversation } from './thread-fetch'
import { ChatOutline } from './ChatOutline'
import { modelReasoning, reasoningOptions } from './model-reasoning'
import { CHAT_SHORTCUTS, isChatShortcut } from './chat-shortcuts'
import { useChatIntent } from './chat-intents'
import { useEditorAi } from './editor-ai'

/** The composer's "common requests" list: the same openers the empty thread offers, by key. */
/**
 * Writes one conversation out as a Markdown file.
 *
 * Fetched on the press rather than carried in the list: a conversation's rows are only in the store for
 * the thread that is open, and the reader may export one they are not reading.
 */
async function exportConversation(conversationId: string, title: string): Promise<void> {
  const toast = useUi.getState().toast
  try {
    // The whole thread, walked page by page: the export is a document, and a document that stops at
    // the first page of a long conversation is a file the reader cannot tell is incomplete.
    const detail = await fetchWholeConversation(conversationId)
    const settings = useAssistant.getState().settings
    downloadTranscript(detail.messages, title, {
      reasoning: settings?.exportReasoning === true,
      toolCalls: settings?.exportToolCalls === true,
    })
    toast({ title: t('assistant.chat.exported', { title }), tone: 'success' })
  } catch (error) {
    toast({ title: error instanceof Error ? error.message : t('assistant.toast.failed'), tone: 'danger' })
  }
}

/**
 * The same conversation as JSON: the record rather than the document.
 *
 * Everything stored is in it, including the answers the thread can page back to, which the Markdown
 * export leaves out — it is the file a reader keeps when they want the conversation, not a readable
 * copy of it.
 */
async function exportConversationJson(conversationId: string, title: string): Promise<void> {
  const toast = useUi.getState().toast
  try {
    const payload = await api.assistant.conversationExport(conversationId)
    downloadTextFile(`${safeFileName(title || t('assistant.chat.untitled'))}.json`, JSON.stringify(payload, null, 2), 'application/json')
    toast({ title: t('assistant.chat.exported', { title }), tone: 'success' })
  } catch (error) {
    toast({ title: error instanceof Error ? error.message : t('assistant.toast.failed'), tone: 'danger' })
  }
}

/**
 * Fills the `{{name}}` slots a saved skill leaves for the turn it is used in.
 *
 * A skill is a standing arrangement — "summarise {{topic}} in five bullets" — so the slots are the part
 * that changes each time. Asking here rather than sending the braces to the model keeps the template
 * readable as a template and the question readable as a question. A cancelled dialog returns null, and
 * the skill is not inserted at all: a half-filled template is worse than none.
 */
async function fillSkillVariables(text: string): Promise<string | null> {
  const names = [...new Set([...text.matchAll(/\{\{\s*([\p{L}\p{N}_-]{1,40})\s*\}\}/gu)].map((match) => match[1]!))]
  if (!names.length) return text
  let filled = text
  for (const name of names) {
    const value = await prompt({
      title: t('assistant.skills.fill_variable', { name }),
      placeholder: name,
    })
    if (value === null) return null
    const pattern = new RegExp(`\\{\\{\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\}\\}`, 'g')
    filled = filled.replace(pattern, value.trim())
  }
  return filled
}

const QUICK_SKILL_KEYS = ['assistant.chat.ask_1', 'assistant.chat.ask_2', 'assistant.chat.ask_3', 'assistant.chat.ask_4'] as const

const SUGGESTION_KEYS = [
  'assistant.chat.ask_1',
  'assistant.chat.ask_2',
  'assistant.chat.ask_3',
  'assistant.chat.ask_4',
] as const

/**
 * Nothing is off-limits when a conversation is filed.
 *
 * The picker takes an exclusion set because moving a folder under its own descendant would delete a
 * subtree; a conversation is one row that goes where it is told, so every branch is a destination.
 */
const NOTHING_EXCLUDED: ReadonlySet<string> = new Set<string>()

/** The `lg` breakpoint asked as a question, so one surface can decide where the conversation list lives. */
const CHAT_RAIL_QUERY = '(min-width: 1024px)'

type ChatTurn = NonNullable<ReturnType<typeof useAssistant.getState>['turn']>

export const MessageTranscript = memo(function MessageTranscript({
  messages,
  timezone,
  streaming,
  selected,
  lastAnswerId,
  onTogglePicked,
  onRetry,
  onRerunWithModel,
  onStartPicking,
  onShare,
}: {
  messages: AssistantMessage[]
  timezone: string | undefined
  streaming: boolean
  selected: ReadonlySet<string> | null
  lastAnswerId: string | null
  onTogglePicked: (id: string) => void
  onRetry?: (messageId: string) => void
  onRerunWithModel?: (messageId: string, modelId: string) => void
  onStartPicking?: (messageId: string) => void
  onShare?: (messageId: string) => void
}) {
  return (
    <>
      {messages.map((message, index) => {
        const previous = messages[index - 1]
        const startsDay = !previous || dayKey(previous.createdAt, timezone) !== dayKey(message.createdAt, timezone)
        return (
          <Fragment key={message.id}>
            {startsDay && (
              <div className="flex items-center gap-2 py-1">
                <span aria-hidden className="h-px flex-1 bg-[var(--border-subtle)]" />
                <time
                  dateTime={new Date(message.createdAt).toISOString()}
                  className="shrink-0 text-[length:var(--text-10-5)] uppercase tracking-wide text-[var(--text-quaternary)]"
                >
                  {formatDay(message.createdAt, timezone)}
                </time>
                <span aria-hidden className="h-px flex-1 bg-[var(--border-subtle)]" />
              </div>
            )}
            <div className="ink-chat-row">
              <MessageRow
                message={message}
                busy={streaming}
                onRetry={message.role === 'assistant' && !streaming ? onRetry : undefined}
                onRerunWithModel={message.role === 'assistant' && !streaming ? onRerunWithModel : undefined}
                canContinue={canContinueAnswer(message, streaming, lastAnswerId)}
                canAskNext={canAskNextAnswer(message, streaming, lastAnswerId)}
                onStartPicking={onStartPicking}
                onShare={onShare}
                selection={selected ? { active: true, checked: selected.has(message.id), onToggle: () => onTogglePicked(message.id) } : undefined}
              />
            </div>
          </Fragment>
        )
      })}
    </>
  )
})

export const LiveTurnBubble = memo(function LiveTurnBubble({
  turn,
  fileIndex,
  error,
  errorCode,
}: {
  turn: ChatTurn
  fileIndex: ReturnType<typeof useAssistant.getState>['fileIndex']
  error: string | null
  errorCode: string | null
}) {
  return (
    <>
      {turn.userText && <UserBubble text={turn.userText} attachments={turn.attachments} fileIndex={fileIndex} />}
      <AssistantBubble
        text={turn.text}
        reasoning={turn.reasoning}
        tools={turn.tools}
        error={error}
        errorCode={errorCode}
        streaming={!turn.done}
        stage={turn.stage}
        sources={turn.sources}
        ttftMs={turn.ttftMs ?? null}
        usage={turn.usage ?? null}
        durationMs={turn.startedAt ? Date.now() - turn.startedAt : 0}
      />
    </>
  )
})

export function ChatView() {
  const conversations = useAssistant((state) => state.conversations)
  const activeId = useAssistant((state) => state.activeId)
  const messages = useAssistant((state) => state.messages)
  const deferredMessages = useDeferredValue(messages)
  const messagesReady = useAssistant((state) => state.messagesReady)
  const messagesError = useAssistant((state) => state.messagesError)
  // The uploads the composer just accepted are already indexed; the turn's chips read from there.
  const fileIndexForTurn = useAssistant((state) => state.fileIndex)
  const turn = useAssistant((state) => state.turn)
  const remoteStreaming = useAssistant((state) => state.remoteStreaming)
  /** The unfinished reply of a turn whose writer was interrupted rather than finished. */
  const remotePartial = useAssistant((state) => state.remotePartial)
  const remotePartialTruncated = useAssistant((state) => state.remotePartialTruncated)
  const send = useAssistant((state) => state.send)
  const loadMcpServers = useAssistant((state) => state.loadMcpServers)
  const newConversation = useAssistant((state) => state.newConversation)
  const openConversation = useAssistant((state) => state.openConversation)
  const stop = useAssistant((state) => state.stop)
  const setConversationNote = useAssistant((state) => state.setConversationNote)
  const scrollRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  const [listOpen, setListOpen] = useState(false)
  // Which presentation the conversation list gets — the rail, or the phone drawer. Asked here rather than
  // left to CSS because the list may only be mounted once; see the render below.
  const railWide = useMediaQuery(CHAT_RAIL_QUERY)
  const chatRailWidth = useUi((state) => state.chatRailWidth)
  const setLayout = useUi((state) => state.setLayout)
  const [finding, setFinding] = useState(false)
  // What the command palette asked the view for, counted rather than flagged: asking twice for the same
  // panel has to be able to raise one the reader closed in between, and a flag would already read true.
  const [modelPickerRequest, setModelPickerRequest] = useState(0)
  const [searchFocusRequest, setSearchFocusRequest] = useState(0)
  // Selection is a mode, not a modifier: a checkbox on every message all the time is furniture nobody
  // asked for in a conversation, so the ticks exist only while the reader is picking. `null` is "not
  // picking"; an empty set is "picking with nothing chosen yet", which the bar has words for.
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null)
  const picked = useMemo(
    () => (selected ? selectedMessages(messages, selected) : []),
    [messages, selected],
  )
  // These three are handed to every message row, so they keep one identity for the life of the view:
  // a row that is memoised cannot skip its render if a new callback arrives on every token.
  const togglePicked = useCallback((id: string) => setSelected((current) => {
    if (!current) return current
    const next = new Set(current)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  }), [])
  const startPicking = useCallback((id: string) => setSelected(new Set([id])), [])
  const shareMessage = useCallback((id: string) => setShareScope([id]), [])
  // The turns the share panel is open for: `null` while it is closed. One entry is "share this message"
  // from a turn's own menu, several is the picking bar's — the panel and the link are the same either
  // way, and only the scope differs.
  const [shareScope, setShareScope] = useState<string[] | null>(null)

  const title = activeId
    ? conversations.find((conversation) => conversation.id === activeId)?.title || t('assistant.chat.untitled')
    : t('assistant.chat.new_title')
  // The note this thread came from, so coming back to it still says why it exists. The title is read from
  // the notebook's own cache; a note that is gone leaves the chip with the generic label rather than a
  // blank one.
  const originNoteId = useAssistant((state) => state.conversations.find((entry) => entry.id === state.activeId)?.noteId ?? null)
  const originNoteTitle = useNotes((state) => (originNoteId ? state.notes[originNoteId]?.title : undefined))

  // Which brief this thread is answered under, read from the same row the title came from. A reader who
  // cannot see the project cannot tell why an answer sounds the way it does.
  const projects = useAssistant((state) => state.projects)
  const activeProject = useMemo(() => {
    const projectId = conversations.find((conversation) => conversation.id === activeId)?.projectId
    return projectId ? projects.find((project) => project.id === projectId) ?? null : null
  }, [conversations, activeId, projects])

  // A live reply belongs to its own conversation; only show it in the thread that owns it.
  const turnHere = turn && turn.conversationId === (activeId ?? null) ? turn : null
  // The workspace's layout is this thread's: switching conversations puts the previous thread's panes
  // away and brings the new thread's own arrangement back.
  const multiLayout = useMultiModel((state) => state.layout)
  const multiRunning = useMultiModel((state) => state.running)
  const sendAll = useMultiModel((state) => state.sendAll)
  const stopAll = useMultiModel((state) => state.stopAll)
  useEffect(() => {
    useMultiModel.getState().syncConversation(activeId)
  }, [activeId])
  const sendMessage = useCallback(
    (text: string) => (multiLayout > 1 ? sendAll(text) : send(text)),
    [multiLayout, sendAll, send],
  )
  const stopMessage = useCallback(() => {
    if (multiLayout > 1) stopAll()
    else stop()
  }, [multiLayout, stopAll, stop])
  // Streaming is about the thread on screen. A reply still arriving for a conversation the reader left
  // must not disable the composer of the one they are in — that was how a background turn locked a
  // fresh thread — while a reply another device is writing is shown but not stoppable from here.
  const streaming = (!!turnHere && !turnHere.done) || remoteStreaming || multiRunning > 0
  const showEmpty = !activeId && !turnHere
  // What the refused thread's banner says beneath its own headline.
  //
  // The store keeps the reason here, and the toast that carried it expires; the banner is what stays. It is
  // a detail and never the headline, because it is the deployment's own English and no catalog key translates
  // it — and it is dropped when it is the very sentence the headline already prints, so a refusal the route
  // gave a bare status for does not read the same line twice.
  const loadFailureDetail = messagesError && messagesError !== t('assistant.chat.load_failed') ? messagesError : null
  // One polite region for the whole thread, flipped once when a reply lands. Every stored answer used to
  // carry its own `role="log"`, which gave a long transcript dozens of live regions — and because the
  // streaming turn is a different component that is replaced once the row is saved, the region only
  // existed after the text had already changed, so the finished answer was the one thing never announced.
  const [answerAnnouncement, setAnswerAnnouncement] = useState('')
  const wasStreaming = useRef(false)

  useEffect(() => {
    if (wasStreaming.current && !streaming) setAnswerAnnouncement(t('assistant.chat.answer_ready'))
    wasStreaming.current = streaming
  }, [streaming])
  // Days are named in the assistant's own zone, the same one the bubbles print their times in.
  const timezone = useAssistant((state) => state.settings?.timezone)

  useEffect(() => {
    stickToBottom.current = true
    // A conversation switch is a different thread, so nothing that described the one being left may
    // survive it: a picker over rows that are not here, a share scope of another thread's message ids,
    // a find panel marking a transcript that is gone. This is view state, so it is dropped at the view.
    setFinding(false)
    setSelected(null)
    setShareScope(null)
  }, [activeId])

  // The server rows name whose call each third-party chip was, so the transcript reads `Context7 ·
  // query-docs` instead of the namespaced name the model was offered. One read of the reader's own rows,
  // asked once per mount, and `loadMcpServers` says out loud why it is allowed to fail.
  useEffect(() => {
    void loadMcpServers()
  }, [loadMcpServers])

  // The ask the palette left for this view, taken once the view is standing. Where the ask came from — the
  // notebook, a note's menu, the chat itself — cannot matter, so the handover is the whole contract.
  const chatIntent = useChatIntent((state) => state.intent)
  const clearChatIntent = useChatIntent((state) => state.clear)
  useEffect(() => {
    if (!chatIntent) return
    if (chatIntent === 'find') setFinding(true)
    if (chatIntent === 'conversation-search') {
      // On a wide screen the rail is already drawn, so only the phone needs its drawer; the box is the
      // one thing both presentations have to be asked of.
      setListOpen(true)
      setSearchFocusRequest((current) => current + 1)
    }
    if (chatIntent === 'model') setModelPickerRequest((current) => current + 1)
    clearChatIntent()
  }, [chatIntent, clearChatIntent])

  // The reader is following the thread, so every part of a turn that is still arriving keeps it pinned to
  // the bottom — the reasoning trace included. Left out of the deps, a long think grew off-screen and the
  // reader had to scroll to find the answer. An approval card grows the same turn without adding a tool,
  // so its arrival is counted separately: otherwise its buttons render under the composer, out of reach
  // until the reader scrolls for a control they were already looking at.
  const approvalCount = (turnHere?.tools ?? []).filter((tool) => tool.approval).length
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight
  }, [messages.length, turnHere?.text, turnHere?.reasoning, turnHere?.tools.length, turnHere?.error, approvalCount])

  // Older turns are a page away rather than part of the transcript, so the control that fetches them
  // belongs at the top of the list and the scroll position is kept where the reader left it: the new
  // page is inserted above them, and without the correction the thread jumps to its own beginning.
  const messagesHasMore = useAssistant((state) => state.messagesHasMore)
  const messagesLoadingMore = useAssistant((state) => state.messagesLoadingMore)
  const messagesHasNewer = useAssistant((state) => state.messagesHasNewer)
  const loadEarlierMessages = useAssistant((state) => state.loadEarlierMessages)
  const focusMessageId = useAssistant((state) => state.focusMessageId)
  const clearFocusMessage = useAssistant((state) => state.clearFocusMessage)
  // Derived from the loaded count rather than stored: the store's own guard reads the same list, so a
  // second flag saying "capped" could only disagree with it or go stale when a thread is switched.
  const earlierCapped = messages.length >= MAX_LOADED_MESSAGES
  // One id per mounted view, so the sentence naming the reason is the accessible description of the
  // control it explains — a disabled button is skipped by the tab order, and a reason nobody is pointed
  // at is a reason the reader finds by scrolling rather than by asking.
  const earlierCappedId = useId()
  const loadEarlier = useCallback(async () => {
    const el = scrollRef.current
    const height = el?.scrollHeight ?? 0
    const top = el?.scrollTop ?? 0
    stickToBottom.current = false
    await loadEarlierMessages()
    if (!el) return
    requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight - height + top
    })
  }, [loadEarlierMessages])

  // A search hit opens the thread around its own turn; this is what puts that turn in the middle of the
  // screen instead of leaving the reader at the end of a page they did not ask for.
  useEffect(() => {
    if (!messagesReady || !focusMessageId) return
    const nodes = scrollRef.current?.querySelectorAll<HTMLElement>('[data-chat-anchor]')
    const target = nodes ? Array.from(nodes).find((node) => node.dataset.chatAnchor === focusMessageId) : undefined
    if (target) {
      stickToBottom.current = false
      target.scrollIntoView({ block: 'center' })
    }
    clearFocusMessage()
  }, [messagesReady, focusMessageId, clearFocusMessage])

  // A reader with no model configured cannot ask anything real; the settings tab is the way out.
  const blocked = useAssistant((state) => !state.settings?.activeModelId && !state.settings?.offlineMode)

  // The side panel is the conversation's own workspace, so it has nothing to show until a thread is open.
  const canvasOpen = useAssistant((state) => state.canvasOpen)
  const setCanvasOpen = useAssistant((state) => state.setCanvasOpen)

  // Voice is a surface of its own: it does not need the side panel, and it holds the microphone only
  // while this panel is mounted.
  const [voiceOpen, setVoiceOpen] = useState(false)

  // One right-hand slot: the canvas and the resource monitor are both full-height panels, and two of
  // them would leave a phone thread with nothing. Opening either puts the other away.
  const [resourcesOpen, setResourcesOpen] = useState(false)
  const [conversationSettingsOpen, setConversationSettingsOpen] = useState(false)
  const activeConversation = activeId ? conversations.find((entry) => entry.id === activeId) ?? null : null
  // One Escape for the whole surface: a dialog or menu keeps its own key first, then a running reply
  // stops, then an editor request that is still waiting is cleared. The composer's own handler stays
  // for the case where focus is in the box and nothing else is layered above it.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || hasOpenLayer()) return
      const state = useAssistant.getState()
      if (state.turn && !state.turn.done) {
        event.preventDefault()
        state.stop()
        return
      }
      if (useEditorAi.getState().request) {
        event.preventDefault()
        useEditorAi.getState().clear()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const navigatorRef = useRef<HTMLButtonElement>(null)
  const [navigatorOpen, setNavigatorOpen] = useState(false)
  const headerMenuRef = useRef<HTMLButtonElement>(null)
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false)
  useEffect(() => {
    if (canvasOpen && resourcesOpen) setResourcesOpen(false)
  }, [canvasOpen, resourcesOpen])

  // A temporary thread has to say so where the reader is looking, or the one promise the feature makes is
  // the one thing about it they cannot see.
  const ephemeral = useAssistant((state) => state.ephemeral)
  const startTemporaryConversation = useAssistant((state) => state.startTemporaryConversation)

  // Retry re-answers the reader's last message and drops the reply that followed it, so it belongs to
  // the newest answer only — offered on an older one it would silently rewrite a different turn.
  const lastAnswer = useMemo(() => {
    const last = messages.at(-1)
    return last && last.role === 'assistant' ? last : null
  }, [messages])
  /**
   * Whether the answer this turn wrote is on the screen as a row the thread offers to carry on.
   *
   * The one question a broken stream's sentence asks before it names the continue control, and it is
   * answered by the same `canContinueAnswer` that draws the control on the row — never by a second reading
   * of the flags. A turn whose half answer has not been filed yet has no row, so it has no control, and the
   * line written beside it may not point at one; see `streamInterruptedLine`.
   *
   * A row with a history is left out too, and deliberately: `MessageParts.tsx` hides that control while the
   * reader is stepping through the older answers, and which page they are on is state this view cannot see.
   * A sentence that named the control would then be pointing at a button the reader had already scrolled
   * away from, so the promise stays with the rows that cannot be hidden.
   */
  const turnAnswerCanBePickedUp = useMemo(() => {
    const answerId = turnHere?.assistantId
    if (!answerId || !lastAnswer) return false
    const filed = messages.find((message) => message.id === answerId)
    return filed !== undefined
      && (filed.versionCount ?? 0) === 0
      && canContinueAnswer(filed, streaming, lastAnswer.id)
  }, [turnHere?.assistantId, messages, streaming, lastAnswer])
  // What the turn's own bubble prints as its failure. Everything the route refused says itself; a stream
  // whose bytes gave out says the one sentence the thread is currently able to stand behind.
  const turnError = turnHere === null ? null
    : turnHere.streamInterrupted === true
      ? streamInterruptedLine(turnAnswerCanBePickedUp)
      : turnHere.error
  const turnErrorCode = turnHere === null ? null
    : turnHere.streamInterrupted === true ? 'stream' : turnHere.errorCode ?? null
  // One identity for the whole view: the regenerate control hangs off a memoised row, and a fresh
  // closure per token would be a different prop each time the answer streamed in.
  const retryLast = useCallback(() => {
    void send('', { retry: true })
  }, [send])
  /**
   * Ask any answer again, not only the newest one.
   *
   * A turn in the middle of a thread takes everything after it with it — those turns were written on
   * top of the answer being replaced — so it asks first. The newest answer is the one the bubble's own
   * button already means, and it goes straight through.
   */
  const regenerate = useCallback(async (messageId: string, modelId?: string) => {
    const state = useAssistant.getState()
    const chosen = modelId ? { modelId } : {}
    if (state.messages.at(-1)?.id === messageId) {
      void state.send('', { retry: true, ...chosen })
      return
    }
    const agreed = await confirm({
      title: t('assistant.chat.regenerate_middle_title'),
      description: t('assistant.chat.regenerate_middle_hint'),
      confirmLabel: t('assistant.chat.regenerate'),
      tone: 'danger',
    })
    if (agreed) void state.send('', { retry: true, messageId, ...chosen })
  }, [])
  /**
   * The one retry control handed to every answer row.
   *
   * A row is memoised on its `onRetry` identity, so a closure built per message would arrive as a new prop
   * on every re-render of the view and every historical bubble would be parsed again. The message id is
   * passed in instead, and which door the press opens is read from the store's own rows: the newest answer
   * is the plain retry, an older one confirms first.
   */
  // The row is memoised on callback identity, so one stable callback serves every answer.
  const rerunWithModel = useCallback((messageId: string, modelId: string) => {
    void regenerate(messageId, modelId)
  }, [regenerate])

  const retryAnswer = useCallback((messageId: string) => {
    if (useAssistant.getState().messages.at(-1)?.id === messageId) {
      retryLast()
      return
    }
    void regenerate(messageId)
  }, [regenerate, retryLast])

  // The outline's stops are the turns the reader wrote — the only fixed points in a thread whose answers
  // vary in length. A new array on every store write would re-register the outline's scroll listener on
  // each streamed token, so it is derived only when the rows themselves change.
  const anchors = useMemo(
    () => messages.filter((message) => message.role === 'user').map((message) => ({ id: message.id, text: message.content })),
    [messages],
  )
  const navigatorItems: MenuItem[] = useMemo(
    () => anchors.map((anchor, index) => ({
      id: anchor.id,
      label: `${index + 1}. ${anchor.text.replace(/\s+/g, ' ').trim().slice(0, 60) || t('assistant.chat.untitled')}`,
      onSelect: () => {
        document.querySelector(`[data-chat-anchor="${CSS.escape(anchor.id)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      },
    })),
    [anchors],
  )
  const headerMenuItems: MenuItem[] = useMemo(() => [
    {
      id: 'temporary',
      label: t('assistant.chat.temporary_start'),
      disabled: streaming,
      onSelect: () => {
        void confirm({
          title: t('assistant.chat.temporary_confirm_title'),
          description: t('assistant.chat.temporary_confirm_hint', { days: EPHEMERAL_CONVERSATION_RETENTION_DAYS }),
          confirmLabel: t('assistant.chat.temporary_start'),
          tone: 'danger',
        }).then((agreed) => { if (agreed) startTemporaryConversation() })
      },
    },
    { id: 'voice', label: t('assistant.voice.open'), onSelect: () => setVoiceOpen(true) },
    {
      id: 'resources',
      label: t('assistant.resources.open'),
      disabled: !activeId,
      onSelect: () => {
        setResourcesOpen(true)
        setCanvasOpen(false)
      },
    },
    {
      id: 'conversation-settings',
      label: t('assistant.conversation.settings.open'),
      disabled: !activeConversation,
      onSelect: () => setConversationSettingsOpen(true),
    },
  ], [activeConversation, activeId, setCanvasOpen, startTemporaryConversation, streaming])

  return (
    <div className="flex h-full min-h-0">
      {/* One list, one mount. The rail used to draw a copy and the phone drawer another, with CSS deciding
          which was visible — but a hidden copy still runs its own effects and keeps its own row menu and
          rename dialog, so what was opened in one was invisible in the other and the taxonomy was fetched
          twice. The container is chosen from the same width the `lg` token means, so the rail keeps its
          place in the flex row and the drawer keeps the modal's focus, Escape and backdrop behaviour. */}
      {railWide ? (
        <>
          <aside style={{ width: chatRailWidth }} className="flex shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-sunken)]">
            <ConversationList activeId={activeId} onPick={() => setListOpen(false)} focusSearch={searchFocusRequest} />
          </aside>
          <Resizer
            label={t('assistant.chat.resize_rail')}
            value={chatRailWidth}
            min={PANEL_WIDTHS.chatRail.min}
            max={PANEL_WIDTHS.chatRail.max}
            onChange={(chatRailWidth) => setLayout({ chatRailWidth })}
            onReset={() => setLayout({ chatRailWidth: DEFAULT_LAYOUT.chatRailWidth })}
          />
        </>
      ) : (
        <Modal open={listOpen} onClose={() => setListOpen(false)} title={t('assistant.chat.history')} width={360} bodyClassName="p-0">
          <div className="h-[60vh]">
            <ConversationList activeId={activeId} onPick={() => setListOpen(false)} focusSearch={searchFocusRequest} />
          </div>
        </Modal>
      )}

      {/* Ctrl/Cmd+F is the reader's own reflex for this box, so it opens the thread's own find instead of
          the browser's bar over a page that is one conversation. */}
      <section
        className="relative flex min-w-0 flex-1 flex-col"
        onKeyDown={(event) => {
          // This box wraps the composer, so every keystroke in a half-written Chinese sentence bubbles
          // through here — and Escape is the key the input method is holding to drop that candidate.
          if (isImeComposing(event)) return
          // Both chords are read from `CHAT_SHORTCUTS`, which is the same table the overview prints, so a
          // rebinding has one place to go through rather than two that can disagree.
          if (isChatShortcut(event.nativeEvent, 'find', useAssistant.getState().settings?.shortcuts)) {
            event.preventDefault()
            setFinding(true)
          }
          if (isChatShortcut(event.nativeEvent, 'closePanel', useAssistant.getState().settings?.shortcuts) && finding) setFinding(false)
        }}
      >
        <div className="flex h-9 shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] px-2">
          {/* Each icon here says what its press does, to a pointer and to a tab stop: an `aria-label` is read
              by a screen reader and by nothing else, so on this row the sighted reader was left guessing. */}
          <Tooltip label={t('assistant.chat.history.tip')} side="bottom">
            <IconButton label={t('assistant.chat.history')} size="sm" className="lg:hidden" onClick={() => setListOpen(true)}>
              <History size={15} />
            </IconButton>
          </Tooltip>
          <span className="min-w-0 truncate text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            {title}
          </span>
          {activeProject && (
            <span
              className="hidden max-w-[120px] truncate rounded-[var(--r-sm)] bg-[var(--bg-inset)] px-1.5 py-0.5 text-[length:var(--text-10)] text-[var(--text-quaternary)] md:inline-block"
              title={t('assistant.chat.in_project', { name: activeProject.name })}
            >
              {activeProject.name}
            </span>
          )}
          {originNoteId && (
            <span className="group/origin hidden shrink-0 items-center overflow-hidden rounded-[var(--r-sm)] bg-[var(--bg-inset)] md:inline-flex">
              <button
                type="button"
                onClick={() => openNote(originNoteId)}
                title={t('assistant.chat.from_note')}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[length:var(--text-10)] text-[var(--text-quaternary)] hover:text-[var(--text-secondary)]"
              >
                <NotebookPen size={10} className="shrink-0" />
                <span className="max-w-[140px] truncate">{originNoteTitle || t('assistant.chat.from_note')}</span>
              </button>
              {/* The origin is written once and was never undoable, so a thread mislabelled at creation
                  stayed in that note's "conversations about it" forever. Keyboard-reachable rather than
                  hover-only, and always shown on a coarse pointer where there is no hover to wait for. */}
              <Tooltip label={t('assistant.chat.unlink_from_note.tip')} side="bottom">
                <button
                  type="button"
                  onClick={() => { if (activeId) void setConversationNote(activeId, null) }}
                  aria-label={`${t('assistant.chat.unlink_from_note')}: ${originNoteTitle || t('assistant.chat.from_note')}`}
                  className="pointer-coarse:opacity-100 flex items-center border-l border-[var(--border-subtle)] px-1 py-0.5 text-[var(--text-quaternary)] opacity-0 transition-opacity duration-[var(--dur-fast)] focus-visible:opacity-100 hover:text-[var(--text-primary)] group-hover/origin:opacity-100"
                >
                  <Link2Off size={10} aria-hidden="true" />
                </button>
              </Tooltip>
            </span>
          )}
          {ephemeral && (
            <span
              className="hidden shrink-0 rounded-[var(--r-sm)] bg-[var(--bg-inset)] px-1.5 py-0.5 text-[length:var(--text-10)] text-[var(--text-quaternary)] md:inline-block"
              title={t('assistant.chat.temporary_hint', { days: EPHEMERAL_CONVERSATION_RETENTION_DAYS })}
            >
              {t('assistant.chat.temporary')}
            </span>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {/* How full this thread is, worn where the other facts about it already live. */}
            <ContextUsageRing />
            {railWide && (
              <>
                <Tooltip label={t('assistant.chat.temporary_start.tip')} side="bottom">
                  <IconButton
                    label={t('assistant.chat.temporary_start')}
                    size="sm"
                    disabled={streaming}
                    onClick={() => {
                      void confirm({
                        title: t('assistant.chat.temporary_confirm_title'),
                        description: t('assistant.chat.temporary_confirm_hint', { days: EPHEMERAL_CONVERSATION_RETENTION_DAYS }),
                        confirmLabel: t('assistant.chat.temporary_start'),
                        tone: 'danger',
                      }).then((agreed) => {
                        if (agreed) startTemporaryConversation()
                      })
                    }}
                  >
                    <Ghost size={15} />
                  </IconButton>
                </Tooltip>
                <Tooltip label={t('assistant.voice.open')} side="bottom">
                  <IconButton label={t('assistant.voice.open')} size="sm" onClick={() => setVoiceOpen(true)}>
                    <AudioLines size={15} />
                  </IconButton>
                </Tooltip>
                <Tooltip label={t('assistant.resources.open')} side="bottom">
                  <IconButton
                    label={t('assistant.resources.open')}
                    size="sm"
                    active={resourcesOpen}
                    disabled={!activeId}
                    onClick={() => {
                      const next = !resourcesOpen
                      setResourcesOpen(next)
                      if (next) setCanvasOpen(false)
                    }}
                  >
                    <ListTree size={15} />
                  </IconButton>
                </Tooltip>
                <Tooltip label={t('assistant.conversation.settings.open')} side="bottom">
                  <IconButton
                    label={t('assistant.conversation.settings.open')}
                    size="sm"
                    disabled={!activeConversation}
                    onClick={() => setConversationSettingsOpen(true)}
                  >
                    <Settings2 size={15} />
                  </IconButton>
                </Tooltip>
              </>
            )}
            {!railWide && (
              <>
                <IconButton
                  ref={headerMenuRef}
                  label={t('common.more_actions')}
                  size="sm"
                  active={headerMenuOpen}
                  onClick={() => setHeaderMenuOpen((open) => !open)}
                >
                  <MoreHorizontal size={15} />
                </IconButton>
                <Menu
                  anchor={headerMenuRef}
                  open={headerMenuOpen}
                  onClose={() => setHeaderMenuOpen(false)}
                  items={headerMenuItems}
                  width={240}
                  align="end"
                  label={t('common.more_actions')}
                />
              </>
            )}
            {/* A toggle owes the reader which way it is about to go: naming the panel says only what the
                button belongs to, and the button already looks pressed when the panel is up. */}
            <Tooltip label={canvasOpen ? t('assistant.canvas.close') : t('assistant.canvas.show.tip')} side="bottom">
              <IconButton
                label={t('assistant.canvas.title')}
                size="sm"
                active={canvasOpen}
                onClick={() => {
                  const next = !canvasOpen
                  setCanvasOpen(next)
                  if (next) setResourcesOpen(false)
                }}
              >
                <PanelRight size={15} />
              </IconButton>
            </Tooltip>
            {/* The chord is part of the answer: this control is the one thing on the row the keyboard already
                reaches, and the overview prints the same table. */}
            <Tooltip label={t('assistant.chat.navigator')} side="bottom">
              <IconButton
                ref={navigatorRef}
                active={navigatorOpen}
                label={t('assistant.chat.navigator')}
                size="sm"
                disabled={!anchors.length}
                onClick={() => setNavigatorOpen((open) => !open)}
              >
                <ListTree size={15} />
              </IconButton>
            </Tooltip>
            <Menu
              anchor={navigatorRef}
              open={navigatorOpen}
              onClose={() => setNavigatorOpen(false)}
              items={navigatorItems}
              width={320}
              searchable={navigatorItems.length > 8}
              label={t('assistant.chat.navigator')}
            />
            <Tooltip label={finding ? t('assistant.chat.find.close.tip') : t('assistant.chat.find.tip')} combo={CHAT_SHORTCUTS.find} side="bottom">
              <IconButton active={finding} label={t('assistant.chat.find')} size="sm" onClick={() => setFinding((open) => !open)}>
                <Search size={15} />
              </IconButton>
            </Tooltip>
            <Tooltip label={t('assistant.chat.new')} side="bottom">
              <IconButton label={t('assistant.chat.new')} size="sm" onClick={newConversation} disabled={streaming} className="md:hidden">
                <Plus size={15} />
              </IconButton>
            </Tooltip>
            <Button size="sm" variant="ghost" icon={<Plus size={14} />} onClick={newConversation} disabled={streaming} className="hidden md:inline-flex">
              {t('assistant.chat.new')}
            </Button>
          </div>
        </div>

        <BranchBar conversationId={activeId} />

        <div
          ref={scrollRef}
          onScroll={(event) => {
            const el = event.currentTarget
            stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
          }}
          className="no-scrollbar min-h-0 flex-1 overflow-y-auto"
        >
          {multiLayout > 1 ? (
            <MultiModelView
              messages={messages}
              fileIndex={fileIndexForTurn}
              live={turnHere ? {
                userText: turnHere.userText,
                attachments: turnHere.attachments,
                text: turnHere.text,
                reasoning: turnHere.reasoning,
                tools: turnHere.tools,
                sources: turnHere.sources ?? [],
                error: turnError,
                done: turnHere.done,
                usage: turnHere.usage,
              } : null}
            />
          ) : showEmpty ? (
            <EmptyChat
              onPick={(text) => {
                void send(text)
              }}
            />
          ) : messagesError ? (
            // A refused thread is not an empty one. Falling through would show the reader their own
            // conversation as a blank page inviting them to start talking.
            <div className="px-4 py-16">
              <LoadFailure
                messageKey="assistant.chat.load_failed"
                detail={loadFailureDetail}
                onRetry={() => { if (activeId) void openConversation(activeId) }}
              />
            </div>
          ) : !messagesReady && !turnHere ? (
            <div className="flex justify-center py-16">
              <Spinner />
            </div>
          ) : (
            <div className="mx-auto flex w-full max-w-[720px] flex-col gap-5 px-4 py-5 md:px-6">
              {/* A short status, not the answer: re-reading a whole reply on arrival is noise for the
                  reader who is watching it stream and useless to the one who is not. */}
              <div aria-live="polite" role="status" className="sr-only">{answerAnnouncement}</div>
              {messagesHasMore && (
                <div className="flex flex-col items-center gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    // At the ceiling the control stays where it is and stops answering: it is the older
                    // turns that are still out of the transcript, and a button that vanished would read
                    // as the thread having no more above it.
                    disabled={messagesLoadingMore || earlierCapped}
                    aria-describedby={earlierCapped ? earlierCappedId : undefined}
                    onClick={() => void loadEarlier()}
                  >
                    {messagesLoadingMore ? <Spinner /> : t('assistant.chat.load_earlier')}
                  </Button>
                  {earlierCapped && (
                    <p
                      id={earlierCappedId}
                      className="max-w-[46ch] text-center text-[length:var(--text-11)] text-[var(--text-secondary)]"
                    >
                      {t('assistant.chat.earlier_capped', { limit: MAX_LOADED_MESSAGES })}
                    </p>
                  )}
                </div>
              )}
              {messagesHasNewer && activeId && (
                <div className="flex justify-center">
                  <Button size="sm" variant="secondary" onClick={() => void openConversation(activeId)}>
                    {t('assistant.chat.jump_latest')}
                  </Button>
                </div>
              )}
              {activeConversation?.summary && (
                <details className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-2 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
                  <summary className="cursor-pointer font-medium text-[var(--text-secondary)]">{t('assistant.chat.compaction_title')}</summary>
                  <p className="mt-1 leading-relaxed">{t('assistant.chat.compaction_hint')}</p>
                  <p className="mt-1.5 font-medium text-[var(--text-secondary)]">{t('assistant.chat.compaction_summary')}</p>
                  <p className="mt-0.5 whitespace-pre-wrap leading-relaxed">{activeConversation.summary}</p>
                </details>
              )}
              <MessageTranscript
                messages={deferredMessages}
                timezone={timezone}
                streaming={streaming}
                selected={selected}
                lastAnswerId={lastAnswer?.id ?? null}
                onTogglePicked={togglePicked}
                onRetry={retryAnswer}
                onRerunWithModel={rerunWithModel}
                onStartPicking={startPicking}
                onShare={shareMessage}
              />
              {turnHere && (
                <LiveTurnBubble
                  turn={turnHere}
                  fileIndex={fileIndexForTurn}
                  error={turnError}
                  errorCode={turnErrorCode}
                />
              )}
              {remoteStreaming && !turnHere && (
                <div className="flex flex-col gap-1.5">
                  <AssistantBubble text={remotePartial ?? ''} reasoning="" tools={[]} error={null} streaming stage={undefined} />
                  {/* Said out loud because the alternative is a box that will not take a question and
                      never says why. The stop control in the composer is the way out of the wait. */}
                  <p role="status" className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                    {t('assistant.chat.remote_streaming')}
                  </p>
                </div>
              )}
              {/*
               * The half answer of a turn whose writer was interrupted, and never became a row.
               *
               * A Worker isolate run out of CPU does not reach the `finally` that files an answer, so the
               * thread holds the lease that turn claimed and nothing else — the words are on the claim, and
               * the conversation read reports them. They are drawn here rather than invented into a stored
               * row because there is no row: this is the transcript's one surface for a reply that exists
               * only as what a dead request managed to renew with.
               *
               * It is shown as the bubble's own notice, the way a reply cut off at its output cap is, for
               * the reason that notice exists: an unfinished answer with no word about it looks exactly like
               * a finished one. Two facts are said, because either alone reads as the other — the worker
               * stopped, and when the ceiling on the lease column was reached, that this excerpt is itself
               * shorter than what was written. `RUN_PARTIAL_MAX_CHARS` is that ceiling and the server cuts to
               * it, so no fragment here can be longer than the number the sentence names.
               *
               * No continue control, on purpose. Continuing reads the newest *stored* row and writes from it
               * (`routes/assistant.ts` refuses a continue whose last row is not an assistant row with words
               * in it, before the claim, and `runner.ts` reads that same row to start the answer off) — a
               * fragment that lives only on a lease is exactly the case that refusal is for, so the control
               * would promise a turn the worker answers with an error. The way these words become
               * continuable is the next turn taking the claim over, which files them as the unfinished
               * answer it is; that is why the notice says this is not yet a turn of the thread.
               *
               * Hidden while a turn of this tab is on screen or a writer still holds the thread: in both
               * cases the draft on the claim is somebody's live answer, not a corpse, and this is the one
               * surface that claims it is.
               */}
              {!remoteStreaming && !turnHere && remotePartial && (
                <AssistantBubble
                  text={remotePartial}
                  reasoning=""
                  tools={[]}
                  error={remotePartialTruncated
                    ? t('assistant.chat.remote_partial_cut', { limit: RUN_PARTIAL_MAX_CHARS })
                    : t('assistant.chat.remote_partial_stopped')}
                  streaming={false}
                  stage={undefined}
                />
              )}
            </div>
          )}
        </div>

        {selected && (
          <SelectionBar
            picked={picked}
            title={title}
            onShare={() => setShareScope(picked.map((message) => message.id))}
            onDelete={() => {
              void confirm({
                title: t('assistant.chat.select_delete_title'),
                description: t('assistant.chat.select_delete_hint'),
                confirmLabel: t('common.delete'),
                tone: 'danger',
              }).then((agreed) => {
                if (!agreed) return
                void useAssistant.getState().removeMessages(picked.map((message) => message.id))
                setSelected(null)
              })
            }}
            onExit={() => setSelected(null)}
          />
        )}
        <AskUserQuestionPanel conversationId={activeId} streaming={streaming} />
        <ChatComposer
          streaming={streaming}
          sendOnEnter={useAssistant((state) => state.settings?.sendOnEnter ?? true)}
          onSend={sendMessage}
          onStop={stopMessage}
          disabled={blocked}
          modelPickerRequest={modelPickerRequest}
        />
        {multiLayout <= 1 && <ChatOutline anchors={anchors} scrollerRef={scrollRef} />}
        {finding && multiLayout <= 1 && (
          <ThreadFinder
            scroller={scrollRef}
            // The stored rows plus a finished answer that is not adopted into them yet. A stream still
            // arriving is deliberately not counted: the marks are DOM edits inside the subtree React is
            // writing into, so they are remade when the text settles rather than on every token.
            revision={transcriptRevision(deferredMessages, turnHere)}
            // The panel searches this page and has to be able to say so, so it is told what the thread
            // still holds. Both controls are the ones the top and the bottom of the transcript already
            // run — the store's own paging — and a page that arrives remakes the marks through `revision`.
            hasEarlier={messagesHasMore}
            hasLater={messagesHasNewer}
            loadingEarlier={messagesLoadingMore}
            earlierCapped={earlierCapped}
            onLoadEarlier={() => void loadEarlier()}
            onJumpLatest={() => { if (activeId) void openConversation(activeId) }}
            onClose={() => setFinding(false)}
          />
        )}
      </section>

      {canvasOpen && <CanvasPanel />}

      {resourcesOpen && activeId && (
        <SessionResourcesPanel
          conversationId={activeId}
          title={title}
          ephemeral={ephemeral}
          onClose={() => setResourcesOpen(false)}
          onOpenArtifact={(id) => {
            useAssistant.getState().selectArtifact(id)
            setCanvasOpen(true)
            setResourcesOpen(false)
          }}
        />
      )}

      {voiceOpen && <VoiceMode onClose={() => setVoiceOpen(false)} />}

      {activeConversation && (
        <ConversationSettingsDialog
          conversation={activeConversation}
          open={conversationSettingsOpen}
          onClose={() => setConversationSettingsOpen(false)}
        />
      )}

      {activeId && shareScope && (
        <ConversationSharePanel
          conversationId={activeId}
          title={title}
          messageIds={shareScope}
          onClose={() => setShareScope(null)}
        />
      )}
    </div>
  )
}

/**
 * Whether the reader can pick this answer up where it stopped.
 *
 * The status alone was the rule, and it hid the control on exactly the answer that needs it: a reply cut
 * off at the output cap is filed as an error, but the half-sentence above that notice is the thing worth
 * finishing. So the question is asked of the row's own words instead — an answer with nothing written in
 * it has nothing to carry on from, whichever flag it carries. The worker applies the same test, and a
 * reader who somehow asks for the other kind is told so rather than left watching an empty turn.
 *
 * This is also the only reading of the row that a failure sentence may use: the broken stream's line is
 * chosen with this same call, so the words cannot promise a control the transcript did not draw.
 */
export function canContinueAnswer(message: AssistantMessage, streaming: boolean, lastAnswerId: string | null): boolean {
  return message.role === 'assistant'
    && !streaming
    && message.id === lastAnswerId
    && message.content.trim().length > 0
}

/**
 * Whether this answer is the one a follow-up question can be asked from.
 *
 * The three questions a naming pass volunteers are written onto the answer that produced them, and only the
 * newest settled answer has a next turn for them to be asked into: pressing one under an older answer would
 * send the words to a thread that has already moved past it, while looking like it continued that turn. A
 * reply still being written is not an answer yet, and one the model stopped or failed to finish holds
 * nothing the reader is being invited to follow up on.
 */
export function canAskNextAnswer(message: AssistantMessage, streaming: boolean, lastAnswerId: string | null): boolean {
  return message.role === 'assistant'
    && !streaming
    && message.status === 'complete'
    && message.id === lastAnswerId
}

/**
 * Which transcript the find panel's marks are sitting on, told as the one number it takes.
 *
 * Summed magnitudes could not answer that: one new message and one typed character move
 * `messages.length + text.length` by the same amount, and a late attachment moves it by nothing, so the
 * marks went stale under a reader who had no way to ask for them back. Identity answers instead — how many
 * rows, which row is last and what is on it, and whether a turn is still being written — folded into a
 * number because the panel wants one and this runs beside a streaming answer.
 */
export function transcriptRevision(messages: readonly AssistantMessage[], turn: { done: boolean, text: string } | null): number {
  const last = messages.at(-1)
  const key = [
    messages.length,
    last?.id ?? '',
    last?.content.length ?? 0,
    last?.attachments?.length ?? 0,
    last?.tools.length ?? 0,
    // A reply still arriving is deliberately not counted: the marks are DOM edits inside the subtree
    // React is writing into, so they are remade when it settles rather than on every token.
    turn ? (turn.done ? `settled:${turn.text.length}` : 'streaming') : 'idle',
  ].join('|')
  let hash = 0
  for (const character of key) hash = (hash * 31 + character.charCodeAt(0)) | 0
  return hash
}

/**
 * One stored turn.
 *
 * Memoised because a streaming answer lives beside this list: every token re-renders the view that owns
 * the composer, and without this every historical Markdown bubble in a long thread was parsed and laid
 * out again for each one. The props that can actually change a row are the row itself and the few
 * states that show on it. The callbacks are compared because the row passes one through to its own
 * controls — which is why the view hands them over with a single identity rather than a closure per row.
 */
export const MessageRow = memo(function MessageRow({ message, onRetry, onRerunWithModel, canContinue = false, canAskNext = false, busy = false, selection, onStartPicking, onShare }: {
  message: AssistantMessage
  /** The row answers for its own id, so one callback serves the whole list. */
  onRetry?: (messageId: string) => void
  onRerunWithModel?: (messageId: string, modelId: string) => void
  /** Only the newest settled answer: continuing anything else would append to a turn already read past. */
  canContinue?: boolean
  /** Only the newest settled answer: a follow-up asked under an older one would be answered by the whole thread. */
  canAskNext?: boolean
  busy?: boolean
  selection?: MessageSelection
  onStartPicking?: (messageId: string) => void
  onShare?: (messageId: string) => void
}) {
  // A finished answer can be asked again; a half one is only ever resumed by its own retry.
  const retryLabel = message.status === 'complete' ? 'assistant.chat.regenerate' : 'assistant.chat.retry'
  const fileIndex = useAssistant((state) => state.fileIndex)
  if (message.role === 'user') {
    // The id is also the outline's anchor: a stored turn is a fixed point in the thread, while the live
    // turn below — which the server has not named yet — is not.
    return (
      <UserBubble
        text={message.content}
        attachments={message.attachments ?? []}
        fileIndex={fileIndex}
        messageId={message.id}
        busy={busy}
        createdAt={message.createdAt}
        anchorId={message.id}
        scopes={message.scopes ?? []}
        branches={message.branches}
        selection={selection}
        onStartPicking={onStartPicking}
        onShare={onShare}
      />
    )
  }
  return (
    <AssistantBubble
      text={message.content}
      // A trace restored from the row is the one this answer was written by: the fold is skipped only
      // when the model never reported any.
      reasoning={message.reasoning ?? ''}
      tools={message.tools}
      error={message.status === 'error' ? translateAssistantMessage(message.error) : null}
      cancelled={message.status === 'cancelled'}
      streaming={false}
      stage={undefined}
      messageId={message.id}
      createdAt={message.createdAt}
      onRetry={onRetry ? () => onRetry(message.id) : undefined}
      canContinue={canContinue}
      // The questions the model volunteered for this answer, and whether this is the answer they can be
      // asked from — which only the thread can say, not the row.
      suggestions={message.suggestions ?? []}
      branches={message.branches}
      canAskNext={canAskNext}
      retryLabel={retryLabel}
      usage={message.usage}
      sources={message.sources}
      attachments={message.attachments ?? []}
      feedback={message.feedback}
      // The reader's own keep, read off the row: the star has to be pressed on the device that did not
      // press it, and the mark is only ever stored in the turn.
      savedAt={message.savedAt ?? null}
      onRate={message.role === 'assistant' ? (verdict) => void useAssistant.getState().rateAnswer(message.id, verdict) : undefined}
      selection={selection}
      onStartPicking={onStartPicking}
      onShare={onShare}
      durationMs={message.durationMs ?? 0}
      ttftMs={message.ttftMs ?? null}
      onRerunWithModel={onRerunWithModel ? (modelId) => onRerunWithModel(message.id, modelId) : undefined}
      modelLabel={message.modelLabel ?? ''}
      versionCount={message.versionCount ?? 0}
      loadVersions={() => useAssistant.getState().loadAnswerVersions(message.id)}
      onActivate={(versionId) => void useAssistant.getState().activateAnswerVersion(message.id, versionId)}
    />
  )
}, (previous, next) => previous.message === next.message
  && previous.busy === next.busy
  && previous.canContinue === next.canContinue
  && previous.canAskNext === next.canAskNext
  && previous.onRetry === next.onRetry
  && previous.onRerunWithModel === next.onRerunWithModel
  && previous.onStartPicking === next.onStartPicking
  && previous.onShare === next.onShare
  // The selection object is rebuilt by the list on every render; what a row draws from it is these two.
  && (previous.selection?.active ?? false) === (next.selection?.active ?? false)
  && (previous.selection?.checked ?? false) === (next.selection?.checked ?? false))

/**
 * One of the reader's own messages, and what they may do with it.
 *
 * The row is theirs alone — copy it back out, retype it and let the answer be written again from the new
 * words, or take the turn back — so the three controls hang under the bubble rather than beside the
 * answer's footer. They are drawn only for a message that is stored: the live turn's copy of the same
 * words has no row to edit and no answer to displace yet, and `busy` is the turn that is still being
 * written, which the server refuses to have re-taken under it.
 */
export function UserBubble({
  text,
  attachments = [],
  fileIndex = {},
  messageId,
  busy = false,
  createdAt,
  anchorId,
  scopes = [],
  branches = [],
  selection,
  onStartPicking,
  onShare,
}: {
  text: string
  attachments?: string[]
  fileIndex?: Record<string, ChatAttachment>
  messageId?: string
  busy?: boolean
  /** When the reader wrote it; absent on the live turn, which has no row yet. */
  createdAt?: number
  anchorId?: string
  /** What this turn was allowed to read, as it was stored with the question. */
  scopes?: AssistantTurnScope[]
  branches?: Array<{ id: string, title: string, targetMessageId: string }>
  selection?: MessageSelection
  onStartPicking?: (messageId: string) => void
  onShare?: (messageId: string) => void
}) {
  const [copied, setCopied] = useState(false)
  const [draft, setDraft] = useState<string | null>(null)
  const timezone = useAssistant((state) => state.settings?.timezone)
  // Whether this is the newest stored turn, subscribed rather than read out of the store during render:
  // the dialog offers a branch as soon as something exists below the message to keep, and a `getState()`
  // here would be a snapshot that only an unrelated re-render of the row ever refreshed. Selected as one
  // boolean per row, so the row that stops being the newest is the only one that redraws and the memo
  // above keeps its win.
  const isLatestMessage = useAssistant((state) => state.messages.at(-1)?.id === messageId)
  const toast = useUi((state) => state.toast)
  const menu = useMessageMenu()
  const removable = !!messageId && !!text
  // The pair goes together, so the question the reader is about to lose is spelled out in the dialog
  // rather than deleted on a single press. Both the hover row and the menu reach it through here.
  const askToDelete = () => {
    if (!messageId) return
    void confirm({
      title: t('assistant.chat.delete_message_title'),
      description: t('assistant.chat.delete_message_hint'),
      confirmLabel: t('common.delete'),
      tone: 'danger',
    }).then((agreed) => {
      if (agreed) void useAssistant.getState().removeMessage(messageId)
    })
  }
  return (
    <div
      data-chat-anchor={anchorId}
      onContextMenu={text ? menu.onContextMenu : undefined}
      className="flex animate-[ink-fade-in_var(--dur-base)_var(--ease-out)] items-start justify-end gap-2"
    >
      {selection?.active && messageId && (
        <SelectionTick
          label={t('assistant.chat.select_messages')}
          checked={selection.checked}
          onToggle={selection.onToggle}
        />
      )}
      <div className="group flex max-w-[85%] flex-col items-end gap-1">
        {/* The pins were a choice about this one question, and they outlive the composer chips that made
            them: a reader coming back to an answer that only knew one note should be able to see why. */}
        <AnswerScopeProvenance scopes={scopes} />
        {attachments.length > 0 && <MessageAttachments ids={attachments} index={fileIndex} />}
        {text && (
          <div className="break-words rounded-[var(--r-lg)] rounded-br-[var(--r-xs)] bg-[var(--accent-soft)] px-3 py-2 text-[length:var(--text-13-5)] leading-relaxed text-[var(--text-primary)]">
            {/* The reader's own words are Markdown too: a `[[note]]` the composer inserted, a fenced
                block pasted in, a list typed out — all of them mean what they say. Formulas, diagrams
                and charts are declined because a chat bubble is a sentence, not a document, and the
                three of them are the only channels that would pull a library in to draw one.
                An embed is not one of those: the composer writes `![[note]]` for the same reason it
                writes `[[note]]`, and the box it draws is only ever filled by the pass that resolves it.
                Left out, the question keeps saying "Loading" at the top of a thread the reader has since
                answered — so the bubble's own words are the document it resolves against, unnamed, and a
                note that is not in the vault is named by the renderer's own error state. */}
            <MarkdownBody
              source={text}
              className="ink-chat-prose ink-chat-authored"
              math={false}
              mermaid={false}
              chart={false}
              // The same rule as an answer's: this is one body per turn in a list the reader opens at its
              // end, and the markup stays on the page whether or not it has been drawn yet.
              deferOffscreen
              links={CHAT_MENTION_LINKS}
              embeds={{ content: text, title: '' }}
            />
          </div>
        )}
        {text && (
          <div className="flex items-center gap-0.5 transition-opacity duration-[var(--dur-fast)] md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
            {createdAt && (
              <time
                dateTime={new Date(createdAt).toISOString()}
                className="mr-1 shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)]"
              >
                {formatInZone(createdAt, timezone)}
              </time>
            )}
            <IconButton
              size="sm"
              label={copied ? t('assistant.chat.copied') : t('assistant.chat.copy')}
              onClick={() => {
                void copyText(text).then((ok) => {
                  if (!ok) {
                    toast({ title: t('preview.could_not_copy'), tone: 'danger' })
                    return
                  }
                  setCopied(true)
                  window.setTimeout(() => setCopied(false), COPY_RESET_MS)
                })
              }}
            >
              {copied ? <Check size={14} /> : <Copy size={14} />}
            </IconButton>
            <MessageBranches branches={branches} />
            {removable && (
              <>
                <IconButton size="sm" label={t('assistant.chat.edit_message')} disabled={busy} onClick={() => setDraft(text)}>
                  <Pencil size={14} />
                </IconButton>
                <IconButton size="sm" label={t('assistant.chat.delete_message')} disabled={busy} onClick={askToDelete}>
                  <Trash2 size={14} />
                </IconButton>
              </>
            )}
            <span ref={menu.buttonRef}>
              <IconButton size="sm" label={t('assistant.chat.message_actions')} onClick={menu.openFromButton}>
                <MoreHorizontal size={14} />
              </IconButton>
            </span>
          </div>
        )}
      </div>
      <MessageMenu
        menu={menu}
        target={{
          role: 'user',
          text,
          ...(removable ? { onEdit: () => setDraft(text), onDelete: askToDelete } : {}),
          ...(messageId ? { onFork: () => void useAssistant.getState().forkFrom(messageId) } : {}),
          ...(messageId ? { onSaveAsTask: () => saveMessageAsTask(text, useAssistant.getState().activeId) } : {}),
          ...(messageId && onStartPicking ? { onSelect: () => onStartPicking(messageId) } : {}),
          ...(messageId && onShare ? { onShare: () => onShare(messageId) } : {}),
        }}
      />
      {draft !== null && messageId && (
        <EditMessageDialog
          text={draft}
          // A branch is only worth offering when there is something below this turn to keep, which the
          // subscribed row above answers without waiting for an unrelated render.
          canBranch={!isLatestMessage}
          onClose={() => setDraft(null)}
          onSave={async (content, keepBranch) => {
            const edit = useAssistant.getState().editMessage
            if (keepBranch) await edit(messageId, content, { keepBranch: true })
            else await edit(messageId, content)
            return useAssistant.getState().messages.find((message) => message.id === messageId)?.content === content
          }}
        />
      )}
    </div>
  )
}

/**
 * Retyping one of the reader's own messages.
 *
 * The words are the only thing being edited, so this is a box and nothing else — but the answer that hung
 * below them was written from the old text and the thread is asked again from here, which the note under
 * the box says out loud: saving is not a silent rewrite of a transcript.
 */
function EditMessageDialog({ text, canBranch = false, onClose, onSave }: {
  text: string
  /** Whether the turns below this one can be kept as a branch. False for the newest turn. */
  canBranch?: boolean
  onClose: () => void
  onSave: (content: string, keepBranch: boolean) => Promise<boolean>
}) {
  const [value, setValue] = useState(text)
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<WriteFailure | null>(null)
  const trimmed = value.trim()
  const unchanged = !trimmed || trimmed === text.trim()
  const save = async (keepBranch: boolean) => {
    if (saving || unchanged) return
    setSaving(true)
    setFailure(null)
    try {
      if (await onSave(trimmed, keepBranch)) onClose()
      else setFailure(refusalFor(null))
    } catch (error) {
      setFailure({ headline: t('assistant.toast.failed'), detail: error instanceof Error ? error.message : null })
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal
      open
      onClose={() => { if (!saving) onClose() }}
      title={t('assistant.chat.edit_message_title')}
      description={t('assistant.chat.edit_message_hint')}
      width={480}
      footer={(
        <>
          <Button variant="secondary" disabled={saving} onClick={onClose}>{t('common.cancel')}</Button>
          {canBranch && (
            <Button variant="ghost" disabled={unchanged || saving} onClick={() => void save(true)}>
              {t('assistant.chat.edit_keep_branch')}
            </Button>
          )}
          <Button variant="primary" disabled={unchanged || saving} onClick={() => void save(false)}>
            {t('assistant.chat.edit_message_save')}
          </Button>
        </>
      )}
    >
      <div className="space-y-2">
        {failure && <SaveFailure failure={failure} />}
        <Textarea
          autoFocus
          rows={6}
          aria-label={t('assistant.chat.edit_message_title')}
          aria-invalid={failure ? true : undefined}
          value={value}
          disabled={saving}
          onChange={(event) => setValue(event.target.value)}
        />
      </div>
    </Modal>
  )
}

/**
 * Exported so a test can pin the conversation box to the shared filter box. `ChatView` mounts one copy at a
 * time — the rail on a wide screen, the drawer on a narrow one — because two copies each kept their own row
 * menu and rename dialog out of the other's sight.
 */
export function ConversationList({ activeId, onPick, focusSearch = 0 }: {
  activeId: string | null
  onPick: () => void
  /**
   * How many times the palette has asked for this box, counted rather than flagged.
   *
   * A flag would already be true the second time, and an ask that arrives while the reader is nowhere near
   * the chat app has to be spent when the list is finally drawn rather than lost.
   */
  focusSearch?: number
}) {
  const conversations = useAssistant((state) => state.conversations)
  const query = useAssistant((state) => state.conversationQuery)
  const setQuery = useAssistant((state) => state.setConversationQuery)
  const openConversation = useAssistant((state) => state.openConversation)
  const newConversation = useAssistant((state) => state.newConversation)
  const renameConversation = useAssistant((state) => state.renameConversation)
  const loadTaxonomy = useAssistant((state) => state.loadTaxonomy)
  const hasMore = useAssistant((state) => state.conversationsHasMore)
  const loadingMore = useAssistant((state) => state.conversationsLoadingMore)
  const loadingConversations = useAssistant((state) => state.conversationsLoading)
  const conversationsError = useAssistant((state) => state.conversationsError)
  const loadMore = useAssistant((state) => state.loadMoreConversations)
  const picks = useAssistant((state) => state.conversationPicks)
  const startPicking = useAssistant((state) => state.startPickingConversations)
  const togglePick = useAssistant((state) => state.toggleConversationPick)
  const cancelPicking = useAssistant((state) => state.cancelConversationPicks)
  const archivePicked = useAssistant((state) => state.archivePickedConversations)
  const deletePicked = useAssistant((state) => state.deletePickedConversations)
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<AssistantConversation | null>(null)
  const [draft, setDraft] = useState('')
  const [renameSaving, setRenameSaving] = useState(false)
  const [renameFailure, setRenameFailure] = useState<WriteFailure | null>(null)
  const commitRename = async () => {
    if (!renaming || !draft.trim() || renameSaving) return
    const title = draft.trim()
    setRenameSaving(true)
    setRenameFailure(null)
    try {
      await renameConversation(renaming.id, title)
      if (useAssistant.getState().conversations.some((entry) => entry.id === renaming.id && entry.title === title)) {
        setRenaming(null)
      } else {
        setRenameFailure(refusalFor(null))
      }
    } catch (error) {
      setRenameFailure({ headline: t('assistant.toast.failed'), detail: error instanceof Error ? error.message : null })
    } finally {
      setRenameSaving(false)
    }
  }
  // The box stops typing for `DEBOUNCE.search` before the settled text reaches the store, because a
  // keystroke that commits it there asks the server for the whole list again.
  const { draft: searchDraft, setDraft: setSearchDraft } = useDebouncedDraft(query, (next) => {
    void setQuery(next)
  }, DEBOUNCE.search)
  // The shared box's own grammar check. Matching is the server's, so what the box can answer here is
  // whether what was typed is a pattern at all — see the note on `FilterInput` below.
  const searchQuery = useMemo(() => compileQuery(searchDraft), [searchDraft])
  const searchRef = useRef<HTMLInputElement>(null)
  // The palette's ask, taken by the copy of this list the reader can actually see: the rail on a wide
  // screen, the drawer on a narrow one. Zero is "nothing was asked", so a fresh mount never steals focus.
  useEffect(() => {
    if (!focusSearch) return
    searchRef.current?.focus()
  }, [focusSearch])

  // Counts move whenever a conversation is filed or a turn adds one, so the tree rides along with it.
  useEffect(() => {
    void loadTaxonomy()
  }, [loadTaxonomy, conversations.length])

  // A restored flag tab is already drawing its shortlist, and `setListTab` only asks for one when the
  // reader clicks, so the list they left open has to be fetched here, once, on the way in.
  useEffect(() => {
    const state = useAssistant.getState()
    if (state.listTab === 'starred' || state.listTab === 'pinned') void state.loadFlagged()
  }, [])

  // The list is sorted by the server; a pinned row would reappear on every page of a keyset cursor,
  // so the order is applied here where the whole set is in hand.
  const ordered = useMemo(
    () => query.trim() ? conversations : conversations.toSorted((left, right) => Number(right.pinned) - Number(left.pinned) || right.updatedAt - left.updatedAt),
    [conversations, query],
  )

  return (
    // min-w-0 is not decoration: as a flex item this column would otherwise grow to its content's
    // min-content width and paint the search box and the row menus across the thread.
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col">
      {/* The reference project puts a start-a-chat button at the head of the list as well as in the
          thread header, and a reader scanning the list looks for it there. */}
      <div className="flex flex-col gap-2 p-2 pt-1">
        <div className="flex gap-1.5">
          <Button size="sm" variant="secondary" block icon={<Plus size={14} />} onClick={() => { newConversation(); onPick() }}>
            {t('assistant.chat.new')}
          </Button>
          {/* Picking is a mode the reader enters on purpose: a tick on every row all the time is
              furniture, and the one action it enables is not one anybody reaches for daily. */}
          <IconButton
            label={picks ? t('assistant.chat.pick_cancel') : t('assistant.chat.pick_start')}
            size="sm"
            variant={picks ? 'secondary' : 'ghost'}
            active={!!picks}
            onClick={() => (picks ? cancelPicking() : startPicking())}
          >
            <ListChecks size={14} />
          </IconButton>
        </div>
        {/* The same box the notebook's rails draw: search icon, clear control, Escape that takes the text
            back out, and the shared refusal when what was typed is not a pattern. The chrome is shared,
            the matching is not — this list is answered by the server's `LIKE` over the title and the
            message bodies (`src/worker/assistant/store.ts`). The vault's Omnisearch asks the very same
            endpoint (`features/omnisearch/conversation-results.ts`) rather than indexing a thread
            anywhere new, and this box stays because it filters the list the reader is already looking at.
            The settled text is handed on verbatim, exactly as the bare `Input` did: `/expression/` is a
            promise the conversation endpoint has yet to keep, and the grammar check is the part a box
            with a server behind it can honestly offer. */}
        <FilterInput
          size="sidebar"
          className="mt-0"
          value={searchDraft}
          onChange={setSearchDraft}
          query={searchQuery}
          inputRef={searchRef}
          label={t('assistant.chat.search')}
          placeholder={t('assistant.chat.search')}
        />
      </div>
      <ConversationTabStrip />
      <ConversationTaxonomyPanel onOpen={onPick} />
      {conversationsError && (
        <div role="alert" className="mx-2 mb-1 flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--danger)] bg-[var(--bg-surface)] px-2 py-1.5 text-[length:var(--text-11)] text-[var(--danger)]">
          <span className="min-w-0 flex-1 break-words">{t('assistant.chat.load_failed')}{conversationsError ? `: ${conversationsError}` : ''}</span>
          <Button size="sm" variant="secondary" loading={loadingConversations} onClick={() => { void useAssistant.getState().loadConversations() }}>
            {t('common.retry')}
          </Button>
        </div>
      )}
      <nav
        aria-label={t('assistant.chat.list')}
        // The list is paged, so reaching the bottom is what asks for the next page. The margin is a
        // screenful short of the end, which is when a reader is close enough to need it.
        onScroll={(event) => {
          const el = event.currentTarget
          if (hasMore && !loadingMore && el.scrollHeight - el.scrollTop - el.clientHeight < 240) void loadMore()
        }}
        className="no-scrollbar min-h-0 w-full min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-1.5 pb-2"
      >
        {!ordered.length ? (
          loadingConversations && query.trim() ? (
            <div role="status" className="flex justify-center px-2 py-6 text-[length:var(--text-12)] text-[var(--text-quaternary)]">
              <Spinner />
              <span className="sr-only">{t('common.loading')}</span>
            </div>
          ) : (
            <p className="px-2 py-6 text-center text-[length:var(--text-12)] text-[var(--text-quaternary)]">
              {query.trim() ? t('assistant.chat.no_matches') : t('assistant.chat.empty')}
            </p>
          )
        ) : (
          <ul className="flex flex-col gap-px">
            {ordered.map((conversation) => (
              <ConversationRow
                key={conversation.id}
                conversation={conversation}
                active={conversation.id === activeId}
                menuOpen={menuFor === conversation.id}
                onToggleMenu={() => setMenuFor(menuFor === conversation.id ? null : conversation.id)}
                onCloseMenu={() => setMenuFor(null)}
                picking={!!picks}
                picked={!!picks?.has(conversation.id)}
                onTogglePick={() => togglePick(conversation.id)}
                onOpen={() => {
                  // A search row carries the turn its words were found in; opening the thread lands there.
                  void openConversation(conversation.id, conversation.match ? { focusMessageId: conversation.match.messageId } : undefined)
                  onPick()
                }}
                onRename={() => {
                  setDraft(conversation.title)
                  setRenaming(conversation)
                }}
              />
            ))}
          </ul>
        )}
        {loadingMore && (
          <div className="flex justify-center py-3">
            <Spinner />
          </div>
        )}
      </nav>
      {picks && (
        <div className="flex shrink-0 items-center gap-1 border-t border-[var(--border-subtle)] px-2 py-1.5">
          <span className="min-w-0 flex-1 truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {t('assistant.chat.picked', { count: picks.size })}
          </span>
          <IconButton
            label={t('assistant.chat.archive')}
            size="sm"
            disabled={!picks.size}
            onClick={() => void archivePicked()}
          >
            <Archive size={13} />
          </IconButton>
          <IconButton
            label={t('assistant.chat.delete')}
            size="sm"
            disabled={!picks.size}
            onClick={() => {
              void confirm({
                title: t('assistant.chat.pick_delete_title'),
                description: t('assistant.chat.pick_delete_hint', { count: picks.size }),
                confirmLabel: t('common.delete'),
                tone: 'danger',
              }).then((agreed) => {
                if (agreed) void deletePicked()
              })
            }}
          >
            <Trash2 size={13} />
          </IconButton>
        </div>
      )}

      <Modal
        open={!!renaming}
        onClose={() => { if (!renameSaving) setRenaming(null) }}
        title={t('assistant.chat.rename')}
        width={380}
        footer={(
          <>
            <Button variant="ghost" disabled={renameSaving} onClick={() => setRenaming(null)}>{t('common.cancel')}</Button>
            <Button disabled={renameSaving || !draft.trim()} onClick={() => void commitRename()}>
              {t('common.save')}
            </Button>
          </>
        )}
      >
        <div className="space-y-2">
          {renameFailure && <SaveFailure failure={renameFailure} />}
          <Input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            maxLength={200}
            autoFocus
            disabled={renameSaving}
            invalid={!!renameFailure}
            aria-label={t('assistant.chat.rename')}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                void commitRename()
              }
            }}
          />
        </div>
      </Modal>
    </div>
  )
}

/**
 * One row of the list, with the menu anchor of its own.
 *
 * The anchor has to live here: a single ref shared by every row ends up pointing at whichever row
 * rendered last, so the menu of the first conversation opens beside the last one.
 */
function ConversationRow({
  conversation,
  active,
  menuOpen,
  onToggleMenu,
  onCloseMenu,
  onOpen,
  onRename,
  picking = false,
  picked = false,
  onTogglePick,
}: {
  conversation: AssistantConversation
  active: boolean
  menuOpen: boolean
  onToggleMenu: () => void
  onCloseMenu: () => void
  onOpen: () => void
  onRename: () => void
  /** The list is in picking mode: a press ticks the row instead of opening it. */
  picking?: boolean
  picked?: boolean
  onTogglePick?: () => void
}) {
  const pinConversation = useAssistant((state) => state.pinConversation)
  const deleteConversation = useAssistant((state) => state.deleteConversation)
  const folderNodes = useAssistant((state) => state.folderNodes)
  const tagNodes = useAssistant((state) => state.tagNodes)
  const moveConversation = useAssistant((state) => state.moveConversation)
  const toggleConversationTag = useAssistant((state) => state.toggleConversationTag)
  const starConversation = useAssistant((state) => state.starConversation)
  const archiveConversation = useAssistant((state) => state.archiveConversation)
  const attachNewTag = useAssistant((state) => state.attachNewTag)
  const projects = useAssistant((state) => state.projects)
  const setConversationProject = useAssistant((state) => state.setConversationProject)
  const anchor = useRef<HTMLSpanElement>(null)
  const [sharing, setSharing] = useState(false)
  const title = conversation.title || t('assistant.chat.untitled')
  const assigned = new Set((conversation.tags ?? []).map((tag) => tag.id))

  // The picker names the thing being moved. A conversation carries no folder mark of its own, and it
  // moves whole, so — unlike a folder being moved into its own descendant — no branch is off-limits.
  const moveSubject: MoveMenuFolder = { id: conversation.id, name: title, children: [], directNotes: 0 }

  const tagItems = [
    ...tagNodes.map((tag) => ({
      id: `tag-${tag.id}`,
      label: tag.name,
      checked: assigned.has(tag.id),
      onSelect: () => void toggleConversationTag(conversation.id, tag.id, !assigned.has(tag.id)),
    })),
    {
      id: 'tag-new',
      label: t('assistant.chat.new_tag'),
      separatorBefore: tagNodes.length > 0,
      onSelect: () => {
        void prompt({ title: t('assistant.chat.new_tag'), placeholder: t('assistant.chat.tag_name') })
          .then(async (name) => {
            if (!name?.trim()) return
            // Brought in on the click rather than with the row: the tags module's own graph reaches the
            // note store and the drawing editors, and none of that is something this menu needs to draw.
            const { createTag } = await import('../tags/tagMutations')
            // The tags feature's own entry point, which is the part that can say what went wrong: it
            // refuses a name a tag cannot be called, answers a name already taken with the tag that
            // exists, and toasts either way. Nothing here catches the server's answer and hides it.
            const tagId = createTag(name)
            if (tagId) void attachNewTag(conversation.id, tagId)
          })
      },
    },
  ]

  // A conversation answers under one project's brief at a time, so the picker is a flat list with the
  // current one ticked and a way back out. An empty list says why rather than opening onto nothing.
  const projectItems: MenuItem[] = projects.length
    ? [
        ...(conversation.projectId
          ? [{ id: 'project-out', label: t('assistant.projects.remove_conversation'), onSelect: () => void setConversationProject(conversation.id, null) }]
          : []),
        ...projects.map((project) => ({
          id: `project-${project.id}`,
          label: project.name,
          checked: conversation.projectId === project.id,
          onSelect: () => void setConversationProject(conversation.id, project.id),
        })),
      ]
    : [{ id: 'project-empty', label: t('assistant.projects.move_needs_project'), disabled: true }]

  return (
    <li
      className="group relative"
      draggable
      title={t('assistant.chat.drop_into_folder')}
      onDragStart={(event) => writeConversationDrag(event, conversation.id)}
      onContextMenu={(event) => { event.preventDefault(); onToggleMenu() }}
    >
      <button
        type="button"
        onClick={picking ? onTogglePick : onOpen}
        aria-pressed={picking ? picked : undefined}
        className={cn(
          'flex w-full flex-col items-start gap-0.5 rounded-[var(--r-sm)] px-2 py-1.5 pr-7 text-left',
          'transition-colors duration-[var(--dur-fast)]',
          active
            ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
          picking && picked && 'bg-[var(--accent-soft)] text-[var(--text-primary)]',
        )}
      >
        <span className="flex w-full min-w-0 items-center gap-1">
          {picking && (
            <span
              aria-hidden
              className={cn(
                'flex size-3.5 shrink-0 items-center justify-center rounded-[var(--r-xs)] border',
                picked ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]' : 'border-[var(--border-strong)]',
              )}
            >
              {picked && <Check size={9} />}
            </span>
          )}
          {conversation.pinned && <span role="img" aria-label={t('assistant.chat.pin')} className="text-[length:var(--text-9)] text-[var(--accent)]">●</span>}
          {conversation.starred && (
            <span aria-label={t('assistant.chat.tab.starred')} role="img" className="shrink-0 text-[var(--warning)]">
              <Star size={10} className="fill-current" />
            </span>
          )}
          <span className="min-w-0 flex-1 truncate text-[length:var(--text-12-5)]">{title}</span>
        </span>
        {conversation.match && (
          // The excerpt is why a row was a hit: a thread titled "untitled" that contains the word two
          // hundred turns in is otherwise indistinguishable from every other row in the list.
          <span className="line-clamp-2 w-full text-[length:var(--text-10-5)] leading-snug text-[var(--text-tertiary)]">
            {conversation.match.snippet}
          </span>
        )}
        <span className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{relativeTime(conversation.updatedAt)}</span>
      </button>
      <span ref={anchor} className="absolute right-1 top-1.5">
        <IconButton
          label={t('assistant.chat.options', { title })}
          size="xs"
          onClick={onToggleMenu}
        >
          <MoreHorizontal size={14} />
        </IconButton>
      </span>
      {sharing && (
        <ConversationSharePanel conversationId={conversation.id} title={title} onClose={() => setSharing(false)} />
      )}
      <Menu
        anchor={anchor}
        open={menuOpen}
        onClose={onCloseMenu}
        zIndex={Z_INDEX.pinnedMenu}
        items={[
          {
            id: 'pin',
            label: conversation.pinned ? t('assistant.chat.unpin') : t('assistant.chat.pin'),
            onSelect: () => void pinConversation(conversation.id, !conversation.pinned),
          },
          {
            id: 'star',
            label: conversation.starred ? t('assistant.chat.unstar') : t('assistant.chat.star'),
            onSelect: () => void starConversation(conversation.id, !conversation.starred),
          },
          { id: 'rename', label: t('assistant.chat.rename'), onSelect: onRename },
          {
            id: 'archive',
            label: conversation.archived ? t('assistant.chat.unarchive') : t('assistant.chat.archive'),
            // Not a delete and not a star: the thread stays whole and searchable, and the archive tab is
            // where it can be read — or taken back out — again.
            onSelect: () => void archiveConversation(conversation.id, !conversation.archived),
          },
          {
            id: 'folder',
            label: t('assistant.chat.move_to'),
            separatorBefore: true,
            // The notes rail's own picker: a cascade that puts each level beside the row that opens it,
            // walks it with the arrows, marks where the conversation already sits and refuses to choose
            // it again. The submenu used to be one flat list with the depth written into the label, which
            // looked like a tree and was not one.
            submenu: ({ closeMenu }) => (
              <FolderMoveMenu
                tree={moveMenuTree(folderNodes)}
                subject={moveSubject}
                currentParentId={conversation.folderId ?? null}
                excludedIds={NOTHING_EXCLUDED}
                onSelect={(parentId) => {
                  void moveConversation(conversation.id, parentId)
                  closeMenu()
                }}
              />
            ),
          },
          {
            id: 'project',
            label: t('assistant.chat.move_to_project'),
            submenu: submenuFor(projectItems),
            subItems: projectItems,
          },
          {
            id: 'tags',
            label: t('assistant.chat.tags'),
            submenu: submenuFor(tagItems),
            subItems: tagItems,
          },
          {
            id: 'share',
            label: t('assistant.share.title'),
            separatorBefore: true,
            onSelect: () => {
              onCloseMenu()
              setSharing(true)
            },
          },
          {
            id: 'export',
            label: t('assistant.chat.export_markdown'),
            separatorBefore: true,
            onSelect: () => {
              void exportConversation(conversation.id, title)
            },
          },
          {
            id: 'export-json',
            label: t('assistant.chat.export_json'),
            onSelect: () => {
              void exportConversationJson(conversation.id, title)
            },
          },
          {
            id: 'save-note',
            label: t('assistant.note.save_conversation'),
            onSelect: () => {
              // Saved from the row rather than from the open thread: the note is the conversation the
              // reader picked here, which need not be the one they left behind.
              void saveConversationAsNote(conversation.id)
            },
          },
          {
            id: 'delete',
            label: t('assistant.chat.delete'),
            tone: 'danger',
            onSelect: () => {
              void confirm({
                title: t('assistant.chat.delete'),
                description: t('assistant.chat.delete_hint', { title }),
                confirmLabel: t('assistant.chat.delete'),
                tone: 'danger',
              }).then((yes) => {
                if (yes) void deleteConversation(conversation.id)
              })
            },
          },
        ]}
      />
    </li>
  )
}

function EmptyChat({ onPick }: { onPick: (text: string) => void }) {
  const agentName = useAssistant((state) => state.settings?.agentName)
  const conversations = useAssistant((state) => state.conversations)
  const openConversation = useAssistant((state) => state.openConversation)
  const greeting = hourGreeting()
  return (
    <div className="mx-auto flex min-h-full w-full max-w-[620px] flex-col justify-center px-5 py-8">
      <p className="text-[length:var(--text-11)] font-semibold uppercase tracking-[var(--tracking-label)] text-[var(--text-quaternary)]">
        {agentName || t('assistant.app.title')}
      </p>
      <h2 className="mt-2 font-serif text-[length:var(--text-22)] font-semibold tracking-[var(--tracking-title)] text-[var(--text-primary)]">
        {greeting}
      </h2>
      <p className="mt-1 text-[length:var(--text-13)] text-[var(--text-secondary)]">{t('assistant.chat.prompt')}</p>
      <ul className="mt-5 flex flex-col gap-1.5">
        {SUGGESTION_KEYS.map((key) => (
          <li key={key}>
            <button
              type="button"
              onClick={() => onPick(t(key))}
              className={cn(
                'group flex w-full items-center justify-between gap-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-left text-[length:var(--text-12-5)]',
                'text-[var(--text-secondary)] transition-[background-color,border-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
                'hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <span className="min-w-0">{t(key)}</span>
              <ArrowUpRight size={13} className="shrink-0 text-[var(--text-quaternary)] transition-colors duration-[var(--dur-fast)] group-hover:text-[var(--accent)]" />
            </button>
          </li>
        ))}
      </ul>
      {conversations.length > 0 && (
        <div className="mt-7">
          <p className="mb-1.5 text-[length:var(--text-10-5)] font-semibold uppercase tracking-[var(--tracking-label)] text-[var(--text-quaternary)]">
            {t('assistant.chat.recent')}
          </p>
          <ul className="flex flex-col">
            {conversations.slice(0, 4).map((conversation) => (
              <li key={conversation.id}>
                <button
                  type="button"
                  onClick={() => void openConversation(conversation.id)}
                  className="flex w-full items-baseline justify-between gap-3 rounded-[var(--r-sm)] px-2 py-1 text-left text-[length:var(--text-12)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <span className="min-w-0 truncate">{conversation.title || t('assistant.chat.untitled')}</span>
                  <span className="shrink-0 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{relativeTime(conversation.updatedAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

/**
 * The context the notebook's own pointer is adding to the next turn.
 *
 * The open note and folder ride along with every turn so "summarise this" works without naming anything,
 * but a pointer the reader cannot see is one they cannot correct — so each is drawn here and can be
 * taken off. Taking one off lasts for this thread only; the next thread starts from the pointer again.
 */
function ContextStrip() {
  const dockSurface = useAssistant((state) => state.dockSurface)
  const activeNoteId = useUi((state) => state.activeNoteId)
  const folderId = useUi((state) => state.folderId)
  const noteTitle = useNotes((state) => (activeNoteId ? state.notes[activeNoteId]?.title : undefined))
  const folderName = useNotes((state) => (folderId ? state.folders.find((folder) => folder.id === folderId)?.name : undefined))
  const noteOn = useAssistant((state) => state.noteContextOn)
  const folderOn = useAssistant((state) => state.folderContextOn)
  const canvasOpen = useAssistant((state) => state.canvasOpen)
  const canvasOn = useAssistant((state) => state.canvasContextOn)
  const activeArtifactId = useAssistant((state) => state.activeArtifactId)
  const artifactTitle = useAssistant((state) => state.artifacts.find((entry) => entry.id === state.activeArtifactId)?.title)
  const todoContext = useAssistant((state) => state.todoContext)
  const todoOn = useAssistant((state) => state.todoContextOn)
  const setNoteContext = useAssistant((state) => state.setNoteContext)
  const setFolderContext = useAssistant((state) => state.setFolderContext)
  const setCanvasContext = useAssistant((state) => state.setCanvasContext)
  const setTodoContextOn = useAssistant((state) => state.setTodoContextOn)
  const chips: Array<{ id: string, icon: React.ReactNode, label: string, onRemove: () => void }> = []
  if (activeNoteId && noteOn) {
    chips.push({ id: 'note', icon: <FileText size={12} />, label: noteTitle || t('assistant.context.note'), onRemove: () => setNoteContext(false) })
  }
  if (folderId && folderOn) {
    chips.push({ id: 'folder', icon: <FolderOpen size={12} />, label: folderName || t('assistant.context.folder'), onRemove: () => setFolderContext(false) })
  }
  if (canvasOpen && canvasOn && activeArtifactId) {
    chips.push({
      id: 'canvas',
      icon: <PanelRight size={12} />,
      label: t('assistant.context.canvas', { title: artifactTitle || t('assistant.canvas.untitled') }),
      onRemove: () => setCanvasContext(false),
    })
  }
  if (dockSurface === 'todos' && todoContext && todoOn) {
    const label = todoContext.taskTitle ?? todoContext.listName ?? todoContext.tagName ?? t('todo.view.board')
    chips.push({ id: 'todo', icon: <ListChecks size={12} />, label, onRemove: () => setTodoContextOn(false) })
  }
  // Outside the notebook the note/folder/canvas pointers name a document the reader is not looking at,
  // so nothing of the notebook is drawn here; the dock draws the context the current surface opened.
  // Mutating the list rather than returning early keeps every hook above on the same path.
  if (dockSurface !== 'notebook') chips.length = 0
  if (!chips.length) return null
  return (
    <div role="group" aria-label={t('assistant.context.title')} className="flex flex-wrap items-center gap-1 px-1 pt-0.5">
      {chips.map((chip) => (
        <span
          key={chip.id}
          className="inline-flex min-w-0 items-center gap-1 rounded-[var(--r-sm)] bg-[var(--bg-inset)] px-1.5 py-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]"
        >
          <span aria-hidden className="shrink-0 text-[var(--text-quaternary)]">{chip.icon}</span>
          <span className="max-w-[180px] truncate">{chip.label}</span>
          <button
            type="button"
            aria-label={t('assistant.context.remove', { name: chip.label })}
            onClick={chip.onRemove}
            className="ink-tap-pad relative shrink-0 text-[var(--text-quaternary)] transition-colors hover:text-[var(--text-secondary)]"
          >
            <X size={11} />
          </button>
        </span>
      ))}
    </div>
  )
}

/**
 * The box a reader asks in.
 *
 * Exported because the notebook's docked panel asks the same way the chat tab does: one composer, so a
 * model chip, a `/` pin or an attachment behaves identically wherever the reader happens to be typing.
 * The two things that cannot be shared are the surfaces the "manage" entries open — the dock has no
 * assistant tabs of its own, so it is handed a way out instead.
 */
export const ChatComposer = memo(function ChatComposer({
  streaming,
  sendOnEnter,
  onSend,
  onStop,
  disabled,
  onManage,
  modelPickerRequest = 0,
}: {
  streaming: boolean
  sendOnEnter: boolean
  /** Answers false when the request never left this device, so the words can be handed back. */
  onSend: (text: string) => Promise<boolean> | void
  onStop: () => void
  disabled?: boolean
  onManage?: (view: AssistantView) => void
  /** How many times the palette has asked for the model picker; the picker spends it. */
  modelPickerRequest?: number
}) {
  const activeId = useAssistant((state) => state.activeId)
  const ephemeral = useAssistant((state) => state.ephemeral)
  const draftScopeId = draftScope(activeId, ephemeral)
  const [value, setValue] = useState(() => readDraft(draftScopeId))
  const valueRef = useRef(value)
  valueRef.current = value
  useEffect(() => {
    const replay = (event: Event) => {
      const text = (event as CustomEvent<{ text?: unknown }>).detail?.text
      if (typeof text === 'string' && text) setValue((current) => current ? `${current}\n${text}` : text)
    }
    // While offline a half-written question has nowhere to go. It is handed to the queue on the way
    // out (blur, hide, or the browser's own offline event), never on every keystroke: one draft is
    // one entry. Nothing is sent, and the text comes back into the box when the connection returns.
    const capture = () => {
      const text = valueRef.current.trim()
      if (text && navigator.onLine === false) {
        window.dispatchEvent(new CustomEvent('inkstone:offline-capture', { detail: { text } }))
      }
    }
    const box = ref.current
    window.addEventListener('inkstone:offline-replay', replay)
    window.addEventListener('offline', capture)
    window.addEventListener('pagehide', capture)
    document.addEventListener('visibilitychange', capture)
    box?.addEventListener('blur', capture)
    return () => {
      window.removeEventListener('inkstone:offline-replay', replay)
      window.removeEventListener('offline', capture)
      window.removeEventListener('pagehide', capture)
      document.removeEventListener('visibilitychange', capture)
      box?.removeEventListener('blur', capture)
    }
  }, [])
  const loadedScope = useRef(draftScopeId)
  // Each thread owns its own unsent words. A scope change reads the other thread's draft; every other
  // render writes the words that are in the box now, so a reload finds them where they were left.
  useEffect(() => {
    if (loadedScope.current !== draftScopeId) {
      loadedScope.current = draftScopeId
      setValue(readDraft(draftScopeId))
      return
    }
    writeDraft(draftScopeId, value)
  }, [draftScopeId, value])
  const seed = useAssistant((state) => state.composerSeed)
  const seedId = useAssistant((state) => state.composerSeedId)
  const consumedSeed = useRef(0)
  const ref = useRef<HTMLTextAreaElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  // Only the disabled "no model" chip needs an anchor of its own: the menu variant brings its own.
  const modelChipRef = useRef<HTMLButtonElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const folderRef = useRef<HTMLInputElement>(null)
  // A quote from a message menu lands at the top of whatever the reader was already writing, and the
  // handover is spent on arrival: leaving it in the store would re-insert it on the next render. Each
  // hand-over carries an id, because `StrictMode` runs this effect twice for one seed and the same words
  // may be sent again later — without it the first run duplicated the quote in the box.
  useEffect(() => {
    if (seed === null || consumedSeed.current === seedId) return
    consumedSeed.current = seedId
    setValue((current) => (current.trim() ? `${seed}

${current}` : seed))
    useAssistant.getState().clearComposerSeed()
    const box = ref.current
    if (box) box.focus()
  }, [seed, seedId])
  const pending = useAssistant((state) => state.pending)
  const attachFiles = useAssistant((state) => state.attachFiles)
  const attachUrl = useAssistant((state) => state.attachUrl)
  const attachPastedText = useAssistant((state) => state.attachPastedText)
  const dropAttachment = useAssistant((state) => state.dropAttachment)
  const retryAttachment = useAssistant((state) => state.retryAttachment)
  const models = useAssistant((state) => state.models)
  const providers = useAssistant((state) => state.providers)
  const projects = useAssistant((state) => state.projects)
  const conversations = useAssistant((state) => state.conversations)
  const setConversationProject = useAssistant((state) => state.setConversationProject)
  const settings = useAssistant((state) => state.settings)
  const activeProjectId = activeId
    ? conversations.find((conversation) => conversation.id === activeId)?.projectId ?? null
    : null
  const queued = useAssistant((state) => state.queued)
  const removeQueued = useAssistant((state) => state.removeQueued)
  const activateModel = useAssistant((state) => state.activateModel)
  const updateModel = useAssistant((state) => state.updateModel)
  const saveSettings = useAssistant((state) => state.saveSettings)
  const setView = useAssistant((state) => state.setView)
  // Where a "manage" entry goes: the assistant's own tab when the composer is drawn inside it, and
  // whatever the host offers when it is not.
  const manage = onManage ?? setView
  const [pickingNote, setPickingNote] = useState(false)
  const [pinningNote, setPinningNote] = useState(false)
  const [trigger, setTrigger] = useState<ActiveTrigger | null>(null)
  const [triggerRows, setTriggerRows] = useState<TriggerRow[]>([])
  const [triggerIndex, setTriggerIndex] = useState(0)
  const [triggerBusy, setTriggerBusy] = useState(false)
  const [triggerFailure, setTriggerFailure] = useState<string | null>(null)
  // Every keystroke asks again, and the answers come back in whatever order the network chose. Each lookup
  // stamps itself with the number it was asked under, so an older response cannot write the panel a newer
  // query did not ask for — nor clear the loading flag a request still in flight owns.
  const triggerRequest = useRef(0)
  const turnTools = useAssistant((state) => state.turnTools)
  const turnScopes = useAssistant((state) => state.turnScopes)
  const addTurnTool = useAssistant((state) => state.addTurnTool)
  const dropTurnTool = useAssistant((state) => state.dropTurnTool)
  const addTurnScope = useAssistant((state) => state.addTurnScope)
  const applySkill = useAssistant((state) => state.applySkill)
  const dropTurnScope = useAssistant((state) => state.dropTurnScope)
  const toast = useUi((state) => state.toast)
  // Translated at render, so a reader who switches language sees the new words without a reload.
  // Their own saved skills come first; the built-in openers are the empty library's fallback.
  const savedSkills = useAssistant((state) => state.skills)
  const loadSkills = useAssistant((state) => state.loadSkills)
  useEffect(() => { void loadSkills() }, [loadSkills])
  const quickSkills = useMemo(
    () => (savedSkills.length
      ? savedSkills.map((skill) => ({ id: skill.id, label: skill.title, text: skill.content, skill }))
      : QUICK_SKILL_KEYS.map((key, index) => ({ id: String(index), label: t(key) }))),
    [savedSkills],
  )
  // Only a model the reader marked as answering chat belongs in the picker; an embedding endpoint is
  // not a thing to hold a conversation with.
  const enabled = models.filter((model) => model.enabled && model.purpose === 'chat')
  const active = enabled.find((model) => model.id === settings?.activeModelId) ?? null
  // What the "add file" dialog may offer. A recording is on this list only while the model the reader is
  // standing on, on the wire `modelWire` picks for it, would really receive the bytes — the same question
  // `attachFiles` refuses on, asked before the picker is raised rather than after the file is picked.
  const attachmentAccept = useMemo(
    () => chatAttachmentAccept(attachmentTargetOf(models, providers, settings?.activeModelId ?? null)),
    [models, providers, settings?.activeModelId],
  )
  // The chip lists the levels the answering model's own service has rather than a fixed five, so a model
  // that can only be switched on and off is not offered three depths nothing will read.
  const activeReasoning = useMemo(
    () => (active ? modelReasoning(active, providers.find((entry) => entry.id === active.providerId) ?? null) : null),
    [active, providers],
  )
  const uploading = pending.some((entry) => entry.status === 'uploading')

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`
  }, [value])

  const submit = () => {
    const text = value.trim()
    if ((!text && !pending.length) || disabled || uploading) return
    // A turn that is already running takes the words as the next turn instead of refusing them. A queued
    // turn carries no files (the queue holds text and a model id), so a draft with attachments keeps
    // waiting for the running turn rather than sending its words and silently leaving the files behind.
    if (streaming && (!text || pending.length)) return
    setValue('')
    // A turn the worker never took hands the whole draft back: the store returns the attachments and the
    // chips, and this box owns the words. Refused and stopped-before-the-first-frame are the same thing
    // from here — `send` answers false for both — so one criterion covers them.
    //
    // The merge, not a replace: a reader who went on typing while waiting keeps those words too, and the
    // refused question goes back above them rather than being thrown away.
    void Promise.resolve(onSend(text)).then((accepted) => {
      if (accepted !== false) return
      setValue((current) => (current.trim() ? `${text}\n\n${current}` : text))
    })
  }

  /** The panel answers the keyboard before the box does: Enter picks a row, it must not send the message. */
  const onTriggerKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!trigger) return false
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      // With nothing to pick the key belongs to the text box: wrapping against an empty list would put
      // NaN in the index, and Enter would then look up no row and step out of a trigger the reader was
      // still typing into.
      if (!triggerRows.length) return false
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setTriggerIndex((current) => (current + step + triggerRows.length) % triggerRows.length)
      return true
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      setTrigger(null)
      setTriggerRows([])
      return true
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      // An IME commit is not a pick: the keystroke belongs to the input method.
      if (event.nativeEvent.isComposing) return false
      event.preventDefault()
      const row = triggerRows[triggerIndex]
      // Nothing to pick: the first Enter only steps out of the trigger, so a half-typed `@…` never
      // rides along into a message the reader meant to send. The second Enter sends.
      if (row) pickTriggerRow(row)
      setTrigger(null)
      setTriggerRows([])
      return true
    }
    return false
  }

  const webSearch = useAssistant((state) => state.webSearch)
  const setWebSearch = useAssistant((state) => state.setWebSearch)
  const multiLayout = useMultiModel((state) => state.layout)
  const multiModels = useMemo(() => chatModels(models), [models])
  const multiHint = multiModels.length ? t('assistant.panes.hint') : t('assistant.panes.need_model')
  const mcpCatalog = useAssistant((state) => state.mcpCatalog)
  const mcpServers = useAssistant((state) => state.mcpServers)
  const loadMcp = useAssistant((state) => state.loadMcp)
  // Which of the three channels the runner can actually resolve for this model, or none. Read here rather
  // than inside the chip so the chip stays a switch and not a policy: the vendor's own search on this
  // protocol, the built-in tool against an engine the reader configured, or a search-capable remote tool.
  // A protocol that is OpenAI-compatible with an engine set was reported dead here, so the reader saw a
  // disabled control on a turn that would in fact have searched.
  // Whether a key is stored for the engine in these settings. The server answers this and rides it out with
  // the settings themselves, because the key is deliberately not a setting and this view cannot look for it.
  const searchKeyStored = settings?.webSearchKeyStored === true
  const webSearchChannel = useMemo(() => {
    const protocol = providers.find((entry) => entry.id === active?.providerId)?.protocol
    if (protocol && SEARCH_NATIVE_PROTOCOLS.has(protocol)) return 'native' as const
    // The built-in tool is a read tool: with that class switched off the turn cannot be handed it.
    if (settings && settings.toolModes.read !== 'off' && webSearchConfigured(settings, searchKeyStored)) return 'engine' as const
    const searcher = mcpServers.some((server) => server.enabled
      && (mcpCatalog.find((entry) => entry.serverId === server.id)?.tools ?? []).some((tool) => looksLikeSearchTool(tool.name)
        // A tool the reader switched off at the server is not on the table for the model either.
        && mcpToolModeFor(server, tool.remoteName) !== 'off'))
    return searcher ? ('mcp' as const) : null
  }, [providers, active, settings, searchKeyStored, mcpServers, mcpCatalog])
  // The disabled reason names the door the reader can still open, so a dead chip is a setting to change.
  // Three dead ends are told apart here because only one of them is fixed by the same place: an engine that
  // was never chosen, an engine chosen but waiting for the reader's key, and an engine that is ready while
  // its tool class is switched off. Naming the address box would point a reader at a control the settings
  // screen draws only for the self-hosted engine.
  const webSearchReason = !settings || !webSearchConfigured(settings, searchKeyStored)
    ? (settings && webSearchEngineFor(settings.webSearchEngine).requiresKey
      ? t('assistant.search.unavailable_no_key')
      : t('assistant.search.unavailable_engine'))
    : t('assistant.search.unavailable_read_off')

  /** Rows for the trigger the caret is inside. `@` asks the server; the other two filter locally. */
  const loadTriggerRows = async (next: ActiveTrigger) => {
    const request = ++triggerRequest.current
    // Whether this is still the lookup the reader is waiting for. A response that lost the race writes
    // nothing — not its rows, and not the end of the loading flag a newer request is still holding.
    const current = () => triggerRequest.current === request
    setTriggerIndex(0)
    setTriggerFailure(null)
    if (next.sigil === '/') {
      // A server that has not been listed yet is awaited rather than skipped: showing the built-ins alone
      // would read as if the reader's own tools had disappeared.
      const offered = mcpServers.filter((server) => server.enabled && server.toolMode !== 'off')
      const pending = offered.length > 0 && mcpCatalog.length === 0
      setTriggerBusy(pending)
      if (pending) {
        try {
          await loadMcp()
        } catch (error) {
          if (current()) setTriggerFailure(error instanceof Error ? error.message : t('assistant.toast.failed'))
          return
        } finally {
          if (current()) setTriggerBusy(false)
        }
      }
      if (!current()) return
      // The reader's own MCP tools sit beside the built-in ones, marked by their namespaced name so the
      // row says which server it came from. A tool switched off in settings, or one on a server that is off
      // or only asks, is not pinned here either: the pin would name a tool the turn never offers.
      const catalog = useAssistant.getState().mcpCatalog
      const external: TriggerRow[] = offered
        .flatMap((server) => (catalog.find((entry) => entry.serverId === server.id)?.tools ?? [])
          .filter((tool) => mcpToolModeFor(server, tool.remoteName) !== 'off'))
        .map((tool) => ({
          id: tool.name,
          label: tool.name,
          hint: tool.description.slice(0, 40),
        }))
      const skillRows: TriggerRow[] = savedSkills.map((skill) => ({
        id: skill.id,
        label: skill.title || t('assistant.skills.untitled'),
        hint: t('assistant.trigger.skill'),
        kind: 'skill' as const,
      }))
      const commandRows: TriggerRow[] = [
        { id: 'compact-context', label: t('assistant.chat.compact'), hint: t('assistant.chat.compact_hint'), kind: 'command' as const },
      ]
      setTriggerRows(filterRows([...commandRows, ...TOOL_TRIGGER_ROWS, ...skillRows, ...external], next.query))
      setTriggerBusy(false)
      return
    }
    setTriggerBusy(true)
    try {
      if (next.sigil === '#') {
        const [tags, folders] = await Promise.all([api.tags.list(), api.folders.list()])
        const rows: TriggerRow[] = [
          ...tags.tags.map((tag) => ({ id: tag.id, label: `#${tag.name}`, kind: 'tag' as const })),
          ...folders.folders.map((folder) => ({ id: folder.id, label: folder.name, kind: 'folder' as const })),
        ]
        if (current()) setTriggerRows(filterRows(rows, next.query.replace(/^#/, '')))
      } else {
        const found = await api.search(next.query || t('assistant.attach.note_prompt'), 8)
        // One sigil, four kinds: a note becomes a citation, a folder narrows what the turn may read, an
        // Agent sets where the thread is filed, a model is switched for the next answer. They share the
        // picker because the reader is naming one thing the turn should be about.
        const needle = next.query.toLocaleLowerCase()
        const folders = useNotes.getState().folders
          .filter((folder) => !needle || folder.name.toLocaleLowerCase().includes(needle))
          .slice(0, 4)
          .map((folder) => ({ id: folder.id, label: folder.name, hint: t('assistant.trigger.folder'), kind: 'folder' as const }))
        const agents = useAssistant.getState().projects
          .filter((agent) => !needle || agent.name.toLocaleLowerCase().includes(needle))
          .slice(0, 4)
          .map((agent) => ({ id: agent.id, label: agent.name, hint: t('assistant.trigger.agent'), kind: 'agent' as const }))
        const listedModels = chatModels(useAssistant.getState().models)
        const providers = useAssistant.getState().providers
        const modelRows = listedModels
          .filter((model) => !needle || modelOptionLabel(model, listedModels, providers).toLocaleLowerCase().includes(needle))
          .slice(0, 4)
          .map((model) => ({ id: model.id, label: modelOptionLabel(model, listedModels, providers), hint: t('assistant.trigger.model'), kind: 'model' as const }))
        const notes = found.results.map((hit) => ({ id: hit.note.id, label: hit.note.title || t('assistant.trigger.untitled') }))
        // The note search has already matched the words; only the three local lists need the same filter,
        // or a row the server found would be dropped because its title does not repeat the query.
        if (current()) setTriggerRows([...notes, ...filterRows([...folders, ...agents, ...modelRows], next.query)].slice(0, 8))
      }
    } catch (error) {
      if (current()) {
        setTriggerRows([])
        setTriggerFailure(error instanceof Error ? error.message : t('assistant.toast.failed'))
      }
    } finally {
      if (current()) setTriggerBusy(false)
    }
  }

  const onTextChange = (next: string, caret: number) => {
    setValue(next)
    const found = detectTrigger(next, caret)
    setTrigger(found)
    if (found) void loadTriggerRows(found)
    else {
      setTriggerRows([])
      setTriggerFailure(null)
    }
  }

  /** Splice the trigger token out, then apply what the reader chose. */
  const pickTriggerRow = (row: TriggerRow) => {
    if (!trigger) return
    const caret = ref.current?.selectionStart ?? value.length
    const head = value.slice(0, trigger.start)
    const tail = value.slice(caret)
    const gap = tail === '' || tail.startsWith(' ') ? '' : ' '
    if (trigger.sigil === '@') {
      if (row.kind === 'folder' || row.kind === 'agent' || row.kind === 'model') {
        setValue(`${head}${tail.replace(/^ /, '')}`)
        setTrigger(null)
        setTriggerRows([])
        if (row.kind === 'folder') addTurnScope({ kind: 'folder', id: row.id, name: row.label })
        else if (row.kind === 'agent') {
          if (activeId) void setConversationProject(activeId, row.id)
        } else {
          void activateModel(row.id)
        }
        ref.current?.focus()
        return
      }
      // The id rides inside the link, not the title alone: two notes of one title, or a note renamed
      // after this turn was written, would otherwise point the model at a document the reader never
      // picked. See `formatNoteMention`.
      setValue(`${head}${formatNoteMention(row.id, row.label)}${gap}${tail}`)
      setTrigger(null)
      setTriggerRows([])
      return
    }
    if (trigger.sigil === '/') {
      if (row.kind === 'command' && row.id === 'compact-context') {
        if (!activeId) return
        setValue(`${head}${tail.replace(/^ /, '')}`)
        setTrigger(null)
        setTriggerRows([])
        void api.assistant.compactConversation(activeId)
          .then(() => {
            toast({ title: t('assistant.chat.compacted'), tone: 'success' })
            void useAssistant.getState().openConversation(activeId)
          })
          .catch((error: unknown) => {
            toast({ title: error instanceof Error ? error.message : t('assistant.toast.failed'), tone: 'danger' })
          })
        return
      }
      if (row.kind === 'skill') {
        const skill = savedSkills.find((entry) => entry.id === row.id)
        if (!skill) return
        setValue(`${head}${skill.content}${gap}${tail}`)
        applySkill(skill)
      } else {
        addTurnTool(row.id)
        setValue(`${head}${tail.replace(/^ /, '')}`)
      }
    } else {
      addTurnScope({ kind: row.kind === 'folder' ? 'folder' : 'tag', id: row.id, name: row.label.replace(/^#/, '') })
      setValue(`${head}${tail.replace(/^ /, '')}`)
    }
    setTrigger(null)
    setTriggerRows([])
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // The trigger panel answers Escape and the arrows first: a half-typed `@` is closed, not stopped.
    if (onTriggerKey(event)) return
    // A composition owns every bare key, Escape included: there the key drops a candidate, and stopping
    // an answer while the reader is still typing a question would be the app acting on the wrong key.
    if (isImeComposing(event)) return
    // Escape is the reader's way out of a reply that is taking too long, and the composer is where they
    // are looking when they press it. With no reply running it keeps its other meaning, so the section's
    // own Escape handling (closing the find panel) still receives it.
    if (isChatShortcut(event.nativeEvent, 'stop', settings?.shortcuts)) {
      if (!streaming) return
      event.preventDefault()
      event.stopPropagation()
      onStop()
      return
    }
    if (event.key !== 'Enter') return
    // Which of the two chords asks the question follows the reader's own setting, and both spellings come
    // out of the table the overview prints — so the panel cannot say a key the box no longer answers to.
    const sendChord = sendOnEnter ? CHAT_SHORTCUTS.send : CHAT_SHORTCUTS.newLine
    if (event.shiftKey === sendChord.includes('shift')) {
      event.preventDefault()
      submit()
    }
  }

  const onPaste = (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...event.clipboardData.files]
    const text = event.clipboardData.getData('text')
    // A pasted address is a reference, not a paragraph: the reader who copies a URL into the box means
    // "read this page", and the worker already knows how to fetch it safely. A message that merely
    // contains a URL keeps its text.
    const soleUrl = text.trim()
    if (!files.length && /^https?:\/\/\S+$/i.test(soleUrl) && soleUrl.length <= 2_048) {
      event.preventDefault()
      void attachUrl(soleUrl)
      return
    }
    const asFile = !files.length && text.length >= PASTE_FILE_MIN_CHARS
    // The decision has to be made before the handler returns: once the browser has pasted, calling
    // preventDefault is a no-op and the reader gets the wall of text next to the file.
    if (files.length || asFile) event.preventDefault()
    if (files.length) {
      void attachFiles(files)
      return
    }
    if (!asFile) return
    void attachPastedText(text).then((attached) => {
      if (attached) toast({ title: t('assistant.attach.pasted_as_file'), tone: 'success' })
    })
  }

  const takeFiles = (input: HTMLInputElement | null) => {
    const picked = input?.files ? [...input.files] : []
    if (input) input.value = ''
    if (picked.length) void attachFiles(picked)
  }

  /**
   * Raise the composer's own `#` picker from a scope chip.
   *
   * The chip says what the turn is limited to; the picker is the control that changes it, so a press hands
   * the reader back to the door rather than opening a settings page somewhere else.
   */
  const openScopes = () => {
    const box = ref.current
    if (!trigger || trigger.sigil !== '#') {
      const head = value && !/\s$/.test(value) ? `${value} ` : value
      const next = `${head}#`
      onTextChange(next, next.length)
      if (box) {
        box.focus()
        // The caret belongs on the token the panel is filtering with, or the next keystroke is typed at
        // the start of the box and the panel closes again.
        box.setSelectionRange(next.length, next.length)
      }
      return
    }
    box?.focus()
  }

  /**
   * A note or folder dropped on the box becomes a chip, not a file.
   *
   * The notebook's own rails already drag notes and folders around, so the gesture arrives here for free —
   * and what a reader means by dropping a note on the composer is "answer from this", which is a scope
   * chip rather than a copy of its bytes. A title the vault no longer holds is skipped: a chip naming a
   * note that cannot be read is a promise the turn would break.
   */
  const pinDragged = (event: ReactDragEvent<HTMLDivElement>) => {
    if (event.dataTransfer.types.includes('Files')) return false
    const notes = readDraggedNoteIds(event)
    if (notes.length) {
      event.preventDefault()
      const known = useNotes.getState().notes
      for (const id of notes) {
        const note = known[id]
        if (note && !note.deletedAt) addTurnScope({ kind: 'note', id, name: note.title || t('assistant.trigger.untitled') })
      }
      return true
    }
    const folderId = event.dataTransfer.getData(FOLDER_DRAG_TYPE)
    if (folderId) {
      event.preventDefault()
      const folder = useNotes.getState().folders.find((entry) => entry.id === folderId)
      if (folder) addTurnScope({ kind: 'folder', id: folderId, name: folder.name })
      return true
    }
    return false
  }

  return (
    <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 pb-3 pt-2.5 md:px-6">
      <div className="mx-auto w-full max-w-[720px]">
        {trigger && (triggerFailure ? (
          <div role="alert" className="mb-1 flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--danger)] bg-[var(--bg-surface)] px-3 py-2 text-[length:var(--text-12)] text-[var(--danger)]">
            <span className="min-w-0 flex-1 break-words">{t('assistant.toast.failed')}{triggerFailure ? `: ${triggerFailure}` : ''}</span>
            <Button size="sm" variant="secondary" onClick={() => { if (trigger) void loadTriggerRows(trigger) }}>
              {t('common.retry')}
            </Button>
          </div>
        ) : (
          <TriggerPanel
            sigil={trigger.sigil}
            rows={triggerRows}
            activeIndex={triggerIndex}
            busy={triggerBusy}
            onHover={setTriggerIndex}
            onPick={pickTriggerRow}
          />
        ))}
        {queued.length > 0 && (
          <div role="status" className="mb-1 flex flex-wrap items-center gap-1 px-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            <span>{t('assistant.chat.queue_waiting', { count: queued.length })}</span>
            {queued.map((entry) => (
              <span key={entry.id} className="inline-flex max-w-[220px] items-center gap-1 rounded-[var(--r-full)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] py-0.5 pl-2 pr-0.5">
                <span className="truncate">{entry.text}</span>
                <button
                  type="button"
                  aria-label={t('assistant.chat.queue_remove')}
                  onClick={() => removeQueued(entry.id)}
                  className="ink-tap-pad flex size-4 shrink-0 items-center justify-center rounded-full hover:text-[var(--danger)]"
                >
                  <X size={9} />
                </button>
              </span>
            ))}
          </div>
        )}
        <div
          ref={boxRef}
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes('Files') || isNoteDrag(event) || event.dataTransfer.types.includes(FOLDER_DRAG_TYPE)) {
              event.preventDefault()
            }
          }}
          onDrop={(event) => {
            if (pinDragged(event)) return
            const dropped = [...event.dataTransfer.files]
            if (!dropped.length) return
            event.preventDefault()
            void attachFiles(dropped)
          }}
          className={cn(
            'flex flex-col rounded-[var(--r-xl)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5',
            'shadow-[var(--shadow-sm)]',
            'transition-[border-color,box-shadow] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
            'focus-within:border-[var(--accent)] focus-within:shadow-[var(--shadow-ring)]',
          )}
        >
          <AttachmentStrip items={pending} onRemove={(localId) => void dropAttachment(localId)} onRetry={(localId) => void retryAttachment(localId)} />
          <TurnPinRow tools={turnTools} scopes={turnScopes} onDropTool={dropTurnTool} onDropScope={dropTurnScope} onOpenScopes={openScopes} />
          <ContextStrip />
          <textarea
            ref={ref}
            rows={1}
            value={value}
            onChange={(event) => onTextChange(event.target.value, event.target.selectionStart ?? event.target.value.length)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            maxLength={16_000}
            aria-describedby="ink-composer-count"
            aria-label={t('assistant.chat.placeholder')}
            placeholder={t('assistant.chat.placeholder')}
            className={cn(
              'max-h-[180px] min-h-[38px] w-full resize-none bg-transparent px-2 py-2 text-[length:var(--text-13-5)] leading-relaxed',
              'text-[var(--text-primary)] placeholder:text-[var(--text-quaternary)] focus:outline-none',
            )}
          />
          <span
            id="ink-composer-count"
            className="block px-2 text-right text-[length:var(--text-11)] tabular-nums text-[var(--text-quaternary)]"
          >
            {t('assistant.chat.character_count', { count: value.length, max: 16_000 })}
          </span>
          {/* The row is icons only: five settings, the two ways in for an attachment, dictation and send all
              share a phone's width, so nothing here carries a word. */}
          <div className="flex min-w-0 flex-wrap items-center gap-0.5 px-0.5 pt-0.5">
            <PlusMenu
              skills={quickSkills}
              onFiles={() => fileRef.current?.click()}
              onFolder={() => folderRef.current?.click()}
              onUrl={() => {
                void prompt({ title: t('assistant.attach.url_prompt'), placeholder: 'https://' }).then(async (url) => {
                  if (url?.trim()) await attachUrl(url.trim())
                })
              }}
              onNote={() => setPickingNote(true)}
              onPinNote={() => setPinningNote(true)}
              onSkill={(row) => {
                void (async () => {
                  const text = await fillSkillVariables(row.text ?? row.label)
                  if (text === null) return
                  setValue((current) => (current.trim() ? `${current.trim()}\n${text}` : text))
                  // A saved skill is a standing arrangement, so its words arrive with the turn it was
                  // written for: the chips below the box change, which is what says the change happened.
                  if (row.skill) applySkill(row.skill)
                })()
              }}
              onManageSkills={() => manage('skills')}
            />
            <IconButton label={t('assistant.attach.add_file')} size="sm" onClick={() => fileRef.current?.click()} className="size-7 rounded-[var(--r-md)]">
              <Paperclip size={14} />
            </IconButton>
            {/* A different icon from the clip beside it on purpose: the clip puts a file into this
                one turn, this one opens everything the chat has ever been sent. */}
            <IconButton label={t('attachments.manage')} size="sm" onClick={() => useUi.getState().setAttachmentHub('chat')} className="size-7 rounded-[var(--r-md)]">
              <FolderOpen size={14} />
            </IconButton>
            <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-0.5">
              {activeId && (
                <ProjectMenu
                  projects={projects}
                  value={activeProjectId}
                  disabled={streaming}
                  onPick={(projectId) => void setConversationProject(activeId, projectId)}
                />
              )}
              {settings && (
                <ApprovalMenu
                  mode={settings.toolModes.destructive}
                  onChange={(next) => void saveSettings({ toolModes: { ...settings.toolModes, destructive: next } })}
                />
              )}
              {active && (
                <>
                  <ReasoningMenu
                    value={active.reasoning}
                    rungs={activeReasoning ? reasoningOptions(activeReasoning, active.reasoning) : [active.reasoning]}
                    disabled={active.reasoning === 'off'}
                    onChange={(next) => void updateModel(active.id, { reasoning: next })}
                  />
                  <ContextMenu
                    value={active.contextTokens}
                    onPick={(tokens) => void updateModel(active.id, { contextTokens: tokens })}
                  />
                  <WebSearchMenu value={webSearch} onChange={setWebSearch} available={webSearchChannel !== null} reason={webSearchReason} />
                  <MultiModelMenu
                    layout={multiLayout}
                    disabled={!multiModels.length || streaming}
                    hint={multiHint}
                  />
                </>
              )}
              {active ? (
                <ModelMenu
                  models={enabled}
                  activeId={settings?.activeModelId ?? null}
                  onPick={(id) => void activateModel(id)}
                  onManage={() => manage('settings')}
                  openRequest={modelPickerRequest}
                  // The switch changes what this model is able to be shown, so it is only drawn for the
                  // model that is answering: an empty id would PATCH `/models/` and change nothing.
                  onVision={(next) => void updateModel(active.id, { vision: next })}
                />
              ) : (
                // Nothing to toggle and nothing to pick: a switch that reads off and cannot be turned on
                // would be taken for a broken control, so the row says it is waiting for a model instead,
                // and leaves the door to settings where the model is chosen.
                <>
                  <ControlChip
                    refObject={modelChipRef}
                    label={t('assistant.composer.model')}
                    value={t('assistant.composer.model_none')}
                    icon={<Sparkles size={12} />}
                    disabled
                    hint={t('assistant.composer.model_none_hint')}
                    onClick={() => undefined}
                  />
                  <IconButton label={t('assistant.composer.manage_models')} size="sm" onClick={() => manage('settings')}>
                    <Settings2 size={14} />
                  </IconButton>
                </>
              )}
              <Divider vertical className="mx-0.5" />
              <VoiceButton onText={(chunk) => setValue((current) => `${current}${current && !current.endsWith(' ') ? ' ' : ''}${chunk}`)} />
              {streaming ? (
                <>
                  {/* Words typed while an answer streams are the next turn: the store holds up to five and
                      the strip above the box names them. The stop button stays beside it, because a reader
                      who wants the current answer to end should not have to erase the draft to reach it. */}
                  {value.trim() && !pending.length && (
                    <IconButton
                      label={t('assistant.chat.queue_send')}
                      size="sm"
                      variant="primary"
                      disabled={disabled || uploading}
                      onClick={submit}
                      className="size-8 rounded-[var(--r-md)]"
                    >
                      <ArrowUp size={15} />
                    </IconButton>
                  )}
                  <IconButton label={t('assistant.chat.stop')} size="sm" variant="secondary" onClick={onStop} className="size-8 rounded-[var(--r-md)]">
                    <Square size={12} className="fill-current" />
                  </IconButton>
                </>
              ) : (
                <IconButton
                  label={t('assistant.chat.send')}
                  size="sm"
                  variant="primary"
                  disabled={(!value.trim() && !pending.length) || disabled || uploading}
                  onClick={submit}
                  className="size-8 rounded-[var(--r-md)]"
                >
                  <ArrowUp size={15} />
                </IconButton>
              )}
            </div>
          </div>
        </div>
        <input ref={fileRef} type="file" multiple hidden accept={attachmentAccept} onChange={() => takeFiles(fileRef.current)} />
        <input
          ref={folderRef}
          type="file"
          multiple
          hidden
          {...CHAT_FOLDER_PICKER_ATTRS}
          onChange={() => takeFiles(folderRef.current)}
        />
        <NotePicker
          open={pickingNote}
          onClose={() => setPickingNote(false)}
          onPick={(row) => setValue((current) => `${current}${current && !current.endsWith(' ') ? ' ' : ''}${formatNoteMention(row.id, row.title)}`)}
          search={async (query) => {
            const response = await api.search(query || t('assistant.attach.note_prompt'), 12)
            return response.results.map((hit) => ({ id: hit.note.id, title: hit.note.title }))
          }}
        />
        <NotePicker
          open={pinningNote}
          onClose={() => setPinningNote(false)}
          title={t('assistant.attach.pin_note')}
          onPick={(row) => addTurnScope({ kind: 'note', id: row.id, name: row.title })}
          search={async (query) => {
            const response = await api.search(query || t('assistant.attach.note_prompt'), 12)
            return response.results.map((hit) => ({ id: hit.note.id, title: hit.note.title }))
          }}
        />
        {!active && (
          // Drawn rather than left to the chip's hover hint: the chip cannot be pressed, and a reason that
          // only a pointer can find would be unreachable on the touch screen that lacks a model most often.
          <p role="note" className="mt-1.5 text-center text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
            {t('assistant.composer.model_none_hint')}
          </p>
        )}
        <p className="mt-1.5 text-center text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
          {t('assistant.chat.disclaimer')}
        </p>
      </div>
    </div>
  )
})

function hourGreeting(): string {
  const hour = new Date().getHours()
  if (hour < 6) return t('assistant.chat.greeting_late')
  if (hour < 12) return t('assistant.chat.greeting_morning')
  if (hour < 18) return t('assistant.chat.greeting_afternoon')
  return t('assistant.chat.greeting_evening')
}
