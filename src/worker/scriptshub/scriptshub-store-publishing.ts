
import { publicationPathProblem } from '@shared/scriptshub/path'
import { publishedShare } from '@shared/scriptshub/stats'
import { sensitiveScriptKinds } from '@shared/scriptshub/sensitive'
import type { ScriptPublication, ScriptPublicationCreated, ScriptPublicationInput, ScriptPublicationPatch, ScriptPublicationSummary, ScriptRevisionMeta, ScriptRevisionSnapshot, ScriptSnippetDetail, ScriptStatsRange, ScriptStatsResponse } from '@shared/scriptshub/types'
import { ApiError } from '../lib/errors'
import { newId, newSlug } from '../lib/id'
import { sha256Hex } from '../lib/encoding'
import { normalizeScriptStatsTimeZone, parseScriptStatsRange, scriptStatsSince, scriptStatsSinceSeconds, scriptStatsZoneOffsetSeconds } from '@shared/scriptshub/stats'
import { countRows, parseFilesJson, publicationVisibility, revisionDiff, revisionSource, validExpiresAt } from './scriptshub-revision-helpers'
import { DAY_MS, publicationRow } from './scriptshub-store-support'
import type { ScriptsHubSnippetsRepository } from './scriptshub-store-snippets'

const PATH_CONFLICT_MESSAGE = 'That distribution path is already in use'

const PUBLICATION_COLUMNS = `id, snippet_id, file_id, path, is_enabled, visibility, allow_versions, token_hash, expires_at, short_slug,
       created_at, updated_at, last_served_at`

function isPathUniqueConflict(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed: scriptshub_publications\.path/i.test(error.message)
}

export class ScriptsHubPublishingRepository {
  constructor(
    protected readonly db: D1Database,
    protected readonly userId: string,
    private readonly snippets: ScriptsHubSnippetsRepository,
  ) {}

  get user(): string {
    return this.userId
  }

  // -------------------------------------------------------------- revisions

  async listRevisions(snippetId: string): Promise<ScriptRevisionMeta[]> {
    const { results } = await this.db.prepare(
      `SELECT version, title, description, source, is_protected, file_count, char_count, diff_stat, created_at
         FROM scriptshub_revisions WHERE user_id = ? AND snippet_id = ?
        ORDER BY version DESC`,
    ).bind(this.user, snippetId).all<{
      version: number
      title: string
      description: string
      source: string
      is_protected: number
      file_count: number
      char_count: number
      diff_stat: string
      created_at: number
    }>()
    return results.map((row) => ({
      version: row.version,
      title: row.title,
      description: row.description,
      source: revisionSource(row.source),
      isProtected: row.is_protected === 1,
      fileCount: row.file_count,
      charCount: row.char_count,
      ...revisionDiff(row.diff_stat),
      createdAt: row.created_at,
    }))
  }

  async readRevision(snippetId: string, version: number): Promise<ScriptRevisionSnapshot> {
    const row = await this.db.prepare(
      `SELECT version, title, description, source, is_protected, files_json, file_count, char_count, diff_stat, created_at
         FROM scriptshub_revisions WHERE user_id = ? AND snippet_id = ? AND version = ?`,
    ).bind(this.user, snippetId, version).first<{
      version: number
      title: string
      description: string
      source: string
      is_protected: number
      files_json: string
      file_count: number
      char_count: number
      diff_stat: string
      created_at: number
    }>()
    if (!row) throw ApiError.notFound('Revision not found')
    return {
      version: row.version,
      title: row.title,
      description: row.description,
      source: revisionSource(row.source),
      isProtected: row.is_protected === 1,
      fileCount: row.file_count,
      charCount: row.char_count,
      ...revisionDiff(row.diff_stat),
      createdAt: row.created_at,
      files: parseFilesJson(row.files_json),
    }
  }

