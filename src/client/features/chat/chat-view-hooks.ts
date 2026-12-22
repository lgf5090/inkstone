import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import type { AssistantMessage } from '@shared/assistant'
import type { LiveTurn } from './assistant-store-types'
import { t } from '../../lib/i18n'
import { hasOpenLayer } from '../../components/overlay'
import { useAssistant } from './assistant-store'
import { canContinueAnswer } from './ChatMessageRow'
import { useChatIntent } from './chat-intents'
import { useEditorAi } from './editor-ai'
import { selectedMessages } from './SelectionBar'


export function useChatViewLifecycle({
  activeId,
  streaming,
  loadMcpServers,
  stickToBottom,
  setFinding,
  setSelected,
  setShareScope,
  setListOpen,
  setSearchFocusRequest,
  setModelPickerRequest,
}: {
  activeId: string | null
  streaming: boolean
  loadMcpServers: () => unknown
  stickToBottom: { current: boolean }
  setFinding: Dispatch<SetStateAction<boolean>>
  setSelected: Dispatch<SetStateAction<ReadonlySet<string> | null>>
  setShareScope: Dispatch<SetStateAction<string[] | null>>
  setListOpen: Dispatch<SetStateAction<boolean>>
  setSearchFocusRequest: Dispatch<SetStateAction<number>>
  setModelPickerRequest: Dispatch<SetStateAction<number>>
}) {
  const [answerAnnouncement, setAnswerAnnouncement] = useState('')
  const wasStreaming = useRef(false)
  useEffect(() => {
    if (wasStreaming.current && !streaming) setAnswerAnnouncement(t('assistant.chat.answer_ready'))
    wasStreaming.current = streaming
  }, [streaming])
  useEffect(() => {
    stickToBottom.current = true
    // A conversation switch is a different thread, so nothing that described the one being left may
    // survive it: a picker over rows that are not here, a share scope of another thread's message ids,
    // a find panel marking a transcript that is gone. This is view state, so it is dropped at the view.
    setFinding(false)
    setSelected(null)
    setShareScope(null)
  }, [activeId, setFinding, setSelected, setShareScope, stickToBottom])
  // The server rows name whose call each third-party chip was, so the transcript reads `Context7 ·
  // query-docs` instead of the namespaced name the model was offered. One read of the reader's own rows,
  // asked once per mount, and `loadMcpServers` says out loud why it is allowed to fail.
  useEffect(() => {
    void loadMcpServers()
  }, [loadMcpServers])
  // The ask the palette left for this view, taken once the view is standing. Where the ask came from —
  // the notebook, a note's menu, the chat itself — cannot matter, so the handover is the whole contract.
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
  }, [chatIntent, clearChatIntent, setFinding, setListOpen, setSearchFocusRequest, setModelPickerRequest])
  return answerAnnouncement
}

export function useChatViewScrollPin({
  scrollRef,
  stickToBottom,
  messages,
  turnHere,
  messagesReady,
  focusMessageId,
  clearFocusMessage,
  loadEarlierMessages,
}: {
  scrollRef: RefObject<HTMLDivElement | null>
  stickToBottom: { current: boolean }
  messages: readonly AssistantMessage[]
  turnHere: LiveTurn | null
  messagesReady: boolean
  focusMessageId: string | null | undefined
  clearFocusMessage: () => void
  loadEarlierMessages: () => Promise<unknown> | unknown
}) {
  // The reader is following the thread, so every part of a turn that is still arriving keeps it pinned to
  // the bottom — the reasoning trace included. Left out of the deps, a long think grew off-screen and the
  // reader had to scroll to find the answer. An approval card grows the same turn without adding a tool,
  // so its arrival is counted separately: otherwise its buttons render under the composer, out of reach
  // until the reader scrolls for a control they were already looking at.
  const approvalCount = (turnHere?.tools ?? []).filter((tool) => tool.approval).length
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight
  }, [messages.length, turnHere?.text, turnHere?.reasoning, turnHere?.tools?.length, turnHere?.error, approvalCount, scrollRef, stickToBottom])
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
  }, [messagesReady, focusMessageId, clearFocusMessage, scrollRef, stickToBottom])
  // Older turns are a page away rather than part of the transcript, so the control that fetches them
  // belongs at the top of the list and the scroll position is kept where the reader left it: the new
  // page is inserted above them, and without the correction the thread jumps to its own beginning.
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
  }, [loadEarlierMessages, scrollRef, stickToBottom])
  return { loadEarlier }
}

export function useChatViewEscapeStop() {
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
}

export function useChatViewSelection(messages: readonly AssistantMessage[]) {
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
  // The turns the share panel is open for: `null` while it is closed. One entry is "share this message"
  // from a turn's own menu, several is the picking bar's — the panel and the link are the same either
  // way, and only the scope differs.
  const [shareScope, setShareScope] = useState<string[] | null>(null)
  const shareMessage = useCallback((id: string) => setShareScope([id]), [])
  return { selected, setSelected, picked, togglePicked, startPicking, shareMessage, shareScope, setShareScope }
}

export function useChatViewTurnState(messages: readonly AssistantMessage[], turnHere: LiveTurn | null, streaming: boolean) {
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
  return { lastAnswer, turnAnswerCanBePickedUp }
}
