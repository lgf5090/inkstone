/** A new account's first subject and notebook, created once and reused after that. */
import { INKNOTE_DEFAULT_NAMES } from '@shared/inknote/constants'
import { newId } from '../lib/id'

export async function ensureInknoteSeed(db: D1Database, userId: string, now = Date.now()): Promise<void> {
  const subjectId = newId()
  const notebookId = newId()
  await db.batch([
    db.prepare(
      `INSERT INTO inknote_subjects (user_id, id, name, position, created_at, updated_at)
       SELECT ?1, ?2, ?3, 0, ?4, ?4
        WHERE NOT EXISTS (SELECT 1 FROM inknote_subjects WHERE user_id = ?1)`,
    ).bind(userId, subjectId, INKNOTE_DEFAULT_NAMES.subject, now),
    db.prepare(
      `INSERT INTO inknote_notebooks (user_id, id, subject_id, name, cover_color, emoji, position, created_at, updated_at)
       SELECT ?1, ?2, subject.id, ?3, '', '', 0, ?4, ?4
         FROM inknote_subjects AS subject
        WHERE subject.user_id = ?1
          AND NOT EXISTS (SELECT 1 FROM inknote_notebooks WHERE user_id = ?1)`,
    ).bind(userId, notebookId, INKNOTE_DEFAULT_NAMES.notebook, now),
  ])
}