  async setRevisionProtected(snippetId: string, version: number, isProtected: boolean): Promise<ScriptRevisionMeta> {
    const result = await this.db.prepare(
      `UPDATE scriptshub_revisions SET is_protected = ?
        WHERE user_id = ? AND snippet_id = ? AND version = ?`,
    ).bind(isProtected ? 1 : 0, this.user, snippetId, version).run()
    if (!result.meta.changes) throw ApiError.notFound('Revision not found')
    return (await this.listRevisions(snippetId)).find((entry) => entry.version === version)!
  }

  /** Put a snapshot back, as a new version: the way forward stays in the history. */
  async restoreRevision(snippetId: string, version: number): Promise<ScriptSnippetDetail> {
    const [snapshot, state, metadata] = await Promise.all([
      this.readRevision(snippetId, version),
      this.snippets.snippetState(snippetId),
      this.snippets.saveState(snippetId),
    ])
    if (!state || !metadata) throw ApiError.notFound('Snippet not found')
    await this.snippets.saveSnippet(snippetId, {
      title: snapshot.title,
      description: snapshot.description,
      folderId: metadata.folder_id,
      language: snapshot.files[0]?.language ?? metadata.language,
      sourceUrl: metadata.source_url,
      notes: metadata.notes,
      tags: metadata.tags,
      files: snapshot.files.map((file) => ({
        id: file.id,
        name: file.name,
        language: file.language,
        content: file.content,
      })),
      expectedRev: state.rev,
    }, 'restore')
    return this.snippets.getSnippet(snippetId)
  }

  // ------------------------------------------------------------- publications

  async listPublications(): Promise<ScriptPublication[]> {
    const { results } = await this.db.prepare(
      `SELECT p.id, p.snippet_id, p.file_id, p.path, p.is_enabled, p.visibility, p.allow_versions, p.token_hash, p.expires_at,
              p.short_slug, p.created_at, p.updated_at, p.last_served_at,
              s.title AS snippet_title,
              f.name AS file_name,
              COALESCE(e.downloads, 0) AS downloads,
              COALESCE(e.visitors, 0) AS visitors
         FROM scriptshub_publications p
         JOIN scriptshub_snippets s ON s.user_id = p.user_id AND s.id = p.snippet_id
         LEFT JOIN scriptshub_files f ON f.user_id = p.user_id AND f.id = p.file_id
         LEFT JOIN (
           SELECT publication_id, COUNT(*) AS downloads, COUNT(DISTINCT visitor_fp) AS visitors
             FROM scriptshub_events
            WHERE user_id = ? AND kind = 'download'
            GROUP BY publication_id
         ) e ON e.publication_id = p.id
        WHERE p.user_id = ? AND s.deleted_at IS NULL
        ORDER BY p.created_at DESC`,
    ).bind(this.user, this.user).all<Parameters<typeof publicationRow>[0] & {
      snippet_title: string
      file_name: string | null
      downloads: number
      visitors: number
    }>()
    return results.map((row) => ({
      ...publicationRow(row),
      snippetId: row.snippet_id,
      snippetTitle: row.snippet_title,
      fileName: row.file_name ?? '',
      downloadCount: Number(row.downloads ?? 0),
      uniqueVisitors: Number(row.visitors ?? 0),
    }))
  }

  async publicationById(id: string): Promise<ScriptPublicationSummary | null> {
    const row = await this.db.prepare(
      `SELECT ${PUBLICATION_COLUMNS} FROM scriptshub_publications WHERE user_id = ? AND id = ?`,
    ).bind(this.user, id).first<Parameters<typeof publicationRow>[0]>()
    return row ? publicationRow(row) : null
  }

