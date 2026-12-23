// @vitest-environment jsdom
/**
 * The chat container in the address bar: `?view=` names the surface, `?c=` names the open thread.
 *
 * What a reader relies on is small and checkable without pixels: a copied link reopens the surface and
 * thread it was copied from, a reload keeps the reader where they were rather than dropping them on the
 * newest thread, and Back walks the threads they visited instead of leaving the app. The pure functions
 * pin what is read and written; the mounted probe pins how the store and the browser history move
 * together.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { installTestGlobals } from '../../lib/test-render'
import {
  MAX_CHAT_ADDRESS_ID_CHARS, chatAddressSearch, readChatAddress, useChatAddressSync,
} from './chat-address'
import { useAssistant } from './assistant-store'
import { openConversationInChat } from './start-chat'

const original = useAssistant.getState()
let root: Root
let host: HTMLElement
let openConversation: Mock<(id: string | null) => Promise<void>>
let newConversation: Mock<() => void>

function Probe(): null {
  const loaded = useAssistant((state) => state.loaded)
  useChatAddressSync(loaded)
  return null
}

function search(): URLSearchParams {
  return new URLSearchParams(window.location.search)
}

async function mount(loaded: boolean): Promise<void> {
  await act(async () => { root.render(createElement(Probe)) })
  if (loaded) await act(async () => { useAssistant.setState({ loaded: true }) })
}

async function back(): Promise<void> {
  await act(async () => {
    const popped = new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true }))
    window.history.back()
    await popped
  })
}

beforeEach(() => {
  installTestGlobals()
  openConversation = vi.fn(async (id: string | null) => { useAssistant.setState({ activeId: id }) })
  newConversation = vi.fn(() => { useAssistant.setState({ activeId: null }) })
  useAssistant.setState({
    ...original,
    loaded: false,
    view: 'chat',
    activeId: null,
    openConversation: openConversation as never,
    newConversation: newConversation as never,
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useAssistant.setState(original, true)
  window.history.replaceState(null, '', '/')
})

describe('reading and writing the chat address', () => {
  it('reads a known surface and a bounded conversation id, ignoring what the store cannot represent', () => {
    expect(readChatAddress('?view=memory&c=conv-a')).toEqual({ view: 'memory', conversationId: 'conv-a' })
    expect(readChatAddress('?view=nowhere&c=' + 'a'.repeat(MAX_CHAT_ADDRESS_ID_CHARS + 1))).toEqual({ view: null, conversationId: null })
    expect(readChatAddress('?view=chat&c=a%20b')).toEqual({ view: 'chat', conversationId: null })
    expect(readChatAddress('')).toEqual({ view: null, conversationId: null })
  })

  it('writes the surface and thread while carrying every other parameter through', () => {
    const named = new URLSearchParams(chatAddressSearch('memory', 'conv-a', '?notifications=1'))
    expect(named.get('notifications')).toBe('1')
    expect(named.get('view')).toBe('memory')
    expect(named.get('c')).toBe('conv-a')
    expect(chatAddressSearch('chat', null, '?view=memory&c=conv-a&notifications=1')).toBe('notifications=1')
  })
})

describe('the chat container and the address bar', () => {
  it('restores the surface and thread a cold load names instead of the store landing', async () => {
    window.history.replaceState(null, '', '/chat?view=memory&c=conv-b')
    useAssistant.setState({ view: 'settings', activeId: 'conv-a' })
    await mount(true)

    expect(useAssistant.getState().view).toBe('memory')
    expect(useAssistant.getState().activeId).toBe('conv-b')
    expect(openConversation).toHaveBeenCalledWith('conv-b')
    expect(window.location.pathname).toBe('/chat')
    expect(search().get('view')).toBe('memory')
    expect(search().get('c')).toBe('conv-b')
  })

  it('lands a thread pointer on the chat surface when the address names no surface', async () => {
    window.history.replaceState(null, '', '/chat?c=conv-b')
    useAssistant.setState({ view: 'settings' })
    await mount(true)

    expect(useAssistant.getState().view).toBe('chat')
    expect(useAssistant.getState().activeId).toBe('conv-b')
    expect(search().get('c')).toBe('conv-b')
    expect(search().has('view')).toBe(false)
  })

  it('keeps another parameter the window was opened with', async () => {
    window.history.replaceState(null, '', '/chat?notifications=1&view=logs')
    await mount(true)

    expect(useAssistant.getState().view).toBe('logs')
    expect(search().get('notifications')).toBe('1')
    expect(search().get('view')).toBe('logs')
  })

  it('pushes a thread switch and walks back to the previous thread', async () => {
    window.history.replaceState(null, '', '/chat')
    await mount(true)
    expect(window.location.search).toBe('')

    act(() => { openConversation('conv-a') })
    expect(search().get('c')).toBe('conv-a')
    const beforeSecond = window.history.length
    act(() => { openConversation('conv-b') })
    expect(search().get('c')).toBe('conv-b')
    expect(window.history.length, 'switching threads replaced the entry instead of pushing one').toBe(beforeSecond + 1)

    await back()
    expect(useAssistant.getState().activeId).toBe('conv-a')
    expect(search().get('c')).toBe('conv-a')
  })

  it('walks back from a non-default surface to the chat surface without pushing another entry', async () => {
    window.history.replaceState(null, '', '/chat?c=conv-b')
    await mount(true)
    useAssistant.setState({ activeId: 'conv-b' })

    act(() => { useAssistant.getState().setView('memory') })
    expect(search().get('view')).toBe('memory')
    const beforeBack = window.history.length

    await back()
    expect(useAssistant.getState().view).toBe('chat')
    expect(search().has('view')).toBe(false)
    expect(window.history.length, 'applying a Back step pushed a fresh entry').toBe(beforeBack)
  })

  it('walks back to a new-chat entry with no thread named', async () => {
    window.history.replaceState(null, '', '/chat')
    await mount(true)
    act(() => { openConversation('conv-a') })
    act(() => { newConversation() })
    expect(search().has('c')).toBe(false)
    act(() => { openConversation('conv-b') })

    await back()
    expect(useAssistant.getState().activeId).toBeNull()
    expect(search().has('c')).toBe(false)
  })
})

describe('opening a thread pointer from elsewhere', () => {
  it('pushes one address that already names the thread and drops the previous tab query', () => {
    window.history.replaceState(null, '', '/notes?note=n1')
    openConversationInChat('conv-a', 'msg-1')

    expect(window.location.pathname).toBe('/chat')
    expect(search().get('c')).toBe('conv-a')
    expect(search().get('note')).toBeNull()
    expect(search().has('view')).toBe(false)
    expect(openConversation).toHaveBeenCalledWith('conv-a', { focusMessageId: 'msg-1' })
  })

  it('pushes a new entry when switching to another thread from the chat tab', () => {
    window.history.replaceState(null, '', '/chat?c=conv-a&notifications=1')
    const before = window.history.length
    openConversationInChat('conv-b')

    expect(search().get('c')).toBe('conv-b')
    expect(search().get('notifications')).toBe('1')
    expect(window.history.length).toBe(before + 1)
  })
})