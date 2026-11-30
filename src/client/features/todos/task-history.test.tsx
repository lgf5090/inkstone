// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../../lib/i18n'
import { renderElement, type RenderedElement } from '../../lib/test-render'
import { TaskHistory } from './TaskHistory'

const service = vi.hoisted(() => ({ fail: true, calls: 0 }))

vi.mock('../../lib/api', () => ({
  api: {
    todos: {
      events: async () => {
        service.calls += 1
        if (service.fail) throw new Error('offline')
        return { events: [{ id: 'e1', kind: 'born', fromStatus: null, toStatus: 'todo', at: 1 }] }
      },
    },
  },
}))

let view: RenderedElement | null = null

beforeEach(async () => {
  localStorage.clear()
  await initI18n()
  service.fail = true
  service.calls = 0
})

afterEach(() => {
  act(() => { view?.unmount() })
  view = null
  document.body.innerHTML = ''
})

async function flush(): Promise<void> {
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0) }) })
}

describe('TaskHistory retry', () => {
  it('retries a failed read without reopening the editor', async () => {
    view = renderElement(createElement(TaskHistory, { taskId: 'a' }))
    const toggle = view.container.querySelector<HTMLButtonElement>('button')!
    act(() => { toggle.click() })
    await flush()
    expect(view.container.textContent).toContain(t('todo.history.error'))

    service.fail = false
    const retry = [...view.container.querySelectorAll<HTMLButtonElement>('button')]
      .find((entry) => (entry.textContent ?? '').trim() === t('common.retry'))!
    act(() => { retry.click() })
    await flush()

    expect(service.calls).toBe(2)
    expect(view.container.textContent).not.toContain(t('todo.history.error'))
    expect(view.container.querySelector('ol')).not.toBeNull()
  })
})
