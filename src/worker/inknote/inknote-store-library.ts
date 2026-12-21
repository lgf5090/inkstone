/** Library, trash, settings and subject/notebook management. */
import { DEFAULT_INKNOTE_SETTINGS, INKNOTE_LIMITS } from '@shared/inknote/constants'
import { sanitizeInknoteSettings } from '@shared/inknote/settings'
import type { InknoteLibrary, InknoteNoteMeta, InknoteNotebook, InknoteSettings, InknoteSubject } from '@shared/inknote/types'
import { ApiError } from '../lib/errors'
import { isValidId, newId } from '../lib/id'
import { ensureInknoteSeed } from './seed'
import { NOTE_COLUMNS, number, text, toNoteMeta, toNotebook, toSubject, toTemplate } from './inknote-store-support'
import type { Row } from './inknote-store-support'
import { InknoteStoreBase } from './inknote-store-base'
export abstract class InknoteStoreLibrary extends InknoteStoreBase {

  async library(options: { notesLimit?: number; notesCursor?: string } = {}): Promise<InknoteLibrary & { counts: { subjects: number; notebooks: number; notes: number }; notesNextCursor?: string }> {
    await ensureInknoteSeed(this.db, this.userId)
    let cursor: { pinned: number; updatedAt: number; id: string } | null = null
    if (options.notesCursor) {
      const match = /^([01]):(\d+):([0-9a-z]+)$/.exec(options.notesCursor)
      if (!match || !isValidId(match[3]!)) throw ApiError.badRequest('notesCursor is invalid')
      cursor = { pinned: Number(match[1]), updatedAt: Number(match[2]), id: match[3]! }
    }
    const notesLimit = options.notesLimit
    if (notesLimit !== undefined && (!Number.isSafeInteger(notesLimit) || notesLimit < 1 || notesLimit > InknoteStoreLibrary.LIBRARY_PAGE_MAX)) {
      throw ApiError.badRequest(`notesLimit must be between 1 and ${InknoteStoreLibrary.LIBRARY_PAGE_MAX}`)
    }
    const selectNotes = `SELECT ${NOTE_COLUMNS} FROM inknote_notes WHERE user_id = ?1 AND deleted_at IS NULL`
    const orderNotes = ` ORDER BY pinned DESC, updated_at DESC, id`
    const notesQuery = notesLimit === undefined
      ? this.db.prepare(`${selectNotes}${orderNotes}`).bind(this.userId)
      : cursor
        ? this.db.prepare(`${selectNotes} AND (pinned < ?2 OR (pinned = ?2 AND (updated_at < ?3 OR (updated_at = ?3 AND id > ?4))))${orderNotes} LIMIT ?5`)
          .bind(this.userId, cursor.pinned, cursor.updatedAt, cursor.id, notesLimit + 1)
        : this.db.prepare(`${selectNotes}${orderNotes} LIMIT ?2`).bind(this.userId, notesLimit + 1)
    const [subjects, notebooks, notes, settings, templates, noteTotal] = await Promise.all([
      this.db.prepare(`SELECT id, name, position FROM inknote_subjects WHERE user_id = ?1 ORDER BY position, id`).bind(this.userId).all<Row>(),
      this.db.prepare(`SELECT id, subject_id, name, cover_color, emoji, position FROM inknote_notebooks WHERE user_id = ?1 ORDER BY position, id`).bind(this.userId).all<Row>(),
      notesQuery.all<Row>(),
      this.readSettings(),
      this.db.prepare(`SELECT id, name, paper_style, paper_color, paper_spacing, bg_asset_id, texts, title, sub, title_size, sub_size, created_at FROM inknote_templates WHERE user_id = ?1 ORDER BY created_at, id`).bind(this.userId).all<Row>(),
      notesLimit === undefined
        ? Promise.resolve(null)
        : this.db.prepare(`SELECT COUNT(*) AS n FROM inknote_notes WHERE user_id = ?1 AND deleted_at IS NULL`).bind(this.userId).first<{ n: number }>(),
    ])
    const hasMore = notesLimit !== undefined && notes.results.length > notesLimit
    const visibleRows = hasMore ? notes.results.slice(0, notesLimit) : notes.results
    const noteMetas = visibleRows.map(toNoteMeta)
    const last = hasMore ? visibleRows[visibleRows.length - 1] : undefined
    const notesNextCursor = last
      ? `${number(last, 'pinned')}:${number(last, 'updated_at')}:${text(last, 'id')}`
      : undefined
    return {
      subjects: subjects.results.map(toSubject),
      notebooks: notebooks.results.map(toNotebook),
      notes: noteMetas,
      settings,
      templates: templates.results.map(toTemplate),
      counts: {
        subjects: subjects.results.length,
        notebooks: notebooks.results.length,
        notes: noteTotal ? Number(noteTotal.n) : noteMetas.length,
      },
      ...(notesNextCursor ? { notesNextCursor } : {}),
    }
  }

