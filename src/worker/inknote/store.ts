/**
 * Every read and write the Inknote routes make against D1.
 *
 * The same rules as `notes/store.ts`: a store is built per request from the authenticated account,
 * every statement carries `user_id`, and a mutation's statements stay in one batch so the rev guard
 * means what it says.
 */
import { DEFAULT_INKNOTE_SETTINGS, INKNOTE_DEFAULT_NAMES, INKNOTE_LIMITS, INKNOTE_PAGE_HEIGHT, INKNOTE_PAGE_WIDTH, PAPER_STYLES } from '@shared/inknote/constants'
import { normalizePaperColor } from '@shared/inknote/color'
import { extractPageText, emptyPageContent, parseInknotePageContent, sanitizePageForSave, serializePageContent, utf8Bytes } from '@shared/inknote/parse'
import { sanitizeInknoteSettings } from '@shared/inknote/settings'
import type { InknoteLockBody, InknoteUnlockBody } from '@shared/inknote/api'
import type {
  InknotePageContent,
  InknoteLibrary,
  InknoteNoteMeta,
  InknoteNotebook,
  InknotePage,
  InknotePaper,
  InknoteSettings,
  InknoteSubject,
  InknoteTemplate,
} from '@shared/inknote/types'
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { isValidId, newId } from '../lib/id'
import { acquireLease } from '../lib/lease'
import { selectAttachmentStorage } from '../attachments/backend'
import { drainInknoteCleanup, inknoteAssetKeysByNote, referencedAssetIds } from './assets'
import {
  createInknoteNoteVersion,
  deleteInknoteNoteVersion,
  listInknoteNoteVersions,
  readInknoteNoteVersion,
  type InknoteNoteVersionSummary,
} from './versions'
import { ensureInknoteSeed } from './seed'

type Row = Record<string, unknown>

function text(row: Row, key: string): string {
  return typeof row[key] === 'string' ? row[key] as string : ''
}
function number(row: Row, key: string): number {
  return typeof row[key] === 'number' ? row[key] as number : Number(row[key] ?? 0)
}
function nullableText(row: Row, key: string): string | null {
  return typeof row[key] === 'string' ? row[key] as string : null
}

export function paperFromRow(row: Row): InknotePaper {
  const style = text(row, 'paper_style')
  const allowed = ['blank', 'line', 'grid', 'dot', 'cornell', 'check', 'planner', 'story', 'music', 'legal']
  return {
    style: (allowed.includes(style) ? style : 'line') as InknotePaper['style'],
    color: text(row, 'paper_color') || 'white',
    spacing: text(row, 'paper_spacing') === 'tight' ? 'tight' : text(row, 'paper_spacing') === 'wide' ? 'wide' : 'normal',
  }
}

export function toNoteMeta(row: Row): InknoteNoteMeta {
  const coverAssetId = nullableText(row, 'cover_asset_id')
  return {
    id: text(row, 'id'),
    notebookId: text(row, 'notebook_id'),
    title: text(row, 'title'),
    pageCount: number(row, 'page_count'),
    contentBytes: number(row, 'content_bytes'),
    pageWidth: number(row, 'page_width'),
    pageHeight: number(row, 'page_height'),
    contentWidth: number(row, 'content_width'),
    contentHeight: number(row, 'content_height'),
    paper: paperFromRow(row),
    colorTag: nullableText(row, 'color_tag'),
    pinned: number(row, 'pinned') === 1,
    coverAssetId,
    coverUrl: coverAssetId ? `/api/inknote/assets/${coverAssetId}?v=${number(row, 'updated_at')}` : null,
    encrypted: number(row, 'encrypted') === 1,
    rev: number(row, 'rev'),
    createdAt: number(row, 'created_at'),
    updatedAt: number(row, 'updated_at'),
    deletedAt: typeof row.deleted_at === 'number' ? row.deleted_at : null,
  }
}

function toSubject(row: Row): InknoteSubject {
  return { id: text(row, 'id'), name: text(row, 'name'), position: number(row, 'position') }
}
function toNotebook(row: Row): InknoteNotebook {
  return {
    id: text(row, 'id'),
    subjectId: text(row, 'subject_id'),
    name: text(row, 'name'),
    coverColor: text(row, 'cover_color'),
    emoji: text(row, 'emoji'),
    position: number(row, 'position'),
  }
}
export function toTemplate(row: Row): InknoteTemplate {
  let texts: InknoteTemplate['texts'] = []
  try {
    const parsed = JSON.parse(text(row, 'texts'))
    if (Array.isArray(parsed)) texts = parsed
  } catch {
    texts = []
  }
  const bgAssetId = nullableText(row, 'bg_asset_id')
  return {
    id: text(row, 'id'),
    name: text(row, 'name'),
    paper: paperFromRow(row),
    bgAssetId,
    bgUrl: bgAssetId ? `/api/inknote/assets/${bgAssetId}` : null,
    texts,
    title: text(row, 'title'),
    sub: text(row, 'sub'),
    titleSize: number(row, 'title_size'),
    subSize: number(row, 'sub_size'),
    builtIn: false,
    createdAt: number(row, 'created_at'),
  }
}

export const INKNOTE_PAGE_SIZE_LIMITS = { minWidth: 200, maxWidth: 4000, minHeight: 200, maxHeight: 4000 } as const

export type InknotePageDto = InknotePage & { contentError?: 'invalid_json' | 'invalid_shape' | 'too_large' }

const NOTE_COLUMNS = 'id, notebook_id, title, paper_style, paper_color, paper_spacing, page_width, page_height, content_width, content_height, color_tag, pinned, page_count, content_bytes, cover_asset_id, encrypted, rev, created_at, updated_at, deleted_at'

export class InknoteStore {
  constructor(readonly db: D1Database, readonly userId: string) {}

  private noteLease(noteId: string) {
    return acquireLease(this.db, `inknote-save:${this.userId}:${noteId}`, 2 * 60 * 1000, 'This note is being saved elsewhere. Try again.')
  }

  private static readonly LIBRARY_PAGE_MAX = 500

