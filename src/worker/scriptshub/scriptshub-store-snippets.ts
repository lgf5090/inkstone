/** Snippet CRUD, save, batch and revision state methods. */
import { searchTokens } from './scriptshub-store-support'
import { defaultFileNames, languageFor } from '@shared/scriptshub/languages'
import { sensitiveScriptKinds } from '@shared/scriptshub/sensitive'
import type { ScriptBatchInput, ScriptListQuery, ScriptListResponse, ScriptPublicationSummary, ScriptRevisionSource, ScriptSnippetDetail, ScriptSnippetInput, ScriptSnippetPatch, ScriptSnippetSaveInput, ScriptSnippetSummary, ScriptTag } from '@shared/scriptshub/types'
import { ApiError } from '../lib/errors'
import { newId, isValidId } from '../lib/id'
import { lineChanges, parseFilesJson, previewOf, revisionMatches, sameIds } from './scriptshub-revision-helpers'
import { DESCRIPTION_MAX, FILE_CHARS_MAX, FILE_MAX, LIST_LIMIT_MAX, MAX_BATCH, MAX_REVISIONS, NAME_MAX, NOTES_MAX, TOTAL_CHARS_MAX, assertSnapshotFits, cleanSourceUrl, cleanTitle, clip, listPagination, publicationRow, snippetRow, tagRow } from './scriptshub-store-support'
import type { FileRow, SnippetRow, TagRow } from './scriptshub-store-support'
import type { ScriptsHubFoldersRepository } from './scriptshub-store-folders'
export class ScriptsHubSnippetsRepository {
  constructor(
    protected readonly db: D1Database,
    protected readonly userId: string,
    private readonly folders: ScriptsHubFoldersRepository,
  ) {}

  get user(): string {
    return this.userId
  }

  // --------------------------------------------------------------- snippets

  async listSnippets(query: ScriptListQuery): Promise<ScriptListResponse> {
    const limit = listPagination(query.limit, LIST_LIMIT_MAX, LIST_LIMIT_MAX)
    const offset = listPagination(query.offset, 0)
    const where = ['s.user_id = ?', query.quick === 'trash' ? 's.deleted_at IS NOT NULL' : 's.deleted_at IS NULL']
    const binds: Array<string | number> = [this.user]
    if (query.folderId) {
      const descendants = await this.folders.folderDescendants(query.folderId)
      if (!descendants.length) return { items: [], total: 0, limit, offset }
      where.push('s.folder_id IN (SELECT value FROM json_each(?))')
      binds.push(JSON.stringify(descendants))
    }
    if (query.tagId) {
      where.push('EXISTS (SELECT 1 FROM scriptshub_snippet_tags st WHERE st.user_id = s.user_id AND st.snippet_id = s.id AND st.tag_id = ?)')
      binds.push(query.tagId)
    }
    if (query.quick === 'favorites') where.push('s.is_favorite = 1')
    if (query.quick === 'pinned') where.push('s.is_pinned = 1')
    if (query.quick === 'deprecated') where.push('s.is_deprecated = 1')
    if (query.quick === 'published') {
      where.push('EXISTS (SELECT 1 FROM scriptshub_publications p WHERE p.user_id = s.user_id AND p.snippet_id = s.id)')
    }
    for (const token of searchTokens(query.search)) {
      if (token.length >= 3) {
        where.push(`(instr(lower(s.title), ?) > 0 OR instr(lower(s.description), ?) > 0
          OR EXISTS (SELECT 1 FROM scriptshub_files_fts fts
                      WHERE fts.user_id = s.user_id AND fts.snippet_id = s.id AND fts.content MATCH ?))`)
        binds.push(token, token, `"${token.replace(/"/g, '""')}"`)
        continue
      }
      where.push(`(instr(lower(s.title), ?) > 0 OR instr(lower(s.description), ?) > 0
        OR EXISTS (SELECT 1 FROM scriptshub_files f
                    WHERE f.user_id = s.user_id AND f.snippet_id = s.id AND instr(lower(f.content), ?) > 0))`)
      binds.push(token, token, token)
    }
    const totalRow = await this.db.prepare(
      `SELECT COUNT(*) AS total FROM scriptshub_snippets s WHERE ${where.join(' AND ')}`,
    ).bind(...binds).first<{ total: number }>()

    const order = query.sort === 'created'
      ? 's.created_at DESC, s.id'
      : query.sort === 'title'
        ? 's.title COLLATE NOCASE, s.id'
        : query.sort === 'uses'
          ? '(s.copy_count + s.download_count) DESC, s.updated_at DESC'
          : 's.updated_at DESC, s.id'
    const { results } = await this.db.prepare(
      `SELECT s.id, s.title, s.description, s.folder_id, s.language, s.source_url, s.notes,
              s.is_favorite, s.is_pinned, s.is_deprecated, s.copy_count, s.download_count,
              s.created_at, s.updated_at, s.last_used_at, s.deleted_at,
              s.file_count, s.char_count, s.preview
         FROM scriptshub_snippets s
        WHERE ${where.join(' AND ')}
        ORDER BY s.is_pinned DESC, ${order}
        LIMIT ? OFFSET ?`,
    ).bind(...binds, limit, offset).all<SnippetRow>()

    const items = results.map(snippetRow)
    if (items.length) await this.attachListRelations(items)
    return { items, total: Number(totalRow?.total ?? 0), limit, offset }
  }

