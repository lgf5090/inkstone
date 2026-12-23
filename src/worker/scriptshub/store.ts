import type { ScriptAsset, ScriptBatchInput, ScriptExportEntry, ScriptFolder, ScriptFolderInput, ScriptImportConflict, ScriptImportEntry, ScriptImportResult, ScriptListQuery, ScriptListResponse, ScriptPublication, ScriptPublicationCreated, ScriptPublicationInput, ScriptPublicationPatch, ScriptPublicationSummary, ScriptRevisionMeta, ScriptRevisionSnapshot, ScriptRevisionSource, ScriptSnippetDetail, ScriptSnippetInput, ScriptSnippetPatch, ScriptSnippetSaveInput, ScriptSnippetSummary, ScriptStatsRange, ScriptStatsResponse, ScriptTag, ScriptTagInput, ScriptsHubOverview } from '@shared/scriptshub/types'
import { sha256Hex, timingSafeEqual } from '../lib/encoding'
import type { ScriptAssetRow } from './scriptshub-store-support'
import { ScriptsHubFoldersRepository } from './scriptshub-store-folders'
import { ScriptsHubSnippetsRepository } from './scriptshub-store-snippets'
import { ScriptsHubPublishingRepository } from './scriptshub-store-publishing'
import { ScriptsHubAssetsRepository } from './scriptshub-store-assets'

export * from './scriptshub-store-support'
export * from './scriptshub-revision-helpers'

/** Facade over independent domain repositories; each repository owns its queries and takes collaborators explicitly. */
export class ScriptsHubStore {
  private readonly folders: ScriptsHubFoldersRepository
  private readonly snippets: ScriptsHubSnippetsRepository
  private readonly publishing: ScriptsHubPublishingRepository
  private readonly assets: ScriptsHubAssetsRepository

  constructor(db: D1Database, private readonly userId: string) {
    this.folders = new ScriptsHubFoldersRepository(db, userId)
    this.snippets = new ScriptsHubSnippetsRepository(db, userId, this.folders)
    this.publishing = new ScriptsHubPublishingRepository(db, userId, this.snippets)
    this.assets = new ScriptsHubAssetsRepository(db, userId, this.folders, this.snippets)
  }

  get user(): string {
    return this.userId
  }

  /** The publication route's own token check, isolated so the public route cannot borrow a session. */
  static async tokenMatches(token: string, hash: string | null): Promise<boolean> {
    if (!hash) return false
    return timingSafeEqual(await sha256Hex(token), hash)
  }

  listFolders(): Promise<ScriptFolder[]> { return this.folders.listFolders() }
  createFolder(input: ScriptFolderInput): Promise<ScriptFolder> { return this.folders.createFolder(input) }
  updateFolder(id: string, input: Partial<ScriptFolderInput>): Promise<ScriptFolder> { return this.folders.updateFolder(id, input) }
  reorderFolders(parentId: string | null, ids: readonly string[]): Promise<void> { return this.folders.reorderFolders(parentId, ids) }
  deleteFolder(id: string): Promise<void> { return this.folders.deleteFolder(id) }
  folderState(id: string): Promise<{ parent_id: string | null; position: number; name: string } | null> { return this.folders.folderState(id) }
  assertFolder(id: string): Promise<void> { return this.folders.assertFolder(id) }
  siblingFolderNamed(parentId: string | null, name: string, exceptId: string | null): Promise<boolean> { return this.folders.siblingFolderNamed(parentId, name, exceptId) }
  folderDescendants(id: string): Promise<string[]> { return this.folders.folderDescendants(id) }

  listTags(): Promise<ScriptTag[]> { return this.folders.listTags() }
  createTag(input: ScriptTagInput): Promise<ScriptTag> { return this.folders.createTag(input) }
  updateTag(id: string, input: Partial<ScriptTagInput>): Promise<ScriptTag> { return this.folders.updateTag(id, input) }
  deleteTag(id: string): Promise<void> { return this.folders.deleteTag(id) }
  assertTag(id: string): Promise<void> { return this.folders.assertTag(id) }
  siblingTagNamed(parentId: string | null, name: string, exceptId: string | null): Promise<boolean> { return this.folders.siblingTagNamed(parentId, name, exceptId) }
  tagDescendants(id: string): Promise<string[]> { return this.folders.tagDescendants(id) }
  overview(): Promise<ScriptsHubOverview> { return this.folders.overview() }
  counts(): Promise<ScriptsHubOverview['counts']> { return this.folders.counts() }

