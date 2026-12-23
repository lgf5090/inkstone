
import { languageFor, type ScriptLanguageId } from '@shared/scriptshub/languages'
import { importTitleDecision, MAX_FILES_PER_ENTRY, MAX_IMPORT_ENTRIES } from '@shared/scriptshub/import'
import { sensitiveScriptKinds } from '@shared/scriptshub/sensitive'
import type { ScriptAsset, ScriptFolder, ScriptImportEntry, ScriptImportConflict, ScriptImportResult, ScriptExportEntry } from '@shared/scriptshub/types'
import { ApiError } from '../lib/errors'
import { ASSET_MAX_COUNT, ASSET_QUOTA_BYTES } from './assets'
import { newId } from '../lib/id'
import { cleanImportFiles, lineChanges, nextImportTitle, previewOf, revisionMatches } from './scriptshub-revision-helpers'
import { DESCRIPTION_MAX, NOTES_MAX, TITLE_MAX, assertSnapshotFits, cleanFolderName, cleanSourceUrl, cleanTagName, clip } from './scriptshub-store-support'
import type { ScriptAssetRow } from './scriptshub-store-support'
import type { ScriptsHubFoldersRepository } from './scriptshub-store-folders'
import type { ScriptsHubSnippetsRepository } from './scriptshub-store-snippets'
// D1 bounds per-invocation statements; a large import is split into batches of at most this many
// statements so one oversized batch cannot fail the whole request. With multi-row file and tag
// inserts one snippet costs a handful of statements rather than one per file.
const IMPORT_BATCH_STATEMENT_BUDGET = 400
const NEW_TAG_ROWS_PER_INSERT = 24

export class ScriptsHubAssetsRepository {
  constructor(
    protected readonly db: D1Database,
    protected readonly userId: string,
    private readonly folders: ScriptsHubFoldersRepository,
    private readonly snippets: ScriptsHubSnippetsRepository,
  ) {}

  get user(): string {
    return this.userId
  }

  // ----------------------------------------------------------------- assets

  async listAssets(snippetId: string): Promise<ScriptAsset[]> {
    const { results } = await this.db.prepare(
      `SELECT id, snippet_id, file_name, content_type, byte_size, created_at
         FROM scriptshub_assets WHERE user_id = ? AND snippet_id = ?
        ORDER BY created_at DESC`,
    ).bind(this.user, snippetId).all<Omit<ScriptAssetRow, 'r2_key'>>()
    return results.map((row) => ({
      id: row.id,
      snippetId: row.snippet_id,
      fileName: row.file_name,
      contentType: row.content_type,
      byteSize: row.byte_size,
      createdAt: row.created_at,
    }))
  }

  async assetRow(id: string): Promise<ScriptAssetRow | null> {
    return this.db.prepare(
      `SELECT id, snippet_id, file_name, content_type, byte_size, r2_key, created_at
         FROM scriptshub_assets WHERE user_id = ? AND id = ?`,
    ).bind(this.user, id).first<ScriptAssetRow>()
  }

  async createAsset(input: {
    snippetId: string
    id: string
    fileName: string
    contentType: string
    byteSize: number
    r2Key: string
  }): Promise<void> {
    const inserted = await this.db.prepare(
      `INSERT INTO scriptshub_assets (user_id, id, snippet_id, file_name, content_type, byte_size, r2_key, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?
        WHERE (SELECT COUNT(*) FROM scriptshub_assets WHERE user_id = ?) < ?
          AND (SELECT COALESCE(SUM(byte_size), 0) FROM scriptshub_assets WHERE user_id = ?) + ? <= ?
       RETURNING id`,
    ).bind(
      this.user, input.id, input.snippetId, input.fileName, input.contentType, input.byteSize, input.r2Key, Date.now(),
      this.user, ASSET_MAX_COUNT, this.user, input.byteSize, ASSET_QUOTA_BYTES,
    ).first<{ id: string }>()
    if (!inserted) throw ApiError.tooLarge('The account asset storage quota is exhausted')
  }

  async deleteAsset(id: string): Promise<ScriptAssetRow | null> {
    const row = await this.assetRow(id)
    if (!row) return null
    await this.db.prepare('DELETE FROM scriptshub_assets WHERE user_id = ? AND id = ?').bind(this.user, id).run()
    return row
  }