  async attachListRelations(items: ScriptSnippetSummary[]): Promise<void> {
    const ids = items.map((item) => item.id)
    const idsJson = JSON.stringify(ids)
    const [{ results: tagRows }, { results: publicationRows }] = await Promise.all([
      this.db.prepare(
        `SELECT st.snippet_id, t.id, t.name, t.parent_id, t.color, t.created_at, t.updated_at
           FROM scriptshub_snippet_tags st
           JOIN scriptshub_tags t ON t.user_id = st.user_id AND t.id = st.tag_id
          WHERE st.user_id = ? AND st.snippet_id IN (SELECT value FROM json_each(?))
          ORDER BY t.name COLLATE NOCASE`,
      ).bind(this.user, idsJson).all<{ snippet_id: string } & TagRow>(),
      this.db.prepare(
        `SELECT id, snippet_id, file_id, path, is_enabled, visibility, allow_versions, token_hash, expires_at, short_slug,
                created_at, updated_at, last_served_at
           FROM scriptshub_publications
          WHERE user_id = ? AND snippet_id IN (SELECT value FROM json_each(?))
          ORDER BY created_at DESC`,
      ).bind(this.user, idsJson).all<{ snippet_id: string } & Parameters<typeof publicationRow>[0]>(),
    ])
    const tagById = new Map(items.map((item) => [item.id, [] as ScriptTag[]]))
    for (const row of tagRows) tagById.get(row.snippet_id)?.push(tagRow(row))
    const publicationBySnippet = new Map<string, ScriptPublicationSummary[]>()
    for (const row of publicationRows) {
      const list = publicationBySnippet.get(row.snippet_id) ?? []
      list.push(publicationRow(row))
      publicationBySnippet.set(row.snippet_id, list)
    }
    for (const item of items) {
      item.tags = tagById.get(item.id) ?? []
      item.publications = publicationBySnippet.get(item.id) ?? []
    }
  }

  async getSnippet(id: string): Promise<ScriptSnippetDetail> {
    const row = await this.db.prepare(
      `SELECT s.id, s.title, s.description, s.folder_id, s.language, s.source_url, s.notes,
              s.is_favorite, s.is_pinned, s.is_deprecated, s.copy_count, s.download_count,
              s.created_at, s.updated_at, s.last_used_at, s.deleted_at, s.rev, s.row_version,
              s.file_count, s.char_count, s.preview
         FROM scriptshub_snippets s
        WHERE s.user_id = ? AND s.id = ?`,
    ).bind(this.user, id).first<SnippetRow>()
    if (!row) throw ApiError.notFound('Snippet not found')
    const summary = snippetRow(row)
    await this.attachListRelations([summary])
    const [{ results: files }, revisionCount] = await Promise.all([
      this.db.prepare(
        `SELECT id, name, language, content, position, updated_at
           FROM scriptshub_files WHERE user_id = ? AND snippet_id = ?
          ORDER BY position, created_at`,
      ).bind(this.user, id).all<FileRow>(),
      this.db.prepare('SELECT COUNT(*) AS n FROM scriptshub_revisions WHERE user_id = ? AND snippet_id = ?')
        .bind(this.user, id).first<{ n: number }>(),
    ])
    return {
      ...summary,
      rev: row.rev,
      rowVersion: row.row_version,
      sourceUrl: row.source_url,
      notes: row.notes,
      files: files.map((file) => ({
        id: file.id,
        name: file.name,
        language: languageFor(file.language).id,
        content: file.content,
        position: file.position,
        updatedAt: file.updated_at,
      })),
      revisionCount: Number(revisionCount?.n ?? 0),
      publications: summary.publications,
    }
  }