  async trash(): Promise<InknoteNoteMeta[]> {
    const { results } = await this.db.prepare(
      `SELECT ${NOTE_COLUMNS} FROM inknote_notes WHERE user_id = ?1 AND deleted_at IS NOT NULL ORDER BY deleted_at DESC, id`,
    ).bind(this.userId).all<Row>()
    return results.map(toNoteMeta)
  }

  async readSettings(): Promise<InknoteSettings> {
    const row = await this.db.prepare(`SELECT config FROM inknote_settings WHERE user_id = ?1`).bind(this.userId).first<{ config: string }>()
    if (!row) return { ...DEFAULT_INKNOTE_SETTINGS }
    try {
      return sanitizeInknoteSettings(JSON.parse(row.config))
    } catch {
      return { ...DEFAULT_INKNOTE_SETTINGS }
    }
  }

  async writeSettings(raw: unknown, baseUpdatedAt?: number): Promise<{ config: InknoteSettings; updatedAt: number }> {
    const settings = sanitizeInknoteSettings(raw)
    const now = Date.now()
    const result = baseUpdatedAt === undefined
      ? await this.db.prepare(
        `INSERT INTO inknote_settings (user_id, config, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(user_id) DO UPDATE SET config = excluded.config, updated_at = excluded.updated_at`,
      ).bind(this.userId, JSON.stringify(settings), now).run()
      : await this.db.prepare(
        `INSERT INTO inknote_settings (user_id, config, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(user_id) DO UPDATE SET config = excluded.config, updated_at = excluded.updated_at
         WHERE inknote_settings.updated_at = ?4`,
      ).bind(this.userId, JSON.stringify(settings), now, baseUpdatedAt).run()
    if (baseUpdatedAt !== undefined && !result.meta.changes) throw ApiError.conflict('The settings changed on another device')
    return { config: settings, updatedAt: now }
  }

  async subjectCount(): Promise<number> {
    return Number((await this.db.prepare(`SELECT COUNT(*) AS n FROM inknote_subjects WHERE user_id = ?1`).bind(this.userId).first<{ n: number }>())?.n ?? 0)
  }

  async notebookCount(): Promise<number> {
    return Number((await this.db.prepare(`SELECT COUNT(*) AS n FROM inknote_notebooks WHERE user_id = ?1`).bind(this.userId).first<{ n: number }>())?.n ?? 0)
  }

  async noteCount(): Promise<number> {
    return Number((await this.db.prepare(`SELECT COUNT(*) AS n FROM inknote_notes WHERE user_id = ?1`).bind(this.userId).first<{ n: number }>())?.n ?? 0)
  }

