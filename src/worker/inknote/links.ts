import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'

export interface InknoteNoteLink {
  id: string
  targetNoteId: string
  targetPageId: string | null
  targetTitle: string
  targetPagePosition: number | null
  label: string
  createdAt: number
}

export interface InknoteBacklink {
  id: string
  sourceNoteId: string
  sourceTitle: string
  label: string
  createdAt: number
}

export interface InknotePageBookmark {
  noteId: string
  pageId: string
  pagePosition: number
  label: string
  createdAt: number
}

async function noteExists(db: D1Database, userId: string, noteId: string): Promise<void> {
  const row = await db.prepare(`SELECT id FROM inknote_notes WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`).bind(userId, noteId).first()
  if (!row) throw ApiError.notFound('Note not found')
}

export async function listInknoteNoteLinks(db: D1Database, userId: string, noteId: string): Promise<{
  outgoing: InknoteNoteLink[]
  backlinks: InknoteBacklink[]
  bookmarks: InknotePageBookmark[]
}> {
  await noteExists(db, userId, noteId)
  const [outgoing, backlinks, bookmarks] = await Promise.all([
    db.prepare(
      `SELECT l.id, l.target_note_id, l.target_page_id, l.label, l.created_at,
              n.title AS target_title, p.position AS target_page_position
         FROM inknote_note_links l
         JOIN inknote_notes n ON n.user_id = l.user_id AND n.id = l.target_note_id AND n.deleted_at IS NULL
         LEFT JOIN inknote_pages p ON p.user_id = l.user_id AND p.id = l.target_page_id AND p.note_id = l.target_note_id
        WHERE l.user_id = ?1 AND l.source_note_id = ?2
        ORDER BY l.created_at DESC, l.id`,
    ).bind(userId, noteId).all<{
      id: string; target_note_id: string; target_page_id: string | null; label: string; created_at: number; target_title: string; target_page_position: number | null
    }>(),
    db.prepare(
      `SELECT l.id, l.source_note_id, l.label, l.created_at, n.title AS source_title
         FROM inknote_note_links l
         JOIN inknote_notes n ON n.user_id = l.user_id AND n.id = l.source_note_id AND n.deleted_at IS NULL
        WHERE l.user_id = ?1 AND l.target_note_id = ?2
        ORDER BY l.created_at DESC, l.id`,
    ).bind(userId, noteId).all<{
      id: string; source_note_id: string; label: string; created_at: number; source_title: string
    }>(),
    db.prepare(
      `SELECT b.note_id, b.page_id, b.label, b.created_at, p.position AS page_position
         FROM inknote_page_bookmarks b
         JOIN inknote_pages p ON p.user_id = b.user_id AND p.id = b.page_id AND p.note_id = b.note_id
        WHERE b.user_id = ?1 AND b.note_id = ?2
        ORDER BY b.created_at DESC, b.page_id`,
    ).bind(userId, noteId).all<{
      note_id: string; page_id: string; label: string; created_at: number; page_position: number
    }>(),
  ])
  return {
    outgoing: outgoing.results.map((row) => ({
      id: row.id,
      targetNoteId: row.target_note_id,
      targetPageId: row.target_page_id,
      targetTitle: row.target_title,
      targetPagePosition: row.target_page_position,
      label: row.label,
      createdAt: row.created_at,
    })),
    backlinks: backlinks.results.map((row) => ({
      id: row.id,
      sourceNoteId: row.source_note_id,
      sourceTitle: row.source_title,
      label: row.label,
      createdAt: row.created_at,
    })),
    bookmarks: bookmarks.results.map((row) => ({
      noteId: row.note_id,
      pageId: row.page_id,
      pagePosition: row.page_position,
      label: row.label,
      createdAt: row.created_at,
    })),
  }
}

export async function createInknoteNoteLink(
  db: D1Database,
  userId: string,
  sourceNoteId: string,
  targetNoteId: string,
  targetPageId: string | null,
  label: string,
): Promise<InknoteNoteLink> {
  await noteExists(db, userId, sourceNoteId)
  const target = await db.prepare(`SELECT id, title FROM inknote_notes WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`).bind(userId, targetNoteId).first<{ id: string; title: string }>()
  if (!target) throw ApiError.notFound('Target note not found')
  let targetPagePosition: number | null = null
  if (targetPageId) {
    const page = await db.prepare(`SELECT position FROM inknote_pages WHERE user_id = ?1 AND note_id = ?2 AND id = ?3`).bind(userId, targetNoteId, targetPageId).first<{ position: number }>()
    if (!page) throw ApiError.badRequest('Target page does not belong to the target note')
    targetPagePosition = page.position
  }
  const id = newId()
  const createdAt = Date.now()
  await db.prepare(
    `INSERT INTO inknote_note_links (user_id, id, source_note_id, target_note_id, target_page_id, label, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
  ).bind(userId, id, sourceNoteId, targetNoteId, targetPageId, label, createdAt).run()
  return { id, targetNoteId, targetPageId, targetTitle: target.title, targetPagePosition, label, createdAt }
}

export async function deleteInknoteNoteLink(db: D1Database, userId: string, sourceNoteId: string, linkId: string): Promise<void> {
  const result = await db.prepare(`DELETE FROM inknote_note_links WHERE user_id = ?1 AND source_note_id = ?2 AND id = ?3`).bind(userId, sourceNoteId, linkId).run()
  if (!result.meta.changes) throw ApiError.notFound('Link not found')
}

export async function bookmarkInknotePage(db: D1Database, userId: string, noteId: string, pageId: string, label: string): Promise<InknotePageBookmark> {
  await noteExists(db, userId, noteId)
  const page = await db.prepare(`SELECT position FROM inknote_pages WHERE user_id = ?1 AND note_id = ?2 AND id = ?3`).bind(userId, noteId, pageId).first<{ position: number }>()
  if (!page) throw ApiError.badRequest('Page does not belong to this note')
  const createdAt = Date.now()
  await db.prepare(
    `INSERT INTO inknote_page_bookmarks (user_id, note_id, page_id, label, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT(user_id, note_id, page_id) DO UPDATE SET label = excluded.label, created_at = excluded.created_at`,
  ).bind(userId, noteId, pageId, label, createdAt).run()
  return { noteId, pageId, pagePosition: page.position, label, createdAt }
}

export async function deleteInknotePageBookmark(db: D1Database, userId: string, noteId: string, pageId: string): Promise<void> {
  const result = await db.prepare(`DELETE FROM inknote_page_bookmarks WHERE user_id = ?1 AND note_id = ?2 AND page_id = ?3`).bind(userId, noteId, pageId).run()
  if (!result.meta.changes) throw ApiError.notFound('Bookmark not found')
}