  async library(options: { notesLimit?: number; notesCursor?: string } = {}): Promise<InknoteLibrary & { counts: { subjects: number; notebooks: number; notes: number }; notesNextCursor?: string }> {
    await ensureInknoteSeed(this.db, this.userId)
    let cursor: { pinned: number; updatedAt: number; id: string } | null = null
    if (options.notesCursor) {
      const match = /^([01]):(\d+):([0-9a-z]+)$/.exec(options.notesCursor)
      if (!match || !isValidId(match[3]!)) throw ApiError.badRequest('notesCursor is invalid')
      cursor = { pinned: Number(match[1]), updatedAt: Number(match[2]), id: match[3]! }
    }
    const notesLimit = options.notesLimit
    if (notesLimit !== undefined && (!Number.isSafeInteger(notesLimit) || notesLimit < 1 || notesLimit > InknoteStore.LIBRARY_PAGE_MAX)) {
      throw ApiError.badRequest(`notesLimit must be between 1 and ${InknoteStore.LIBRARY_PAGE_MAX}`)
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

  private async subjectExists(id: string): Promise<boolean> {
    return Boolean(await this.db.prepare(`SELECT id FROM inknote_subjects WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id).first())
  }

  private async notebookCountForSubject(id: string): Promise<number> {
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


  async pagesFor(noteId: string): Promise<InknotePageDto[]> {
    const { results } = await this.db.prepare(
      `SELECT id, position, content, rev, updated_at FROM inknote_pages WHERE user_id = ?1 AND note_id = ?2 ORDER BY position, id`,
    ).bind(this.userId, noteId).all<Row>()
    return results.map((row) => {
      const parsed = parseInknotePageContent(text(row, 'content'))
      return {
        id: text(row, 'id'),
        position: number(row, 'position'),
        content: parsed.ok ? parsed.content : emptyPageContent(),
        ...(parsed.ok ? {} : { contentError: parsed.reason }),
        rev: number(row, 'rev'),
        updatedAt: number(row, 'updated_at'),
      }
    })
  }

  async getNoteWithPages(id: string, mode: 'all' | 'none' = 'all'): Promise<{ note: InknoteNoteMeta; pages: InknotePageDto[] } | null> {
    const row = await this.db.prepare(`SELECT ${NOTE_COLUMNS} FROM inknote_notes WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`).bind(this.userId, id).first<Row>()
    if (!row) return null
    const source = await this.db.prepare(
      `SELECT asset_id, page_count FROM inknote_note_sources WHERE user_id = ?1 AND note_id = ?2 AND kind = 'pdf'`,
    ).bind(this.userId, id).first<{ asset_id: string; page_count: number }>()
    const note = toNoteMeta(row)
    if (source) note.sourcePdf = { assetId: source.asset_id, url: `/api/inknote/assets/${source.asset_id}`, pageCount: Number(source.page_count) }
    if (note.encrypted) {
      const lock = await this.db.prepare(`SELECT payload FROM inknote_note_locks WHERE user_id = ?1 AND note_id = ?2`).bind(this.userId, id).first<{ payload: string }>()
      if (!lock) throw new ApiError(500, 'internal', 'The encrypted note payload is missing')
      note.sealed = { payload: text(lock, 'payload') }
      const { results } = await this.db.prepare(`SELECT id, position, rev, updated_at FROM inknote_pages WHERE user_id = ?1 AND note_id = ?2 ORDER BY position, id`).bind(this.userId, id).all<Row>()
      return {
        note,
        pages: results.map((page) => ({
          id: text(page, 'id'),
          position: number(page, 'position'),
          content: emptyPageContent(),
          encrypted: true,
          rev: number(page, 'rev'),
          updatedAt: number(page, 'updated_at'),
        })),
      }
    }
    return { note, pages: mode === 'all' ? await this.pagesFor(id) : [] }
  }

  async lockNote(id: string, input: InknoteLockBody, env: Env): Promise<{ note: InknoteNoteMeta; pages: InknotePageDto[] }> {
    const release = await this.noteLease(id)
    try {
      const current = await this.db.prepare(`SELECT ${NOTE_COLUMNS} FROM inknote_notes WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`).bind(this.userId, id).first<Row>()
      if (!current) throw ApiError.notFound('Note not found')
      if (number(current, 'encrypted') === 1) throw ApiError.conflict('The note is already locked')
      if (number(current, 'rev') !== input.baseRev) throw ApiError.conflict('The note changed elsewhere')
      if (typeof input.payload !== 'string' || input.payload.length > INKNOTE_LIMITS.noteContentMaxBytes * 2) throw ApiError.badRequest('The encrypted payload is invalid')
      if (!Array.isArray(input.assetIds) || input.assetIds.length > 10_000 || input.assetIds.some((assetId) => !isValidId(assetId))) {
        throw ApiError.badRequest('assetIds must contain valid asset ids')
      }
      const now = Date.now()
      const empty = serializePageContent(emptyPageContent())
      const statements: D1PreparedStatement[] = [
        this.db.prepare(`INSERT INTO inknote_note_locks (user_id, note_id, payload, created_at) VALUES (?1, ?2, ?3, ?4)
          ON CONFLICT(user_id, note_id) DO UPDATE SET payload = excluded.payload, created_at = excluded.created_at`).bind(this.userId, id, input.payload, now),
        this.db.prepare(`DELETE FROM inknote_note_lock_assets WHERE user_id = ?1 AND note_id = ?2`).bind(this.userId, id),
        this.db.prepare(`UPDATE inknote_pages SET content = ?3, search_text = '', rev = rev + 1, updated_at = ?4 WHERE user_id = ?1 AND note_id = ?2`).bind(this.userId, id, empty, now),
        this.db.prepare(`UPDATE inknote_notes SET title = 'Locked note', title_key = 'locked note', encrypted = 1, cover_asset_id = NULL,
          content_bytes = ?3, rev = rev + 1, updated_at = ?4 WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id, utf8Bytes(empty) * number(current, 'page_count'), now),
        this.db.prepare(`DELETE FROM inknote_note_versions WHERE user_id = ?1 AND note_id = ?2`).bind(this.userId, id),
        this.db.prepare(`DELETE FROM inknote_note_shares WHERE user_id = ?1 AND note_id = ?2`).bind(this.userId, id),
      ]
      for (const assetId of new Set(input.assetIds)) {
        statements.push(this.db.prepare(`INSERT OR IGNORE INTO inknote_note_lock_assets (user_id, note_id, asset_id) VALUES (?1, ?2, ?3)`).bind(this.userId, id, assetId))
      }
      const snapshots = await this.db.prepare(`SELECT object_key FROM inknote_snapshots WHERE user_id = ?1`).bind(this.userId).all<{ object_key: string }>()
      const storage = selectAttachmentStorage(env)
      for (const snapshot of snapshots.results ?? []) {
        statements.push(this.db.prepare(`DELETE FROM inknote_snapshots WHERE user_id = ?1 AND object_key = ?2`).bind(this.userId, snapshot.object_key))
        if (storage) {
          statements.push(this.db.prepare(`INSERT OR IGNORE INTO inknote_cleanup (user_id, object_key, storage, created_at) VALUES (?1, ?2, ?3, ?4)`).bind(this.userId, snapshot.object_key, storage, now))
          statements.push(this.db.prepare(`INSERT OR IGNORE INTO inknote_cleanup (user_id, object_key, storage, created_at) VALUES (?1, ?2, ?3, ?4)`).bind(this.userId, `${snapshot.object_key}.assets.json`, storage, now))
        }
      }
      await this.db.batch(statements)
      await drainInknoteCleanup(env, this.userId).catch((error) => console.warn('[inkstone] Locked note snapshot cleanup will retry later:', error))
      return (await this.getNoteWithPages(id, 'all'))!
    } finally {
      await release()
    }
  }

  async unlockNote(id: string, input: InknoteUnlockBody): Promise<{ note: InknoteNoteMeta; pages: InknotePageDto[] }> {
    const release = await this.noteLease(id)
    try {
      const current = await this.db.prepare(`SELECT ${NOTE_COLUMNS} FROM inknote_notes WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`).bind(this.userId, id).first<Row>()
      if (!current) throw ApiError.notFound('Note not found')
      if (number(current, 'encrypted') !== 1) throw ApiError.conflict('The note is not locked')
      if (number(current, 'rev') !== input.baseRev) throw ApiError.conflict('The note changed elsewhere')
      const title = typeof input.title === 'string' ? input.title.trim().slice(0, INKNOTE_LIMITS.titleMaxLength) : ''
      if (!title) throw ApiError.badRequest('A note needs a title')
      if (!Array.isArray(input.pages) || input.pages.length > INKNOTE_LIMITS.pagesPerNote) throw ApiError.badRequest('pages must be an array')
      const { results: storedPages } = await this.db.prepare(`SELECT id FROM inknote_pages WHERE user_id = ?1 AND note_id = ?2 ORDER BY position, id`).bind(this.userId, id).all<{ id: string }>()
      const storedIds = new Set(storedPages.map((page) => page.id))
      if (input.pages.length !== storedIds.size || new Set(input.pages.map((page) => page.id)).size !== input.pages.length || input.pages.some((page) => !storedIds.has(page.id))) throw ApiError.badRequest('pages must match the locked note')
      const now = Date.now()
      const statements: D1PreparedStatement[] = []
      const assetIds = new Set<string>()
      let totalBytes = 0
      for (const page of input.pages) {
        const parsed = sanitizePageForSave(page.content)
        if (!parsed.ok) throw ApiError.badRequest('The page content is invalid')
        for (const assetId of parsed.result.assetIds) assetIds.add(assetId)
        const serialized = serializePageContent(parsed.result.content)
        totalBytes += utf8Bytes(serialized)
        statements.push(this.db.prepare(`UPDATE inknote_pages SET content = ?4, search_text = ?5, rev = rev + 1, updated_at = ?6 WHERE user_id = ?1 AND note_id = ?2 AND id = ?3`).bind(this.userId, id, page.id, serialized, extractPageText(parsed.result.content), now))
      }
      if (totalBytes > INKNOTE_LIMITS.noteContentMaxBytes) throw ApiError.tooLarge('The note is too large')
      const ids = [...assetIds]
      for (let index = 0; index < ids.length; index += 80) {
        const chunk = ids.slice(index, index + 80)
        const placeholders = chunk.map((_, offset) => `?${offset + 2}`).join(', ')
        const { results } = await this.db.prepare(`SELECT id FROM inknote_assets WHERE user_id = ?1 AND id IN (${placeholders})`).bind(this.userId, ...chunk).all<{ id: string }>()
        if (results.length !== chunk.length) throw ApiError.badRequest('A page references an unknown asset')
      }
      statements.push(
        this.db.prepare(`UPDATE inknote_notes SET title = ?3, title_key = ?4, encrypted = 0, content_bytes = ?5, rev = rev + 1, updated_at = ?6 WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id, title, title.toLowerCase(), totalBytes, now),
        this.db.prepare(`DELETE FROM inknote_note_locks WHERE user_id = ?1 AND note_id = ?2`).bind(this.userId, id),
        this.db.prepare(`DELETE FROM inknote_note_lock_assets WHERE user_id = ?1 AND note_id = ?2`).bind(this.userId, id),
      )
      await this.db.batch(statements)
      return (await this.getNoteWithPages(id, 'all'))!
    } finally {
      await release()
    }
  }


  async createNote(input: { id?: string; notebookId: string; title?: string; paper?: unknown; pageWidth?: number; pageHeight?: number }): Promise<{ note: InknoteNoteMeta; pages: InknotePage[]; created: boolean }> {
    const notebook = await this.db.prepare(`SELECT id FROM inknote_notebooks WHERE user_id = ?1 AND id = ?2`).bind(this.userId, input.notebookId).first()
    if (!notebook) throw ApiError.notFound('Notebook not found')
    const id = input.id ?? newId()
    if (input.id) {
      const existing = await this.getNoteWithPages(id, 'all')
      if (existing) return { ...existing, created: false }
      const owner = await this.db.prepare(`SELECT user_id FROM inknote_notes WHERE id = ?1`).bind(id).first<{ user_id: string }>()
      if (owner) throw ApiError.conflict('That note id is already in use')
    }
    if (await this.noteCount() >= INKNOTE_LIMITS.notesPerUser) throw ApiError.badRequest('Too many notes')
    const titleInput = (input.title ?? '').trim()
    if (Array.from(titleInput).length > INKNOTE_LIMITS.titleMaxLength) throw ApiError.badRequest('The note title is too long')
    const pageId = newId()
    const now = Date.now()
    const width = Math.round(Math.min(INKNOTE_PAGE_SIZE_LIMITS.maxWidth, Math.max(INKNOTE_PAGE_SIZE_LIMITS.minWidth, input.pageWidth ?? INKNOTE_PAGE_WIDTH)))
    const height = Math.round(Math.min(INKNOTE_PAGE_SIZE_LIMITS.maxHeight, Math.max(INKNOTE_PAGE_SIZE_LIMITS.minHeight, input.pageHeight ?? INKNOTE_PAGE_HEIGHT)))
    const paper = input.paper && typeof input.paper === 'object' ? sanitizePaperInput(input.paper) : { style: 'line', color: 'white', spacing: 'normal' }
    const title = titleInput || defaultTitle(now)
    const content = emptyPageContent()
    const serialized = serializePageContent(content)
    const [result] = await this.db.batch([
      this.db.prepare(
        `INSERT INTO inknote_notes
         (user_id, id, notebook_id, title, title_key, paper_style, paper_color, paper_spacing,
          page_width, page_height, content_width, content_height, color_tag, pinned, page_count, content_bytes, cover_asset_id, rev, created_at, updated_at, deleted_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?9, ?10, NULL, 0, 1, ?12, NULL, 1, ?11, ?11, NULL
          WHERE NOT EXISTS (SELECT 1 FROM inknote_notes WHERE id = ?2)
         ON CONFLICT(user_id, id) DO NOTHING`,
      ).bind(this.userId, id, input.notebookId, title, title.toLowerCase(), paper.style, paper.color, paper.spacing, width, height, now, utf8Bytes(serialized)),
      this.db.prepare(
        `INSERT INTO inknote_pages (user_id, id, note_id, position, content, search_text, rev, created_at, updated_at)
         SELECT ?1, ?2, ?3, 0, ?4, '', 1, ?5, ?5 WHERE changes() = 1`,
      ).bind(this.userId, pageId, id, serialized, now),
    ])
    if (result?.meta.changes !== 1) {
      const existing = await this.getNoteWithPages(id, 'all')
      if (existing) return { ...existing, created: false }
      throw ApiError.conflict('That note id is already in use')
    }
    const row = await this.db.prepare(`SELECT ${NOTE_COLUMNS} FROM inknote_notes WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`).bind(this.userId, id).first<Row>()
    if (!row) throw ApiError.conflict('That note id is already in use')
    const pages = await this.pagesFor(id)
    return { note: toNoteMeta(row), pages, created: pages[0]?.id === pageId }
  }


  async updateNote(id: string, patch: { title?: string; notebookId?: string; paper?: unknown; pageWidth?: number; pageHeight?: number; colorTag?: string | null; pinned?: boolean; baseRev?: number }): Promise<InknoteNoteMeta> {
    const release = await this.noteLease(id)
    try { return await this.updateNoteUnlocked(id, patch) } finally { await release() }
  }

  private async updateNoteUnlocked(id: string, patch: { title?: string; notebookId?: string; paper?: unknown; pageWidth?: number; pageHeight?: number; colorTag?: string | null; pinned?: boolean; baseRev?: number }): Promise<InknoteNoteMeta> {
    const current = await this.db.prepare(`SELECT ${NOTE_COLUMNS} FROM inknote_notes WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`).bind(this.userId, id).first<Row>()
    if (!current) throw ApiError.notFound('Note not found')
    if (number(current, 'encrypted') === 1) throw ApiError.conflict('Unlock the note before editing it')
    if (patch.baseRev !== undefined && number(current, 'rev') !== patch.baseRev) throw ApiError.conflict('The note changed elsewhere')
    if (patch.notebookId !== undefined) {
      const target = await this.db.prepare(`SELECT id FROM inknote_notebooks WHERE user_id = ?1 AND id = ?2`).bind(this.userId, patch.notebookId).first()
      if (!target) throw ApiError.notFound('Notebook not found')
    }
    const sets: string[] = []
    const values: unknown[] = []
    if (patch.title !== undefined) {
      const title = patch.title.trim().slice(0, INKNOTE_LIMITS.titleMaxLength)
      if (!title) throw ApiError.badRequest('A note needs a title')
      sets.push('title = ?', 'title_key = ?'); values.push(title, title.toLowerCase())
    }
    if (patch.notebookId !== undefined) { sets.push('notebook_id = ?'); values.push(patch.notebookId) }
    if (patch.paper !== undefined) {
      const paper = sanitizePaperInput(patch.paper)
      sets.push('paper_style = ?', 'paper_color = ?', 'paper_spacing = ?'); values.push(paper.style, paper.color, paper.spacing)
    }
    if (patch.pageWidth !== undefined) { sets.push('page_width = ?'); values.push(Math.round(Math.min(INKNOTE_PAGE_SIZE_LIMITS.maxWidth, Math.max(INKNOTE_PAGE_SIZE_LIMITS.minWidth, patch.pageWidth)))) }
    if (patch.pageHeight !== undefined) { sets.push('page_height = ?'); values.push(Math.round(Math.min(INKNOTE_PAGE_SIZE_LIMITS.maxHeight, Math.max(INKNOTE_PAGE_SIZE_LIMITS.minHeight, patch.pageHeight)))) }
    if (patch.colorTag !== undefined) { sets.push('color_tag = ?'); values.push(patch.colorTag) }
    if (patch.pinned !== undefined) { sets.push('pinned = ?'); values.push(patch.pinned ? 1 : 0) }
    if (!sets.length) return toNoteMeta(current)
    sets.push('rev = rev + 1', 'updated_at = ?'); values.push(Date.now(), this.userId, id)
    const revisionGuard = patch.baseRev === undefined ? '' : ' AND rev = ?'
    if (patch.baseRev !== undefined) values.push(patch.baseRev)
    const result = await this.db.prepare(`UPDATE inknote_notes SET ${sets.join(', ')} WHERE user_id = ? AND id = ? AND deleted_at IS NULL${revisionGuard}`).bind(...values).run()
    if (!result.meta.changes) throw ApiError.conflict('The note changed elsewhere')
    const row = await this.db.prepare(`SELECT ${NOTE_COLUMNS} FROM inknote_notes WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id).first<Row>()
    return toNoteMeta(row!)
  }

  async replaceNote(id: string, input: {
    baseRev: number
    title?: string
    notebookId?: string
    paper?: unknown
    pageWidth?: number
    pageHeight?: number
    colorTag?: string | null
    pinned?: boolean
    pages: Array<{ id: string; content: string }>
  }): Promise<{ note: InknoteNoteMeta; pages: InknotePage[] }> {
    const release = await this.noteLease(id)
    try {
      return await this.replaceNoteUnlocked(id, input)
    } finally {
      await release()
    }
  }

  private async replaceNoteUnlocked(id: string, input: {
    baseRev: number
    title?: string
    notebookId?: string
    paper?: unknown
    pageWidth?: number
    pageHeight?: number
    colorTag?: string | null
    pinned?: boolean
    pages: Array<{ id: string; content: string }>
  }): Promise<{ note: InknoteNoteMeta; pages: InknotePage[] }> {
      const current = await this.db.prepare(`SELECT ${NOTE_COLUMNS} FROM inknote_notes WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`).bind(this.userId, id).first<Row>()
      if (!current) throw ApiError.notFound('Note not found')
      if (number(current, 'encrypted') === 1) throw ApiError.conflict('Unlock the note before editing it')
      if (number(current, 'rev') !== input.baseRev) throw ApiError.conflict('The note changed elsewhere')
      if (!Array.isArray(input.pages) || input.pages.length < 1 || input.pages.length > INKNOTE_LIMITS.pagesPerNote) {
        throw ApiError.badRequest('The replacement must contain between one and 500 pages')
      }
      const title = (input.title ?? text(current, 'title')).trim()
      if (!title || Array.from(title).length > INKNOTE_LIMITS.titleMaxLength) throw ApiError.badRequest('A note needs a valid title')
      const notebookId = input.notebookId ?? text(current, 'notebook_id')
      const notebook = await this.db.prepare(`SELECT id FROM inknote_notebooks WHERE user_id = ?1 AND id = ?2`).bind(this.userId, notebookId).first()
      if (!notebook) throw ApiError.notFound('Notebook not found')
      const paper = input.paper === undefined ? paperFromRow(current) : sanitizePaperInput(input.paper)
      const width = Math.round(Math.min(INKNOTE_PAGE_SIZE_LIMITS.maxWidth, Math.max(INKNOTE_PAGE_SIZE_LIMITS.minWidth, input.pageWidth ?? number(current, 'page_width'))))
      const height = Math.round(Math.min(INKNOTE_PAGE_SIZE_LIMITS.maxHeight, Math.max(INKNOTE_PAGE_SIZE_LIMITS.minHeight, input.pageHeight ?? number(current, 'page_height'))))
      const seen = new Set<string>()
      const assetIds = new Set<string>()
      const pages: InknotePage[] = []
      let totalBytes = 0
      const now = Date.now()
      for (const [position, raw] of input.pages.entries()) {
        if (!raw || typeof raw.id !== 'string' || !isValidId(raw.id) || typeof raw.content !== 'string' || seen.has(raw.id)) {
          throw ApiError.badRequest('The replacement pages are invalid')
        }
        seen.add(raw.id)
        const parsed = sanitizePageForSave(raw.content)
        if (!parsed.ok) {
          if (parsed.reason === 'too_large') throw ApiError.tooLarge('A replacement page is too large')
          throw ApiError.badRequest('A replacement page is invalid')
        }
        for (const assetId of parsed.result.assetIds) assetIds.add(assetId)
        const content = serializePageContent(parsed.result.content)
        totalBytes += utf8Bytes(content)
        if (totalBytes > INKNOTE_LIMITS.noteContentMaxBytes) throw ApiError.tooLarge('This note has reached its content limit')
        pages.push({ id: raw.id, position, content: parsed.result.content, rev: 1, updatedAt: now })
      }
      const ids = [...assetIds]
      for (let index = 0; index < ids.length; index += 80) {
        const chunk = ids.slice(index, index + 80)
        const placeholders = chunk.map((_, offset) => `?${offset + 2}`).join(', ')
        const { results } = await this.db.prepare(`SELECT id FROM inknote_assets WHERE user_id = ?1 AND id IN (${placeholders})`).bind(this.userId, ...chunk).all<{ id: string }>()
        if (results.length !== chunk.length) throw ApiError.badRequest('A page references an unknown asset')
      }
      if (seen.size) {
        const payload = JSON.stringify([...seen])
        const { results } = await this.db.prepare(
          `SELECT id, note_id FROM inknote_pages WHERE user_id = ?1 AND id IN (SELECT value FROM json_each(?2))`,
        ).bind(this.userId, payload).all<{ id: string; note_id: string }>()
        if (results.some((row) => row.note_id !== id)) throw ApiError.conflict('A replacement page belongs to another note')
      }
      const statements: D1PreparedStatement[] = [
        this.db.prepare(`DELETE FROM inknote_pages WHERE user_id = ?1 AND note_id = ?2`).bind(this.userId, id),
      ]
      for (const page of pages) {
        const serialized = serializePageContent(page.content)
        statements.push(this.db.prepare(
          `INSERT INTO inknote_pages (user_id, id, note_id, position, content, search_text, rev, created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?7)`,
        ).bind(this.userId, page.id, id, page.position, serialized, extractPageText(page.content), now))
      }
      statements.push(this.db.prepare(
        `UPDATE inknote_notes SET notebook_id = ?3, title = ?4, title_key = ?5, paper_style = ?6, paper_color = ?7,
           paper_spacing = ?8, page_width = ?9, page_height = ?10, content_width = ?9, content_height = ?10,
           color_tag = ?11, pinned = ?12, page_count = ?13, content_bytes = ?14, rev = rev + 1, updated_at = ?15
           WHERE user_id = ?1 AND id = ?2`,
      ).bind(this.userId, id, notebookId, title, title.toLowerCase(), paper.style, paper.color, paper.spacing, width, height,
        input.colorTag === undefined ? current.color_tag : input.colorTag, input.pinned === undefined ? Number(current.pinned) : input.pinned ? 1 : 0,
        pages.length, totalBytes, now))
      await this.db.batch(statements)
      const row = await this.db.prepare(`SELECT ${NOTE_COLUMNS} FROM inknote_notes WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id).first<Row>()
      return { note: toNoteMeta(row!), pages }
  }

  async trashNote(id: string): Promise<number> {
    const release = await this.noteLease(id)
    try { return await this.trashNoteUnlocked(id) } finally { await release() }
  }

  private async trashNoteUnlocked(id: string): Promise<number> {
    const now = Date.now()
    const result = await this.db.prepare(`UPDATE inknote_notes SET deleted_at = ?3, updated_at = ?3 WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`).bind(this.userId, id, now).run()
    if (!result.meta.changes) throw ApiError.notFound('Note not found')
    return now
  }

  async restoreNote(id: string): Promise<InknoteNoteMeta> {
    const release = await this.noteLease(id)
    try { return await this.restoreNoteUnlocked(id) } finally { await release() }
  }

  private async restoreNoteUnlocked(id: string): Promise<InknoteNoteMeta> {
    const row = await this.db.prepare(`SELECT ${NOTE_COLUMNS} FROM inknote_notes WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NOT NULL`).bind(this.userId, id).first<Row>()
    if (!row) throw ApiError.notFound('Note not found')
    let notebookId = text(row, 'notebook_id')
    const parent = await this.db.prepare(`SELECT id FROM inknote_notebooks WHERE user_id = ?1 AND id = ?2`).bind(this.userId, notebookId).first()
    const now = Date.now()
    const statements: D1PreparedStatement[] = []
    if (!parent) {
      const subject = await this.db.prepare(`SELECT id FROM inknote_subjects WHERE user_id = ?1 ORDER BY position, id LIMIT 1`).bind(this.userId).first<{ id: string }>()
      if (!subject) throw ApiError.badRequest('No project to restore into')
      if (await this.notebookCount() >= INKNOTE_LIMITS.notebooksPerUser) throw ApiError.badRequest('Too many notebooks')
      notebookId = newId()
      const position = Number((await this.db.prepare(`SELECT COALESCE(MAX(position), -1) + 1 AS p FROM inknote_notebooks WHERE user_id = ?1 AND subject_id = ?2`).bind(this.userId, subject.id).first<{ p: number }>())?.p ?? 0)
      statements.push(this.db.prepare(
        `INSERT INTO inknote_notebooks (user_id, id, subject_id, name, cover_color, emoji, position, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, '', '', ?5, ?6, ?6)`,
      ).bind(this.userId, notebookId, subject.id, INKNOTE_DEFAULT_NAMES.recoveredNotebook, position, now))
    }
    statements.push(this.db.prepare(`UPDATE inknote_notes SET deleted_at = NULL, notebook_id = ?3, updated_at = ?4, rev = rev + 1 WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id, notebookId, now))
    await this.db.batch(statements)
    const restored = await this.db.prepare(`SELECT ${NOTE_COLUMNS} FROM inknote_notes WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id).first<Row>()
    return toNoteMeta(restored!)
  }

  async purgeNote(id: string, env: Env, options: { rollback?: boolean } = {}): Promise<void> {
    const note = await this.db.prepare(`SELECT id, deleted_at FROM inknote_notes WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id).first<Row>()
    if (!note) throw ApiError.notFound('Note not found')
    if (typeof note.deleted_at !== 'number' && !options.rollback) throw ApiError.conflict('Move the note to trash before deleting it permanently')
    const assets = await inknoteAssetKeysByNote(this.db, this.userId, id)
    const recordings = await this.db.prepare(`SELECT timeline_key FROM inknote_recordings WHERE user_id = ?1 AND note_id = ?2`).bind(this.userId, id).all<{ timeline_key: string }>()
    await this.db.batch([
      this.db.prepare(`DELETE FROM inknote_pages WHERE user_id = ?1 AND note_id = ?2`).bind(this.userId, id),
      this.db.prepare(`DELETE FROM inknote_note_versions WHERE user_id = ?1 AND note_id = ?2`).bind(this.userId, id),
      this.db.prepare(`DELETE FROM inknote_note_links WHERE user_id = ?1 AND (source_note_id = ?2 OR target_note_id = ?2)`).bind(this.userId, id),
      this.db.prepare(`DELETE FROM inknote_page_bookmarks WHERE user_id = ?1 AND note_id = ?2`).bind(this.userId, id),
      this.db.prepare(`DELETE FROM inknote_note_sources WHERE user_id = ?1 AND note_id = ?2`).bind(this.userId, id),
      this.db.prepare(`DELETE FROM inknote_note_shares WHERE user_id = ?1 AND note_id = ?2`).bind(this.userId, id),
      this.db.prepare(`DELETE FROM inknote_note_locks WHERE user_id = ?1 AND note_id = ?2`).bind(this.userId, id),
      this.db.prepare(`DELETE FROM inknote_note_lock_assets WHERE user_id = ?1 AND note_id = ?2`).bind(this.userId, id),
      this.db.prepare(`DELETE FROM inknote_study_cards WHERE user_id = ?1 AND note_id = ?2`).bind(this.userId, id),
      this.db.prepare(`DELETE FROM inknote_recordings WHERE user_id = ?1 AND note_id = ?2`).bind(this.userId, id),
      this.db.prepare(`DELETE FROM inknote_notes WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id),
    ])

    const cleanup: D1PreparedStatement[] = []
    const now = Date.now()
    for (const row of recordings.results ?? []) {
      if (!row.timeline_key) continue
      cleanup.push(
        this.db.prepare(`INSERT OR IGNORE INTO inknote_cleanup (user_id, object_key, storage, created_at) VALUES (?1, ?2, 'r2', ?3)`).bind(this.userId, row.timeline_key, now),
      )
    }
    const referenced = assets.length ? await referencedAssetIds(env, this.userId) : new Set<string>()
    for (const asset of assets) {
      if (referenced.has(asset.id)) continue
      cleanup.push(
        this.db.prepare(`DELETE FROM inknote_assets WHERE user_id = ?1 AND id = ?2`).bind(this.userId, asset.id),
        this.db.prepare(`INSERT OR IGNORE INTO inknote_cleanup (user_id, object_key, storage, created_at) VALUES (?1, ?2, ?3, ?4)`).bind(this.userId, asset.objectKey, asset.storage, now),
      )
    }
    if (cleanup.length) await this.db.batch(cleanup)
  }

  async deleteNote(id: string): Promise<{ deletedAt: number }> {
    const note = await this.db.prepare(`SELECT id, deleted_at FROM inknote_notes WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id).first<Row>()
    if (!note) throw ApiError.notFound('Note not found')
    if (typeof note.deleted_at === 'number') return { deletedAt: note.deleted_at }
    const deletedAt = Date.now()
    await this.db.prepare(`UPDATE inknote_notes SET deleted_at = ?3, updated_at = ?3 WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id, deletedAt).run()
    return { deletedAt }
  }


  async duplicateNote(id: string, requestedTitle?: string): Promise<{ note: InknoteNoteMeta; pages: InknotePageDto[] }> {
    const source = await this.getNoteWithPages(id, 'all')
    if (!source) throw ApiError.notFound('Note not found')
    if (source.note.encrypted) throw ApiError.conflict('Unlock the note before duplicating it')
    if (await this.noteCount() >= INKNOTE_LIMITS.notesPerUser) throw ApiError.badRequest('Too many notes')
    const newNoteId = newId()
    const now = Date.now()
    const title = (requestedTitle?.trim() || `${source.note.title} copy`).slice(0, INKNOTE_LIMITS.titleMaxLength)
    const cloned = source.pages.map((page) => {
      const content = clonePageContent(page.content)
      return { id: newId(), content, serialized: serializePageContent(content), text: extractPageText(content) }
    })
    const bytes = cloned.reduce((sum, page) => sum + utf8Bytes(page.serialized), 0)
    if (bytes > INKNOTE_LIMITS.noteContentMaxBytes) throw ApiError.tooLarge('The note is too large to duplicate')
    const statements = [
      this.db.prepare(
        `INSERT INTO inknote_notes
         (user_id, id, notebook_id, title, title_key, paper_style, paper_color, paper_spacing,
          page_width, page_height, content_width, content_height, color_tag, pinned, page_count, content_bytes, cover_asset_id, rev, created_at, updated_at, deleted_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 0, ?14, ?15, NULL, 1, ?16, ?16, NULL)`,
      ).bind(
        this.userId, newNoteId, source.note.notebookId, title, title.toLowerCase(),
        source.note.paper.style, source.note.paper.color, source.note.paper.spacing,
        source.note.pageWidth, source.note.pageHeight, source.note.contentWidth, source.note.contentHeight,
        source.note.colorTag, cloned.length, bytes, now,
      ),
      ...cloned.map((page, position) => this.db.prepare(
        `INSERT INTO inknote_pages (user_id, id, note_id, position, content, search_text, rev, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?7)`,
      ).bind(this.userId, page.id, newNoteId, position, page.serialized, page.text, now)),
    ]
    await this.db.batch(statements)
    const row = await this.db.prepare(`SELECT ${NOTE_COLUMNS} FROM inknote_notes WHERE user_id = ?1 AND id = ?2`).bind(this.userId, newNoteId).first<Row>()
    return {
      note: toNoteMeta(row!),
      pages: cloned.map((page, position) => ({ id: page.id, position, content: page.content, rev: 1, updatedAt: now })),
    }
  }


  async setNoteSourcePdf(id: string, assetId: string, pageCount: number): Promise<void> {
    const note = await this.db.prepare(`SELECT id, encrypted FROM inknote_notes WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`).bind(this.userId, id).first<Row>()
    if (!note) throw ApiError.notFound('Note not found')
    if (number(note, 'encrypted') === 1) throw ApiError.conflict('Unlock the note before attaching a source PDF')
    const asset = await this.db.prepare(`SELECT id FROM inknote_assets WHERE user_id = ?1 AND id = ?2 AND note_id = ?3 AND kind = 'pdf'`).bind(this.userId, assetId, id).first()
    if (!asset) throw ApiError.badRequest('The source PDF is not attached to this note')
    await this.db.prepare(
      `INSERT INTO inknote_note_sources (user_id, note_id, kind, asset_id, page_count, created_at)
       VALUES (?1, ?2, 'pdf', ?3, ?4, ?5)
       ON CONFLICT(user_id, note_id) DO UPDATE SET asset_id = excluded.asset_id, page_count = excluded.page_count, created_at = excluded.created_at`,
    ).bind(this.userId, id, assetId, Math.max(1, Math.trunc(pageCount)), Date.now()).run()
  }

  async listNoteVersions(id: string): Promise<InknoteNoteVersionSummary[]> {
    if (!await this.getNoteWithPages(id, 'none')) throw ApiError.notFound('Note not found')
    return listInknoteNoteVersions(this.db, this.userId, id)
  }

  async createNoteVersion(id: string, label?: string): Promise<InknoteNoteVersionSummary> {
    const release = await this.noteLease(id)
    try {
      const current = await this.getNoteWithPages(id, 'all')
      if (!current) throw ApiError.notFound('Note not found')
      if (current.note.encrypted) throw ApiError.conflict('Unlock the note before creating a version')
      const cleanLabel = (label ?? '').trim().slice(0, 120) || `Version ${new Date().toLocaleString()}`
      return createInknoteNoteVersion(this.db, this.userId, id, cleanLabel, {
        title: current.note.title,
        notebookId: current.note.notebookId,
        paper: current.note.paper,
        pageWidth: current.note.pageWidth,
        pageHeight: current.note.pageHeight,
        colorTag: current.note.colorTag,
        pinned: current.note.pinned,
        pages: current.pages.map((page) => ({ id: page.id, content: serializePageContent(page.content) })),
      })
    } finally {
      await release()
    }
  }

  async deleteNoteVersion(id: string, versionId: string): Promise<void> {
    if (!await this.getNoteWithPages(id, 'none')) throw ApiError.notFound('Note not found')
    if (!await deleteInknoteNoteVersion(this.db, this.userId, id, versionId)) throw ApiError.notFound('Version not found')
  }

  async restoreNoteVersion(id: string, versionId: string): Promise<{ note: InknoteNoteMeta; pages: InknotePageDto[] }> {
    const release = await this.noteLease(id)
    try {
      const current = await this.getNoteWithPages(id, 'all')
      if (!current) throw ApiError.notFound('Note not found')
      if (current.note.encrypted) throw ApiError.conflict('Unlock the note before restoring a version')
      const version = await readInknoteNoteVersion(this.db, this.userId, id, versionId)
      if (!Array.isArray(version.pages)) throw new ApiError(500, 'internal', 'The saved version is damaged')
      await this.replaceNoteUnlocked(id, {
        baseRev: current.note.rev,
        title: version.title,
        notebookId: version.notebookId,
        paper: version.paper,
        pageWidth: version.pageWidth,
        pageHeight: version.pageHeight,
        colorTag: version.colorTag,
        pinned: version.pinned,
        pages: version.pages,
      })
      return (await this.getNoteWithPages(id, 'all'))!
    } finally {
      await release()
    }
  }

  async createPage(noteId: string, input: { id?: string; afterPageId?: string; content?: string } = {}): Promise<{ page: InknotePageDto; created: boolean }> {
    const release = await this.noteLease(noteId)
    try { return await this.createPageUnlocked(noteId, input) } finally { await release() }
  }

  private async createPageUnlocked(noteId: string, input: { id?: string; afterPageId?: string; content?: string } = {}): Promise<{ page: InknotePageDto; created: boolean }> {
    const note = await this.db.prepare(`SELECT page_count, content_bytes, encrypted FROM inknote_notes WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`).bind(this.userId, noteId).first<Row>()
    if (!note) throw ApiError.notFound('Note not found')
    if (number(note, 'encrypted') === 1) throw ApiError.conflict('Unlock the note before editing it')
    const id = input.id ?? newId()
    if (input.id) {
      const existing = await this.db.prepare(`SELECT id, position, content, rev, updated_at FROM inknote_pages WHERE user_id = ?1 AND note_id = ?2 AND id = ?3`).bind(this.userId, noteId, id).first<Row>()
      if (existing) {
        const parsedExisting = parseInknotePageContent(text(existing, 'content'))
        return { page: { id, position: number(existing, 'position'), content: parsedExisting.ok ? parsedExisting.content : emptyPageContent(), rev: number(existing, 'rev'), updatedAt: number(existing, 'updated_at') }, created: false }
      }
    }
    if (number(note, 'page_count') >= INKNOTE_LIMITS.pagesPerNote) throw ApiError.badRequest('This note has reached its page limit')
    const content = input.content === undefined ? emptyPageContent() : (() => {
      const parsed = parseInknotePageContent(input.content)
      if (!parsed.ok) throw ApiError.badRequest('The page content is invalid')
      return parsed.content
    })()
    const serialized = serializePageContent(content)
    const bytes = utf8Bytes(serialized)
    if (number(note, 'content_bytes') + bytes > INKNOTE_LIMITS.noteContentMaxBytes) throw ApiError.tooLarge('This note has reached its content limit')
    let position = number(note, 'page_count')
    if (input.afterPageId) {
      const after = await this.db.prepare(`SELECT position FROM inknote_pages WHERE user_id = ?1 AND note_id = ?2 AND id = ?3`).bind(this.userId, noteId, input.afterPageId).first<{ position: number }>()
      if (!after) throw ApiError.badRequest('afterPageId is not a page of this note')
      position = after.position + 1
    }
    const now = Date.now()
    await this.db.batch([
      this.db.prepare(`UPDATE inknote_pages SET position = position + 1 WHERE user_id = ?1 AND note_id = ?2 AND position >= ?3`).bind(this.userId, noteId, position),
      this.db.prepare(`INSERT INTO inknote_pages (user_id, id, note_id, position, content, search_text, rev, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?7)`).bind(this.userId, id, noteId, position, serialized, extractPageText(content), now),
      this.db.prepare(`UPDATE inknote_notes SET page_count = page_count + 1, content_bytes = content_bytes + ?3, updated_at = ?4 WHERE user_id = ?1 AND id = ?2`).bind(this.userId, noteId, bytes, now),
    ])
    return { page: { id, position, content, rev: 1, updatedAt: now }, created: true }
  }


  async savePageContent(noteId: string, pageId: string, raw: string, baseRev: number): Promise<{ rev: number; updatedAt: number; searchText: string; dropped: number }> {
    const parsed = sanitizePageForSave(raw)
    if (!parsed.ok) {
      if (parsed.reason === 'too_large') throw ApiError.tooLarge('This page is too large')
      throw ApiError.badRequest('The page content is invalid')
    }
    const page = await this.db.prepare(`SELECT id FROM inknote_pages WHERE user_id = ?1 AND note_id = ?2 AND id = ?3`).bind(this.userId, noteId, pageId).first<{ id: string }>()
    if (!page) throw ApiError.notFound('Page not found')
    const note = await this.db.prepare(`SELECT id, encrypted FROM inknote_notes WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`).bind(this.userId, noteId).first<{ id: string; encrypted: number }>()
    if (!note) throw ApiError.notFound('Note not found')
    if (note.encrypted === 1) throw ApiError.conflict('Unlock the note before editing it')
    if (parsed.result.assetIds.length) {
      const found = new Set<string>()
      for (let index = 0; index < parsed.result.assetIds.length; index += 80) {
        const chunk = parsed.result.assetIds.slice(index, index + 80)
        const placeholders = chunk.map((_, offset) => `?${offset + 2}`).join(', ')
        const { results } = await this.db.prepare(`SELECT id FROM inknote_assets WHERE user_id = ?1 AND id IN (${placeholders})`).bind(this.userId, ...chunk).all<{ id: string }>()
        for (const row of results) found.add(row.id)
      }
      if (found.size !== parsed.result.assetIds.length) throw ApiError.badRequest('A page references an unknown asset')
    }
    const release = await acquireLease(this.db, `inknote-save:${this.userId}:${noteId}`, 2 * 60 * 1000, 'This note is being saved elsewhere. Try again.')
    try {
      const currentRev = await this.db.prepare(`SELECT rev, content FROM inknote_pages WHERE user_id = ?1 AND note_id = ?2 AND id = ?3`).bind(this.userId, noteId, pageId).first<{ rev: number; content: string }>()
      if (!currentRev || currentRev.rev !== baseRev) {
        const current = await this.db.prepare(`SELECT content, rev, updated_at FROM inknote_pages WHERE user_id = ?1 AND note_id = ?2 AND id = ?3`).bind(this.userId, noteId, pageId).first<Row>()
        throw ApiError.conflict('The page changed elsewhere', { current: current ? { content: text(current, 'content'), rev: number(current, 'rev'), updatedAt: number(current, 'updated_at') } : null })
      }
      const currentNote = await this.db.prepare(`SELECT content_bytes FROM inknote_notes WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`).bind(this.userId, noteId).first<{ content_bytes: number }>()
      if (!currentNote) throw ApiError.notFound('Note not found')
      const oldBytes = utf8Bytes(text(currentRev, 'content'))
      const serialized = serializePageContent(parsed.result.content)
      const nextBytes = utf8Bytes(serialized)
      const nextTotal = Math.max(0, number(currentNote, 'content_bytes') - oldBytes + nextBytes)
      if (nextTotal > INKNOTE_LIMITS.noteContentMaxBytes) throw ApiError.tooLarge('This note has reached its content limit')
      const searchText = extractPageText(parsed.result.content)
      const now = Date.now()
      const updated = await this.db.batch([
        this.db.prepare(`UPDATE inknote_pages SET content = ?4, search_text = ?5, rev = rev + 1, updated_at = ?6 WHERE user_id = ?1 AND note_id = ?2 AND id = ?3 AND rev = ?7`).bind(this.userId, noteId, pageId, serialized, searchText, now, baseRev),
        this.db.prepare(`UPDATE inknote_notes SET content_bytes = ?3, updated_at = ?4 WHERE user_id = ?1 AND id = ?2`).bind(this.userId, noteId, nextTotal, now),
      ])
      if (!updated[0]?.meta.changes) {
        const current = await this.db.prepare(`SELECT content, rev, updated_at FROM inknote_pages WHERE user_id = ?1 AND note_id = ?2 AND id = ?3`).bind(this.userId, noteId, pageId).first<Row>()
        throw ApiError.conflict('The page changed elsewhere', { current: current ? { content: text(current, 'content'), rev: number(current, 'rev'), updatedAt: number(current, 'updated_at') } : null })
      }
      return { rev: baseRev + 1, updatedAt: now, searchText, dropped: parsed.result.dropped }
    } finally {
      await release()
    }
  }


  async duplicatePage(noteId: string, pageId: string): Promise<InknotePage> {
    const release = await this.noteLease(noteId)
    try { return await this.duplicatePageUnlocked(noteId, pageId) } finally { await release() }
  }

  private async duplicatePageUnlocked(noteId: string, pageId: string): Promise<InknotePage> {
    const source = await this.db.prepare(`SELECT id, position, content, rev FROM inknote_pages WHERE user_id = ?1 AND note_id = ?2 AND id = ?3`).bind(this.userId, noteId, pageId).first<Row>()
    if (!source) throw ApiError.notFound('Page not found')
    const parsed = parseInknotePageContent(text(source, 'content'))
    if (!parsed.ok) throw ApiError.badRequest('The page is damaged')
    const clone = clonePageContent(parsed.content)
    const serialized = serializePageContent(clone)
    const bytes = utf8Bytes(serialized)
    const note = await this.db.prepare(`SELECT page_count, content_bytes, encrypted FROM inknote_notes WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`).bind(this.userId, noteId).first<Row>()
    if (!note) throw ApiError.notFound('Note not found')
    if (number(note, 'encrypted') === 1) throw ApiError.conflict('Unlock the note before editing it')
    if (number(note, 'page_count') >= INKNOTE_LIMITS.pagesPerNote) throw ApiError.badRequest('This note has reached its page limit')
    if (number(note, 'content_bytes') + bytes > INKNOTE_LIMITS.noteContentMaxBytes) throw ApiError.tooLarge('This note has reached its content limit')
    const id = newId()
    const now = Date.now()
    const position = number(source, 'position') + 1
    await this.db.batch([
      this.db.prepare(`UPDATE inknote_pages SET position = position + 1 WHERE user_id = ?1 AND note_id = ?2 AND position >= ?3`).bind(this.userId, noteId, position),
      this.db.prepare(`INSERT INTO inknote_pages (user_id, id, note_id, position, content, search_text, rev, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?7)`).bind(this.userId, id, noteId, position, serialized, extractPageText(clone), now),
      this.db.prepare(`UPDATE inknote_notes SET page_count = page_count + 1, content_bytes = content_bytes + ?3, updated_at = ?4 WHERE user_id = ?1 AND id = ?2`).bind(this.userId, noteId, bytes, now),
    ])
    return { id, position, content: clone, rev: 1, updatedAt: now }
  }

  async deletePage(noteId: string, pageId: string): Promise<{ deleted: true }> {
    const release = await this.noteLease(noteId)
    try { return await this.deletePageUnlocked(noteId, pageId) } finally { await release() }
  }

  private async deletePageUnlocked(noteId: string, pageId: string): Promise<{ deleted: true }> {
    const note = await this.db.prepare(`SELECT page_count, encrypted FROM inknote_notes WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`).bind(this.userId, noteId).first<Row>()
    if (!note) throw ApiError.notFound('Note not found')
    if (number(note, 'encrypted') === 1) throw ApiError.conflict('Unlock the note before editing it')
    if (number(note, 'page_count') <= 1) throw ApiError.badRequest('A note needs at least one page')
    const page = await this.db.prepare(`SELECT position, content FROM inknote_pages WHERE user_id = ?1 AND note_id = ?2 AND id = ?3`).bind(this.userId, noteId, pageId).first<Row>()
    if (!page) throw ApiError.notFound('Page not found')
    const bytes = utf8Bytes(text(page, 'content'))
    await this.db.batch([
      this.db.prepare(`DELETE FROM inknote_pages WHERE user_id = ?1 AND note_id = ?2 AND id = ?3`).bind(this.userId, noteId, pageId),
      this.db.prepare(`UPDATE inknote_pages SET position = position - 1 WHERE user_id = ?1 AND note_id = ?2 AND position > ?3`).bind(this.userId, noteId, number(page, 'position')),
      this.db.prepare(`UPDATE inknote_notes SET page_count = page_count - 1, content_bytes = MAX(0, content_bytes - ?3), updated_at = ?4 WHERE user_id = ?1 AND id = ?2`).bind(this.userId, noteId, bytes, Date.now()),
    ])
    return { deleted: true }
  }


  async reorderPages(noteId: string, pageIds: string[]): Promise<{ pageIds: string[] }> {
    const release = await this.noteLease(noteId)
    try { return await this.reorderPagesUnlocked(noteId, pageIds) } finally { await release() }
  }

  private async reorderPagesUnlocked(noteId: string, pageIds: string[]): Promise<{ pageIds: string[] }> {
    if (!pageIds.length) throw ApiError.badRequest('No pages supplied')
    const note = await this.db.prepare(`SELECT id, encrypted FROM inknote_notes WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`).bind(this.userId, noteId).first<Row>()
    if (!note) throw ApiError.notFound('Note not found')
    if (number(note, 'encrypted') === 1) throw ApiError.conflict('Unlock the note before editing it')
    const { results } = await this.db.prepare(`SELECT id FROM inknote_pages WHERE user_id = ?1 AND note_id = ?2`).bind(this.userId, noteId).all<{ id: string }>()
    const existing = new Set(results.map((row) => row.id))
    if (existing.size !== pageIds.length || pageIds.some((id) => !existing.has(id)) || new Set(pageIds).size !== pageIds.length) {
      throw ApiError.badRequest('The page list does not match this note')
    }
    const payload = JSON.stringify(pageIds)
    await this.db.batch([
      this.db.prepare(
        `UPDATE inknote_pages SET position = (SELECT CAST(key AS INTEGER) FROM json_each(?1) WHERE json_each.value = inknote_pages.id)
          WHERE user_id = ?2 AND note_id = ?3 AND id IN (SELECT value FROM json_each(?1))`,
      ).bind(payload, this.userId, noteId),
      this.db.prepare(`UPDATE inknote_notes SET updated_at = ?3 WHERE user_id = ?1 AND id = ?2`).bind(this.userId, noteId, Date.now()),
    ])
    return { pageIds }
  }


  async copyPage(targetNoteId: string, sourceNoteId: string, pageId: string): Promise<InknotePage> {
    const release = await this.noteLease(targetNoteId)
    try { return await this.copyPageUnlocked(targetNoteId, sourceNoteId, pageId) } finally { await release() }
  }

  private async copyPageUnlocked(targetNoteId: string, sourceNoteId: string, pageId: string): Promise<InknotePage> {
    const sourceNote = await this.db.prepare(`SELECT encrypted FROM inknote_notes WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`).bind(this.userId, sourceNoteId).first<{ encrypted: number }>()
    if (!sourceNote) throw ApiError.notFound('Source note not found')
    if (sourceNote.encrypted === 1) throw ApiError.conflict('Unlock the source note before copying a page')
    const source = await this.db.prepare(`SELECT content FROM inknote_pages WHERE user_id = ?1 AND note_id = ?2 AND id = ?3`).bind(this.userId, sourceNoteId, pageId).first<{ content: string }>()
    if (!source) throw ApiError.notFound('Page not found')
    const parsed = parseInknotePageContent(source.content)
    if (!parsed.ok) throw ApiError.badRequest('The page is damaged')
    const target = await this.db.prepare(`SELECT page_count, content_bytes, encrypted FROM inknote_notes WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`).bind(this.userId, targetNoteId).first<Row>()
    if (!target) throw ApiError.notFound('Target note not found')
    if (number(target, 'encrypted') === 1) throw ApiError.conflict('Unlock the target note before copying a page')
    if (number(target, 'page_count') >= INKNOTE_LIMITS.pagesPerNote) throw ApiError.badRequest('The target note has reached its page limit')
    const clone = clonePageContent(parsed.content)
    const serialized = serializePageContent(clone)
    const bytes = utf8Bytes(serialized)
    if (number(target, 'content_bytes') + bytes > INKNOTE_LIMITS.noteContentMaxBytes) throw ApiError.tooLarge('The target note has reached its content limit')
    const id = newId()
    const now = Date.now()
    const position = number(target, 'page_count')
    await this.db.batch([
      this.db.prepare(`INSERT INTO inknote_pages (user_id, id, note_id, position, content, search_text, rev, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?7)`).bind(this.userId, id, targetNoteId, position, serialized, extractPageText(clone), now),
      this.db.prepare(`UPDATE inknote_notes SET page_count = page_count + 1, content_bytes = content_bytes + ?3, updated_at = ?4 WHERE user_id = ?1 AND id = ?2`).bind(this.userId, targetNoteId, bytes, now),
    ])
    return { id, position, content: clone, rev: 1, updatedAt: now }
  }


  async assertAsset(id: string): Promise<void> {
    const asset = await this.db.prepare(`SELECT id FROM inknote_assets WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id).first()
    if (!asset) throw ApiError.badRequest('Unknown asset')
  }

}

function sanitizePaperInput(raw: unknown): InknotePaper {
  const row = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Row : {}
  const styleRaw = typeof row.style === 'string' ? row.style : 'line'
  const style = PAPER_STYLES.some((entry) => entry.id === styleRaw) ? styleRaw as InknotePaper['style'] : 'line'
  const color = normalizePaperColor(row.color) ?? 'white'
  const spacingRaw = typeof row.spacing === 'string' ? row.spacing : 'normal'
  const spacing = spacingRaw === 'tight' || spacingRaw === 'wide' ? spacingRaw : 'normal'
  return { style, color, spacing }
}

function defaultTitle(now: number): string {
  const date = new Date(now)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function clonePageContent(content: InknotePageContent): InknotePageContent {
  return {
    format: content.format,
    version: content.version,
    strokes: content.strokes.map((stroke) => ({ ...stroke, id: newId(), points: stroke.points.map((point) => ({ ...point })) })),
    texts: content.texts.map((text) => ({ ...text, id: newId() })),
    images: content.images.map((image) => ({ ...image, id: newId() })),
    bg: content.bg ? { ...content.bg } : null,
    ...(content.layers?.length ? { layers: content.layers.map((layer) => ({ ...layer })) } : {}),
  }
}