  listSnippets(query: ScriptListQuery): Promise<ScriptListResponse> { return this.snippets.listSnippets(query) }
  attachListRelations(items: ScriptSnippetSummary[]): Promise<void> { return this.snippets.attachListRelations(items) }
  getSnippet(id: string): Promise<ScriptSnippetDetail> { return this.snippets.getSnippet(id) }
  createSnippet(input: ScriptSnippetInput): Promise<ScriptSnippetDetail> { return this.snippets.createSnippet(input) }
  updateSnippet(id: string, patch: ScriptSnippetPatch): Promise<ScriptSnippetDetail> { return this.snippets.updateSnippet(id, patch) }
  saveSnippet(id: string, input: ScriptSnippetSaveInput, source?: ScriptRevisionSource): Promise<ScriptSnippetDetail> { return this.snippets.saveSnippet(id, input, source) }
  refreshHistorySafety(snippetId: string): Promise<void> { return this.snippets.refreshHistorySafety(snippetId) }
  pruneRevisions(snippetId: string): Promise<void> { return this.snippets.pruneRevisions(snippetId) }
  deleteSnippet(id: string): Promise<void> { return this.snippets.deleteSnippet(id) }
  restoreSnippet(id: string): Promise<ScriptSnippetDetail> { return this.snippets.restoreSnippet(id) }
  purgeSnippet(id: string): Promise<void> { return this.snippets.purgeSnippet(id) }
  purgeTrash(): Promise<number> { return this.snippets.purgeTrash() }
  batch(input: ScriptBatchInput): Promise<{ affected: number; skipped: number }> { return this.snippets.batch(input) }
  snippetState(id: string): Promise<{ rev: number; row_version: number; deleted_at: number | null; content_safe: number; history_safe: number } | null> { return this.snippets.snippetState(id) }
  latestRevision(snippetId: string): Promise<{ title: string; description: string; files_json: string } | null> { return this.snippets.latestRevision(snippetId) }
  saveState(snippetId: string): Promise<{ title: string; description: string; folder_id: string | null; language: string; source_url: string; notes: string; tags: string[] } | null> { return this.snippets.saveState(snippetId) }
  validTagIds(ids: readonly string[]): Promise<string[]> { return this.snippets.validTagIds(ids) }

  listRevisions(snippetId: string): Promise<ScriptRevisionMeta[]> { return this.publishing.listRevisions(snippetId) }
  readRevision(snippetId: string, version: number): Promise<ScriptRevisionSnapshot> { return this.publishing.readRevision(snippetId, version) }
  setRevisionProtected(snippetId: string, version: number, isProtected: boolean): Promise<ScriptRevisionMeta> { return this.publishing.setRevisionProtected(snippetId, version, isProtected) }
  restoreRevision(snippetId: string, version: number): Promise<ScriptSnippetDetail> { return this.publishing.restoreRevision(snippetId, version) }

  listPublications(): Promise<ScriptPublication[]> { return this.publishing.listPublications() }
  publicationById(id: string): Promise<ScriptPublicationSummary | null> { return this.publishing.publicationById(id) }
  publicationsForSnippet(snippetId: string): Promise<ScriptPublicationSummary[]> { return this.publishing.publicationsForSnippet(snippetId) }
  publicationsForSnippets(snippetIds: readonly string[]): Promise<ScriptPublicationSummary[]> { return this.publishing.publicationsForSnippets(snippetIds) }
  publicationsForTrash(): Promise<ScriptPublicationSummary[]> { return this.publishing.publicationsForTrash() }
  createPublication(snippetId: string, input: ScriptPublicationInput): Promise<ScriptPublicationCreated> { return this.publishing.createPublication(snippetId, input) }
  updatePublication(id: string, patch: ScriptPublicationPatch): Promise<ScriptPublicationCreated> { return this.publishing.updatePublication(id, patch) }
  rotatePublicationToken(id: string): Promise<{ publication: ScriptPublication; token: string }> { return this.publishing.rotatePublicationToken(id) }
  deletePublication(id: string): Promise<void> { return this.publishing.deletePublication(id) }
  setShortSlug(publicationId: string, slug: string | null): Promise<void> { return this.publishing.setShortSlug(publicationId, slug) }
  recordCopy(snippetId: string, fileId: string | null, surface: string): Promise<void> { return this.publishing.recordCopy(snippetId, fileId, surface) }

  stats(range: ScriptStatsRange, timeZone?: string): Promise<ScriptStatsResponse> { return this.publishing.stats(range, timeZone) }
  statsOverview(now: number): Promise<ScriptStatsResponse['overview']> { return this.publishing.statsOverview(now) }
  statsDistribution(since: number, now: number, timeZone: string): Promise<ScriptStatsResponse['distribution']> { return this.publishing.statsDistribution(since, now, timeZone) }
  statsSnippets(since: number): Promise<ScriptStatsResponse['snippets']> { return this.publishing.statsSnippets(since) }

  listAssets(snippetId: string): Promise<ScriptAsset[]> { return this.assets.listAssets(snippetId) }
  assetRow(id: string): Promise<ScriptAssetRow | null> { return this.assets.assetRow(id) }
  createAsset(input: { snippetId: string; id: string; fileName: string; contentType: string; byteSize: number; r2Key: string }): Promise<void> { return this.assets.createAsset(input) }
  deleteAsset(id: string): Promise<ScriptAssetRow | null> { return this.assets.deleteAsset(id) }
  assetKeysForSnippet(snippetId: string): Promise<string[]> { return this.assets.assetKeysForSnippet(snippetId) }
  trashAssetKeys(): Promise<string[]> { return this.assets.trashAssetKeys() }
  importEntries(entries: readonly ScriptImportEntry[], conflict: ScriptImportConflict, folderId: string | null): Promise<ScriptImportResult> { return this.assets.importEntries(entries, conflict, folderId) }
  exportEntries(ids?: readonly string[]): Promise<ScriptExportEntry[]> { return this.assets.exportEntries(ids) }
}