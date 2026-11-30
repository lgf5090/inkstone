import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InknoteStudyCard } from '@shared/inknote/types'
import { initI18n, t } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { StudyDialog } from './StudyDialog'

const mocks = vi.hoisted(() => ({ studyCards: vi.fn(), createStudyCard: vi.fn(), rateStudyCard: vi.fn(), deleteStudyCard: vi.fn() }))
vi.mock('../api', () => ({ inknoteApi: mocks }))
vi.mock('../../preview/MarkdownBody', () => ({
  MarkdownBody: ({ source }: { source: string }) => <div data-markdown>{source}</div>,
}))

const noteId = 'a'.repeat(26)
const pageId = 'b'.repeat(26)
let view: RenderedElement

function card(): InknoteStudyCard {
  return { id: 'c'.repeat(26), noteId, pageId, front: '$x^2$', back: '$2x$', dueAt: 1, intervalDays: 0, ease: 2.5, reviews: 0, createdAt: 1 }
}

beforeAll(async () => { await initI18n() })
beforeEach(() => {
  vi.clearAllMocks()
  mocks.studyCards.mockResolvedValue({ cards: [] })
})
afterEach(() => { view?.unmount() })

async function mount(): Promise<void> {
  await act(async () => {
    view = renderElement(createElement(StudyDialog, { open: true, onClose: () => {}, noteId, pageId, onOpenNote: () => {} }))
  })
}

function setTextarea(index: number, value: string): void {
  const field = document.querySelectorAll('textarea')[index]!
  const win = field.ownerDocument.defaultView!
  Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value)
  field.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('Inknote study dialog', () => {
  it('creates a card tied to the current note and page', async () => {
    mocks.createStudyCard.mockResolvedValue({ ...card(), front: 'Question', back: 'Answer' })
    await mount()
    await act(async () => { setTextarea(0, 'Question'); setTextarea(1, 'Answer') })
    const create = [...document.querySelectorAll('button')].find((button) => button.textContent === t('inknote.study.create'))!
    await act(async () => { create.click() })
    expect(mocks.createStudyCard).toHaveBeenCalledWith(noteId, pageId, 'Question', 'Answer')
  })

  it('renders formula cards and schedules a reviewed answer', async () => {
    mocks.studyCards.mockResolvedValue({ cards: [card()] })
    mocks.rateStudyCard.mockResolvedValue({ ...card(), reviews: 1, intervalDays: 1, dueAt: Date.now() + 86_400_000 })
    await mount()
    expect(document.body.textContent).toContain('$x^2$')
    const show = [...document.querySelectorAll('button')].find((button) => button.textContent === t('inknote.study.show_answer'))!
    await act(async () => { show.click() })
    expect(document.body.textContent).toContain('$2x$')
    const good = [...document.querySelectorAll('button')].find((button) => button.textContent === t('inknote.study.good'))!
    await act(async () => { good.click() })
    expect(mocks.rateStudyCard).toHaveBeenCalledWith(card().id, 'good')
  })
})