  /** The full management view for one publication, used by create/update/rotate responses. */
  private async publicationDetailById(id: string): Promise<ScriptPublication | null> {
    const row = await this.db.prepare(
      `SELECT p.id, p.snippet_id, p.file_id, p.path, p.is_enabled, p.visibility, p.allow_versions, p.token_hash, p.expires_at,
              p.short_slug, p.created_at, p.updated_at, p.last_served_at,
              s.title AS snippet_title,
              f.name AS file_name,
              COALESCE(e.downloads, 0) AS downloads,
              COALESCE(e.visitors, 0) AS visitors
         FROM scriptshub_publications p
         JOIN scriptshub_snippets s ON s.user_id = p.user_id AND s.id = p.snippet_id
         LEFT JOIN scriptshub_files f ON f.user_id = p.user_id AND f.id = p.file_id
         LEFT JOIN (
           SELECT publication_id, COUNT(*) AS downloads, COUNT(DISTINCT visitor_fp) AS visitors
             FROM scriptshub_events
            WHERE user_id = ? AND kind = 'download'
            GROUP BY publication_id
         ) e ON e.publication_id = p.id
        WHERE p.user_id = ? AND p.id = ?`,
    ).bind(this.user, this.user, id).first<Parameters<typeof publicationRow>[0] & {
      snippet_title: string
      file_name: string | null
      downloads: number
      visitors: number
    }>()
    if (!row) return null
    return {
      ...publicationRow(row),
      snippetId: row.snippet_id,
      snippetTitle: row.snippet_title,
      fileName: row.file_name ?? '',
      downloadCount: Number(row.downloads ?? 0),
      uniqueVisitors: Number(row.visitors ?? 0),
    }
  }

  /** The light read for one snippet's distributions: no joins and no event aggregates. */
  async publicationsForSnippet(snippetId: string): Promise<ScriptPublicationSummary[]> {
    const { results } = await this.db.prepare(
      `SELECT ${PUBLICATION_COLUMNS} FROM scriptshub_publications
        WHERE user_id = ? AND snippet_id = ? ORDER BY created_at DESC`,
    ).bind(this.user, snippetId).all<Parameters<typeof publicationRow>[0]>()
    return results.map(publicationRow)
  }

  async publicationsForSnippets(snippetIds: readonly string[]): Promise<ScriptPublicationSummary[]> {
    if (!snippetIds.length) return []
    const { results } = await this.db.prepare(
      `SELECT ${PUBLICATION_COLUMNS} FROM scriptshub_publications
        WHERE user_id = ? AND snippet_id IN (SELECT value FROM json_each(?))
        ORDER BY created_at DESC`,
    ).bind(this.user, JSON.stringify(snippetIds)).all<Parameters<typeof publicationRow>[0]>()
    return results.map(publicationRow)
  }

  async publicationsForTrash(): Promise<ScriptPublicationSummary[]> {
    const { results } = await this.db.prepare(
      `SELECT p.id, p.snippet_id, p.file_id, p.path, p.is_enabled, p.visibility, p.allow_versions,
              p.token_hash, p.expires_at, p.short_slug, p.created_at, p.updated_at, p.last_served_at
         FROM scriptshub_publications p
         JOIN scriptshub_snippets s ON s.user_id = p.user_id AND s.id = p.snippet_id
        WHERE p.user_id = ? AND s.deleted_at IS NOT NULL
        ORDER BY p.created_at DESC`,
    ).bind(this.user).all<Parameters<typeof publicationRow>[0]>()
    return results.map(publicationRow)
  }

