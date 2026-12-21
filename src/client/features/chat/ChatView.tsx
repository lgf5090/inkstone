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
import { useCallback, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AudioLines, Ghost, History, Link2Off, ListTree, MoreHorizontal, NotebookPen, PanelRight, Plus, Search, Settings2 } from 'lucide-react'
import { EPHEMERAL_CONVERSATION_RETENTION_DAYS, RUN_PARTIAL_MAX_CHARS } from '@shared/assistant'
import { t } from '../../lib/i18n'
import { LoadFailure } from './assistant-settings-shared'
import { isImeComposing } from '../../lib/ime'
import { useMediaQuery } from '../../lib/hooks'
import { Button, IconButton, Spinner } from '../../components/primitives'
import { Menu, Modal, Tooltip, confirm, hasOpenLayer, type MenuItem } from '../../components/overlay'
import { ContextUsageRing } from './ContextUsageMeter'
import { DEFAULT_LAYOUT, PANEL_WIDTHS, useUi } from '../../store/ui'
import { Resizer } from '../shell/Resizer'
import { useNotes } from '../../store/notes'
import { MAX_LOADED_MESSAGES, streamInterruptedLine, useAssistant } from './assistant-store'
import { AssistantBubble } from './MessageParts'
import { transcriptRevision } from './ChatMessageRow'
import { CanvasPanel } from './CanvasPanel'
import { MultiModelView } from './MultiModelView'
import { useMultiModel } from './multi-model-store'
import { SessionResourcesPanel } from './SessionResourcesPanel'
import { VoiceMode } from './VoiceMode'
import { ConversationSettingsDialog } from './ConversationSettingsDialog'
import { AskUserQuestionPanel } from './AskUserQuestionPanel'
import { openNote } from './note-links'
import { SelectionBar, selectedMessages } from './SelectionBar'
import { ConversationSharePanel } from '../share/ConversationSharePanel'
import { ThreadFinder } from './ThreadFinder'
import { BranchBar } from './BranchBar'
import { ChatOutline } from './ChatOutline'
import { CHAT_SHORTCUTS, isChatShortcut } from './chat-shortcuts'
import { useChatIntent } from './chat-intents'
import { useEditorAi } from './editor-ai'
import { ChatComposer, EmptyChat } from './ChatComposer'
import { ConversationList } from './ChatConversationList'
import { canContinueAnswer } from './ChatMessageRow'
import { CHAT_RAIL_QUERY, LiveTurnBubble, MessageTranscript } from './ChatViewSupport'
export { canContinueAnswer, canAskNextAnswer, MessageRow, UserBubble, transcriptRevision } from './ChatMessageRow'
export { ConversationList } from './ChatConversationList'
export { ChatComposer } from './ChatComposer'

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