  async assetKeysForSnippet(snippetId: string): Promise<string[]> {
    const { results } = await this.db.prepare(
      'SELECT r2_key FROM scriptshub_assets WHERE user_id = ? AND snippet_id = ?',
    ).bind(this.user, snippetId).all<{ r2_key: string }>()
    return results.map((row) => row.r2_key)
  }

  async trashAssetKeys(): Promise<string[]> {
    const { results } = await this.db.prepare(
      `SELECT a.r2_key FROM scriptshub_assets a
         JOIN scriptshub_snippets s ON s.user_id = a.user_id AND s.id = a.snippet_id
        WHERE a.user_id = ? AND s.deleted_at IS NOT NULL`,
    ).bind(this.user).all<{ r2_key: string }>()
    return results.map((row) => row.r2_key)
  }

  // ------------------------------------------------------------------ import

  async importEntries(
    entries: readonly ScriptImportEntry[],
    conflict: ScriptImportConflict,
    folderId: string | null,
  ): Promise<ScriptImportResult> {
    const result: ScriptImportResult = { created: 0, overwritten: 0, skipped: 0, renamed: 0, tags: 0 }
    if (entries.length > MAX_IMPORT_ENTRIES) throw ApiError.badRequest(`An import may hold at most ${MAX_IMPORT_ENTRIES} snippets`)
    if (folderId) await this.folders.assertFolder(folderId)
    const existingTags = await this.folders.listTags()
    const knownTags = new Map(existingTags.filter((tag) => !tag.parentId).map((tag) => [tag.name.toLowerCase(), tag]))
    const existingFolders = entries.some((entry) => entry.folder) ? await this.folders.listFolders() : []
    const foldersByParentAndName = new Map<string, ScriptFolder>()
    const childCounts = new Map<string, number>()
    const folderKey = (parentId: string | null, name: string) => `${parentId ?? ''}\0${name.toLowerCase()}`
    for (const folder of existingFolders) {
      foldersByParentAndName.set(folderKey(folder.parentId, folder.name), folder)
      const key = folder.parentId ?? ''
      childCounts.set(key, (childCounts.get(key) ?? 0) + 1)
    }
    const folderStatements: D1PreparedStatement[] = []
    const importFolder = (path: string | null | undefined, destinationId: string | null): string | null => {
      if (!path) return destinationId
      const segments = path.split('/').map((segment) => segment.trim())
      if (segments.some((segment) => !segment)) throw ApiError.badRequest('An imported folder path contains an empty segment')
      let parentId = destinationId
      for (const rawName of segments) {
        const name = cleanFolderName(rawName)
        const key = folderKey(parentId, name)
        let folder = foldersByParentAndName.get(key)
        if (!folder) {
          const now = Date.now()
          const id = newId()
          folder = {
            id, parentId, name, icon: null, color: null,
            position: childCounts.get(parentId ?? '') ?? 0,
            createdAt: now, updatedAt: now, snippetCount: 0,
          }
          foldersByParentAndName.set(key, folder)
          childCounts.set(parentId ?? '', folder.position + 1)
          folderStatements.push(this.db.prepare(
            `INSERT INTO scriptshub_folders (user_id, id, parent_id, name, position, icon, color, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
          ).bind(this.user, id, parentId, name, folder.position, now, now))
        }
        parentId = folder.id
      }
      return parentId
    }
    const { results: snippets } = await this.db.prepare(
      `SELECT s.id, s.title, s.description, s.language, s.rev, s.row_version
         FROM scriptshub_snippets s WHERE s.user_id = ? AND s.deleted_at IS NULL ORDER BY s.created_at, s.id`,
    ).bind(this.user).all<{
      id: string; title: string; description: string; language: string; rev: number; row_version: number
    }>()
    const titleKey = (title: string, language: string) => `${language}\0${title.toLowerCase()}`
    const existingByTitle = new Map<string, typeof snippets[number]>()
    for (const snippet of snippets) {
      const key = titleKey(snippet.title, snippet.language)
      if (!existingByTitle.has(key)) existingByTitle.set(key, snippet)
    }
    const takenTitles = new Set(existingByTitle.keys())
    const plannedByTitle = new Map<string, number>()
    const plans: Array<{
      title: string
      description: string
      language: string
      tags: string[]
      sourceFiles: ScriptImportEntry['files']
      folderId: string | null
      sourceUrl: string
      notes: string
      isFavorite: boolean
      isPinned: boolean
      isDeprecated: boolean
      overwrite: typeof snippets[number] | null
    }> = []
    for (const entry of entries) {
      if (entry.files.length > MAX_FILES_PER_ENTRY) throw ApiError.badRequest(`An imported snippet may hold at most ${MAX_FILES_PER_ENTRY} files`)
      const title = entry.title.trim().slice(0, TITLE_MAX)
      if (!title || !entry.files.length) {
        result.skipped += 1
        continue
      }
      const language = languageFor(entry.files[0]!.language).id
      const key = titleKey(title, language)
      const existing = existingByTitle.get(key) ?? null
      const plannedIndex = plannedByTitle.get(key)
      const sourceUrl = cleanSourceUrl(entry.sourceUrl)
      const notes = clip(entry.notes, NOTES_MAX)
      const isFavorite = entry.isFavorite === true
      const isPinned = entry.isPinned === true
      const isDeprecated = entry.isDeprecated === true
      if (!existing && conflict === 'overwrite' && plannedIndex !== undefined) {
        const plan = plans[plannedIndex]!
        plan.description = entry.description.slice(0, DESCRIPTION_MAX)
        plan.tags = entry.tags
        plan.sourceFiles = entry.files
        plan.folderId = importFolder(entry.folder, folderId)
        plan.sourceUrl = sourceUrl
        plan.notes = notes
        plan.isFavorite = isFavorite
        plan.isPinned = isPinned
        plan.isDeprecated = isDeprecated
        result.overwritten += 1
        continue
      }
      const decision = importTitleDecision(title, conflict, Boolean(existing) || takenTitles.has(key))
      if (decision.action === 'skip') {
        result.skipped += 1
        continue
      }
      let finalTitle = title
      if (decision.action === 'rename') {
        finalTitle = nextImportTitle(title, language, takenTitles)
        takenTitles.add(titleKey(finalTitle, language))
        result.renamed += 1
      } else {
        takenTitles.add(titleKey(title, language))
      }
      plans.push({
        title: finalTitle,
        description: entry.description.slice(0, DESCRIPTION_MAX),
        language,
        tags: entry.tags,
        sourceFiles: entry.files,
        folderId: importFolder(entry.folder, folderId),
        sourceUrl,
        notes,
        isFavorite,
        isPinned,
        isDeprecated,
        overwrite: decision.action === 'overwrite' ? existing : null,
      })
      plannedByTitle.set(titleKey(finalTitle, language), plans.length - 1)
    }

    // One read supplies the file identities for every overwrite; no entry asks for a detail or saves
    // through the public path. All statements are then committed in one D1 batch (one transaction).
    const overwriteIds = [...new Set(plans.flatMap((plan) => plan.overwrite ? [plan.overwrite.id] : []))]
    const fileIdsByName = new Map<string, Map<string, string>>()
    const latestBySnippet = new Map<string, string>()
    const safetyBySnippet = new Map<string, { content_safe: number; history_safe: number }>()
    const publicationsBySnippet = new Map<string, Array<{ file_id: string; allow_versions: number }>>()
    if (overwriteIds.length) {
      const overwriteIdsJson = JSON.stringify(overwriteIds)
      const [{ results: revisions }, { results: files }, { results: safety }, { results: publications }] = await Promise.all([
        this.db.prepare(
          `SELECT r.snippet_id, r.files_json FROM scriptshub_revisions r
            WHERE r.user_id = ? AND r.snippet_id IN (SELECT value FROM json_each(?))
              AND r.version = (SELECT MAX(previous.version) FROM scriptshub_revisions previous
                                WHERE previous.user_id = r.user_id AND previous.snippet_id = r.snippet_id)`,
        ).bind(this.user, overwriteIdsJson).all<{ snippet_id: string; files_json: string }>(),
        this.db.prepare(
          `SELECT snippet_id, name, id FROM scriptshub_files
            WHERE user_id = ? AND snippet_id IN (SELECT value FROM json_each(?))`,
        ).bind(this.user, overwriteIdsJson).all<{ snippet_id: string; name: string; id: string }>(),
        this.db.prepare(
          'SELECT id, content_safe, history_safe FROM scriptshub_snippets WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))',
        ).bind(this.user, overwriteIdsJson).all<{ id: string; content_safe: number; history_safe: number }>(),
        this.db.prepare(
          'SELECT snippet_id, file_id, allow_versions FROM scriptshub_publications WHERE user_id = ? AND snippet_id IN (SELECT value FROM json_each(?))',
        ).bind(this.user, overwriteIdsJson).all<{ snippet_id: string; file_id: string; allow_versions: number }>(),
      ])
      for (const revision of revisions) latestBySnippet.set(revision.snippet_id, revision.files_json)
      for (const file of files) {
        const names = fileIdsByName.get(file.snippet_id) ?? new Map<string, string>()
        names.set(file.name.trim().toLowerCase(), file.id)
        fileIdsByName.set(file.snippet_id, names)
      }
      for (const state of safety) safetyBySnippet.set(state.id, state)
      for (const publication of publications) {
        const list = publicationsBySnippet.get(publication.snippet_id) ?? []
        list.push(publication)
        publicationsBySnippet.set(publication.snippet_id, list)
      }
    }
    const statements: D1PreparedStatement[] = []
    const newTags: Array<{ id: string; name: string; now: number }> = []
    const insertFiles = (snippetId: string, snapshot: string, now: number) => this.db.prepare(
      `INSERT INTO scriptshub_files (user_id, id, snippet_id, name, language, content, position, created_at, updated_at)
       SELECT ?, json_extract(value, '$.id'), ?, json_extract(value, '$.name'), json_extract(value, '$.language'),
              json_extract(value, '$.content'), json_extract(value, '$.position'), ?, ?
         FROM json_each(?)`,
    ).bind(this.user, snippetId, now, now, snapshot)
    const insertTagLinks = (snippetId: string, tagIds: readonly string[]) => this.db.prepare(
      `INSERT INTO scriptshub_snippet_tags (user_id, snippet_id, tag_id)
       SELECT ?, ?, value FROM json_each(?)`,
    ).bind(this.user, snippetId, JSON.stringify(tagIds))
    for (const plan of plans) {
      const tagIds: string[] = []
      for (const raw of plan.tags) {
        const name = cleanTagName(raw)
        const key = name.toLowerCase()
        let tag = knownTags.get(key)
        if (!tag) {
          const id = newId()
          const now = Date.now()
          newTags.push({ id, name, now })
          tag = { id, name, parentId: null, color: null, createdAt: now, updatedAt: now, snippetCount: 0 }
          knownTags.set(key, tag)
          result.tags += 1
        }
        if (!tagIds.includes(tag.id)) tagIds.push(tag.id)
      }
      const existingIds = plan.overwrite ? fileIdsByName.get(plan.overwrite.id) ?? new Map<string, string>() : new Map<string, string>()
      const files = cleanImportFiles(plan.sourceFiles, existingIds)
      const now = Date.now()
      const contentSafe = files.every((file) => sensitiveScriptKinds(file.content).length === 0)
      const previousSafety = plan.overwrite ? safetyBySnippet.get(plan.overwrite.id) : undefined
      const historySafe = contentSafe && previousSafety?.history_safe === 1
      if (plan.overwrite && !contentSafe) {
        const exposed = (publicationsBySnippet.get(plan.overwrite.id) ?? []).some((publication) =>
          publication.allow_versions === 1 || files.some((file) => file.id === publication.file_id),
        )
        if (exposed) throw ApiError.badRequest('The file appears to contain credentials. Remove them before publishing')
      }
      const snapshot = JSON.stringify(files.map((file) => ({ ...file, updatedAt: now })))
      assertSnapshotFits(snapshot)
      const charCount = files.reduce((total, file) => total + file.content.length, 0)
      if (plan.overwrite) {
        const existing = plan.overwrite
        const previousJson = latestBySnippet.get(existing.id) ?? ''
        const contentSame = revisionMatches({
          title: existing.title, description: existing.description, files_json: previousJson,
        }, { title: plan.title, description: plan.description, files })
        const nextVersion = contentSame ? existing.rev : existing.rev + 1
        const fileIdsJson = JSON.stringify(files.map((file) => file.id))
        statements.push(
          this.db.prepare(
            `UPDATE scriptshub_snippets
                SET title = ?, description = ?, folder_id = ?, language = ?, source_url = ?, notes = ?,
                    is_favorite = ?, is_pinned = ?, is_deprecated = ?, rev = ?, updated_at = ?,
                    row_version = CASE WHEN row_version = ? THEN row_version + 1 ELSE -1 END,
                    content_safe = ?, history_safe = ?, file_count = ?, char_count = ?, preview = ?
              WHERE user_id = ? AND id = ?`,
          ).bind(
            plan.title, plan.description, plan.folderId, plan.language, plan.sourceUrl, plan.notes,
            plan.isFavorite ? 1 : 0, plan.isPinned ? 1 : 0, plan.isDeprecated ? 1 : 0,
            nextVersion, now, existing.row_version, contentSafe ? 1 : 0, historySafe ? 1 : 0,
            files.length, charCount, previewOf(files), this.user, existing.id,
          ),
          this.db.prepare('DELETE FROM scriptshub_files WHERE user_id = ? AND snippet_id = ?').bind(this.user, existing.id),
          this.db.prepare(
            `DELETE FROM scriptshub_events
              WHERE user_id = ? AND publication_id IN (
                SELECT id FROM scriptshub_publications
                 WHERE user_id = ? AND snippet_id = ?
                   AND file_id NOT IN (SELECT value FROM json_each(?))
              )`,
          ).bind(this.user, this.user, existing.id, fileIdsJson),
          this.db.prepare(
            `DELETE FROM scriptshub_publications WHERE user_id = ? AND snippet_id = ?
              AND file_id NOT IN (SELECT value FROM json_each(?))`,
          ).bind(this.user, existing.id, fileIdsJson),
          this.db.prepare('DELETE FROM scriptshub_snippet_tags WHERE user_id = ? AND snippet_id = ?').bind(this.user, existing.id),
        )
        if (!contentSafe) {
          statements.push(this.db.prepare(
            'UPDATE scriptshub_publications SET is_enabled = 0 WHERE user_id = ? AND snippet_id = ? AND is_enabled = 1',
          ).bind(this.user, existing.id))
        }
        statements.push(insertFiles(existing.id, snapshot, now))
        if (tagIds.length) statements.push(insertTagLinks(existing.id, tagIds))
        if (!contentSame) {
          statements.push(this.db.prepare(
            `INSERT INTO scriptshub_revisions
              (user_id, snippet_id, version, title, description, files_json, file_count, char_count, diff_stat, source, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'overwrite', ?)`,
          ).bind(this.user, existing.id, nextVersion, plan.title, plan.description, snapshot, files.length, charCount,
            JSON.stringify(lineChanges(previousJson, files)), now))
        }
        latestBySnippet.set(existing.id, snapshot)
        existing.rev = nextVersion
        existing.row_version += 1
        result.overwritten += 1
        continue
      }
      const id = newId()
      statements.push(
        this.db.prepare(
          `INSERT INTO scriptshub_snippets
            (user_id, id, title, description, folder_id, language, source_url, notes,
             is_favorite, is_pinned, is_deprecated, rev, row_version, content_safe, history_safe,
             file_count, char_count, preview, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          this.user, id, plan.title, plan.description, plan.folderId, plan.language, plan.sourceUrl, plan.notes,
          plan.isFavorite ? 1 : 0, plan.isPinned ? 1 : 0, plan.isDeprecated ? 1 : 0,
          contentSafe ? 1 : 0, historySafe ? 1 : 0, files.length, charCount, previewOf(files), now, now,
        ),
        this.db.prepare(
          `INSERT INTO scriptshub_revisions
            (user_id, snippet_id, version, title, description, files_json, file_count, char_count, source, created_at)
           VALUES (?, ?, 1, ?, ?, ?, ?, ?, 'import', ?)`,
        ).bind(this.user, id, plan.title, plan.description, snapshot, files.length, charCount, now),
      )
      statements.push(insertFiles(id, snapshot, now))
      if (tagIds.length) statements.push(insertTagLinks(id, tagIds))
      result.created += 1
    }
    const tagStatements: D1PreparedStatement[] = []
    for (let start = 0; start < newTags.length; start += NEW_TAG_ROWS_PER_INSERT) {
      const chunk = newTags.slice(start, start + NEW_TAG_ROWS_PER_INSERT)
      const placeholders = chunk.map(() => '(?, ?, ?, NULL, NULL, ?, ?)').join(', ')
      tagStatements.push(this.db.prepare(
        `INSERT INTO scriptshub_tags (user_id, id, name, parent_id, color, created_at, updated_at) VALUES ${placeholders}`,
      ).bind(...chunk.flatMap((tag) => [this.user, tag.id, tag.name, tag.now, tag.now])))
    }
    const allStatements = [...folderStatements, ...tagStatements, ...statements]
    for (let start = 0; start < allStatements.length; start += IMPORT_BATCH_STATEMENT_BUDGET) {
      const batch = allStatements.slice(start, start + IMPORT_BATCH_STATEMENT_BUDGET)
      try {
        await this.db.batch(batch)
      } catch (error) {
        if (error instanceof Error && error.message.includes('stale_revision')) {
          throw ApiError.conflict('This snippet changed in another session. Reload it before overwriting')
        }
        throw error
      }
    }
    for (const id of overwriteIds) {
      await this.snippets.pruneRevisions(id)
      if (safetyBySnippet.get(id)?.history_safe !== 1) await this.snippets.refreshHistorySafety(id)
    }
    return result
  }

  // ---------------------------------------------------------------- export

  async exportEntries(ids?: readonly string[]): Promise<ScriptExportEntry[]> {
    const selected = ids?.length ? JSON.stringify([...new Set(ids)]) : null
    const snippetFilter = selected ? 'AND id IN (SELECT value FROM json_each(?))' : ''
    const bind = (first: string) => (selected ? [first, selected] : [first])
    const [{ results }, { results: files }, { results: tagLinks }] = await Promise.all([
      this.db.prepare(
        `SELECT id, title, description, folder_id, language, source_url, notes,
                is_favorite, is_pinned, is_deprecated
           FROM scriptshub_snippets
          WHERE user_id = ? AND deleted_at IS NULL ${snippetFilter} ORDER BY created_at, id`,
      ).bind(...bind(this.user)).all<{
        id: string; title: string; description: string; folder_id: string | null; language: string
        source_url: string; notes: string; is_favorite: number; is_pinned: number; is_deprecated: number
      }>(),
      this.db.prepare(
        `SELECT f.snippet_id, f.name, f.language, f.content FROM scriptshub_files f
           JOIN scriptshub_snippets s ON s.user_id = f.user_id AND s.id = f.snippet_id
          WHERE f.user_id = ? AND s.deleted_at IS NULL ${selected ? 'AND s.id IN (SELECT value FROM json_each(?))' : ''}
          ORDER BY f.snippet_id, f.position, f.created_at`,
      ).bind(...bind(this.user)).all<{ snippet_id: string; name: string; language: string; content: string }>(),
      this.db.prepare(
        `SELECT st.snippet_id, t.name FROM scriptshub_snippet_tags st
           JOIN scriptshub_snippets s ON s.user_id = st.user_id AND s.id = st.snippet_id
           JOIN scriptshub_tags t ON t.user_id = st.user_id AND t.id = st.tag_id
          WHERE st.user_id = ? AND s.deleted_at IS NULL ${selected ? 'AND s.id IN (SELECT value FROM json_each(?))' : ''}
          ORDER BY t.name COLLATE NOCASE`,
      ).bind(...bind(this.user)).all<{ snippet_id: string; name: string }>(),
    ])
    const folders = await this.folders.listFolders()
    const foldersById = new Map(folders.map((folder) => [folder.id, folder]))
    const folderPaths = new Map<string, string>()
    const folderPath = (id: string): string => {
      const cached = folderPaths.get(id)
      if (cached) return cached
      const folder = foldersById.get(id)
      if (!folder) return ''
      const path = folder.parentId ? `${folderPath(folder.parentId)}/${folder.name}` : folder.name
      folderPaths.set(id, path)
      return path
    }
    const filesBySnippet = new Map<string, Array<{ name: string; language: ScriptLanguageId; content: string }>>()
    for (const file of files) {
      const list = filesBySnippet.get(file.snippet_id) ?? []
      list.push({ name: file.name, language: languageFor(file.language).id, content: file.content })
      filesBySnippet.set(file.snippet_id, list)
    }
    const tagsBySnippet = new Map<string, string[]>()
    for (const tag of tagLinks) {
      const list = tagsBySnippet.get(tag.snippet_id) ?? []
      list.push(tag.name)
      tagsBySnippet.set(tag.snippet_id, list)
    }
    return results.map((row) => ({
      title: row.title,
      description: row.description,
      tags: tagsBySnippet.get(row.id) ?? [],
      folder: row.folder_id ? folderPath(row.folder_id) || null : null,
      sourceUrl: row.source_url,
      notes: row.notes,
      isFavorite: row.is_favorite === 1,
      isPinned: row.is_pinned === 1,
      isDeprecated: row.is_deprecated === 1,
      files: filesBySnippet.get(row.id) ?? [],
    }))
  }
}