  async createPublication(snippetId: string, input: ScriptPublicationInput): Promise<ScriptPublicationCreated> {
    const state = await this.snippets.snippetState(snippetId)
    if (!state) throw ApiError.notFound('Snippet not found')
    if (state.deleted_at !== null) throw ApiError.conflict('Restore the snippet before publishing it')
    const file = await this.db.prepare(
      'SELECT id, content FROM scriptshub_files WHERE user_id = ? AND snippet_id = ? AND id = ?',
    ).bind(this.user, snippetId, input.fileId).first<{ id: string; content: string }>()
    if (!file) throw ApiError.badRequest('The file to publish does not exist')
    if (sensitiveScriptKinds(file.content).length) {
      throw ApiError.badRequest('The file appears to contain credentials. Remove them before publishing')
    }
    const pathProblem = publicationPathProblem(input.path)
    if (pathProblem) throw ApiError.badRequest(pathProblem)
    const already = await this.db.prepare(
      'SELECT id FROM scriptshub_publications WHERE user_id = ? AND snippet_id = ? AND file_id = ?',
    ).bind(this.user, snippetId, input.fileId).first<{ id: string }>()
    if (already) throw ApiError.conflict('This file already has a distribution; edit it instead')
    const visibility = publicationVisibility(input.visibility)
    const taken = await this.db.prepare(
      'SELECT 1 AS present FROM scriptshub_publications WHERE path = ? COLLATE NOCASE LIMIT 1',
    ).bind(input.path).first<{ present: number }>()
    if (taken) throw ApiError.conflict(PATH_CONFLICT_MESSAGE)
    const expires = validExpiresAt(input.expiresAt)
    const now = Date.now()
    const id = newId()
    const token = visibility === 'token' ? newSlug() : null
    const tokenHash = token ? await sha256Hex(token) : null
    let inserted: { id: string } | null
    try {
      inserted = await this.db.prepare(
        `INSERT INTO scriptshub_publications
          (user_id, id, snippet_id, file_id, path, is_enabled, visibility, allow_versions, token_hash, expires_at, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?
          WHERE EXISTS (
            SELECT 1 FROM scriptshub_snippets
             WHERE user_id = ? AND id = ? AND deleted_at IS NULL AND content_safe = 1
               AND (? = 0 OR history_safe = 1)
          )
         RETURNING id`,
      ).bind(this.user, id, snippetId, input.fileId, input.path, visibility, input.allowVersions ? 1 : 0, tokenHash, expires, now, now, this.user, snippetId, input.allowVersions ? 1 : 0)
        .first<{ id: string }>()
    } catch (error) {
      if (isPathUniqueConflict(error)) throw ApiError.conflict(PATH_CONFLICT_MESSAGE)
      throw error
    }
    if (!inserted) throw ApiError.badRequest('The file appears to contain credentials. Remove them before publishing')
    const publication = await this.publicationDetailById(id)
    if (!publication) throw ApiError.notFound('Publication not found')
    return { ...publication, ...(token ? { token } : {}) }
  }

  async updatePublication(id: string, patch: ScriptPublicationPatch): Promise<ScriptPublicationCreated> {
    const existing = await this.db.prepare(
      'SELECT id, snippet_id, visibility, token_hash, allow_versions FROM scriptshub_publications WHERE user_id = ? AND id = ?',
    ).bind(this.user, id).first<{ id: string; snippet_id: string; visibility: string; token_hash: string | null; allow_versions: number }>()
    if (!existing) throw ApiError.notFound('Publication not found')
    let safetyColumn: 'content_safe' | 'history_safe' | null = null
    if (patch.allowVersions === true || patch.isEnabled === true) {
      const state = await this.snippets.snippetState(existing.snippet_id)
      const versionsAllowed = patch.allowVersions === true || existing.allow_versions === 1
      safetyColumn = versionsAllowed ? 'history_safe' : 'content_safe'
      if (!state || state[safetyColumn] !== 1) {
        throw ApiError.badRequest('The file appears to contain credentials. Remove them before publishing')
      }
    }
    const sets: string[] = []
    const binds: Array<string | number | null> = []
    let mintedToken: string | undefined
    if (patch.path !== undefined) {
      const problem = publicationPathProblem(patch.path)
      if (problem) throw ApiError.badRequest(problem)
      const taken = await this.db.prepare(
        'SELECT 1 AS present FROM scriptshub_publications WHERE path = ? COLLATE NOCASE AND id <> ? LIMIT 1',
      ).bind(patch.path, id).first<{ present: number }>()
      if (taken) throw ApiError.conflict(PATH_CONFLICT_MESSAGE)
      sets.push('path = ?')
      binds.push(patch.path)
    }
    if (patch.visibility !== undefined) {
      const visibility = publicationVisibility(patch.visibility)
      sets.push('visibility = ?')
      binds.push(visibility)
      if (visibility === 'public') {
        sets.push('token_hash = NULL')
      } else if (!existing.token_hash) {
        mintedToken = newSlug()
        sets.push('token_hash = ?')
        binds.push(await sha256Hex(mintedToken))
      }
    }
    if (patch.allowVersions !== undefined) {
      sets.push('allow_versions = ?')
      binds.push(patch.allowVersions ? 1 : 0)
    }
    if (patch.expiresAt !== undefined) {
      sets.push('expires_at = ?')
      binds.push(validExpiresAt(patch.expiresAt))
    }
    if (patch.isEnabled !== undefined) {
      sets.push('is_enabled = ?')
      binds.push(patch.isEnabled ? 1 : 0)
    }
    if (!sets.length) throw ApiError.badRequest('Nothing to change')
    sets.push('updated_at = ?')
    binds.push(Date.now())
    try {
      await this.db.prepare(
        `UPDATE scriptshub_publications SET ${sets.join(', ')} WHERE user_id = ? AND id = ?
         ${safetyColumn ? `AND EXISTS (SELECT 1 FROM scriptshub_snippets WHERE user_id = ? AND id = ? AND ${safetyColumn} = 1)` : ''}`,
      ).bind(...binds, this.user, id, ...(safetyColumn ? [this.user, existing.snippet_id] : [])).run()
    } catch (error) {
      if (isPathUniqueConflict(error)) throw ApiError.conflict(PATH_CONFLICT_MESSAGE)
      throw error
    }
    if (safetyColumn) {
      const stillSafe = await this.snippets.snippetState(existing.snippet_id)
      if (!stillSafe || stillSafe[safetyColumn] !== 1) {
        throw ApiError.badRequest('The file appears to contain credentials. Remove them before publishing')
      }
    }
    const publication = await this.publicationDetailById(id)
    if (!publication) throw ApiError.notFound('Publication not found')
    return { ...publication, ...(mintedToken ? { token: mintedToken } : {}) }
  }

