/** Page creation, content saves, reordering, duplication and copying. */
import { INKNOTE_LIMITS } from '@shared/inknote/constants'
import { extractPageText, emptyPageContent, parseInknotePageContent, sanitizePageForSave, serializePageContent, utf8Bytes } from '@shared/inknote/parse'
import type { InknotePage } from '@shared/inknote/types'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { acquireLease } from '../lib/lease'
import { clonePageContent, number, text } from './inknote-store-support'
import type { InknotePageDto, Row } from './inknote-store-support'
import { InknoteStoreNotes } from './inknote-store-notes'
export abstract class InknoteStorePages extends InknoteStoreNotes {

  async createPage(noteId: string, input: { id?: string; afterPageId?: string; content?: string } = {}): Promise<{ page: InknotePageDto; created: boolean }> {
    const release = await this.noteLease(noteId)
    try { return await this.createPageUnlocked(noteId, input) } finally { await release() }
  }

  async createPageUnlocked(noteId: string, input: { id?: string; afterPageId?: string; content?: string } = {}): Promise<{ page: InknotePageDto; created: boolean }> {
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

  async duplicatePageUnlocked(noteId: string, pageId: string): Promise<InknotePage> {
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

  async deletePageUnlocked(noteId: string, pageId: string): Promise<{ deleted: true }> {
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

  async reorderPagesUnlocked(noteId: string, pageIds: string[]): Promise<{ pageIds: string[] }> {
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

  async copyPageUnlocked(targetNoteId: string, sourceNoteId: string, pageId: string): Promise<InknotePage> {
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
}
