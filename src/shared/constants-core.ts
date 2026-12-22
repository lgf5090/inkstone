/** App identity, session timing and shared request limits. */
import { version as packageVersion } from '../../package.json'
export const APP_VERSION = packageVersion

/**
 * The largest settings request the route will read.
 *
 * Spelled here rather than in the worker because two things have to agree on it: the route that refuses a
 * body, and the list ceilings above that were sized so one group can always be written inside it. A test in
 * `./templater-settings.test.ts` builds the worst case and measures it against this number.
 */
export const SETTINGS_REQUEST_BUDGET_BYTES = 16 * 1024

export const GITHUB_REPOSITORY_URL = 'https://github.com/shuaiplus/inkstone'

export const GITHUB_PACKAGE_URL =
  'https://raw.githubusercontent.com/shuaiplus/inkstone/refs/heads/main/package.json'

export const CLIENT_HEADER = 'X-Inkstone-Client'

export const SESSION_COOKIE = '__Host-inkstone_session'

export const LEGACY_SESSION_COOKIE = 'inkstone_session'

export const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000

export const SESSION_RENEW_BEFORE_MS = SESSION_TTL_MS / 2

export const SESSION_ABSOLUTE_MAX_MS = 180 * 24 * 60 * 60 * 1000

/**
 * The three waits the app has, in milliseconds. Each is one job, not one number: what makes a preview
 * feel immediate is far below what makes a keystroke burst cost one query, and both are below what a
 * write should hold before it commits.
 *
 * They exist because the same "wait for the reader to stop typing, then query" idea is written out
 * nine times over at seven different values — 120, 180, 180, 180, 200, 200, 220, 250, 260 — four of
 * them bare numbers at the call site and the rest a constant named in its own panel, with no reason on
 * any of them. One job, seven answers; each owner picked in the dark.
 */
export const DEBOUNCE = {
  /**
   * A burst of keystrokes costs one query. 180 ms is the mode of the values in use today and sits just
   * above the ~170 ms between two keystrokes at ordinary typing speed, so continuous typing coalesces
   * while the result still lands before the reader's next character.
   */
  search: 180,
  /** Repainting a surface from text that is already on the screen: it has to keep up with the caret. */
  render: 90,
  /** Committing a preference the reader set: one intent per write, and the longest wait of the three. */
  persist: 300,
} as const