  /** Mint a new gate token and return the plaintext once; the row keeps only its hash. */
  async rotatePublicationToken(id: string): Promise<{ publication: ScriptPublication; token: string }> {
    const existing = await this.db.prepare(
      'SELECT id FROM scriptshub_publications WHERE user_id = ? AND id = ?',
    ).bind(this.user, id).first<{ id: string }>()
    if (!existing) throw ApiError.notFound('Publication not found')
    const token = newSlug()
    const tokenHash = await sha256Hex(token)
    await this.db.prepare(
      `UPDATE scriptshub_publications SET visibility = 'token', token_hash = ?, updated_at = ?
        WHERE user_id = ? AND id = ?`,
    ).bind(tokenHash, Date.now(), this.user, id).run()
    const publication = await this.publicationDetailById(id)
    if (!publication) throw ApiError.notFound('Publication not found')
    return { publication, token }
  }

  async deletePublication(id: string): Promise<void> {
    const existing = await this.db.prepare(
      'SELECT id FROM scriptshub_publications WHERE user_id = ? AND id = ?',
    ).bind(this.user, id).first<{ id: string }>()
    if (!existing) throw ApiError.notFound('Publication not found')
    await this.db.batch([
      this.db.prepare('DELETE FROM scriptshub_events WHERE user_id = ? AND publication_id = ?').bind(this.user, id),
      this.db.prepare('DELETE FROM scriptshub_publications WHERE user_id = ? AND id = ?').bind(this.user, id),
    ])
  }

  /** Attach a short link's slug once, or clear it when the short link has been disabled upstream. */
  async setShortSlug(publicationId: string, slug: string | null): Promise<void> {
    await this.db.prepare(
      'UPDATE scriptshub_publications SET short_slug = ? WHERE user_id = ? AND id = ?',
    ).bind(slug, this.user, publicationId).run()
  }

  // --------------------------------------------------------------- analytics

  async recordCopy(snippetId: string, fileId: string | null, surface: string): Promise<void> {
    const snippet = await this.snippets.snippetState(snippetId)
    if (!snippet) throw ApiError.notFound('Snippet not found')
    if (snippet.deleted_at !== null) throw ApiError.conflict('Restore the snippet before copying from it')
    if (fileId) {
      const file = await this.db.prepare('SELECT id FROM scriptshub_files WHERE user_id = ? AND snippet_id = ? AND id = ?')
        .bind(this.user, snippetId, fileId).first<{ id: string }>()
      if (!file) throw ApiError.badRequest('The copied file does not belong to this snippet')
    }
    const now = Date.now()
    await this.db.batch([
      this.db.prepare(
        'UPDATE scriptshub_snippets SET copy_count = copy_count + 1, last_used_at = ? WHERE user_id = ? AND id = ?',
      ).bind(now, this.user, snippetId),
      this.db.prepare(
        'INSERT INTO scriptshub_copy_events (user_id, id, snippet_id, file_id, surface, at) VALUES (?, ?, ?, ?, ?, ?)',
      ).bind(this.user, newId(), snippetId, fileId, surface.slice(0, 16), now),
    ])
  }

