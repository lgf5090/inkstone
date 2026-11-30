import { INKNOTE_LIMITS } from '@shared/inknote/constants'
import { scheduleStudyCard } from '@shared/inknote/study'
import type { InknoteStudyCard, InknoteStudyRating } from '@shared/inknote/types'
import { ApiError } from '../lib/errors'
import { isValidId, newId } from '../lib/id'

interface StudyRow {
  id: string
  note_id: string
  page_id: string
  front: string
  back: string
  due_at: number
  interval_days: number
  ease: number
  reviews: number
  created_at: number
}

function toCard(row: StudyRow): InknoteStudyCard {
  return {
    id: row.id,
    noteId: row.note_id,
    pageId: row.page_id,
    front: row.front,
    back: row.back,
    dueAt: Number(row.due_at),
    intervalDays: Number(row.interval_days),
    ease: Number(row.ease),
    reviews: Number(row.reviews),
    createdAt: Number(row.created_at),
  }
}

export async function listInknoteStudyCards(db: D1Database, userId: string, noteId?: string): Promise<InknoteStudyCard[]> {
  const { results } = noteId
    ? await db.prepare(`SELECT * FROM inknote_study_cards WHERE user_id = ?1 AND note_id = ?2 ORDER BY due_at, created_at, id`).bind(userId, noteId).all<StudyRow>()
    : await db.prepare(`SELECT * FROM inknote_study_cards WHERE user_id = ?1 ORDER BY due_at, created_at, id`).bind(userId).all<StudyRow>()
  return (results ?? []).map(toCard)
}

export async function createInknoteStudyCard(db: D1Database, userId: string, noteId: string, pageId: string, front: string, back: string): Promise<InknoteStudyCard> {
  const note = await db.prepare(`SELECT id FROM inknote_notes WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`).bind(userId, noteId).first()
  if (!note) throw ApiError.notFound('Note not found')
  const page = await db.prepare(`SELECT id FROM inknote_pages WHERE user_id = ?1 AND note_id = ?2 AND id = ?3`).bind(userId, noteId, pageId).first()
  if (!page) throw ApiError.notFound('Page not found')
  const count = await db.prepare(`SELECT COUNT(*) AS total FROM inknote_study_cards WHERE user_id = ?1`).bind(userId).first<{ total: number }>()
  if (Number(count?.total ?? 0) >= INKNOTE_LIMITS.studyCardsMax) throw ApiError.badRequest('The flashcard limit has been reached')
  const cleanFront = front.trim().slice(0, INKNOTE_LIMITS.studyTextMax)
  const cleanBack = back.trim().slice(0, INKNOTE_LIMITS.studyTextMax)
  if (!cleanFront || !cleanBack) throw ApiError.badRequest('Both card sides are required')
  const now = Date.now()
  const card: InknoteStudyCard = {
    id: newId(), noteId, pageId, front: cleanFront, back: cleanBack,
    dueAt: now, intervalDays: 0, ease: 2.5, reviews: 0, createdAt: now,
  }
  await db.prepare(
    `INSERT INTO inknote_study_cards (id, user_id, note_id, page_id, front, back, due_at, interval_days, ease, reviews, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
  ).bind(card.id, userId, noteId, pageId, card.front, card.back, card.dueAt, card.intervalDays, card.ease, card.reviews, card.createdAt).run()
  return card
}

export async function rateInknoteStudyCard(db: D1Database, userId: string, cardId: string, rating: InknoteStudyRating): Promise<InknoteStudyCard | null> {
  if (!isValidId(cardId) || !['again', 'hard', 'good', 'easy'].includes(rating)) throw ApiError.badRequest('Invalid flashcard review')
  const row = await db.prepare(`SELECT * FROM inknote_study_cards WHERE user_id = ?1 AND id = ?2`).bind(userId, cardId).first<StudyRow>()
  if (!row) return null
  const scheduled = scheduleStudyCard(toCard(row), rating)
  await db.prepare(
    `UPDATE inknote_study_cards SET due_at = ?3, interval_days = ?4, ease = ?5, reviews = ?6 WHERE user_id = ?1 AND id = ?2`,
  ).bind(userId, cardId, scheduled.dueAt, scheduled.intervalDays, scheduled.ease, scheduled.reviews).run()
  return scheduled
}

export async function deleteInknoteStudyCard(db: D1Database, userId: string, cardId: string): Promise<boolean> {
  if (!isValidId(cardId)) throw ApiError.badRequest('Invalid flashcard id')
  const { meta } = await db.prepare(`DELETE FROM inknote_study_cards WHERE user_id = ?1 AND id = ?2`).bind(userId, cardId).run()
  return meta.changes > 0
}
