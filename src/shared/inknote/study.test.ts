import { describe, expect, it } from 'vitest'
import type { InknoteStudyCard } from './types'
import { dueStudyCards, normalizeFormulaInput, scheduleStudyCard } from './study'

function card(overrides: Partial<InknoteStudyCard> = {}): InknoteStudyCard {
  return {
    id: 'card', noteId: 'a'.repeat(26), pageId: 'b'.repeat(26), front: 'Q', back: 'A',
    dueAt: 0, intervalDays: 0, ease: 2.5, reviews: 0, createdAt: 1, ...overrides,
  }
}

describe('Inknote study scheduling', () => {
  it('normalizes formula input without keeping delimiters', () => {
    expect(normalizeFormulaInput(' $x^2$ ')).toBe('x^2')
    expect(normalizeFormulaInput('$$x$$')).toBe('x')
    expect(normalizeFormulaInput('   ')).toBe('')
  })

  it('schedules failed cards soon and successful cards by interval', () => {
    const now = 1_000_000
    expect(scheduleStudyCard(card(), 'again', now)).toMatchObject({ intervalDays: 0, dueAt: now + 300_000, ease: 2.3, reviews: 1 })
    expect(scheduleStudyCard(card(), 'good', now)).toMatchObject({ intervalDays: 1, dueAt: now + 86_400_000, ease: 2.5 })
    expect(scheduleStudyCard(card({ intervalDays: 10 }), 'easy', now)).toMatchObject({ intervalDays: 34, ease: 2.65 })
  })

  it('returns only due cards in deterministic order', () => {
    const now = 100
    expect(dueStudyCards([
      card({ id: 'later', dueAt: 50 }),
      card({ id: 'future', dueAt: 101 }),
      card({ id: 'first', dueAt: 10 }),
    ], now).map((entry) => entry.id)).toEqual(['first', 'later'])
  })
})