  async subjectExists(id: string): Promise<boolean> {
    return Boolean(await this.db.prepare(`SELECT id FROM inknote_subjects WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id).first())
  }

  async notebookCountForSubject(id: string): Promise<number> {
    return Number((await this.db.prepare(`SELECT COUNT(*) AS n FROM inknote_notebooks WHERE user_id = ?1 AND subject_id = ?2`).bind(this.userId, id).first<{ n: number }>())?.n ?? 0)
  }

  async createSubject(input: string | { id?: string; name: string; position?: number }): Promise<{ subject: InknoteSubject; created: boolean }> {
    const request = typeof input === 'string' ? { name: input } : input
    const name = request.name.trim()
    if (!name) throw ApiError.badRequest('A project needs a name')
    if (Array.from(name).length > INKNOTE_LIMITS.nameMaxLength) throw ApiError.badRequest('The project name is too long')
    const id = request.id ?? newId()
    const existing = await this.db.prepare(`SELECT id, name, position FROM inknote_subjects WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id).first<Row>()
    if (existing) return { subject: toSubject(existing), created: false }
    if (await this.subjectCount() >= INKNOTE_LIMITS.subjectsPerUser) throw ApiError.badRequest('Too many projects')
    const position = request.position ?? Number((await this.db.prepare(`SELECT COALESCE(MAX(position), -1) + 1 AS p FROM inknote_subjects WHERE user_id = ?1`).bind(this.userId).first<{ p: number }>())?.p ?? 0)
    await this.db.prepare(`INSERT INTO inknote_subjects (user_id, id, name, position, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)`).bind(this.userId, id, name, position, Date.now()).run()
    return { subject: { id, name, position }, created: true }
  }

  async updateSubject(id: string, patch: { name?: string; position?: number }): Promise<InknoteSubject> {
    const row = await this.db.prepare(`SELECT id, name, position FROM inknote_subjects WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id).first<Row>()
    if (!row) throw ApiError.notFound('Project not found')
    const name = patch.name === undefined ? text(row, 'name') : patch.name.trim()
    if (!name || Array.from(name).length > INKNOTE_LIMITS.nameMaxLength) throw ApiError.badRequest('The project name is too long')
    const position = patch.position ?? number(row, 'position')
    await this.db.prepare(`UPDATE inknote_subjects SET name = ?3, position = ?4, updated_at = ?5 WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id, name, position, Date.now()).run()
    return { id, name, position }
  }

  async createNotebook(input: { id?: string; subjectId: string; name: string; coverColor?: string; emoji?: string; position?: number }): Promise<{ notebook: InknoteNotebook; created: boolean }> {
    if (!await this.subjectExists(input.subjectId)) throw ApiError.notFound('Project not found')
    const name = input.name.trim()
    if (!name) throw ApiError.badRequest('A notebook needs a name')
    if (Array.from(name).length > INKNOTE_LIMITS.nameMaxLength) throw ApiError.badRequest('The notebook name is too long')
    const id = input.id ?? newId()
    const existing = await this.db.prepare(`SELECT id, subject_id, name, cover_color, emoji, position FROM inknote_notebooks WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id).first<Row>()
    if (existing) return { notebook: toNotebook(existing), created: false }
    if (await this.notebookCount() >= INKNOTE_LIMITS.notebooksPerUser) throw ApiError.badRequest('Too many notebooks')
    const position = input.position ?? Number((await this.db.prepare(`SELECT COALESCE(MAX(position), -1) + 1 AS p FROM inknote_notebooks WHERE user_id = ?1 AND subject_id = ?2`).bind(this.userId, input.subjectId).first<{ p: number }>())?.p ?? 0)
    const notebook: InknoteNotebook = { id, subjectId: input.subjectId, name, coverColor: input.coverColor ?? '', emoji: input.emoji ?? '', position }
    await this.db.prepare(`INSERT INTO inknote_notebooks (user_id, id, subject_id, name, cover_color, emoji, position, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)`).bind(this.userId, id, input.subjectId, name, notebook.coverColor, notebook.emoji, position, Date.now()).run()
    return { notebook, created: true }
  }

  async updateNotebook(id: string, patch: { name?: string; coverColor?: string; emoji?: string; position?: number }): Promise<InknoteNotebook> {
    const row = await this.db.prepare(`SELECT id, subject_id, name, cover_color, emoji, position FROM inknote_notebooks WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id).first<Row>()
    if (!row) throw ApiError.notFound('Notebook not found')
    const name = patch.name === undefined ? text(row, 'name') : patch.name.trim()
    if (!name || Array.from(name).length > INKNOTE_LIMITS.nameMaxLength) throw ApiError.badRequest('The notebook name is too long')
    const notebook: InknoteNotebook = {
      id,
      subjectId: text(row, 'subject_id'),
      name,
      coverColor: patch.coverColor ?? text(row, 'cover_color'),
      emoji: patch.emoji ?? text(row, 'emoji'),
      position: patch.position ?? number(row, 'position'),
    }
    await this.db.prepare(`UPDATE inknote_notebooks SET name = ?3, cover_color = ?4, emoji = ?5, position = ?6, updated_at = ?7 WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id, notebook.name, notebook.coverColor, notebook.emoji, notebook.position, Date.now()).run()
    return notebook
  }

  async deleteNotebook(id: string): Promise<{ trashed: number; removed: number }> {
    const row = await this.db.prepare(`SELECT id FROM inknote_notebooks WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id).first()
    if (!row) throw ApiError.notFound('Notebook not found')
    const [result] = await this.db.batch([
      this.db.prepare(`UPDATE inknote_notes SET deleted_at = ?3 WHERE user_id = ?1 AND notebook_id = ?2 AND deleted_at IS NULL`).bind(this.userId, id, Date.now()),
      this.db.prepare(`DELETE FROM inknote_notebooks WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id),
    ])
    return { trashed: result?.meta.changes ?? 0, removed: 1 }
  }

  async deleteSubject(id: string): Promise<{ trashed: number; removed: number }> {
    if (!await this.subjectExists(id)) throw ApiError.notFound('Project not found')
    const notebookCount = await this.notebookCountForSubject(id)
    const [result] = await this.db.batch([
      this.db.prepare(`UPDATE inknote_notes SET deleted_at = ?3 WHERE user_id = ?1 AND notebook_id IN (SELECT id FROM inknote_notebooks WHERE user_id = ?1 AND subject_id = ?2) AND deleted_at IS NULL`).bind(this.userId, id, Date.now()),
      this.db.prepare(`DELETE FROM inknote_notebooks WHERE user_id = ?1 AND subject_id = ?2`).bind(this.userId, id),
      this.db.prepare(`DELETE FROM inknote_subjects WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id),
    ])
    return { trashed: result?.meta.changes ?? 0, removed: notebookCount }
  }
}