  async createSnippet(input: ScriptSnippetInput): Promise<ScriptSnippetDetail> {
    const title = cleanTitle(input.title)
    const language = input.language ?? 'shell'
    if (input.folderId) await this.folders.assertFolder(input.folderId)
    const tagIds = await this.validTagIds(input.tags ?? [])
    const now = Date.now()
    const id = newId()
    const fileId = newId()
    const fileName = defaultFileNames(language)[0]!
    const description = clip(input.description, DESCRIPTION_MAX)
    const sourceUrl = cleanSourceUrl(input.sourceUrl)
    const notes = clip(input.notes, NOTES_MAX)
    const statements = [
      this.db.prepare(
        `INSERT INTO scriptshub_snippets
          (user_id, id, title, description, folder_id, language, source_url, notes, rev, file_count, char_count, preview, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 0, '', ?, ?)`,
      ).bind(this.user, id, title, description, input.folderId ?? null, language, sourceUrl, notes, now, now),
      this.db.prepare(
        `INSERT INTO scriptshub_files (user_id, id, snippet_id, name, language, content, position, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, '', 0, ?, ?)`,
      ).bind(this.user, fileId, id, fileName, language, now, now),
    ]
    for (const tagId of tagIds) {
      statements.push(
        this.db.prepare('INSERT INTO scriptshub_snippet_tags (user_id, snippet_id, tag_id) VALUES (?, ?, ?)')
          .bind(this.user, id, tagId),
      )
    }
    const emptyRevision = JSON.stringify([{ id: fileId, name: fileName, language, content: '', position: 0, updatedAt: now }])
    statements.push(
      this.db.prepare(
        `INSERT INTO scriptshub_revisions
          (user_id, snippet_id, version, title, description, files_json, file_count, char_count, source, created_at)
         VALUES (?, ?, 1, ?, ?, ?, 1, 0, 'create', ?)`,
      ).bind(this.user, id, title, description, emptyRevision, now),
    )
    await this.db.batch(statements)
    return this.getSnippet(id)
  }

  async updateSnippet(id: string, patch: ScriptSnippetPatch): Promise<ScriptSnippetDetail> {
    const existing = await this.snippetState(id)
    if (!existing) throw ApiError.notFound('Snippet not found')
    if (existing.deleted_at !== null) throw ApiError.conflict('Restore the snippet before editing it')
    const sets: string[] = []
    const binds: Array<string | number | null> = []
    if (patch.folderId !== undefined) {
      if (patch.folderId) await this.folders.assertFolder(patch.folderId)
      sets.push('folder_id = ?')
      binds.push(patch.folderId)
    }
    if (patch.language !== undefined) {
      sets.push('language = ?')
      binds.push(languageFor(patch.language).id)
    }
    if (patch.sourceUrl !== undefined) {
      sets.push('source_url = ?')
      binds.push(cleanSourceUrl(patch.sourceUrl))
    }
    if (patch.notes !== undefined) {
      sets.push('notes = ?')
      binds.push(clip(patch.notes, NOTES_MAX))
    }
    if (patch.isFavorite !== undefined) {
      sets.push('is_favorite = ?')
      binds.push(patch.isFavorite ? 1 : 0)
    }
    if (patch.isPinned !== undefined) {
      sets.push('is_pinned = ?')
      binds.push(patch.isPinned ? 1 : 0)
    }
    if (patch.isDeprecated !== undefined) {
      sets.push('is_deprecated = ?')
      binds.push(patch.isDeprecated ? 1 : 0)
    }
    if (!sets.length && patch.tags === undefined) throw ApiError.badRequest('Nothing to change')
    sets.push('updated_at = ?', 'row_version = row_version + 1')
    binds.push(Date.now())
    const statements = [
      this.db.prepare(`UPDATE scriptshub_snippets SET ${sets.join(', ')} WHERE user_id = ? AND id = ?`)
        .bind(...binds, this.user, id),
    ]
    if (patch.tags !== undefined) {
      const tagIds = await this.validTagIds(patch.tags)
      statements.push(this.db.prepare('DELETE FROM scriptshub_snippet_tags WHERE user_id = ? AND snippet_id = ?').bind(this.user, id))
      for (const tagId of tagIds) {
        statements.push(
          this.db.prepare('INSERT INTO scriptshub_snippet_tags (user_id, snippet_id, tag_id) VALUES (?, ?, ?)')
            .bind(this.user, id, tagId),
        )
      }
    }
    await this.db.batch(statements)
    return this.getSnippet(id)
  }