export const LIMITS = {
  passwordMaxLength: 128,
  sharePasscodeMinLength: 8,
  /** Custom link tails: long enough to read, short enough to fit a QR code at a printable size. */
  shareSlugMinLength: 3,
  shareSlugMaxLength: 64,
  /**
   * A stored `Referer` is kept as origin + path only, and this is the ceiling on that. Browsers send
   * headers far longer than any page a human links to, and the query string is where a token would
   * ride along into an analytics row.
   */
  shareReferrerMaxLength: 500,
  shareUserAgentMaxLength: 512,
  /** One share's own tag list; the organizer's per-user ceiling is the outer bound on the records. */
  shareTagsMaxPerShare: 20,
  shareFoldersMaxPerUser: 500,
  shareTagsMaxPerUser: 1_000,
  shareCollectionsMaxPerUser: 200,
  /**
   * Calendar subscription feeds one to-do account may keep live at once.
   *
   * Each feed is a public address that spends a D1 read per poll and holds its own credential row, so
   * ten is already more addresses than a calendar list can stay readable with. Revoked feeds leave
   * the count; expired ones still count until they are revoked or swept.
   */
  todoFeedsPerAccount: 10,
  /** Rows a visit-log page answers with, and the ceiling on how deep paging may walk. */
  shareVisitsPerPage: 100,
  shareVisitsPageMax: 100,
  shareVisitRetentionDays: 730,
  shareAuditEntriesPerPage: 100,
  titleMaxLength: 512,
  noteLockTitleMaxBytes: 4096,
  // D1 limits an entire row to 2,000,000 bytes; reserve room for note metadata.
  contentMaxBytes: 1_900_000,
  noteMergeSourcesMax: 20,
  folderNameMaxLength: 120,
  tagNameMaxLength: 60,
  /** Upper bound on simultaneously selected tag filters; the sidebar warns past it. */
  tagFilterMax: 12,
  organizerIconMaxLength: 8,
  tagsMaxPerUser: 5_000,
  foldersMaxPerUser: 2_000,
  folderDepthMax: 12,
  attachmentMaxBytes: 25 * 1024 * 1024,
  noteAttachmentEnvelopeOverheadBytes: 32,
  /**
   * The account ceiling when bytes live in R2.
   *
   * Workers KV is a different story and gets its own, smaller number below, so this one is only the
   * default in the sense of "the backend a real deployment binds".
   */
  attachmentQuotaBytes: 10 * 1024 * 1024 * 1024,
  /**
   * KV holds one value per attachment and caps a value at 25 MiB, with a namespace ceiling far below
   * R2's, so promising ten gigabytes here would advertise a limit the backend cannot honour.
   */
  attachmentQuotaBytesKv: 1024 * 1024 * 1024,
  attachmentUploadsPerHour: 100,
  /**
   * A book is one file the reader carries, not an image pasted into a note, so it gets a larger single
   * ceiling and a larger account budget than attachments — and both are still ceilings: a shelf is a
   * reading collection, not a place to mirror a drive.
   */
  readerBookMaxBytes: 40 * 1024 * 1024,
  readerCoverMaxBytes: 2 * 1024 * 1024,
  readerQuotaBytes: 2 * 1024 * 1024 * 1024,
  readerBooksMaxPerUser: 500,
  /**
   * How long a book id may be. A device that has no id from the package mints one out of the reader's own
   * file name, so this is a ceiling on the *name*, and a name longer than it is hashed instead of sliced:
   * a sliced id would come back on the next import as a different book, orphaning its highlights.
   */
  readerIdMaxChars: 200,
  /**
   * How long a deletion record is kept before both ends may forget it. It has to outlast any device
   * that might come back online still holding the deleted row, or that device would re-upload it; a
   * quarter of a year is the compromise between that and an ever-growing sync payload.
   */
  readerTombstoneRetentionMs: 90 * 24 * 60 * 60 * 1000,
  importFilesMax: 500,
  importUploadMaxBytes: 64 * 1024 * 1024,
  importBundleMaxBytes: 32 * 1024 * 1024,
  importArchiveEntriesMax: 2500,
  importArchiveExpandedMaxBytes: 80 * 1024 * 1024,
  versionsPerNote: 50,
  versionsPerNoteMax: 200,
  versionSnapshotIntervalMs: 5 * 60 * 1000,
  notesMaxPerUser: 20_000,
  /**
   * A shared template is a snippet, not a document. Kept under the route's JSON
   * body ceiling so an oversized post is refused with a specific message rather
   * than by the transport limit.
   */
  communityTemplateContentMaxLength: 6 * 1024,
  communityTemplatesMaxPerUser: 100,
  communityTemplatesPerHour: 10,
  communityTemplateUsesPerHour: 120,
  communityTemplatesPageSizeMax: 200,
  backupRunsKept: 50,
  backupTargetsMax: 12,
  changeLogKept: 5000,
  syncBatchSize: 500,
  searchLimit: 50,
  mentionLimit: 50,
  mentionMinChars: 2,
  graphNodeLimitMin: 50,
  graphNodeLimitMax: 600,
  graphNodeLimitDefault: 350,
  graphDepthMin: 1,
  graphDepthMax: 3,
  graphDepthDefault: 1,
  graphTagsMax: 20,
  graphExcludedMax: 200,
  graphColorGroupMax: 5,

  /**
   * The templater trigger and hotkey lists. These are ceilings on *count*, and the reason they exist is a
   * byte budget: the settings screen writes one group in one request, the route refuses a body over
   * {@link SETTINGS_REQUEST_BUDGET_BYTES}, and a list that could outgrow that budget is a switch the reader
   * can set and never save again. Twenty of each is the largest set whose worst case — every id at full
   * width, every pattern written in characters that take three bytes each — still fits the body with room
   * for the rest of the group. An entry past the ceiling is dropped by `mergeSettings`, and the settings
   * screen says how many rows it holds, so the drop is not silent.
   *
   * The plan asked for 100 and 200. That arithmetic does not survive the budget: a hundred patterns of a
   * few hundred bytes each is a settings blob the route cannot be asked to take, so the counts came down
   * rather than the ceiling going up — the budget is the same number every other group writes against.
   */
  templaterFolderTriggersMax: 20,
  templaterFileTriggersMax: 20,
  templaterIgnoredFoldersMax: 20,
  templaterStartupMax: 20,
  templaterHotkeysMax: 20,
  /** One trigger pattern, one key chord, one row id — the three field widths inside those lists. */
  templaterRegexMaxLength: 100,
  templaterComboMaxLength: 40,
  templaterIdMaxLength: 64,

  ftsContentChars: 200_000,
  /** What one note contributes to the client-side search index, in characters. */
  omnisearchDocumentChars: 100_000,
} as const

/**
 * How far ahead "expiring soon" reaches.
 *
 * The list filter, the sidebar count and the dashboard badge all read this one number, because a
 * window that means seven days in one place and fourteen in another makes a share appear in a
 * category its own count says it is not in.
 */
export const EXPIRING_SOON_DAYS = 7

/** Days without a single open before the hub calls a public link stale (SH-70). Zero turns the report off. */
export const SHARE_STALE_DEFAULT_DAYS = 30