  async stats(range: ScriptStatsRange, timeZone = 'UTC'): Promise<ScriptStatsResponse> {
    const normalized = parseScriptStatsRange(range)
    const zone = normalizeScriptStatsTimeZone(timeZone)
    const now = Date.now()
    const since = scriptStatsSince(normalized, now)
    const sinceSeconds = scriptStatsSinceSeconds(normalized, now)
    const [overview, distribution, snippets] = await Promise.all([
      this.statsOverview(now),
      this.statsDistribution(sinceSeconds, now, zone),
      this.statsSnippets(since),
    ])
    return { range: normalized, timeZone: zone, since, generatedAt: now, overview, distribution, snippets }
  }

  async statsOverview(now: number): Promise<ScriptStatsResponse['overview']> {
    const [snippetCount, fileCount, languageRows, folderRows, tagRows, addedRows] = await Promise.all([
      this.db.prepare('SELECT COUNT(*) AS n FROM scriptshub_snippets WHERE user_id = ? AND deleted_at IS NULL').bind(this.user).first<{ n: number }>(),
      this.db.prepare(`SELECT COUNT(*) AS n FROM scriptshub_files f
        JOIN scriptshub_snippets s ON s.user_id = f.user_id AND s.id = f.snippet_id
        WHERE f.user_id = ? AND s.deleted_at IS NULL`).bind(this.user).first<{ n: number }>(),
      this.db.prepare(
        `SELECT language AS label, COUNT(*) AS value FROM scriptshub_snippets
          WHERE user_id = ? AND deleted_at IS NULL GROUP BY language ORDER BY value DESC LIMIT 20`,
      ).bind(this.user).all<{ label: string; value: number }>(),
      this.db.prepare(
        `SELECT COALESCE(f.name, ?) AS label, COUNT(*) AS value
           FROM scriptshub_snippets s
           LEFT JOIN scriptshub_folders f ON f.user_id = s.user_id AND f.id = s.folder_id
          WHERE s.user_id = ? AND s.deleted_at IS NULL GROUP BY s.folder_id ORDER BY value DESC LIMIT 20`,
      ).bind('', this.user).all<{ label: string; value: number }>(),
      this.db.prepare(
        `SELECT t.name AS label, t.color AS color, COUNT(*) AS value
           FROM scriptshub_snippet_tags st
           JOIN scriptshub_tags t ON t.user_id = st.user_id AND t.id = st.tag_id
           JOIN scriptshub_snippets s ON s.user_id = st.user_id AND s.id = st.snippet_id
          WHERE st.user_id = ? AND s.deleted_at IS NULL GROUP BY t.id ORDER BY value DESC LIMIT 20`,
      ).bind(this.user).all<{ label: string; color: string | null; value: number }>(),
      this.db.prepare(
        `SELECT
           SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS d7,
           SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS d30,
           SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS d365
         FROM scriptshub_snippets WHERE user_id = ? AND deleted_at IS NULL`,
      ).bind(now - 7 * DAY_MS, now - 30 * DAY_MS, now - 365 * DAY_MS, this.user).first<{ d7: number; d30: number; d365: number }>(),
    ])
    const published = await this.db.prepare(
      `SELECT COUNT(DISTINCT p.snippet_id) AS n
         FROM scriptshub_publications p
         JOIN scriptshub_snippets s ON s.user_id = p.user_id AND s.id = p.snippet_id
        WHERE p.user_id = ? AND s.deleted_at IS NULL`,
    ).bind(this.user).first<{ n: number }>()
    const snippets = Number(snippetCount?.n ?? 0)
    const publishedCount = Number(published?.n ?? 0)
    return {
      snippets,
      files: Number(fileCount?.n ?? 0),
      languages: languageRows.results.map((row) => ({ label: row.label, value: Number(row.value) })),
      folders: folderRows.results.map((row) => ({ label: row.label, value: Number(row.value) })),
      tags: tagRows.results.map((row) => ({ label: row.label, value: Number(row.value), color: row.color })),
      published: publishedCount,
      publishedShare: publishedShare(publishedCount, snippets),
      added: {
        '7d': Number(addedRows?.d7 ?? 0),
        '30d': Number(addedRows?.d30 ?? 0),
        '365d': Number(addedRows?.d365 ?? 0),
      },
    }
  }

