/**
 * Public D1 entry for saved GitHub repos, gists, collections, tags and exports.
 *
 * Domain modules own one aggregate each while this module keeps the original import contract stable.
 */
export {
  collectDescendantTagIds,
  findMissingGistTagIds,
  findMissingRepoIds,
  findMissingTagIds,
  unbindIdsStatement,
  type CollectionUpsert,
  type ExportInsert,
  type ExportRecord,
  type GistUpsert,
  type RepoUpsert,
  type TagUpsert,
} from './github-store-support'

export {
  countGistTags,
  countTags,
  deleteGistTags,
  deleteTags,
  findGistTag,
  findTag,
  listGistTags,
  listTags,
  upsertGistTag,
  upsertTag,
} from './github-store-tags'

export {
  batchUpsertRepos,
  countCollections,
  countRepos,
  deleteCollection,
  deleteRepo,
  findCollection,
  findRepo,
  listCollections,
  listGistSummariesPage,
  listRepos,
  listReposPage,
  type KeysetPage,
  unbindReposFromCollections,
  unbindRepoTags,
  upsertCollection,
  upsertRepo,
} from './github-store-repos'

export {
  countGists,
  deleteGist,
  findGist,
  listGistSummaries,
  listGists,
  patchGist,
  searchGistIds,
  toGistSummary,
  upsertGist,
} from './github-store-gists'

export {
  batchUpdateGists,
  batchUpdateRepos,
  deleteGists,
  deleteRepos,
  unbindGistTags,
} from './github-store-batch'

export {
  deleteExport,
  findExport,
  insertExport,
  listExpiredExports,
  listExports,
} from './github-store-exports'
