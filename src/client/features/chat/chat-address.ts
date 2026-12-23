/**
 * The chat container's place in the address bar.
 *
 * The shell already keeps the tab in the path, but the two things that say what the reader is actually
 * looking at inside the chat tab — which surface is up and which conversation is open — lived only in the
 * store, so a reload dropped both, a copied link could only ever land on the newest thread, and Back left
 * the app instead of walking the threads the reader visited. Here they become `?view=` and `?c=` on
 * `/chat`, written with the history the shell already owns (`app-history`), never by touching the
 * address bar from a component.
 *
 * A missing `view` means the chat surface itself, so the default address stays `/chat`; a missing `c`
 * means no conversation is named and a cold load keeps the store's own landing (the newest thread).
 * Every other query parameter is carried through untouched — the notification intent the push worker
 * opens a window with shares this path.
 */
import { useEffect, useRef } from 'react'
import {
  currentPathname, currentSearch, navigateToAddress, replaceAddress, subscribeToAddress,
} from '../../lib/app-history'
import { ASSISTANT_VIEWS, useAssistant, type AssistantView } from './assistant-store'

export const CHAT_ADDRESS_PATH = '/chat'
export const CHAT_VIEW_PARAM = 'view'
export const CHAT_CONVERSATION_PARAM = 'c'
/** Conversation ids are 26 characters today; the ceiling stops a hand-edited query from growing the address. */
export const MAX_CHAT_ADDRESS_ID_CHARS = 128

export interface ChatAddress {
  /** The surface named by the address, or null when it names none (or names one that does not exist). */
  view: AssistantView | null
  /** The conversation named by the address, or null when none is named. */
  conversationId: string | null
}

function isAssistantView(value: unknown): value is AssistantView {
  return typeof value === 'string' && (ASSISTANT_VIEWS as readonly string[]).includes(value)
}

/** Reads `view` and `c` out of a query string, ignoring values the store cannot represent. */
export function readChatAddress(search: string): ChatAddress {
  const params = new URLSearchParams(search)
  const rawView = params.get(CHAT_VIEW_PARAM)
  const rawId = params.get(CHAT_CONVERSATION_PARAM)?.trim() ?? ''
  const validId = rawId.length > 0 && rawId.length <= MAX_CHAT_ADDRESS_ID_CHARS && !/\s/.test(rawId)
  return {
    view: isAssistantView(rawView) ? rawView : null,
    conversationId: validId ? rawId : null,
  }
}

/**
 * The query string (without its `?`) for a surface and an open conversation.
 *
 * `view=chat` is the default and is left out so `/chat` stays bare; every other parameter already in
 * `currentSearch` is kept, so cleaning one intent never drops another.
 */
export function chatAddressSearch(view: AssistantView, conversationId: string | null, current = ''): string {
  const params = new URLSearchParams(current)
  if (view === 'chat') params.delete(CHAT_VIEW_PARAM)
  else params.set(CHAT_VIEW_PARAM, view)
  if (conversationId) params.set(CHAT_CONVERSATION_PARAM, conversationId)
  else params.delete(CHAT_CONVERSATION_PARAM)
  return params.toString()
}

/**
 * Keeps the chat container's surface and open conversation in step with the address bar.
 *
 * Cold load: once the store has bootstrapped, a `view` in the address replaces the configured landing
 * surface and a `c` replaces the first thread the bootstrap opened (or selects the chat surface when no
 * `view` came with the thread pointer), then the address is normalised in place without a new history
 * entry. After that, every change of surface or open thread pushes an entry, so Back walks the threads
 * and surfaces the reader visited; an address change that came from the browser (or from another module
 * calling `app-history`) is applied back to the store and the address is normalised in place rather than
 * pushed again, so a Back press never manufactures an extra entry to step through.
 */
export function useChatAddressSync(loaded: boolean): void {
  const view = useAssistant((state) => state.view)
  const activeId = useAssistant((state) => state.activeId)
  const hydrated = useRef(false)
  /** Set while an address-driven store change is applied, so the write below replaces instead of pushes. */
  const applying = useRef(false)

  useEffect(() => {
    if (!loaded || hydrated.current) return
    hydrated.current = true
    const address = readChatAddress(window.location.search)
    const store = useAssistant.getState()
    if (address.view) store.setView(address.view)
    else if (address.conversationId) store.setView('chat')
    if (address.conversationId && store.activeId !== address.conversationId) {
      void store.openConversation(address.conversationId)
    }
    const current = useAssistant.getState()
    replaceAddress(CHAT_ADDRESS_PATH, chatAddressSearch(current.view, current.activeId, window.location.search))
  }, [loaded])

  useEffect(() => {
    if (!loaded || !hydrated.current) return
    return subscribeToAddress(() => {
      const address = readChatAddress(window.location.search)
      const store = useAssistant.getState()
      const nextView = address.view ?? 'chat'
      const targetId = address.conversationId
      const viewChanged = store.view !== nextView
      const threadChanged = targetId ? store.activeId !== targetId : store.activeId !== null
      if (!viewChanged && !threadChanged) return
      applying.current = true
      if (viewChanged) store.setView(nextView)
      if (targetId) {
        if (threadChanged) void store.openConversation(targetId)
      } else if (threadChanged) {
        const before = store.activeId
        store.newConversation()
        // A live turn refuses a new conversation; the store then did not move, so nothing is waiting to
        // be normalised and the next deliberate change from the reader must push as usual.
        if (useAssistant.getState().activeId === before) applying.current = false
      }
    })
  }, [loaded])

  useEffect(() => {
    if (!loaded || !hydrated.current) return
    // The store is read at write time: on the commit that finishes hydration this effect still closes
    // over the surface and thread from before the address was applied.
    const current = useAssistant.getState()
    const search = chatAddressSearch(current.view, current.activeId, currentSearch())
    if (applying.current) {
      applying.current = false
      replaceAddress(CHAT_ADDRESS_PATH, search)
      return
    }
    navigateToAddress(CHAT_ADDRESS_PATH, search)
  }, [loaded, view, activeId])
}

/** Whether the reader is on the chat tab, which is the only surface the chat address state belongs to. */
export function onChatPath(): boolean {
  return currentPathname() === CHAT_ADDRESS_PATH
}