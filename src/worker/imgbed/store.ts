/**
 * Public D1 entry for the image bed.
 *
 * The store is split by domain into support, file mutations, listing queries, statistics and admin
 * summaries; routes and assistant tools keep importing from this single stable module boundary.
 */
export {
  fileExists,
  findActiveFileBySha256,
  getFile,
  getFileRow,
  getFilesByIds,
  getFileTags,
  getSecretRow,
  getSettingsGroup,
  listFilesForBackup,
  rowToFile,
  saveSecretRow,
  saveSettingsGroup,
  tagsByFile,
  type FileRow,
  type FileScope,
} from './imgbed-store-support'

export {
  addFileTags,
  autocompleteTags,
  deleteFileRow,
  deleteFileRows,
  expiredTrashFiles,
  insertFile,
  recordFileAccess,
  removeFileTags,
  restoreFileState,
  restoreTrashFiles,
  setFileTags,
  softDeleteFiles,
  updateFileMetadata,
  type InsertFileInput,
} from './imgbed-store-files'

export { listFiles } from './imgbed-store-query'

export {
  addLibraryStatuses,
  getStats,
  randomFile,
  type ImgbedPopularFile,
  type ImgbedStats,
} from './imgbed-store-stats'

export {
  allDirectories,
  customerRows,
  deleteUploadParts,
  filesByIp,
  getChannelUsage,
  getSidebarData,
  listUploadParts,
  renameFileRow,
  replaceFileTags,
  setFileFlags,
  upsertUploadPart,
  type ChannelUsageRow,
  type ImgbedSidebarData,
  type ImgbedUploadPartRow,
} from './imgbed-store-admin'