  /**
   * The one save that writes files and a revision.
   *
   * The revision is a snapshot of the whole snippet rather than a diff: a restore has to be able to
   * put back a file a later save deleted, and the version list must survive a rename.
   */
  async saveSnippet(id: string, input: ScriptSnippetSaveInput, source: ScriptRevisionSource = 'save'): Promise<ScriptSnippetDetail> {
    const existing = await this.snippetState(id)
    if (!existing) throw ApiError.notFound('Snippet not found')
    if (existing.deleted_at !== null) throw ApiError.conflict('Restore the snippet before editing it')
    if (input.expectedRev !== undefined) {
      if (!Number.isSafeInteger(input.expectedRev) || input.expectedRev < 1) {
        throw ApiError.badRequest('The expected revision must be a positive integer')
      }
      if (input.expectedRev !== existing.rev) {
        throw ApiError.conflict('This snippet changed in another session. Reload it before saving')
      }
    }
    if (input.expectedRowVersion !== undefined) {
      if (!Number.isSafeInteger(input.expectedRowVersion) || input.expectedRowVersion < 0) {
        throw ApiError.badRequest('The expected row version must be a non-negative integer')
      }
      if (input.expectedRowVersion !== existing.row_version) {
        throw ApiError.conflict('This snippet changed in another session. Reload it before saving')
      }
    }
    if (input.folderId) await this.folders.assertFolder(input.folderId)
    const title = cleanTitle(input.title)
    if (!Array.isArray(input.files) || input.files.length === 0) throw ApiError.badRequest('A snippet needs at least one file')
    if (input.files.length > FILE_MAX) throw ApiError.badRequest(`A snippet may hold at most ${FILE_MAX} files`)
    const { results: ownedFiles } = await this.db.prepare(
      'SELECT id FROM scriptshub_files WHERE user_id = ? AND snippet_id = ?',
    ).bind(this.user, id).all<{ id: string }>()
    const ownedFileIds = new Set(ownedFiles.map((row) => row.id))
    const seenFileIds = new Set<string>()
    const files = input.files.map((file, index) => {
      const name = clip(file.name, NAME_MAX).trim()
      if (!name) throw ApiError.badRequest('Every file needs a name')
      if (name.includes('/') || name.includes('\\')) throw ApiError.badRequest('A file name cannot contain a path separator')
      const content = typeof file.content === 'string' ? file.content : ''
      if (content.length > FILE_CHARS_MAX) throw ApiError.badRequest(`A file may hold at most ${FILE_CHARS_MAX} characters`)
      const language = languageFor(file.language).id
      // Only ids this snippet already owns may be reused; an id from another snippet (or a deleted
      // one) would collide with the files table primary key, so it is replaced with a fresh id.
      const requestedId = file.id && isValidId(file.id) && ownedFileIds.has(file.id) ? file.id : newId()
      if (seenFileIds.has(requestedId)) throw ApiError.badRequest('Two files in one snippet cannot share an id')
      seenFileIds.add(requestedId)
      return { id: requestedId, name, language, content, position: index }
    })
    const names = new Set(files.map((file) => file.name.toLowerCase()))
    if (names.size !== files.length) throw ApiError.badRequest('Two files in one snippet cannot share a name')
    if (files.reduce((total, file) => total + file.content.length, 0) > TOTAL_CHARS_MAX) {
      throw ApiError.badRequest('This snippet is too large to save in one piece')
    }
    const sensitiveFiles = files.filter((file) => sensitiveScriptKinds(file.content).length > 0)
    const publications = await this.db.prepare(
      'SELECT file_id, allow_versions FROM scriptshub_publications WHERE user_id = ? AND snippet_id = ?',
    ).bind(this.user, id).all<{ file_id: string; allow_versions: number }>()
    const exposesSensitiveContent = publications.results.some((publication) =>
      publication.allow_versions === 1 || sensitiveFiles.some((file) => file.id === publication.file_id),
    )
    if (sensitiveFiles.length > 0 && exposesSensitiveContent) {
      throw ApiError.badRequest('The file appears to contain credentials. Remove them before publishing')
    }
    const contentSafe = sensitiveFiles.length === 0
    const historySafe = contentSafe && existing.history_safe === 1
    const tagIds = await this.validTagIds(input.tags)
    const now = Date.now()
    const description = clip(input.description, DESCRIPTION_MAX)
    const language = languageFor(input.language).id
    const sourceUrl = cleanSourceUrl(input.sourceUrl)
    const notes = clip(input.notes, NOTES_MAX)
    const latest = await this.latestRevision(id)
    const metadata = await this.saveState(id)
    const contentSame = latest !== null && revisionMatches(latest, { title, description, files })
    const metadataSame = metadata !== null
      && metadata.title === title
      && metadata.description === description
      && metadata.folder_id === input.folderId
      && metadata.language === language
      && metadata.source_url === sourceUrl
      && metadata.notes === notes
      && sameIds(metadata.tags, tagIds)
    if (contentSame && metadataSame) {
      // Nothing a reader could see has changed, so no version is written and the row is not
      // re-dated. A save that only toggled a tag still writes below, with the same `rev`.
      if (contentSafe && existing.content_safe !== 1) {
        await this.db.prepare('UPDATE scriptshub_snippets SET content_safe = 1 WHERE user_id = ? AND id = ?')
          .bind(this.user, id).run()
      }
      if (existing.history_safe !== 1) await this.refreshHistorySafety(id)
      return this.getSnippet(id)
    }
    const nextVersion = contentSame ? existing.rev : existing.rev + 1
    const diff = contentSame ? { added: 0, removed: 0 } : lineChanges(latest?.files_json ?? '', files)
    const snapshot = JSON.stringify(files.map((file) => ({
      id: file.id,
      name: file.name,
      language: file.language,
      content: file.content,
      position: file.position,
      updatedAt: now,
    })))
    assertSnapshotFits(snapshot)
    const charCount = files.reduce((total, file) => total + file.content.length, 0)
    const statements = [
      this.db.prepare(
        `UPDATE scriptshub_snippets
            SET title = ?, description = ?, folder_id = ?, language = ?, source_url = ?, notes = ?,
                rev = ?, updated_at = ?,
                row_version = CASE WHEN row_version = ? THEN row_version + 1 ELSE -1 END,
                content_safe = ?, history_safe = ?, file_count = ?, char_count = ?, preview = ?
          WHERE user_id = ? AND id = ?`,
      ).bind(
        title,
        description,
        input.folderId,
        language,
        sourceUrl,
        notes,
        nextVersion,
        now,
        existing.row_version,
        contentSafe ? 1 : 0,
        historySafe ? 1 : 0,
        files.length,
        charCount,
        previewOf(files),
        this.user,
        id,
      ),
    ]
    if (!contentSafe) {
      statements.push(
        this.db.prepare('UPDATE scriptshub_publications SET is_enabled = 0 WHERE user_id = ? AND snippet_id = ? AND is_enabled = 1')
          .bind(this.user, id),
      )
    }
    if (!contentSame) {
      statements.push(this.db.prepare('DELETE FROM scriptshub_files WHERE user_id = ? AND snippet_id = ?').bind(this.user, id))
      for (const file of files) {
        statements.push(
          this.db.prepare(
            `INSERT INTO scriptshub_files (user_id, id, snippet_id, name, language, content, position, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).bind(this.user, file.id, id, file.name, file.language, file.content, file.position, now, now),
        )
      }
      // A publication names a file. When the save removes that file, the address has nothing left to
      // serve, so it is removed with it; the removed id can never be resurrected by a later save.
      statements.push(
        this.db.prepare(
          `DELETE FROM scriptshub_events
            WHERE user_id = ? AND publication_id IN (
              SELECT id FROM scriptshub_publications
               WHERE user_id = ? AND snippet_id = ? AND file_id NOT IN (${files.map(() => '?').join(', ')})
            )`,
        ).bind(this.user, this.user, id, ...files.map((file) => file.id)),
        this.db.prepare(
          `DELETE FROM scriptshub_publications
            WHERE user_id = ? AND snippet_id = ? AND file_id NOT IN (${files.map(() => '?').join(', ')})`,
        ).bind(this.user, id, ...files.map((file) => file.id)),
      )
    }
    statements.push(this.db.prepare('DELETE FROM scriptshub_snippet_tags WHERE user_id = ? AND snippet_id = ?').bind(this.user, id))
    for (const tagId of tagIds) {
      statements.push(
        this.db.prepare('INSERT INTO scriptshub_snippet_tags (user_id, snippet_id, tag_id) VALUES (?, ?, ?)')
          .bind(this.user, id, tagId),
      )
    }
    if (!contentSame) {
      statements.push(
        this.db.prepare(
          `INSERT INTO scriptshub_revisions
            (user_id, snippet_id, version, title, description, files_json, file_count, char_count, diff_stat, source, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          this.user,
          id,
          nextVersion,
          title,
          description,
          snapshot,
          files.length,
          charCount,
          JSON.stringify(diff),
          source,
          now,
        ),
      )
    }
    try {
      await this.db.batch(statements)
    } catch (error) {
      if (error instanceof Error && error.message.includes('scriptshub_files') && error.message.includes('UNIQUE constraint failed')) {
        throw ApiError.conflict('A file id is already in use')
      }
      if (error instanceof Error && (error.message.includes('scriptshub_revisions') || error.message.includes('stale_revision'))) {
        throw ApiError.conflict('This snippet changed in another session. Reload it before saving')
      }
      throw error
    }
    if (!contentSame) await this.pruneRevisions(id)
    if (existing.history_safe !== 1) await this.refreshHistorySafety(id)
    return this.getSnippet(id)
  }

  async refreshHistorySafety(snippetId: string): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const state = await this.snippetState(snippetId)
      if (!state || state.history_safe === 1) return
      const { results } = await this.db.prepare(
        'SELECT files_json FROM scriptshub_revisions WHERE user_id = ? AND snippet_id = ?',
      ).bind(this.user, snippetId).all<{ files_json: string }>()
      const safe = results.every((revision) => parseFilesJson(revision.files_json)
        .every((file) => sensitiveScriptKinds(file.content).length === 0))
      if (!safe) return
      const updated = await this.db.prepare(
        `UPDATE scriptshub_snippets SET history_safe = 1
          WHERE user_id = ? AND id = ? AND rev = ? AND content_safe = 1 AND history_safe = 0`,
      ).bind(this.user, snippetId, state.rev).run()
      if (updated.meta.changes) return
    }
  }