  async statsDistribution(since: number, now: number, timeZone: string): Promise<ScriptStatsResponse['distribution']> {
    const nowSeconds = Math.floor(now / 1000)
    const shift = scriptStatsZoneOffsetSeconds(now, timeZone)
    const [totals, daily, top, referrers, browsers, devices, failures] = await Promise.all([
      this.db.prepare(
        `SELECT
           SUM(CASE WHEN kind = 'download' THEN 1 ELSE 0 END) AS downloads,
           COUNT(DISTINCT CASE WHEN kind = 'download' THEN visitor_fp END) AS visitors
         FROM scriptshub_events
        WHERE user_id = ? AND at >= ? AND at <= ?`,
      ).bind(this.user, since, nowSeconds).first<{ downloads: number; visitors: number }>(),
      // Aggregate by local calendar day inside SQLite so a year of events returns at most 366 rows
      // instead of pulling every event into the Worker to bucket in memory.
      this.db.prepare(
        `SELECT CAST((at + ?) / 86400 AS INTEGER) AS day_num,
                SUM(CASE WHEN kind = 'download' THEN 1 ELSE 0 END) AS downloads,
                COUNT(DISTINCT CASE WHEN kind = 'download' THEN visitor_fp END) AS visitors,
                SUM(CASE WHEN kind <> 'download' AND status IN (403, 404) THEN 1 ELSE 0 END) AS failures
           FROM scriptshub_events
          WHERE user_id = ? AND at >= ? AND at <= ?
          GROUP BY day_num
          ORDER BY day_num`,
      ).bind(shift, this.user, since, nowSeconds).all<{ day_num: number; downloads: number; visitors: number; failures: number }>(),
      this.db.prepare(
        `SELECT p.snippet_id AS id, s.title AS title, p.path AS path,
                p.file_id AS file_id, f.name AS file_name,
                COUNT(*) AS downloads,
                COUNT(DISTINCT e.visitor_fp) AS visitors
           FROM scriptshub_events e
           JOIN scriptshub_publications p ON p.user_id = e.user_id AND p.id = e.publication_id
           JOIN scriptshub_snippets s ON s.user_id = p.user_id AND s.id = p.snippet_id
           LEFT JOIN scriptshub_files f ON f.user_id = p.user_id AND f.id = p.file_id
          WHERE e.user_id = ? AND e.kind = 'download' AND e.at >= ? AND e.at <= ?
          GROUP BY p.id
          ORDER BY downloads DESC LIMIT 10`,
      ).bind(this.user, since, Math.floor(now / 1000)).all<{ id: string; title: string; path: string | null; file_id: string | null; file_name: string | null; downloads: number; visitors: number }>(),
      this.db.prepare(
        `SELECT COALESCE(NULLIF(referrer_host, ''), 'direct') AS label, COUNT(*) AS value
           FROM scriptshub_events WHERE user_id = ? AND kind = 'download' AND at >= ? AND at <= ?
          GROUP BY label ORDER BY value DESC LIMIT 10`,
      ).bind(this.user, since, Math.floor(now / 1000)).all<{ label: string; value: number }>(),
      this.db.prepare(
        `SELECT COALESCE(NULLIF(ua_family, ''), 'unknown') AS label, COUNT(*) AS value
           FROM scriptshub_events WHERE user_id = ? AND kind = 'download' AND at >= ? AND at <= ?
          GROUP BY label ORDER BY value DESC LIMIT 10`,
      ).bind(this.user, since, Math.floor(now / 1000)).all<{ label: string; value: number }>(),
      this.db.prepare(
        `SELECT COALESCE(NULLIF(device_type, ''), 'unknown') AS label, COUNT(*) AS value
           FROM scriptshub_events WHERE user_id = ? AND kind = 'download' AND at >= ? AND at <= ?
          GROUP BY label ORDER BY value DESC LIMIT 10`,
      ).bind(this.user, since, Math.floor(now / 1000)).all<{ label: string; value: number }>(),
      this.db.prepare(
        `SELECT COALESCE(NULLIF(path, ''), '(unknown)') AS label, COUNT(*) AS value
           FROM scriptshub_events WHERE user_id = ? AND kind <> 'download' AND status IN (403, 404) AND at >= ? AND at <= ?
          GROUP BY path ORDER BY value DESC LIMIT 10`,
      ).bind(this.user, since, Math.floor(now / 1000)).all<{ label: string; value: number }>(),
    ])
    const dailyBuckets = daily.results.map((row) => {
      const dayNumber = Number(row.day_num)
      return {
        day: new Date(dayNumber * 86400 * 1000).toISOString().slice(0, 10),
        downloads: Number(row.downloads ?? 0),
        visitors: Number(row.visitors ?? 0),
        failures: Number(row.failures ?? 0),
      }
    })
    return {
      downloads: Number(totals?.downloads ?? 0),
      uniqueVisitors: Number(totals?.visitors ?? 0),
      daily: dailyBuckets.sort((left, right) => left.day.localeCompare(right.day)),
      topScripts: top.results.map((row) => ({
        id: row.id,
        title: row.title,
        path: row.path,
        fileId: row.file_id,
        fileName: row.file_name ?? '',
        downloads: Number(row.downloads),
        uniqueVisitors: Number(row.visitors),
      })),
      referrers: countRows(referrers.results),
      browsers: countRows(browsers.results),
      devices: countRows(devices.results),
      failures: countRows(failures.results),
    }
  }

