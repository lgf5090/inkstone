/** Note locks, CRUD, duplication, source pdf and versions. */
import { INKNOTE_DEFAULT_NAMES, INKNOTE_LIMITS, INKNOTE_PAGE_HEIGHT, INKNOTE_PAGE_WIDTH } from '@shared/inknote/constants'
import { extractPageText, emptyPageContent, parseInknotePageContent, sanitizePageForSave, serializePageContent, utf8Bytes } from '@shared/inknote/parse'
import type { InknoteLockBody, InknoteUnlockBody } from '@shared/inknote/api'
import type { InknoteNoteMeta, InknotePage } from '@shared/inknote/types'
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { isValidId, newId } from '../lib/id'
import { selectAttachmentStorage } from '../attachments/backend'
import { drainInknoteCleanup, inknoteAssetKeysByNote, referencedAssetIds } from './assets'
import { createInknoteNoteVersion, deleteInknoteNoteVersion, listInknoteNoteVersions, readInknoteNoteVersion, type InknoteNoteVersionSummary } from './versions'
import { INKNOTE_PAGE_SIZE_LIMITS, NOTE_COLUMNS, clonePageContent, defaultTitle, number, paperFromRow, sanitizePaperInput, text, toNoteMeta } from './inknote-store-support'
import type { InknotePageDto, Row } from './inknote-store-support'
import { InknoteStoreLibrary } from './inknote-store-library'
export abstract class InknoteStoreNotes extends InknoteStoreLibrary {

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

  async updateNoteUnlocked(id: string, patch: { title?: string; notebookId?: string; paper?: unknown; pageWidth?: number; pageHeight?: number; colorTag?: string | null; pinned?: boolean; baseRev?: number }): Promise<InknoteNoteMeta> {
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

  async replaceNoteUnlocked(id: string, input: {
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

  async trashNoteUnlocked(id: string): Promise<number> {
    const now = Date.now()
    const result = await this.db.prepare(`UPDATE inknote_notes SET deleted_at = ?3, updated_at = ?3 WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`).bind(this.userId, id, now).run()
    if (!result.meta.changes) throw ApiError.notFound('Note not found')
    return now
  }

  async restoreNote(id: string): Promise<InknoteNoteMeta> {
    const release = await this.noteLease(id)
    try { return await this.restoreNoteUnlocked(id) } finally { await release() }
  }

  async restoreNoteUnlocked(id: string): Promise<InknoteNoteMeta> {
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
}