  async pruneRevisions(snippetId: string): Promise<void> {
    const keep = await this.db.prepare(
      `SELECT version FROM scriptshub_revisions WHERE user_id = ? AND snippet_id = ? AND is_protected = 0
        ORDER BY version DESC LIMIT 1 OFFSET ?`,
    ).bind(this.user, snippetId, MAX_REVISIONS - 1).first<{ version: number }>()
    if (!keep) return
    await this.db.prepare(
      `DELETE FROM scriptshub_revisions
        WHERE user_id = ? AND snippet_id = ? AND is_protected = 0 AND version < ?`,
    ).bind(this.user, snippetId, keep.version).run()
  }

  async deleteSnippet(id: string): Promise<void> {
    const existing = await this.snippetState(id)
    if (!existing) throw ApiError.notFound('Snippet not found')
    if (existing.deleted_at !== null) return
    const now = Date.now()
    await this.db.batch([
      this.db.prepare(`UPDATE scriptshub_snippets
        SET deleted_at = ?, is_pinned = 0, updated_at = ?, row_version = row_version + 1
        WHERE user_id = ? AND id = ?`).bind(now, now, this.user, id),
      this.db.prepare('UPDATE scriptshub_publications SET is_enabled = 0 WHERE user_id = ? AND snippet_id = ?')
        .bind(this.user, id),
    ])
  }

