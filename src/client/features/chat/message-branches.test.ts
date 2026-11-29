// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../../lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../../lib/test-render'
import { MessageBranches } from './MessageParts'

const { openConversationInChat } = vi.hoisted(() => ({ openConversationInChat: vi.fn() }))
vi.mock('./start-chat', () => ({
  openConversationInChat: (id: string, messageId?: string) => openConversationInChat(id, messageId),
}))

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  openConversationInChat.mockReset()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
})

describe('message branch navigation', () => {
  it('opens the copied message from the branch menu', async () => {
    rendered = renderElement(createElement(MessageBranches, {
      branches: [{ id: 'fork-1', title: 'Alternate answer', targetMessageId: 'copied-1' }],
    }))
    const trigger = document.querySelector<HTMLButtonElement>(`button[aria-label="${t('assistant.branch.label')}"]`)
    expect(trigger).toBeTruthy()
    await act(async () => { trigger!.click() })
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((node) => node.textContent?.includes('Alternate answer'))
    expect(item).toBeTruthy()
    await act(async () => { item!.click() })
    expect(openConversationInChat).toHaveBeenCalledWith('fork-1', 'copied-1')
  })

  it('draws nothing without an anchored fork', () => {
    rendered = renderElement(createElement(MessageBranches, { branches: [] }))
    expect(document.body.textContent).toBe('')
  })
})
