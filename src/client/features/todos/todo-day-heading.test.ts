// @vitest-environment jsdom
/**
 * The day headings on the finished page speak the interface language, not the browser's.
 *
 * A heading is a calendar day already stored in the account's zone; printing it through the machine's
 * locale and zone makes the same group read differently in two browsers set to the same app language.
 * These cases pin the format to the interface locale and to a noon-UTC construction, the same rule the
 * rest of the app's date readings follow.
 */
import { act, createElement } from 'react'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { TodoTask } from '@shared/todos/model'
import { initI18n, initI18nForReading } from '../../lib/i18n'
import { renderElement, type RenderedElement } from '../../lib/test-render'
import { dayHeading } from './todo-ui'
import { CompletedView } from './TaskViews'
import { useTodos } from './store'

const DAY = '2026-11-13'

const finished = {
  id: 'finished-1',
  title: 'Shipped',
  description: '',
  status: 'done',
  priority: 'medium',
  dueAt: null,
  remindAt: null,
  completedAt: Date.parse(`${DAY}T09:00:00Z`),
  createdAt: Date.parse('2026-11-01T08:00:00Z'),
  updatedAt: Date.parse(`${DAY}T09:00:00Z`),
  listId: null,
  tags: [],
  parentId: null,
  dependsOn: [],
  blocks: [],
  starred: false,
  repeat: null,
  remindedAt: null,
  noteId: null,
  conversationId: null,
  stepTotal: 0,
  stepDone: 0,
} as unknown as TodoTask

/** The month and day a locale prints for the fixture day, built the way the heading is. */
function printed(locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${DAY}T12:00:00Z`))
}

let view: RenderedElement | null = null

beforeAll(async () => {
  await initI18n()
})

afterEach(async () => {
  act(() => { view?.unmount() })
  view = null
  document.body.innerHTML = ''
  await initI18nForReading('en-US')
})

describe('the day heading on the finished page', () => {
  it('formats the day in the interface language rather than the browser locale', async () => {
    await initI18nForReading('en-US')
    expect(dayHeading(DAY)).toBe(printed('en-US'))
    expect(dayHeading('not-a-day')).toBe('not-a-day')

    await initI18nForReading('zh-CN')
    expect(dayHeading(DAY)).toBe(printed('zh-CN'))
    expect(dayHeading(DAY)).not.toBe(printed('en-US'))
  })

  it('draws the finished group heading in the interface language', async () => {
    useTodos.setState({
      status: 'ready',
      view: 'completed',
      completed: [finished],
      completedTotal: 1,
      completedYears: ['2026'],
      timezone: 'UTC',
      lists: [],
      sort: null,
      dayEnd: Date.parse('2026-11-14T00:00:00Z'),
    })

    await initI18nForReading('en-US')
    await act(async () => { view = renderElement(createElement(CompletedView)) })
    expect(view!.container.textContent).toContain(printed('en-US'))
    act(() => { view!.unmount() })
    view = null
    document.body.innerHTML = ''

    await initI18nForReading('zh-CN')
    await act(async () => { view = renderElement(createElement(CompletedView)) })
    expect(view!.container.textContent).toContain(printed('zh-CN'))
  })
})