  async restoreSnippet(id: string): Promise<ScriptSnippetDetail> {
    const existing = await this.snippetState(id)
    if (!existing) throw ApiError.notFound('Snippet not found')
    if (existing.deleted_at === null) return this.getSnippet(id)
    const now = Date.now()
    await this.db.prepare(`UPDATE scriptshub_snippets
      SET deleted_at = NULL, updated_at = ?, row_version = row_version + 1
      WHERE user_id = ? AND id = ?`).bind(now, this.user, id).run()
    return this.getSnippet(id)
  }

  async purgeSnippet(id: string): Promise<void> {
    const existing = await this.snippetState(id)
    if (!existing) throw ApiError.notFound('Snippet not found')
    if (existing.deleted_at === null) throw ApiError.badRequest('Move the snippet to trash before purging it')
    await this.db.batch([
      this.db.prepare('DELETE FROM scriptshub_snippet_tags WHERE user_id = ? AND snippet_id = ?').bind(this.user, id),
      this.db.prepare('DELETE FROM scriptshub_files WHERE user_id = ? AND snippet_id = ?').bind(this.user, id),
      this.db.prepare('DELETE FROM scriptshub_revisions WHERE user_id = ? AND snippet_id = ?').bind(this.user, id),
      this.db.prepare('DELETE FROM scriptshub_publications WHERE user_id = ? AND snippet_id = ?').bind(this.user, id),
      this.db.prepare('DELETE FROM scriptshub_events WHERE user_id = ? AND snippet_id = ?').bind(this.user, id),
      this.db.prepare('DELETE FROM scriptshub_copy_events WHERE user_id = ? AND snippet_id = ?').bind(this.user, id),
      this.db.prepare('DELETE FROM scriptshub_assets WHERE user_id = ? AND snippet_id = ?').bind(this.user, id),
      this.db.prepare('DELETE FROM scriptshub_snippets WHERE user_id = ? AND id = ?').bind(this.user, id),
    ])
  }

