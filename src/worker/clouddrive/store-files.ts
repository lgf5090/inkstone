/**
 * Public D1 entry for CloudDrive file mutations and lifecycle operations.
 *
 * Read-only listings live in `store-files-list`; tag assignments live in `store-files-tags`. They are
 * re-exported here so routes keep one stable module boundary without mixing unrelated SQL duties.
 */
export {
  albumEntries,
  folderSize,
  listFolder,
  recentEntries,
  searchAllMountEntries,
  searchEntries,
  type AlbumGroup,
  type AlbumKind,
  type ListOptions,
  type ListResult,
  type SearchOptions,
  type SearchResult,
} from './store-files-list'

export {
  countVisibleTags,
  listTagAssignments,
  removeTag,
  tagsOf,
  upsertTag,
  type CloudDriveTagAssignment,
} from './store-files-tags'

export {
  folderHiddenPatterns,
  getFileById,
  rowsByIds,
  rowsByPaths,
} from './store-files-support'

export {
  createFile,
  createFolder,
  markViewed,
  renameEntry,
  setEntryFlags,
  type CreateEntryResult,
  type EntryFlags,
  type RenameResult,
} from './store-files-write'

export {
  listTrash,
  purgeAllTrash,
  purgeTrashEntries,
  restoreEntries,
  storageKeyReferenced,
  trashEntries,
  type CloudDriveTrashRow,
  type RestoreResult,
} from './store-files-trash'

export {
  copyEntries,
  moveEntries,
  type TransferConflict,
  type TransferResult,
} from './store-files-transfer'
