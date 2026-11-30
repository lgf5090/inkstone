import type { InknotePaper } from '@shared/inknote/types'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'

export const INKNOTE_VERSIONS_PER_NOTE = 50

export interface InknoteNoteVersionSummary {
  id: string
  label: string
  title: string
  pageCount: number
  createdAt: number
}

export interface InknoteNoteVersionPayload {
  title: string
  notebookId: string
  paper: InknotePaper
  pageWidth: number
  pageHeight: number
  colorTag: string | null
  pinned: boolean
  pages: Array<{ id: string; content: string }>
}

interface VersionRow {
  id: string
  label: string
  title: string
  page_count: number
  created_at: number
}

export async function listInknoteNoteVersions(
  db: D1Database,
  userId: string,
  noteId: string,
): Promise<InknoteNoteVersionSummary[]> {
  const { results } = await db.prepare(
    `SELECT id, label, json_extract(payload, '$.title') AS title,
            json_array_length(json_extract(payload, '$.pages')) AS page_count, created_at
       FROM inknote_note_versions
      WHERE user_id = ?1 AND note_id = ?2
      ORDER BY created_at DESC, id`,
  ).bind(userId, noteId).all<VersionRow>()
  return (results ?? []).map((row) => ({
    id: row.id,
    label: row.label,
    title: row.title,
    pageCount: Number(row.page_count),
    createdAt: row.created_at,
  }))
}

export async function createInknoteNoteVersion(
  db: D1Database,
  userId: string,
  noteId: string,
  label: string,
  payload: InknoteNoteVersionPayload,
): Promise<InknoteNoteVersionSummary> {
  const id = newId()
  const createdAt = Date.now()
  const serialized = JSON.stringify(payload)
  await db.batch([
    db.prepare(
      `INSERT INTO inknote_note_versions (user_id, id, note_id, label, payload, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    ).bind(userId, id, noteId, label, serialized, createdAt),
    db.prepare(
      `DELETE FROM inknote_note_versions
        WHERE user_id = ?1 AND note_id = ?2 AND id IN (
          SELECT id FROM inknote_note_versions
           WHERE user_id = ?1 AND note_id = ?2
           ORDER BY created_at DESC, id
           LIMIT -1 OFFSET ?3
        )`,
    ).bind(userId, noteId, INKNOTE_VERSIONS_PER_NOTE),
  ])
  return { id, label, title: payload.title, pageCount: payload.pages.length, createdAt }
}

export async function deleteInknoteNoteVersion(
  db: D1Database,
  userId: string,
  noteId: string,
  versionId: string,
): Promise<boolean> {
  const result = await db.prepare(
    `DELETE FROM inknote_note_versions WHERE user_id = ?1 AND note_id = ?2 AND id = ?3`,
  ).bind(userId, noteId, versionId).run()
  return result.meta.changes === 1
}

export async function readInknoteNoteVersion(
  db: D1Database,
  userId: string,
  noteId: string,
  versionId: string,
): Promise<InknoteNoteVersionPayload> {
  const row = await db.prepare(
    `SELECT payload FROM inknote_note_versions WHERE user_id = ?1 AND note_id = ?2 AND id = ?3`,
  ).bind(userId, noteId, versionId).first<{ payload: string }>()
  if (!row) throw ApiError.notFound('Version not found')
  try {
    return JSON.parse(row.payload) as InknoteNoteVersionPayload
  } catch {
    throw new ApiError(500, 'internal', 'The saved version is damaged')
  }
}