  async purgeTrash(): Promise<number> {
    const rows = await this.db.prepare(
      'SELECT id FROM scriptshub_snippets WHERE user_id = ? AND deleted_at IS NOT NULL',
    ).bind(this.user).all<{ id: string }>()
    if (!rows.results.length) return 0
    const inTrash = (table: string) => this.db.prepare(
      `DELETE FROM ${table} WHERE user_id = ? AND snippet_id IN (
         SELECT id FROM scriptshub_snippets WHERE user_id = ? AND deleted_at IS NOT NULL)`,
    ).bind(this.user, this.user)
    await this.db.batch([
      inTrash('scriptshub_snippet_tags'),
      inTrash('scriptshub_files'),
      inTrash('scriptshub_revisions'),
      inTrash('scriptshub_publications'),
      inTrash('scriptshub_events'),
      inTrash('scriptshub_copy_events'),
      inTrash('scriptshub_assets'),
      this.db.prepare('DELETE FROM scriptshub_snippets WHERE user_id = ? AND deleted_at IS NOT NULL').bind(this.user),
    ])
    return rows.results.length
  }

  async batch(input: ScriptBatchInput): Promise<{ affected: number; skipped: number }> {
    const selected = input.ids ?? []
    if (selected.length > MAX_BATCH) throw ApiError.badRequest(`A batch may hold at most ${MAX_BATCH} snippets`)
    const ids = selected.filter((id) => isValidId(id))
    if (!ids.length) throw ApiError.badRequest('Select at least one snippet')
    const idsJson = JSON.stringify([...new Set(ids)])
    const rows = await this.db.prepare(
      `SELECT id FROM scriptshub_snippets
        WHERE user_id = ? AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))`,
    ).bind(this.user, idsJson).all<{ id: string }>()
    const found = new Set(rows.results.map((row) => row.id))
    if (!found.size) throw ApiError.notFound('No selected snippet was found')
    // Writes bind the rows that were actually found so a deleted or unknown id in the selection
    // never touches tags, folders or publications the caller did not legitimately select.
    const foundIdsJson = JSON.stringify([...found])
    if (input.action === 'tag') {
      const tagIds = await this.validTagIds(input.tagIds ?? [])
      await this.db.batch([
        this.db.prepare(
          `INSERT OR IGNORE INTO scriptshub_snippet_tags (user_id, snippet_id, tag_id)
           SELECT s.user_id, s.id, tag_ids.value FROM scriptshub_snippets s, json_each(?2) AS tag_ids
            WHERE s.user_id = ?1 AND s.id IN (SELECT value FROM json_each(?3))`,
        ).bind(this.user, JSON.stringify(tagIds), foundIdsJson),
        this.db.prepare(
          `UPDATE scriptshub_snippets SET updated_at = ?, row_version = row_version + 1
            WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))`,
        ).bind(Date.now(), this.user, foundIdsJson),
      ])
    } else if (input.action === 'move') {
      if (input.folderId) await this.folders.assertFolder(input.folderId)
      await this.db.prepare(
        `UPDATE scriptshub_snippets SET folder_id = ?, updated_at = ?, row_version = row_version + 1
          WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))`,
      ).bind(input.folderId ?? null, Date.now(), this.user, foundIdsJson).run()
    } else if (input.action === 'favorite' || input.action === 'pin' || input.action === 'deprecate') {
      const column = input.action === 'favorite' ? 'is_favorite' : input.action === 'pin' ? 'is_pinned' : 'is_deprecated'
      const value = input.value === false ? 0 : 1
      await this.db.prepare(
        `UPDATE scriptshub_snippets SET ${column} = ?, updated_at = ?, row_version = row_version + 1
          WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))`,
      ).bind(value, Date.now(), this.user, foundIdsJson).run()
    } else {
      const now = Date.now()
      await this.db.batch([
        this.db.prepare(`UPDATE scriptshub_snippets
          SET deleted_at = ?, is_pinned = 0, updated_at = ?, row_version = row_version + 1
          WHERE user_id = ? AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))`)
          .bind(now, now, this.user, foundIdsJson),
        this.db.prepare(`UPDATE scriptshub_publications SET is_enabled = 0
          WHERE user_id = ? AND snippet_id IN (SELECT value FROM json_each(?))`)
          .bind(this.user, foundIdsJson),
      ])
    }
    return { affected: found.size, skipped: ids.length - found.size }
  }

