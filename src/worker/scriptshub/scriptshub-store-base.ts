
import type { ScriptBatchInput, ScriptFolder, ScriptFolderInput, ScriptImportEntry, ScriptImportConflict, ScriptImportResult, ScriptListQuery, ScriptListResponse, ScriptPublication, ScriptPublicationCreated, ScriptPublicationInput, ScriptPublicationPatch, ScriptPublicationSummary, ScriptRevisionMeta, ScriptRevisionSnapshot, ScriptRevisionSource, ScriptExportEntry, ScriptSnippetDetail, ScriptSnippetInput, ScriptSnippetSaveInput, ScriptSnippetSummary, ScriptStatsRange, ScriptStatsResponse, ScriptTag, ScriptTagInput, ScriptsHubOverview } from '@shared/scriptshub/types'
import type { ScriptAssetRow } from './scriptshub-store-support'
export abstract class ScriptsHubStoreBase {

  constructor(
    protected readonly db: D1Database,
    protected readonly userId: string,
  ) {}
  abstract get user(): string;
  abstract listFolders(): Promise<ScriptFolder[]>;
  abstract createFolder(input: ScriptFolderInput): Promise<ScriptFolder>;
  abstract updateFolder(id: string, input: Partial<ScriptFolderInput>): Promise<ScriptFolder>;
  abstract deleteFolder(id: string): Promise<void>;
  abstract folderState(id: string): Promise<{ parent_id: string | null; position: number } | null>;
  abstract assertFolder(id: string): Promise<void>;
  abstract siblingFolderNamed(parentId: string | null, name: string, exceptId: string | null): Promise<boolean>;
  abstract folderDescendants(id: string): Promise<string[]>;
  abstract listTags(): Promise<ScriptTag[]>;
  abstract createTag(input: ScriptTagInput): Promise<ScriptTag>;
  abstract updateTag(id: string, input: Partial<ScriptTagInput>): Promise<ScriptTag>;
  abstract deleteTag(id: string): Promise<void>;
  abstract assertTag(id: string): Promise<void>;
  abstract siblingTagNamed(parentId: string | null, name: string, exceptId: string | null): Promise<boolean>;
  abstract tagDescendants(id: string): Promise<string[]>;
  abstract overview(): Promise<ScriptsHubOverview>;
  abstract counts(): Promise<ScriptsHubOverview['counts']>;
  abstract listSnippets(query: ScriptListQuery): Promise<ScriptListResponse>;
  abstract attachListRelations(items: ScriptSnippetSummary[]): Promise<void>;
  abstract getSnippet(id: string): Promise<ScriptSnippetDetail>;
  abstract createSnippet(input: ScriptSnippetInput): Promise<ScriptSnippetDetail>;
  abstract updateSnippet(id: string, patch: Partial<ScriptSnippetInput> & {
    isFavorite?: boolean
    isPinned?: boolean
    isDeprecated?: boolean
  }): Promise<ScriptSnippetDetail>;
  abstract saveSnippet(id: string, input: ScriptSnippetSaveInput, source?: ScriptRevisionSource): Promise<ScriptSnippetDetail>;
  abstract refreshHistorySafety(snippetId: string): Promise<void>;
  abstract pruneRevisions(snippetId: string): Promise<void>;
  abstract deleteSnippet(id: string): Promise<void>;
  abstract restoreSnippet(id: string): Promise<ScriptSnippetDetail>;
  abstract purgeSnippet(id: string): Promise<void>;
  abstract batch(input: ScriptBatchInput): Promise<{ affected: number; skipped: number }>;
  abstract snippetState(id: string): Promise<{ rev: number; row_version: number; deleted_at: number | null; content_safe: number; history_safe: number } | null>;
  abstract latestRevision(snippetId: string): Promise<{ title: string; description: string; files_json: string } | null>;
  abstract saveState(snippetId: string): Promise<{
    title: string
    description: string
    folder_id: string | null
    language: string
    source_url: string
    notes: string
    tags: string[]
  } | null>;
  abstract validTagIds(ids: readonly string[]): Promise<string[]>;
  abstract listRevisions(snippetId: string): Promise<ScriptRevisionMeta[]>;
  abstract readRevision(snippetId: string, version: number): Promise<ScriptRevisionSnapshot>;
  abstract setRevisionProtected(snippetId: string, version: number, isProtected: boolean): Promise<ScriptRevisionMeta>;
  abstract restoreRevision(snippetId: string, version: number): Promise<ScriptSnippetDetail>;
  abstract listPublications(): Promise<ScriptPublication[]>;
  abstract publicationById(id: string): Promise<ScriptPublicationSummary | null>;
  abstract publicationsForSnippet(snippetId: string): Promise<ScriptPublicationSummary[]>;
  abstract publicationsForSnippets(snippetIds: readonly string[]): Promise<ScriptPublicationSummary[]>;
  abstract createPublication(snippetId: string, input: ScriptPublicationInput): Promise<ScriptPublicationCreated>;
  abstract updatePublication(id: string, patch: ScriptPublicationPatch): Promise<ScriptPublicationCreated>;
  abstract rotatePublicationToken(id: string): Promise<{ publication: ScriptPublication; token: string }>;
  abstract deletePublication(id: string): Promise<void>;
  abstract setShortSlug(publicationId: string, slug: string): Promise<void>;
  abstract recordCopy(snippetId: string, fileId: string | null, surface: string): Promise<void>;
  abstract stats(range: ScriptStatsRange, timeZone?: string): Promise<ScriptStatsResponse>;
  abstract statsOverview(now: number): Promise<ScriptStatsResponse['overview']>;
  abstract statsDistribution(since: number, now: number, timeZone: string): Promise<ScriptStatsResponse['distribution']>;
  abstract statsSnippets(since: number): Promise<ScriptStatsResponse['snippets']>;
  abstract listAssets(snippetId: string): Promise<Array<Omit<ScriptAssetRow, 'r2_key'>>>;
  abstract assetRow(id: string): Promise<ScriptAssetRow | null>;
  abstract createAsset(input: {
    snippetId: string
    id: string
    fileName: string
    contentType: string
    byteSize: number
    r2Key: string
  }): Promise<void>;
  abstract deleteAsset(id: string): Promise<ScriptAssetRow | null>;
  abstract assetKeysForSnippet(snippetId: string): Promise<string[]>;
  abstract importEntries(entries: readonly ScriptImportEntry[], conflict: ScriptImportConflict, folderId: string | null): Promise<ScriptImportResult>;
  abstract exportEntries(): Promise<ScriptExportEntry[]>;
}
