import type { InknoteStudyCard, InknoteStudyRating } from './types'

const DAY_MS = 24 * 60 * 60 * 1000

export function normalizeFormulaInput(value: string): string {
  return value.trim().replace(/^\${1,2}|\${1,2}$/g, '').trim()
}

export function scheduleStudyCard(card: InknoteStudyCard, rating: InknoteStudyRating, now = Date.now()): InknoteStudyCard {
  let ease = card.ease
  let intervalDays = card.intervalDays
  if (rating === 'again') {
    ease = Math.max(1.3, ease - 0.2)
    intervalDays = 0
  } else if (rating === 'hard') {
    ease = Math.max(1.3, ease - 0.15)
    intervalDays = Math.max(1, Math.round(intervalDays * 1.2))
  } else if (rating === 'good') {
    intervalDays = intervalDays === 0 ? 1 : Math.max(1, Math.round(intervalDays * ease))
  } else {
    ease = Math.min(2.8, ease + 0.15)
    intervalDays = Math.max(2, Math.round(intervalDays * ease * 1.3))
  }
  intervalDays = Math.min(365, intervalDays)
  const delay = rating === 'again' ? 5 * 60 * 1000 : intervalDays * DAY_MS
  return { ...card, ease, intervalDays, dueAt: now + delay, reviews: card.reviews + 1 }
}

export function dueStudyCards(cards: readonly InknoteStudyCard[], now = Date.now()): InknoteStudyCard[] {
  return cards.filter((card) => card.dueAt <= now).sort((a, b) => a.dueAt - b.dueAt || a.createdAt - b.createdAt || a.id.localeCompare(b.id))
}
