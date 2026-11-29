// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { AssistantMessage } from '@shared/assistant'
import { mergeThreadPage } from './assistant-store'

function message(id: string, createdAt: number, content = id): AssistantMessage {
  return {
    id,
    conversationId: 'conversation-1',
    role: 'user',
    content,
    tools: [],
    status: 'complete',
    error: null,
    createdAt,
    source: 'chat',
  }
}

describe('mergeThreadPage', () => {
  it('keeps older imported rows that share the page boundary millisecond', () => {
    const current = [message('older-same-tick', 1_000), message('newer', 2_000)]
    const page = [message('page-first', 1_000), message('page-last', 2_000)]

    expect(mergeThreadPage(current, page).map((entry) => entry.id)).toEqual([
      'older-same-tick',
      'page-first',
      'page-last',
    ])
  })

  it('lets the server page replace its copy without duplicating ids', () => {
    const current = [message('old', 1), message('changed', 2, 'local')]
    const page = [message('changed', 2, 'server')]

    expect(mergeThreadPage(current, page)).toEqual([current[0], page[0]])
  })
})