  async statsSnippets(since: number): Promise<ScriptStatsResponse['snippets']> {
    const [copies, recent, revisions] = await Promise.all([
      this.db.prepare(
        `SELECT s.id AS id, s.title AS title, COUNT(*) AS copies
           FROM scriptshub_copy_events c
           JOIN scriptshub_snippets s ON s.user_id = c.user_id AND s.id = c.snippet_id
          WHERE c.user_id = ? AND c.at >= ? AND s.deleted_at IS NULL
          GROUP BY s.id ORDER BY copies DESC LIMIT 10`,
      ).bind(this.user, since).all<{ id: string; title: string; copies: number }>(),
      this.db.prepare(
        `SELECT s.id AS id, s.title AS title, s.updated_at AS updated_at,
                (SELECT COUNT(*) FROM scriptshub_revisions r WHERE r.user_id = s.user_id AND r.snippet_id = s.id) AS revision_count
           FROM scriptshub_snippets s
          WHERE s.user_id = ? AND s.deleted_at IS NULL ORDER BY s.updated_at DESC LIMIT 6`,
      ).bind(this.user).all<{ id: string; title: string; updated_at: number; revision_count: number }>(),
      this.db.prepare(`SELECT COUNT(*) AS n FROM scriptshub_revisions r
        JOIN scriptshub_snippets s ON s.user_id = r.user_id AND s.id = r.snippet_id
        WHERE r.user_id = ? AND s.deleted_at IS NULL`)
        .bind(this.user).first<{ n: number }>(),
    ])
    return {
      hotCopies: copies.results.map((row) => ({ id: row.id, title: row.title, copies: Number(row.copies) })),
      recentEdits: recent.results.map((row) => ({
        id: row.id,
        title: row.title,
        updatedAt: row.updated_at,
        revisionCount: Number(row.revision_count),
      })),
      revisions: Number(revisions?.n ?? 0),
    }
  }
}