  async snippetState(id: string): Promise<{ rev: number; row_version: number; deleted_at: number | null; content_safe: number; history_safe: number } | null> {
    return this.db.prepare('SELECT rev, row_version, deleted_at, content_safe, history_safe FROM scriptshub_snippets WHERE user_id = ? AND id = ?')
      .bind(this.user, id).first<{ rev: number; row_version: number; deleted_at: number | null; content_safe: number; history_safe: number }>()
  }

  /** The newest snapshot, used to decide whether a save would add anything to the history. */
  async latestRevision(snippetId: string): Promise<{ title: string; description: string; files_json: string } | null> {
    return this.db.prepare(
      `SELECT title, description, files_json FROM scriptshub_revisions
        WHERE user_id = ? AND snippet_id = ? ORDER BY version DESC LIMIT 1`,
    ).bind(this.user, snippetId).first<{ title: string; description: string; files_json: string }>()
  }

  /** The snippet's own metadata and tags, for the same "did anything change" question. */
  async saveState(snippetId: string): Promise<{
    title: string
    description: string
    folder_id: string | null
    language: string
    source_url: string
    notes: string
    tags: string[]
  } | null> {
    const row = await this.db.prepare(
      `SELECT title, description, folder_id, language, source_url, notes
         FROM scriptshub_snippets WHERE user_id = ? AND id = ?`,
    ).bind(this.user, snippetId).first<{
      title: string
      description: string
      folder_id: string | null
      language: string
      source_url: string
      notes: string
    }>()
    if (!row) return null
    const { results } = await this.db.prepare(
      'SELECT tag_id FROM scriptshub_snippet_tags WHERE user_id = ? AND snippet_id = ?',
    ).bind(this.user, snippetId).all<{ tag_id: string }>()
    return { ...row, tags: results.map((entry) => entry.tag_id) }
  }

  async validTagIds(ids: readonly string[]): Promise<string[]> {
    const unique = [...new Set(ids.filter((id) => isValidId(id)))]
    if (!unique.length) return []
    const { results } = await this.db.prepare(
      `SELECT id FROM scriptshub_tags WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))`,
    ).bind(this.user, JSON.stringify(unique)).all<{ id: string }>()
    if (results.length !== unique.length) throw ApiError.badRequest('One or more tags do not exist')
    return unique
  }
}
