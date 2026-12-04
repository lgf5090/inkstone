import type {
  AccentName,
  CodeFormatKeywordCase,
  DraggerBlockStyle,  DraggerColorMode,
  DraggerGutterSide,
  DraggerHandleIcon,
  DraggerHandleVisibility,
  DraggerMenuOrders,
  DraggerMenuRootItemId,
  DraggerSelectionStyle,
  DurationFormatName,
  EmojiInsertFormat,
  LinkEditorAliasMode,
  LinkEditorModifier,
  LinkEditorTrigger,
  PasteLinkNothing,
  OutlinerCursorStick,
  OutlinerGuideClick,
  PropertyColorChoice,
  PropertyFormatChoice,
  PropertyProgressChoice,
  RssSavedView,
  SavedDataviewQuery,
  SavedNoteSearch,
  SavedTodoFilter,
  SidebarTab,
  SkinTone,
  TaskStatusSetting,
  TasksSettings,
  TemplaterFileTrigger,
  TemplaterFolderTrigger,
  TemplaterHotkey,
  TemplaterSettings,
  TodoFocusSettings,
  TodoSettings,
  TodoTemplate,
  TodoWorkdaySettings,
  UserSettings,
  ViewKind,
} from './types'
import { COVER_POSITIONS, COVER_SHAPES } from './property-decorations'
import { isRemindOffset } from './todos/reminders'
import { TASK_PRIORITIES } from './assistant'
import { DEFAULT_LINTER_SETTINGS, normalizeLinterSettings } from './linter'
import { DEFAULT_READING_SPEED_WPM } from './markdown-utils'
import { ProjectPersonalViewFieldsSchema } from './project/validation'
import type { ProjectViewFields } from './project/model'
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

/**
 * Cover image types the shelf is willing to keep in the cloud, and the extension each gets in the R2 key.
 *
 * One list on both sides: the route refuses anything else, and the device does not offer it. A comic's
 * first frame can be a GIF or an AVIF, and those stay on the device rather than being silently re-labelled.
 */
export const READER_COVER_TYPES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
}

export const ACCENTS: { name: AccentName; swatch: string; foreground: string }[] = [
  { name: 'cinnabar', swatch: 'oklch(58% 0.15 31)', foreground: 'white' },
  { name: 'indigo', swatch: 'oklch(62% 0.16 252)', foreground: 'white' },
  { name: 'celadon', swatch: 'oklch(66% 0.13 150)', foreground: 'oklch(16% 0.008 265)' },
  { name: 'amber', swatch: 'oklch(76% 0.15 95)', foreground: 'oklch(16% 0.008 265)' },
  { name: 'terracotta', swatch: 'oklch(68% 0.1 205)', foreground: 'oklch(16% 0.008 265)' },
  { name: 'wisteria', swatch: 'oklch(62% 0.16 300)', foreground: 'white' },
  { name: 'graphite', swatch: 'oklch(55% 0.035 250)', foreground: 'white' },
  // The swatch a reader paints themselves; empty until they pick one, which is why it is last.
  { name: 'custom', swatch: '', foreground: 'white' },
]

export const PROSE_WIDTH_CH: Record<string, string> = {
  narrow: '58ch',
  normal: '72ch',
  wide: '88ch',
  full: '100%',
}

export const VIEW_KINDS: ViewKind[] = ['all', 'recent', 'starred', 'pinned', 'unfiled', 'untagged', 'archived', 'trash', 'folder', 'tag']

export const SIDEBAR_TABS: SidebarTab[] = ['library', 'tags', 'recent', 'graph', 'backlinks', 'outlinks', 'history']

/**
 * The template inserted at the top of a new note. Keep the placeholders ASCII:
 * they are filled in at creation time with the note title and the current
 * date and time. The first line must be `---`, since a leading blank line would
 * stop the front matter from parsing at all.
 */
export const DEFAULT_NEW_NOTE_TEMPLATE = `---
title: {{title}}
createdAt: {{createdAt}}
tags: []
aliases:
  - ''
---

`

/**
 * Ceiling the server applies to the stored template. The settings editor caps
 * input at the same number so what a reader sees in the preview is what the
 * account keeps.
 */
export const NEW_NOTE_TEMPLATE_MAX_LENGTH = 4096

/**
 * The focus settings as they stand for an account that never touched them.
 *
 * Spelled out here rather than left to the overlay: these are the documented defaults the merge falls
 * back to, the numbers the settings fields offer, and the values a test names when it checks that an
 * impossible input degraded to something legal. `sound` starts silent — see D9: the cues are
 * synthesised when the overlay plays them, and a reader who has not asked for sound gets none.
 */
export const DEFAULT_TODO_FOCUS: TodoFocusSettings = {
  enabled: true,
  strategy: 'countdown',
  defaultMinutes: 25,
  pomodoro: { work: 25, short: 5, long: 15, every: 4 },
  flowtime: { breakEnabled: false, breakPercentage: 20 },
  pauseTrackingDuringBreak: true,
  sound: 'off',
}

/**
 * The finish-day settings an account starts with.
 *
 * No daily estimate is stored for a reader who has not named one: the page reads `null` as "no plan to
 * compare against" rather than as a zero-length day, which would report every task as over budget.
 */
export const DEFAULT_TODO_WORKDAY: TodoWorkdaySettings = {
  dailyEstimateMinutes: null,
  finishDayEnabled: true,
}

export const DEFAULT_SETTINGS: UserSettings = {
  linter: {
    ...DEFAULT_LINTER_SETTINGS,
    ruleConfigs: {},
    commonStyles: { ...DEFAULT_LINTER_SETTINGS.commonStyles },
  },
  appearance: {
    language: 'zh-CN',
    theme: 'system',
    accent: 'cinnabar',
    accentColor: '',
    background: 'paper',
    density: 'comfortable',
    proseFont: 'sans',
    proseSize: 16,
    proseWidth: 'normal',
    proseLineHeight: 1.65,
  },
  editor: {
    fontSize: 15,
    fontFamily: 'mono',
    lineNumbers: false,
    typewriter: false,
    focusMode: false,
    spellcheck: false,
    showToolbar: true,
    livePreview: true,
    tabSize: 2,
    autoSaveDelay: 500,
    codeFormatKeywordCase: 'upper',
    emojiToolbarButton: true,
    emojiInsertFormat: 'native',
    emojiSkinTone: 0,
    linkEditor: true,
    linkEditorTrigger: 'click',
    linkEditorModifier: 'none',
    linkEditorSuggest: true,
    linkEditorValidate: true,
    linkEditorSyncAlias: true,
    linkEditorAliasMode: 'heading',
    linkEditorAliasSeparator: ' › ',
    linkEditorKeepsText: true,
    linkEditorEmbedToggle: true,
    linkEditorPadNew: true,
    linkEditorQuickSelect: false,
    pasteLink: true,
    pasteLinkReverse: true,
    pasteLinkNothing: 'plain',
    pasteLinkImageEmbed: true,
    pasteLinkBareAddress: true,
    pasteLinkInternalNote: true,
    pasteLinkRetarget: true,
    outliner: true,
    outlinerEnter: true,
    outlinerShiftEnter: true,
    outlinerTab: true,
    outlinerCursor: 'bullet-and-checkbox',
    outlinerSelectAll: true,
    outlinerMoveKeys: true,
    outlinerFoldKeys: true,
    outlinerGuides: true,
    outlinerGuideClick: 'fold',
    outlinerDrag: true,
    dragger: true,
    draggerHandles: 'hover',
    draggerHandleIcon: 'grip-dots',
    draggerHandleGlyph: '⠿',
    draggerHandleSize: 20,
    draggerHandleOffset: 0,
    draggerHandleSide: 'left',
    draggerHandleColorMode: 'theme',
    draggerHandleColor: '#8a8a8a',
    draggerIndicatorColorMode: 'theme',
    draggerIndicatorColor: '#7a7a7a',
    draggerMultiSelect: true,
    draggerMultiSelectMs: 700,
    draggerMobileArmMs: 200,
    draggerAutoScroll: true,
    draggerAutoScrollEdge: 60,
    draggerAutoScrollSpeed: 12,
    draggerHighlight: true,
    draggerSelectionStyle: 'subtle',
    draggerMobileTextDrag: true,
    draggerExitDragModeAfterDrop: true,
    draggerDragModeButton: true,
    draggerMoveKeys: true,
    draggerMenuOrders: {
      root: ['paragraph', 'heading', 'list', 'quote', 'callout', 'code-block', 'math-block', 'custom'],
      heading: ['heading-1', 'heading-2', 'heading-3', 'heading-4', 'heading-5', 'heading-6'],
      list: ['list-unordered', 'list-ordered', 'list-task'],
      callout: ['callout-note', 'callout-tip', 'callout-warning'],
      custom: [],
    },
    draggerBlockStyles: [],
  },
  preview: {
    layout: 'live',
    syncScroll: true,
    showToc: true,
    outlineMode: 'sidebar',
    outlineDefaultLevel: 6,
    outlineShowProgress: true,
    outlineAutoExpand: 'off',
    outlineTooltipSide: 'left',
    outlineTruncateLength: 0,
    outlineMarkdownLabels: false,
    outlineHoverPeek: false,
    outlineTextDirection: 'system',
    outlineShowReadingTime: true,
    outlineReadingSpeed: DEFAULT_READING_SPEED_WPM,
    outlineDragEdits: false,
    outlineKeepSearch: false,
    outlineLocateByCursor: false,
    contextMenu: true,
    contextMenuToolbar: true,
    contextMenuSearch: true,
    math: true,
    mermaid: true,
    chart: true,
    emojiShortcodes: true,
    codeBlockCollapse: true,
    codeBlockCollapseLines: 24,
    remoteImages: 'click',
    codeFormatButton: true,
    jsonView: 'source',
    jsonFold: 2,
    jsonEditable: true,
    jsonTolerant: true,
    tableBubbleMenu: true,
    mediaToolbar: true,
    mediaAutoBundle: false,
    mediaAutoBundleWrap: false,
    linkHover: true,
    linkHoverLinks: true,
    linkHoverDelayMs: 320,
    linkPreviewLength: 4000,
    pinnedWindowSize: 'medium',
    pinnedWindowWidth: 460,
    pinnedWindowHeight: 520,
    presentationSlideList: true,
    presentationChartAnimation: true,
    presentationAutoHideChrome: true,
  },
  properties: {
    enabled: true,
    showBanner: true,
    showCover: true,
    showIcon: true,
    bannerProperty: 'banner',
    iconProperty: 'icon',
    coverProperties: ['cover'],
    coverShapeProperty: 'cover_shape',
    coverPositionProperty: 'cover_position',
    bannerPositionProperty: 'banner_position',
    coverShape: 'initial',
    coverPosition: 'left',
    coverWidth: 200,
    coverWidth2: 250,
    coverWidth3: 300,
    coverMaxHeight: 500,
    bannerHeight: 150,
    bannerFade: true,
    bannerPosition: 50,
    iconSize: 70,
    iconInline: false,
    coloredValues: true,
    hideHeader: false,
    hideAddButton: false,
    hideWholeBlockWhenEmpty: false,
    revealHidden: false,
    hidden: [],
    hiddenWhenEmpty: [],
    hideAllEmpty: false,
    colors: {},
    useCustomDateFormats: false,
    dateFormat: '',
    dateTimeFormat: '',
    relativeDateColors: false,
    datePastColor: null,
    datePresentColor: null,
    dateFutureColor: null,
    progress: {},
    formats: {},
    selectOptions: {},
    quickSearchKey: 'ctrl',
  },
  backup: {
    schedule: 'sixHourly',
    retentionCount: 0,
  },
  emailBackup: {
    enabled: true,
    includeAttachments: false,
  },
  sync: {
    realtime: true,
    pollIntervalMs: 15_000,
  },
  notes: {
    todoTag: '',
    newNoteTemplate: DEFAULT_NEW_NOTE_TEMPLATE,
    syncTitleToFrontMatter: true,
    syncFrontMatterTitle: true,
    lockTimeoutMinutes: 5,
    versionRetentionCount: LIMITS.versionsPerNote,
    offlineNoteIds: [],
  },
  search: {
    enabled: true,
    useCache: true,
    ribbonButton: true,
    showExcerpt: true,
    plainExcerpt: true,
    renderLineReturnInExcerpts: true,
    showCreateButton: false,
    showPreviousQueryResults: true,
    maxEmbeds: 5,
    maxResults: 50,
    fuzziness: '1',
    simpleSearch: false,
    ignoreDiacritics: true,
    splitCamelCase: false,
    cjkBigrams: true,
    pinyinSearch: true,
    recencyBoost: 'disabled',
    weightTitle: 10,
    weightFolder: 7,
    weightH1: 6,
    weightH2: 5,
    weightH3: 4,
    weightTags: 2,
    weightCustomProperties: [],
    downrankedFolders: [],
    hideArchived: false,
    displayTitleProperty: '',
    maxIndexedNotes: 3000,
    maxContentChars: 100000,
    pdfOcrEnabled: false,
    indexStorageMb: 64,
    savedSearches: [],
  },
  dataview: {
    enabled: true,
    inlineQueries: true,
    inlineFields: true,
    jsBlocks: false,
    renderNullAs: '',
    dateFormat: 'yyyy-MM-dd',
    datetimeFormat: 'yyyy-MM-dd HH:mm',
    durationFormat: 'long',
    maxRows: 200,
    bodyLimit: 500,
    includeArchived: false,
    showErrorDetails: true,
    liveRefresh: true,
    taskCompletionTracking: false,
    taskCompletionUseEmojiShorthand: false,
    taskCompletionText: 'completion',
    taskCompletionDateFormat: 'yyyy-MM-dd',
    recursiveSubTaskCompletion: false,
    tableIdColumnName: 'File',
    tableGroupColumnName: 'Group',
    maxRecursiveRenderDepth: 4,
    showResultCount: false,
    warnOnEmptyResult: true,
    inlineJsQueries: false,
    inlineJsQueryPrefix: '$=',
    inlineQueriesInCodeblocks: false,
    prettyInlineFieldsLivePreview: true,
    allowHtmlInExports: false,
    savedQueries: [],
  },
  tasks: {
    statuses: [],
    setCancelledDate: true,
    setCreatedDate: false,
    recurrenceOnNextLine: false,
    globalFilter: '',
    defaultHiddenFields: [],
    autoSuggestMinMatch: 0,
    autoSuggestMaxItems: 6,
  },
  rss: {
    refreshIntervalMinutes: 0,
    defaultFilter: 'all',
    markReadOnOpen: true,
    images: 'relay',
    showThumbnails: true,
    readingFont: 'serif',
    fontSize: 17,
    lineHeight: 1.8,
    columnWidth: 36,
    sortOrder: 'newest',
    density: 'comfortable',
    readingTheme: 'auto',
    listWidth: 320,
    customFont: '',
    markReadOnScroll: false,
    keyboardShortcuts: true,
    articleFolder: 'RSS',
    dailyNoteTitle: 'YYYY-MM-DD',
    aiEnabled: false,
    aiLanguage: 'interface',
    savedViews: [],
  },
  templater: {
    syntaxHighlighting: true,
    syntaxHighlightingMobile: false,
    autoJumpToCursor: false,
    jumpToContentAfterCreate: false,
    intellisenseRender: '1',
    fileCreationMode: 'none',
    folderTemplates: [],
    fileTemplates: [],
    ignoreFoldersOnCreation: [],
    startupTemplates: [],
    templateHotkeys: [],
    userScriptsFolderId: null,
    communityScriptPolicy: 'readonly',
    webRequestsEnabled: false,
  },
  todo: {
    defaultRemind: null,
    dailyGoal: null,
    weeklyGoal: null,
    savedFilters: [],
    singleKeyShortcuts: true,
    templates: [],
    focus: DEFAULT_TODO_FOCUS,
    workday: DEFAULT_TODO_WORKDAY,
  },
  project: {
    pinnedBoards: [],
    starredBoards: [],
    notifications: {},
    personalViews: {},
    capacityMinutesPerWeek: 2400,
  },
}

/** The choices the templater section offers, spelled once so the merge and the panel cannot drift. */
export const TEMPLATER_FILE_CREATION_MODES = ['none', 'folder', 'regex'] as const
export const TEMPLATER_INTELLISENSE_RENDER = ['0', '1', '2', '3', '4'] as const
export const TEMPLATER_SCRIPT_POLICIES = ['readonly', 'trusted'] as const

/** The choices the RSS panel offers, spelled once so the merge and the panel cannot drift. */
export const RSS_IMAGE_MODES = ['relay', 'direct', 'off'] as const
export const RSS_READING_FONTS = ['ui', 'serif', 'sans', 'songti', 'kaiti', 'fangsong', 'mono', 'custom'] as const
export const RSS_LIST_DENSITIES = ['comfortable', 'compact'] as const
export const RSS_READING_THEMES = ['auto', 'light', 'paper', 'sage', 'mist', 'dark', 'black'] as const
export const RSS_SORT_ORDERS = ['newest', 'oldest', 'source'] as const
export const RSS_LIST_WIDTH_RANGE = [220, 520] as const
export const RSS_DEFAULT_FILTERS = ['all', 'unread', 'starred'] as const
export const RSS_AI_LANGUAGES = ['source', 'interface'] as const
export const RSS_COLUMN_WIDTHS = [28, 36, 44] as const
export const RSS_FONT_SIZE_RANGE = [14, 32] as const
export const RSS_LINE_HEIGHT_RANGE = [1.4, 2.4] as const
export const RSS_REFRESH_INTERVALS = [0, 5, 15, 30, 60, 240, 720] as const

export const TODO_TAG_LIST_MAX = 8

/**
 * The saved filter lines one account may keep.
 *
 * A saved filter is a shortcut to a screen the reader already has; a few dozen is more than a sidebar
 * can show without becoming a second list of views. The name and line ceilings are the settings
 * blob's own budget, and match the lengths the settings row's fields accept.
 */
export const TODO_SAVED_FILTER_MAX = 30
export const TODO_SAVED_FILTER_NAME_MAX = 60
export const TODO_SAVED_FILTER_QUERY_MAX = 200
export const NOTE_SAVED_SEARCH_MAX = 20
export const NOTE_SAVED_SEARCH_NAME_MAX = 60
export const NOTE_SAVED_SEARCH_QUERY_MAX = 200
export const OFFLINE_NOTES_MAX = 200
export const NOTE_WEBHOOK_EVENTS = ['note.created', 'note.updated', 'note.deleted', 'rss.article.new'] as const

/**
 * The task templates one account may keep, and how much of a task one may carry.
 *
 * A template is a shape, not an archive: twenty is more than a menu can offer without becoming a second
 * task list. The title and note ceilings are the task's own (`TITLE_MAX` / `DESCRIPTION_MAX` on the
 * route), repeated here because the settings blob is written by a different door and has to hold the
 * same line. Tags and steps keep the task's own counts for the same reason.
 */
export const TODO_TEMPLATE_MAX = 20
export const TODO_TEMPLATE_NAME_MAX = 60
export const TODO_TEMPLATE_TITLE_MAX = 300
export const TODO_TEMPLATE_DESCRIPTION_MAX = 2_000
export const TODO_TEMPLATE_STEP_MAX = 50
export const TODO_TEMPLATE_TAG_MAX = 8

/**
 * The range a daily or weekly goal may name, in whole tasks.
 *
 * A goal is a nudge rather than a workload plan, and a three-digit ceiling is already more finished
 * tasks than one day or week holds for a person. It is also the field's own `min`/`max`, so the
 * number the reader types and the number the merge keeps share one edge.
 */
export const TODO_GOAL_RANGE = [0, 999] as const

/**
 * How a focus session is measured.
 *
 * `countdown` runs one fixed block, `pomodoro` cycles work against short and long breaks, `flowtime`
 * runs until the reader stops and only then suggests a break. The overlay is the only thing that reads
 * this, and it dispatches on exactly these three ids.
 */
export const TODO_FOCUS_STRATEGIES = ['countdown', 'pomodoro', 'flowtime'] as const
/**
 * What a focus session says out loud. D9: every cue behind these is synthesised by WebAudio, so no
 * asset and no download sits behind any of them, and `'off'` is the default for shared rooms.
 */
export const TODO_FOCUS_SOUNDS = ['off', 'tick', 'chime', 'both'] as const

/**
 * The shortest and longest focus block the settings will hold, in whole minutes.
 *
 * One minute is the smallest thing a timer can meaningfully show and four hours is longer than a
 * session a reader should be nudged to sit through; both edges are also the field's own `min`/`max`,
 * so the number typed and the number kept share one edge. The same range bounds each pomodoro length.
 */
export const TODO_FOCUS_MINUTES_RANGE = [1, 240] as const

/** How many work rounds make a long break. Past a dozen the cycle is too loose to be a rhythm. */
export const TODO_POMODORO_EVERY_RANGE = [1, 12] as const

/**
 * How much of the work just done flowtime suggests a break for, as a percentage.
 *
 * Held to whole percents because the suggestion is a nudge, not an alarm, and 100 means the break is
 * only ever due after a full block.
 */
export const TODO_FLOWTIME_BREAK_PERCENT_RANGE = [1, 100] as const

/**
 * The longest working day a daily estimate may name, in whole minutes.
 *
 * 960 is sixteen hours: past that the number has stopped being a plan and is either a typo or a week.
 * Zero and an empty field mean no estimate, the same way {@link TODO_GOAL_RANGE}'s floor means no goal.
 */
export const TODO_WORKDAY_ESTIMATE_RANGE = [1, 960] as const

export const PROPERTY_NAME_MAX = 60
export const PROPERTY_LIST_MAX = 80
export const PROPERTY_COVER_NAMES_MAX = 8
export const PROPERTY_COLOR_RULES_MAX = 60
export const PROPERTY_COLOR_VALUES_MAX = 40
export const PROPERTY_COLOR_TEXT_MAX = 120
export const PROPERTY_FORMAT_RULES_MAX = 60
export const PROPERTY_TEMPLATE_MAX = 512
export const PROPERTY_PROGRESS_RULES_MAX = 60
export const PROPERTY_SELECT_RULES_MAX = 60
export const PROPERTY_SELECT_OPTIONS_MAX = 24
export const PROPERTY_DATE_PATTERN_MAX = 120
export const PROPERTY_COVER_WIDTH_RANGE = [60, 900] as const
export const PROPERTY_BANNER_HEIGHT_RANGE = [40, 600] as const
export const PROPERTY_ICON_SIZE_RANGE = [16, 240] as const

const QUICK_SEARCH_KEYS = ['off', 'ctrl', 'alt', 'meta'] as const

const HEX_COLOR = /^#[0-9a-f]{6}$/i

const PROPERTY_BUDGET_TOTAL = 8192

interface SizeBudget {
  remaining: number
}

function charge(budget: SizeBudget, size: number): boolean {
  if (budget.remaining < size)
    return false
  budget.remaining -= size
  return true
}

function propertyColorValue(value: unknown): string | null | undefined {
  if (value === undefined)
    return undefined
  if (value === null)
    return null
  if (typeof value !== 'string')
    return undefined
  const text = value.trim()
  if (text === 'default' || text === 'none' || text === 'accent')
    return text
  return HEX_COLOR.test(text) ? text.toLocaleLowerCase() : undefined
}

function propertyNameList(value: unknown, max: number, budget?: SizeBudget): string[] {
  if (!Array.isArray(value))
    return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string')
      continue
    const name = item.trim().slice(0, PROPERTY_NAME_MAX)
    const key = name.toLocaleLowerCase()
    if (!name || seen.has(key))
      continue
    if (budget && !charge(budget, name.length + 3))
      break
    seen.add(key)
    out.push(name)
    if (out.length === max)
      break
  }
  return out
}

/** The status types the registry knows, and the only ones a stored row may claim. */
const TASK_STATUS_TYPES = ['TODO', 'DONE', 'IN_PROGRESS', 'ON_HOLD', 'CANCELLED', 'NON_TASK'] as const

/**
 * The field names a `tasks` block knows how to hide, shared with the query parser's own list.
 *
 * Kept here rather than imported from the client because the server has to be able to say whether a
 * stored setting is a name at all: an unknown one would hide nothing and read as a broken switch.
 */
export const TASK_HIDEABLE_FIELDS = [
  'id', 'depends on', 'priority', 'recurrence rule', 'on completion',
  'created date', 'start date', 'scheduled date', 'due date', 'cancelled date', 'done date', 'tags',
] as const

/**
 * The reader's own status characters, kept to the shape the registry accepts.
 *
 * A row whose symbol is two characters, or whose type is a word no status means, would decide what a
 * click does in a way nobody can see in the panel — so it is dropped. Duplicate symbols go too: the
 * first one wins, because that is the one the registry would have used anyway.
 */
function taskStatusList(value: unknown): TaskStatusSetting[] {
  if (!Array.isArray(value)) return []
  const out: TaskStatusSetting[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue
    const row = item as Partial<TaskStatusSetting>
    const symbol = typeof row.symbol === 'string' ? row.symbol : ''
    const type = typeof row.type === 'string' ? row.type : ''
    const name = typeof row.name === 'string' ? row.name.trim().slice(0, 40) : ''
    if (symbol.length !== 1 || symbol === ']' || seen.has(symbol) || name === '') continue
    if (!(TASK_STATUS_TYPES as readonly string[]).includes(type)) continue
    const nextSymbol = typeof row.nextStatusSymbol === 'string' && row.nextStatusSymbol.length === 1 ? row.nextStatusSymbol : ' '
    out.push({ symbol, name, nextStatusSymbol: nextSymbol, type: type as TaskStatusSetting['type'], availableAsCommand: row.availableAsCommand === true })
    seen.add(symbol)
    if (out.length === 40) break
  }
  return out
}

/** Which fields a `tasks` block hides by default, limited to the names the block understands. */
function taskFieldList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const name = item.trim().toLowerCase()
    if ((TASK_HIDEABLE_FIELDS as readonly string[]).includes(name) && !out.includes(name)) out.push(name)
    if (out.length === TASK_HIDEABLE_FIELDS.length) break
  }
  return out
}

function propertyTextKey(value: unknown, max: number): string {
  if (typeof value !== 'string')
    return ''
  const text = value.trim()
  return text.length > max ? '' : text
}

function colorMap(value: unknown, budget: SizeBudget): Record<string, Record<string, PropertyColorChoice>> {
  const out: Record<string, Record<string, PropertyColorChoice>> = {}
  for (const [rawName, rawRules] of Object.entries(asRecord(value))) {
    if (Object.keys(out).length === PROPERTY_COLOR_RULES_MAX)
      break
    const name = propertyTextKey(rawName, PROPERTY_NAME_MAX).toLocaleLowerCase()
    if (!name)
      continue
    if (!charge(budget, name.length + 8))
      break
    const rules: Record<string, PropertyColorChoice> = {}
    for (const [rawValue, rawChoice] of Object.entries(asRecord(rawRules))) {
      if (Object.keys(rules).length === PROPERTY_COLOR_VALUES_MAX)
        break
      const key = propertyTextKey(rawValue, PROPERTY_COLOR_TEXT_MAX)
      if (!key)
        continue
      const choice = asRecord(rawChoice)
      const pill = propertyColorValue(choice.pill)
      const text = propertyColorValue(choice.text)
      if (pill === undefined && text === undefined)
        continue
      const entry: PropertyColorChoice = {}
      if (pill !== undefined)
        entry.pill = pill
      if (text !== undefined)
        entry.text = text
      if (!charge(budget, key.length + 40))
        break
      rules[key] = entry
    }
    if (Object.keys(rules).length)
      out[name] = rules
  }
  return out
}

function progressMap(value: unknown, budget: SizeBudget): Record<string, PropertyProgressChoice> {
  const out: Record<string, PropertyProgressChoice> = {}
  for (const [rawName, rawRule] of Object.entries(asRecord(value))) {
    if (Object.keys(out).length === PROPERTY_PROGRESS_RULES_MAX)
      break
    const name = propertyTextKey(rawName, PROPERTY_NAME_MAX).toLocaleLowerCase()
    if (!name)
      continue
    const rule = asRecord(rawRule)
    const entry: PropertyProgressChoice = {}
    const max = typeof rule.max === 'number' && Number.isFinite(rule.max) && rule.max !== 0
      ? Math.min(1_000_000, Math.max(-1_000_000, rule.max))
      : undefined
    const maxProperty = typeof rule.maxProperty === 'string' ? propertyTextKey(rule.maxProperty, PROPERTY_NAME_MAX) : undefined
    if (max !== undefined)
      entry.max = max
    if (maxProperty)
      entry.maxProperty = maxProperty
    if (rule.variant === 'circle')
      entry.variant = 'circle'
    if (entry.max === undefined && !entry.maxProperty)
      entry.max = 100
    if (!charge(budget, name.length + (entry.maxProperty?.length ?? 0) + 34))
      break
    out[name] = entry
  }
  return out
}

function formatMap(value: unknown, budget: SizeBudget): Record<string, PropertyFormatChoice> {
  const out: Record<string, PropertyFormatChoice> = {}
  for (const [rawName, rawRule] of Object.entries(asRecord(value))) {
    if (Object.keys(out).length === PROPERTY_FORMAT_RULES_MAX)
      break
    const name = propertyTextKey(rawName, PROPERTY_NAME_MAX).toLocaleLowerCase()
    if (!name)
      continue
    const rule = asRecord(rawRule)
    const entry: PropertyFormatChoice = {}
    if (typeof rule.template === 'string') {
      const template = rule.template.slice(0, PROPERTY_TEMPLATE_MAX)
      if (template.trim())
        entry.template = template
    }
    if (rule.markdown === true)
      entry.markdown = true
    if (entry.template === undefined && !entry.markdown)
      continue
    if (!charge(budget, name.length + (entry.template?.length ?? 0) + 30))
      break
    out[name] = entry
  }
  return out
}

function optionsMap(value: unknown, budget: SizeBudget): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const [rawName, rawOptions] of Object.entries(asRecord(value))) {
    if (Object.keys(out).length === PROPERTY_SELECT_RULES_MAX)
      break
    const name = propertyTextKey(rawName, PROPERTY_NAME_MAX).toLocaleLowerCase()
    if (!name)
      continue
    const options = propertyNameList(rawOptions, PROPERTY_SELECT_OPTIONS_MAX, budget)
      .map(item => item.slice(0, PROPERTY_COLOR_TEXT_MAX))
    if (options.length)
      out[name] = options
  }
  return out
}

function hexOrNull(value: unknown): string | null {
  return typeof value === 'string' && HEX_COLOR.test(value.trim()) ? value.trim().toLocaleLowerCase() : null
}

function trimmedText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

export const PINNED_WINDOW_PRESETS: Record<'small' | 'medium' | 'large', { width: number, height: number }> = {
  small: { width: 340, height: 380 },
  medium: { width: 460, height: 520 },
  large: { width: 620, height: 680 },
}
export const PINNED_WINDOW_WIDTH_RANGE = [260, 1200] as const
export const PINNED_WINDOW_HEIGHT_RANGE = [140, 2000] as const
export const LINK_HOVER_DELAY_RANGE = [150, 1000] as const
export const LINK_EDITOR_ALIAS_SEPARATOR_MAX = 12
export const LINK_PREVIEW_LENGTH_RANGE = [300, 8000] as const

export const BACKUP_INTERVALS: Record<string, number> = {
  off: 0,
  hourly: 60 * 60 * 1000,
  sixHourly: 6 * 60 * 60 * 1000,
  daily: 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
}

const THEMES = ['light', 'dark', 'system'] as const
const LANGUAGES = ['zh-CN', 'en-US'] as const
const ACCENT_NAMES = ACCENTS.map((accent) => accent.name)
const BACKGROUND_NAMES = ['paper', 'white'] as const
const DENSITIES = ['comfortable', 'compact'] as const
const PROSE_FONTS = ['sans', 'serif'] as const
const PROSE_WIDTHS = ['narrow', 'normal', 'wide', 'full'] as const
const EDITOR_FONTS = ['mono', 'sans'] as const
const EDITOR_LAYOUTS = ['live', 'split', 'preview'] as const
const PINNED_WINDOW_SIZES = ['small', 'medium', 'large', 'custom'] as const
const OUTLINE_MODES = ['sidebar', 'floating-always', 'floating-hover', 'floating-circle'] as const
/**
 * The faces a ```json block can open with. Mirrored by `jsonViewName` in the client's code-options
 * module, which reads the same three words off a fence's `view=`; the settings merge and the fence are
 * the two places an author can say this, and they must not drift apart.
 */
export const JSON_VIEW_MODES = ['source', 'tree', 'map'] as const
const REMOTE_IMAGE_MODES = ['allow', 'click'] as const
const OUTLINE_AUTO_EXPANDS = ['off', 'ancestors'] as const
const OUTLINE_TEXT_DIRECTIONS = ['system', 'text'] as const
const OUTLINE_TOOLTIP_SIDES = ['left', 'right'] as const
const CODE_FORMAT_KEYWORD_CASES: CodeFormatKeywordCase[] = ['upper', 'lower', 'keep']
const EMOJI_INSERT_FORMATS: EmojiInsertFormat[] = ['native', 'shortcode']
const LINK_EDITOR_TRIGGERS: LinkEditorTrigger[] = ['click', 'double-click']
const LINK_EDITOR_MODIFIERS: LinkEditorModifier[] = ['none', 'ctrl', 'alt', 'shift']
const LINK_EDITOR_ALIAS_MODES: LinkEditorAliasMode[] = ['heading', 'note-then-heading', 'heading-then-note']
const PASTE_LINK_NOTTHINGS: PasteLinkNothing[] = ['plain', 'word', 'inline', 'bare']
const OUTLINER_CURSOR_STICKS: OutlinerCursorStick[] = ['never', 'bullet', 'bullet-and-checkbox']
const OUTLINER_GUIDE_CLICKS: OutlinerGuideClick[] = ['none', 'fold']
const DRAGGER_HANDLE_VISIBILITIES: DraggerHandleVisibility[] = ['hover', 'always', 'hidden']
const DRAGGER_HANDLE_ICONS: DraggerHandleIcon[] = ['dot', 'grip-dots', 'grip-lines', 'square', 'custom']
const DRAGGER_GUTTER_SIDES: DraggerGutterSide[] = ['left', 'right']
const DRAGGER_COLOR_MODES: DraggerColorMode[] = ['theme', 'custom']
const DRAGGER_SELECTION_STYLES: DraggerSelectionStyle[] = ['outline', 'subtle', 'filled']
export const DRAGGER_MENU_ROOT_IDS: DraggerMenuRootItemId[] = [
  'paragraph', 'heading', 'list', 'quote', 'callout', 'code-block', 'math-block', 'custom',
]
export const DRAGGER_HEADING_ITEM_IDS = ['heading-1', 'heading-2', 'heading-3', 'heading-4', 'heading-5', 'heading-6']
export const DRAGGER_LIST_ITEM_IDS = ['list-unordered', 'list-ordered', 'list-task']
export const DRAGGER_CALLOUT_ITEM_IDS = ['callout-note', 'callout-tip', 'callout-warning']
export const DRAGGER_HANDLE_SIZE_RANGE = [12, 28] as const
export const DRAGGER_HANDLE_OFFSET_RANGE = [-80, 80] as const
export const DRAGGER_MOBILE_ARM_RANGE = [50, 800] as const
export const DRAGGER_MULTI_SELECT_RANGE = [50, 2000] as const
export const DRAGGER_AUTO_SCROLL_EDGE_RANGE = [20, 200] as const
export const DRAGGER_AUTO_SCROLL_SPEED_RANGE = [4, 60] as const
export const DRAGGER_HANDLE_GLYPH_MAX = 4
export const DRAGGER_BLOCK_STYLES_MAX = 24
export const DRAGGER_STYLE_LABEL_MAX = 40
export const DRAGGER_STYLE_ICON_MAX = 8
export const DRAGGER_STYLE_TEMPLATE_MAX = 400
export const DRAGGER_STYLE_PREFIX_MAX = 8
export const DRAGGER_STYLE_VARIABLES_MAX = 8
export const DRAGGER_STYLE_NAME_MAX = 24
export const DRAGGER_STYLE_VALUE_MAX = 120
export const DRAGGER_CONTENT_TOKEN = '${content}'
const DRAGGER_STYLE_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/
const DRAGGER_VARIABLE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/

export const EMOJI_SKIN_TONE_MAX = 5
const BACKUP_SCHEDULES = ['off', 'hourly', 'sixHourly', 'daily', 'weekly', 'monthly', 'yearly'] as const

const OMNISEARCH_FUZZINESS = ['0', '1', '2'] as const
const OMNISEARCH_RECENCY = ['disabled', 'day', 'week', 'month'] as const

export const SEARCH_WEIGHT_RANGE = [1, 10] as const
export const SEARCH_PROPERTY_WEIGHT_RANGE = [0.1, 5] as const
export const SEARCH_CUSTOM_PROPERTIES_MAX = 12
export const SEARCH_DOWNRANKED_FOLDERS_MAX = 40
export const SEARCH_DISPLAY_TITLE_MAX = 60


export function mergeSettings(partial: unknown): UserSettings {
  const base = cloneDefaultSettings()
  const src = asRecord(partial)
  const appearance = asRecord(src.appearance)
  const editor = asRecord(src.editor)
  const preview = asRecord(src.preview)
  const properties = asRecord(src.properties)
  const backup = asRecord(src.backup)
  const emailBackup = asRecord(src.emailBackup)
  const sync = asRecord(src.sync)
  const notes = asRecord(src.notes)
  const search = asRecord(src.search)
  const dataview = asRecord(src.dataview)
  const rss = asRecord(src.rss)
  const todo = asRecord(src.todo)
  const project = asRecord(src.project)

  // the linter section is a nested record, so it is rebuilt from the reader's blob rather than
  // patched onto a default: an unknown rule or an oversized option has to be dropped, not stored
  base.linter = normalizeLinterSettings(src.linter)

  base.notes.todoTag = normalizeTodoTags(notes.todoTag)
  base.notes.newNoteTemplate = typeof notes.newNoteTemplate === 'string'
    ? notes.newNoteTemplate.slice(0, NEW_NOTE_TEMPLATE_MAX_LENGTH)
    : base.notes.newNoteTemplate
  base.notes.syncTitleToFrontMatter = booleanValue(notes.syncTitleToFrontMatter, base.notes.syncTitleToFrontMatter)
  base.notes.syncFrontMatterTitle = booleanValue(notes.syncFrontMatterTitle, base.notes.syncFrontMatterTitle)
  // A lock timeout of zero would lock the note before it could be read, and a very long one would
  // leave an unlocked note readable for a whole working day; the panel offers minutes, the reader
  // stores minutes, and the clamp is the one rule both obey.
  base.notes.lockTimeoutMinutes = integerInRange(notes.lockTimeoutMinutes, 1, 240, base.notes.lockTimeoutMinutes)
  base.notes.versionRetentionCount = integerInRange(
    notes.versionRetentionCount,
    1,
    LIMITS.versionsPerNoteMax,
    base.notes.versionRetentionCount,
  )
  base.notes.offlineNoteIds = offlineNoteIds(notes.offlineNoteIds)
  base.todo.defaultRemind = todoRemindOffset(todo.defaultRemind)
  base.todo.dailyGoal = todoGoal(todo.dailyGoal)
  base.todo.weeklyGoal = todoGoal(todo.weeklyGoal)
  base.todo.savedFilters = savedTodoFilters(todo.savedFilters)
  base.todo.singleKeyShortcuts = booleanValue(todo.singleKeyShortcuts, DEFAULT_SETTINGS.todo.singleKeyShortcuts ?? true)
  base.todo.templates = todoTemplates(todo.templates)
  // Each subgroup is rebuilt from the stored blob rather than trusted as it arrived, and this is the
  // only place that says so: a key left out here reads back as its default no matter what the panel
  // wrote, with no error anywhere to say it happened.
  base.todo.focus = todoFocusSettings(todo.focus)
  base.todo.workday = todoWorkdaySettings(todo.workday)
  base.project.pinnedBoards = projectBoardIds(project.pinnedBoards)
  base.project.starredBoards = projectBoardIds(project.starredBoards)
  base.project.notifications = projectNotificationSettings(project.notifications)
  base.project.personalViews = projectPersonalViews(project.personalViews)
  base.project.capacityMinutesPerWeek = integerInRange(project.capacityMinutesPerWeek, 0, 10080, base.project.capacityMinutesPerWeek)

  base.appearance.theme = enumValue(appearance.theme, THEMES, base.appearance.theme)
  base.appearance.language = enumValue(
    appearance.language,
    LANGUAGES,
    base.appearance.language,
  )
  base.appearance.accent = enumValue(appearance.accent, ACCENT_NAMES, base.appearance.accent)
  base.appearance.accentColor = accentColorValue(appearance.accentColor, base.appearance.accentColor)
  base.appearance.background = enumValue(
    appearance.background,
    BACKGROUND_NAMES,
    base.appearance.background,
  )
  base.appearance.density = enumValue(
    appearance.density,
    DENSITIES,
    base.appearance.density,
  )
  base.appearance.proseFont = enumValue(
    appearance.proseFont,
    PROSE_FONTS,
    base.appearance.proseFont,
  )
  base.appearance.proseSize = integerInRange(
    appearance.proseSize,
    13,
    22,
    base.appearance.proseSize,
  )
  base.appearance.proseWidth = enumValue(
    appearance.proseWidth,
    PROSE_WIDTHS,
    base.appearance.proseWidth,
  )
  base.appearance.proseLineHeight = numberInRange(
    appearance.proseLineHeight,
    1.4,
    2.2,
    base.appearance.proseLineHeight,
  )

  base.editor.fontSize = integerInRange(editor.fontSize, 12, 22, base.editor.fontSize)
  base.editor.fontFamily = enumValue(editor.fontFamily, EDITOR_FONTS, base.editor.fontFamily)
  base.editor.lineNumbers = booleanValue(editor.lineNumbers, base.editor.lineNumbers)
  base.editor.typewriter = booleanValue(editor.typewriter, base.editor.typewriter)
  base.editor.focusMode = booleanValue(editor.focusMode, base.editor.focusMode)
  base.editor.spellcheck = booleanValue(editor.spellcheck, base.editor.spellcheck)
  base.editor.showToolbar = booleanValue(editor.showToolbar, base.editor.showToolbar)
  base.editor.livePreview = booleanValue(editor.livePreview, base.editor.livePreview)
  base.editor.tabSize = editor.tabSize === 4 ? 4 : editor.tabSize === 2 ? 2 : base.editor.tabSize
  base.editor.autoSaveDelay = integerInRange(
    editor.autoSaveDelay,
    200,
    3000,
    base.editor.autoSaveDelay,
  )
  base.editor.codeFormatKeywordCase = enumValue(
    editor.codeFormatKeywordCase,
    CODE_FORMAT_KEYWORD_CASES,
    base.editor.codeFormatKeywordCase,
  )
  base.editor.emojiToolbarButton = booleanValue(editor.emojiToolbarButton, base.editor.emojiToolbarButton)
  base.editor.emojiInsertFormat = enumValue(
    editor.emojiInsertFormat,
    EMOJI_INSERT_FORMATS,
    base.editor.emojiInsertFormat,
  )
  base.editor.emojiSkinTone = integerInRange(
    editor.emojiSkinTone,
    0,
    EMOJI_SKIN_TONE_MAX,
    base.editor.emojiSkinTone,
  ) as SkinTone
  base.editor.linkEditor = booleanValue(editor.linkEditor, base.editor.linkEditor)
  base.editor.linkEditorTrigger = enumValue(
    editor.linkEditorTrigger,
    LINK_EDITOR_TRIGGERS,
    base.editor.linkEditorTrigger,
  )
  base.editor.linkEditorModifier = enumValue(
    editor.linkEditorModifier,
    LINK_EDITOR_MODIFIERS,
    base.editor.linkEditorModifier,
  )
  base.editor.linkEditorSuggest = booleanValue(editor.linkEditorSuggest, base.editor.linkEditorSuggest)
  base.editor.linkEditorValidate = booleanValue(editor.linkEditorValidate, base.editor.linkEditorValidate)
  base.editor.linkEditorSyncAlias = booleanValue(editor.linkEditorSyncAlias, base.editor.linkEditorSyncAlias)
  base.editor.linkEditorAliasMode = enumValue(
    editor.linkEditorAliasMode,
    LINK_EDITOR_ALIAS_MODES,
    base.editor.linkEditorAliasMode,
  )
  base.editor.linkEditorAliasSeparator = typeof editor.linkEditorAliasSeparator === 'string'
    ? editor.linkEditorAliasSeparator.slice(0, LINK_EDITOR_ALIAS_SEPARATOR_MAX)
    : base.editor.linkEditorAliasSeparator
  base.editor.linkEditorKeepsText = booleanValue(editor.linkEditorKeepsText, base.editor.linkEditorKeepsText)
  base.editor.linkEditorEmbedToggle = booleanValue(editor.linkEditorEmbedToggle, base.editor.linkEditorEmbedToggle)
  base.editor.linkEditorPadNew = booleanValue(editor.linkEditorPadNew, base.editor.linkEditorPadNew)
  base.editor.linkEditorQuickSelect = booleanValue(editor.linkEditorQuickSelect, base.editor.linkEditorQuickSelect)
  base.editor.pasteLink = booleanValue(editor.pasteLink, base.editor.pasteLink)
  base.editor.pasteLinkReverse = booleanValue(editor.pasteLinkReverse, base.editor.pasteLinkReverse)
  base.editor.pasteLinkNothing = enumValue(
    editor.pasteLinkNothing,
    PASTE_LINK_NOTTHINGS,
    base.editor.pasteLinkNothing,
  )
  base.editor.pasteLinkImageEmbed = booleanValue(editor.pasteLinkImageEmbed, base.editor.pasteLinkImageEmbed)
  base.editor.pasteLinkBareAddress = booleanValue(editor.pasteLinkBareAddress, base.editor.pasteLinkBareAddress)
  base.editor.pasteLinkInternalNote = booleanValue(editor.pasteLinkInternalNote, base.editor.pasteLinkInternalNote)
  base.editor.pasteLinkRetarget = booleanValue(editor.pasteLinkRetarget, base.editor.pasteLinkRetarget)
  base.editor.outliner = booleanValue(editor.outliner, base.editor.outliner)
  base.editor.outlinerEnter = booleanValue(editor.outlinerEnter, base.editor.outlinerEnter)
  base.editor.outlinerShiftEnter = booleanValue(editor.outlinerShiftEnter, base.editor.outlinerShiftEnter)
  base.editor.outlinerTab = booleanValue(editor.outlinerTab, base.editor.outlinerTab)
  base.editor.outlinerCursor = enumValue(editor.outlinerCursor, OUTLINER_CURSOR_STICKS, base.editor.outlinerCursor)
  base.editor.outlinerSelectAll = booleanValue(editor.outlinerSelectAll, base.editor.outlinerSelectAll)
  base.editor.outlinerMoveKeys = booleanValue(editor.outlinerMoveKeys, base.editor.outlinerMoveKeys)
  base.editor.outlinerFoldKeys = booleanValue(editor.outlinerFoldKeys, base.editor.outlinerFoldKeys)
  base.editor.outlinerGuides = booleanValue(editor.outlinerGuides, base.editor.outlinerGuides)
  base.editor.outlinerGuideClick = enumValue(editor.outlinerGuideClick, OUTLINER_GUIDE_CLICKS, base.editor.outlinerGuideClick)
  base.editor.outlinerDrag = booleanValue(editor.outlinerDrag, base.editor.outlinerDrag)
  base.editor.dragger = booleanValue(editor.dragger, base.editor.dragger)
  base.editor.draggerHandles = enumValue(editor.draggerHandles, DRAGGER_HANDLE_VISIBILITIES, base.editor.draggerHandles)
  base.editor.draggerHandleIcon = enumValue(editor.draggerHandleIcon, DRAGGER_HANDLE_ICONS, base.editor.draggerHandleIcon)
  base.editor.draggerHandleGlyph = draggerGlyph(
    editor.draggerHandleGlyph,
    base.editor.draggerHandleGlyph,
    DRAGGER_HANDLE_GLYPH_MAX,
  )
  base.editor.draggerHandleSize = integerInRange(
    editor.draggerHandleSize,
    DRAGGER_HANDLE_SIZE_RANGE[0],
    DRAGGER_HANDLE_SIZE_RANGE[1],
    base.editor.draggerHandleSize,
  )
  base.editor.draggerHandleOffset = integerInRange(
    editor.draggerHandleOffset,
    DRAGGER_HANDLE_OFFSET_RANGE[0],
    DRAGGER_HANDLE_OFFSET_RANGE[1],
    base.editor.draggerHandleOffset,
  )
  base.editor.draggerHandleSide = enumValue(editor.draggerHandleSide, DRAGGER_GUTTER_SIDES, base.editor.draggerHandleSide)
  base.editor.draggerHandleColorMode = enumValue(
    editor.draggerHandleColorMode,
    DRAGGER_COLOR_MODES,
    base.editor.draggerHandleColorMode,
  )
  base.editor.draggerHandleColor = hexOrNull(editor.draggerHandleColor) ?? base.editor.draggerHandleColor
  base.editor.draggerIndicatorColorMode = enumValue(
    editor.draggerIndicatorColorMode,
    DRAGGER_COLOR_MODES,
    base.editor.draggerIndicatorColorMode,
  )
  base.editor.draggerIndicatorColor = hexOrNull(editor.draggerIndicatorColor) ?? base.editor.draggerIndicatorColor
  base.editor.draggerMultiSelect = booleanValue(editor.draggerMultiSelect, base.editor.draggerMultiSelect)
  base.editor.draggerMultiSelectMs = integerInRange(
    editor.draggerMultiSelectMs,
    DRAGGER_MULTI_SELECT_RANGE[0],
    DRAGGER_MULTI_SELECT_RANGE[1],
    base.editor.draggerMultiSelectMs,
  )
  base.editor.draggerMobileArmMs = integerInRange(
    editor.draggerMobileArmMs,
    DRAGGER_MOBILE_ARM_RANGE[0],
    DRAGGER_MOBILE_ARM_RANGE[1],
    base.editor.draggerMobileArmMs,
  )
  base.editor.draggerAutoScroll = booleanValue(editor.draggerAutoScroll, base.editor.draggerAutoScroll)
  base.editor.draggerAutoScrollEdge = integerInRange(
    editor.draggerAutoScrollEdge,
    DRAGGER_AUTO_SCROLL_EDGE_RANGE[0],
    DRAGGER_AUTO_SCROLL_EDGE_RANGE[1],
    base.editor.draggerAutoScrollEdge,
  )
  base.editor.draggerAutoScrollSpeed = integerInRange(
    editor.draggerAutoScrollSpeed,
    DRAGGER_AUTO_SCROLL_SPEED_RANGE[0],
    DRAGGER_AUTO_SCROLL_SPEED_RANGE[1],
    base.editor.draggerAutoScrollSpeed,
  )
  base.editor.draggerHighlight = booleanValue(editor.draggerHighlight, base.editor.draggerHighlight)
  base.editor.draggerSelectionStyle = enumValue(
    editor.draggerSelectionStyle,
    DRAGGER_SELECTION_STYLES,
    base.editor.draggerSelectionStyle,
  )
  base.editor.draggerMobileTextDrag = booleanValue(editor.draggerMobileTextDrag, base.editor.draggerMobileTextDrag)
  base.editor.draggerExitDragModeAfterDrop = booleanValue(
    editor.draggerExitDragModeAfterDrop,
    base.editor.draggerExitDragModeAfterDrop,
  )
  base.editor.draggerDragModeButton = booleanValue(editor.draggerDragModeButton, base.editor.draggerDragModeButton)
  base.editor.draggerMoveKeys = booleanValue(editor.draggerMoveKeys, base.editor.draggerMoveKeys)
  base.editor.draggerBlockStyles = draggerBlockStyles(editor.draggerBlockStyles)
  base.editor.draggerMenuOrders = draggerMenuOrders(
    editor.draggerMenuOrders,
    base.editor.draggerBlockStyles.map((style) => style.id),
  )

  base.preview.layout = enumValue(preview.layout, EDITOR_LAYOUTS, base.preview.layout)
  base.preview.syncScroll = booleanValue(preview.syncScroll, base.preview.syncScroll)
  base.preview.showToc = booleanValue(preview.showToc, base.preview.showToc)
  base.preview.outlineMode = enumValue(preview.outlineMode, OUTLINE_MODES, base.preview.outlineMode)
  base.preview.outlineDefaultLevel = integerInRange(preview.outlineDefaultLevel, 1, 6, base.preview.outlineDefaultLevel)
  base.preview.outlineShowProgress = booleanValue(preview.outlineShowProgress, base.preview.outlineShowProgress)
  base.preview.outlineKeepSearch = booleanValue(preview.outlineKeepSearch, base.preview.outlineKeepSearch)
  base.preview.outlineDragEdits = booleanValue(preview.outlineDragEdits, base.preview.outlineDragEdits)
  base.preview.outlineAutoExpand = enumValue(preview.outlineAutoExpand, OUTLINE_AUTO_EXPANDS, base.preview.outlineAutoExpand)
  base.preview.outlineTooltipSide = enumValue(preview.outlineTooltipSide, OUTLINE_TOOLTIP_SIDES, base.preview.outlineTooltipSide)
  base.preview.outlineTruncateLength = integerInRange(preview.outlineTruncateLength, 0, 120, base.preview.outlineTruncateLength)
  base.preview.outlineMarkdownLabels = booleanValue(preview.outlineMarkdownLabels, base.preview.outlineMarkdownLabels)
  base.preview.outlineHoverPeek = booleanValue(preview.outlineHoverPeek, base.preview.outlineHoverPeek)
  base.preview.outlineTextDirection = enumValue(preview.outlineTextDirection, OUTLINE_TEXT_DIRECTIONS, base.preview.outlineTextDirection)
  base.preview.outlineShowReadingTime = booleanValue(preview.outlineShowReadingTime, base.preview.outlineShowReadingTime)
  base.preview.outlineReadingSpeed = integerInRange(preview.outlineReadingSpeed, 50, 1000, base.preview.outlineReadingSpeed)
  base.preview.outlineLocateByCursor = booleanValue(preview.outlineLocateByCursor, base.preview.outlineLocateByCursor)
  base.preview.contextMenu = booleanValue(preview.contextMenu, base.preview.contextMenu)
  base.preview.contextMenuToolbar = booleanValue(preview.contextMenuToolbar, base.preview.contextMenuToolbar)
  base.preview.contextMenuSearch = booleanValue(preview.contextMenuSearch, base.preview.contextMenuSearch)
  base.preview.math = booleanValue(preview.math, base.preview.math)
  base.preview.mermaid = booleanValue(preview.mermaid, base.preview.mermaid)
  base.preview.chart = booleanValue(preview.chart, base.preview.chart)
  base.preview.emojiShortcodes = booleanValue(preview.emojiShortcodes, base.preview.emojiShortcodes)
  base.preview.codeBlockCollapse = booleanValue(preview.codeBlockCollapse, base.preview.codeBlockCollapse)
  base.preview.codeBlockCollapseLines = integerInRange(
    preview.codeBlockCollapseLines,
    8,
    100,
    base.preview.codeBlockCollapseLines,
  )
  base.preview.codeFormatButton = booleanValue(preview.codeFormatButton, base.preview.codeFormatButton)
  base.preview.remoteImages = enumValue(preview.remoteImages, REMOTE_IMAGE_MODES, base.preview.remoteImages)
  base.preview.jsonView = enumValue(preview.jsonView, JSON_VIEW_MODES, base.preview.jsonView)
  base.preview.jsonFold = integerInRange(preview.jsonFold, 0, 8, base.preview.jsonFold)
  base.preview.jsonEditable = booleanValue(preview.jsonEditable, base.preview.jsonEditable)
  base.preview.jsonTolerant = booleanValue(preview.jsonTolerant, base.preview.jsonTolerant)
  base.preview.tableBubbleMenu = booleanValue(preview.tableBubbleMenu, base.preview.tableBubbleMenu)
  base.preview.mediaToolbar = booleanValue(preview.mediaToolbar, base.preview.mediaToolbar)
  base.preview.mediaAutoBundle = booleanValue(preview.mediaAutoBundle, base.preview.mediaAutoBundle)
  base.preview.mediaAutoBundleWrap = booleanValue(preview.mediaAutoBundleWrap, base.preview.mediaAutoBundleWrap)
  base.preview.linkHover = booleanValue(preview.linkHover, base.preview.linkHover)
  base.preview.linkHoverLinks = booleanValue(preview.linkHoverLinks, base.preview.linkHoverLinks)
  base.preview.linkHoverDelayMs = integerInRange(
    preview.linkHoverDelayMs,
    LINK_HOVER_DELAY_RANGE[0],
    LINK_HOVER_DELAY_RANGE[1],
    base.preview.linkHoverDelayMs,
  )
  base.preview.linkPreviewLength = integerInRange(
    preview.linkPreviewLength,
    LINK_PREVIEW_LENGTH_RANGE[0],
    LINK_PREVIEW_LENGTH_RANGE[1],
    base.preview.linkPreviewLength,
  )
  base.preview.pinnedWindowSize = enumValue(preview.pinnedWindowSize, PINNED_WINDOW_SIZES, base.preview.pinnedWindowSize)
  base.preview.pinnedWindowWidth = integerInRange(
    preview.pinnedWindowWidth,
    PINNED_WINDOW_WIDTH_RANGE[0],
    PINNED_WINDOW_WIDTH_RANGE[1],
    base.preview.pinnedWindowWidth,
  )
  base.preview.presentationSlideList = booleanValue(preview.presentationSlideList, base.preview.presentationSlideList)
  base.preview.presentationChartAnimation = booleanValue(preview.presentationChartAnimation, base.preview.presentationChartAnimation)
  base.preview.presentationAutoHideChrome = booleanValue(preview.presentationAutoHideChrome, base.preview.presentationAutoHideChrome)
  base.preview.pinnedWindowHeight = integerInRange(
    preview.pinnedWindowHeight,
    PINNED_WINDOW_HEIGHT_RANGE[0],
    PINNED_WINDOW_HEIGHT_RANGE[1],
    base.preview.pinnedWindowHeight,
  )

  base.properties.enabled = booleanValue(properties.enabled, base.properties.enabled)
  base.properties.showBanner = booleanValue(properties.showBanner, base.properties.showBanner)
  base.properties.showCover = booleanValue(properties.showCover, base.properties.showCover)
  base.properties.showIcon = booleanValue(properties.showIcon, base.properties.showIcon)
  base.properties.bannerProperty = trimmedText(properties.bannerProperty, PROPERTY_NAME_MAX) || base.properties.bannerProperty
  base.properties.iconProperty = trimmedText(properties.iconProperty, PROPERTY_NAME_MAX) || base.properties.iconProperty
  base.properties.coverShapeProperty = trimmedText(properties.coverShapeProperty, PROPERTY_NAME_MAX) || base.properties.coverShapeProperty
  base.properties.coverPositionProperty = trimmedText(properties.coverPositionProperty, PROPERTY_NAME_MAX) || base.properties.coverPositionProperty
  base.properties.bannerPositionProperty = trimmedText(properties.bannerPositionProperty, PROPERTY_NAME_MAX) || base.properties.bannerPositionProperty
  base.properties.coverProperties = Array.isArray(properties.coverProperties)
    ? propertyNameList(properties.coverProperties, PROPERTY_COVER_NAMES_MAX)
    : base.properties.coverProperties
  const propertyBudget: SizeBudget = { remaining: PROPERTY_BUDGET_TOTAL }
  base.properties.coverShape = enumValue(properties.coverShape, COVER_SHAPES, base.properties.coverShape)
  base.properties.coverPosition = enumValue(properties.coverPosition, COVER_POSITIONS, base.properties.coverPosition)
  base.properties.coverWidth = integerInRange(properties.coverWidth, PROPERTY_COVER_WIDTH_RANGE[0], PROPERTY_COVER_WIDTH_RANGE[1], base.properties.coverWidth)
  base.properties.coverWidth2 = integerInRange(properties.coverWidth2, PROPERTY_COVER_WIDTH_RANGE[0], PROPERTY_COVER_WIDTH_RANGE[1], base.properties.coverWidth2)
  base.properties.coverWidth3 = integerInRange(properties.coverWidth3, PROPERTY_COVER_WIDTH_RANGE[0], PROPERTY_COVER_WIDTH_RANGE[1], base.properties.coverWidth3)
  base.properties.coverMaxHeight = integerInRange(properties.coverMaxHeight, PROPERTY_COVER_WIDTH_RANGE[0], 1600, base.properties.coverMaxHeight)
  base.properties.bannerHeight = integerInRange(properties.bannerHeight, PROPERTY_BANNER_HEIGHT_RANGE[0], PROPERTY_BANNER_HEIGHT_RANGE[1], base.properties.bannerHeight)
  base.properties.bannerFade = booleanValue(properties.bannerFade, base.properties.bannerFade)
  base.properties.bannerPosition = integerInRange(properties.bannerPosition, 0, 100, base.properties.bannerPosition)
  base.properties.iconSize = integerInRange(properties.iconSize, PROPERTY_ICON_SIZE_RANGE[0], PROPERTY_ICON_SIZE_RANGE[1], base.properties.iconSize)
  base.properties.iconInline = booleanValue(properties.iconInline, base.properties.iconInline)
  base.properties.coloredValues = booleanValue(properties.coloredValues, base.properties.coloredValues)
  base.properties.hideHeader = booleanValue(properties.hideHeader, base.properties.hideHeader)
  base.properties.hideAddButton = booleanValue(properties.hideAddButton, base.properties.hideAddButton)
  base.properties.hideWholeBlockWhenEmpty = booleanValue(properties.hideWholeBlockWhenEmpty, base.properties.hideWholeBlockWhenEmpty)
  base.properties.revealHidden = booleanValue(properties.revealHidden, base.properties.revealHidden)
  base.properties.hideAllEmpty = booleanValue(properties.hideAllEmpty, base.properties.hideAllEmpty)
  base.properties.hidden = Array.isArray(properties.hidden)
    ? propertyNameList(properties.hidden, PROPERTY_LIST_MAX, propertyBudget)
    : base.properties.hidden
  base.properties.hiddenWhenEmpty = Array.isArray(properties.hiddenWhenEmpty)
    ? propertyNameList(properties.hiddenWhenEmpty, PROPERTY_LIST_MAX, propertyBudget)
    : base.properties.hiddenWhenEmpty
  base.properties.colors = colorMap(properties.colors, propertyBudget)
  base.properties.useCustomDateFormats = booleanValue(properties.useCustomDateFormats, base.properties.useCustomDateFormats)
  base.properties.dateFormat = trimmedText(properties.dateFormat, PROPERTY_DATE_PATTERN_MAX)
  base.properties.dateTimeFormat = trimmedText(properties.dateTimeFormat, PROPERTY_DATE_PATTERN_MAX)
  base.properties.relativeDateColors = booleanValue(properties.relativeDateColors, base.properties.relativeDateColors)
  base.properties.datePastColor = hexOrNull(properties.datePastColor)
  base.properties.datePresentColor = hexOrNull(properties.datePresentColor)
  base.properties.dateFutureColor = hexOrNull(properties.dateFutureColor)
  base.properties.progress = progressMap(properties.progress, propertyBudget)
  base.properties.formats = formatMap(properties.formats, propertyBudget)
  base.properties.selectOptions = optionsMap(properties.selectOptions, propertyBudget)
  base.properties.quickSearchKey = enumValue(properties.quickSearchKey, QUICK_SEARCH_KEYS, base.properties.quickSearchKey)

  base.backup.schedule = enumValue(
    backup.schedule,
    BACKUP_SCHEDULES,
    base.backup.schedule,
  )
  base.backup.retentionCount = integerInRange(backup.retentionCount, 0, 1000, base.backup.retentionCount)
  base.emailBackup.enabled = booleanValue(emailBackup.enabled, base.emailBackup.enabled)
  base.emailBackup.includeAttachments = booleanValue(
    emailBackup.includeAttachments,
    base.emailBackup.includeAttachments,
  )

  base.sync.realtime = booleanValue(sync.realtime, base.sync.realtime)
  base.sync.pollIntervalMs = integerInRange(
    sync.pollIntervalMs,
    5000,
    120_000,
    base.sync.pollIntervalMs,
  )

  base.search.enabled = booleanValue(search.enabled, base.search.enabled)
  base.search.useCache = booleanValue(search.useCache, base.search.useCache)
  base.search.ribbonButton = booleanValue(search.ribbonButton, base.search.ribbonButton)
  base.search.showExcerpt = booleanValue(search.showExcerpt, base.search.showExcerpt)
  base.search.plainExcerpt = booleanValue(search.plainExcerpt, base.search.plainExcerpt)
  base.search.renderLineReturnInExcerpts = booleanValue(
    search.renderLineReturnInExcerpts,
    base.search.renderLineReturnInExcerpts,
  )
  base.search.showCreateButton = booleanValue(search.showCreateButton, base.search.showCreateButton)
  base.search.showPreviousQueryResults = booleanValue(
    search.showPreviousQueryResults,
    base.search.showPreviousQueryResults,
  )
  base.search.maxEmbeds = integerInRange(search.maxEmbeds, 0, 10, base.search.maxEmbeds)
  base.search.maxResults = integerInRange(search.maxResults, 10, 100, base.search.maxResults)
  base.search.fuzziness = enumValue(search.fuzziness, OMNISEARCH_FUZZINESS, base.search.fuzziness)
  base.search.simpleSearch = booleanValue(search.simpleSearch, base.search.simpleSearch)
  base.search.ignoreDiacritics = booleanValue(search.ignoreDiacritics, base.search.ignoreDiacritics)
  base.search.splitCamelCase = booleanValue(search.splitCamelCase, base.search.splitCamelCase)
  base.search.cjkBigrams = booleanValue(search.cjkBigrams, base.search.cjkBigrams)
  base.search.pinyinSearch = booleanValue(search.pinyinSearch, base.search.pinyinSearch)
  base.search.recencyBoost = enumValue(search.recencyBoost, OMNISEARCH_RECENCY, base.search.recencyBoost)
  base.search.weightTitle = halfStepInRange(search.weightTitle, SEARCH_WEIGHT_RANGE, base.search.weightTitle)
  base.search.weightFolder = halfStepInRange(search.weightFolder, SEARCH_WEIGHT_RANGE, base.search.weightFolder)
  base.search.weightH1 = halfStepInRange(search.weightH1, SEARCH_WEIGHT_RANGE, base.search.weightH1)
  base.search.weightH2 = halfStepInRange(search.weightH2, SEARCH_WEIGHT_RANGE, base.search.weightH2)
  base.search.weightH3 = halfStepInRange(search.weightH3, SEARCH_WEIGHT_RANGE, base.search.weightH3)
  base.search.weightTags = halfStepInRange(search.weightTags, SEARCH_WEIGHT_RANGE, base.search.weightTags)
  base.search.weightCustomProperties = Array.isArray(search.weightCustomProperties)
    ? search.weightCustomProperties
      .map((item) => {
        const record = asRecord(item)
        return {
          name: trimmedText(record.name, PROPERTY_NAME_MAX),
          weight: numberInRange(record.weight, SEARCH_PROPERTY_WEIGHT_RANGE[0], SEARCH_PROPERTY_WEIGHT_RANGE[1], 1),
        }
      })
      .filter((item) => item.name)
      .slice(0, SEARCH_CUSTOM_PROPERTIES_MAX)
    : base.search.weightCustomProperties
  base.search.downrankedFolders = Array.isArray(search.downrankedFolders)
    ? uniqueFolderPaths(search.downrankedFolders, SEARCH_DOWNRANKED_FOLDERS_MAX)
    : base.search.downrankedFolders
  base.search.hideArchived = booleanValue(search.hideArchived, base.search.hideArchived)
  base.search.displayTitleProperty = trimmedText(search.displayTitleProperty, SEARCH_DISPLAY_TITLE_MAX)
  base.search.maxIndexedNotes = integerInRange(search.maxIndexedNotes, 200, 20000, base.search.maxIndexedNotes)
  base.search.maxContentChars = integerInRange(search.maxContentChars, 2000, 200000, base.search.maxContentChars)
  base.search.pdfOcrEnabled = booleanValue(search.pdfOcrEnabled, base.search.pdfOcrEnabled)
  base.search.indexStorageMb = integerInRange(search.indexStorageMb, 8, 512, base.search.indexStorageMb)
  base.search.savedSearches = savedNoteSearches(search.savedSearches)
  base.dataview.enabled = booleanValue(dataview.enabled, base.dataview.enabled)
  base.dataview.inlineQueries = booleanValue(dataview.inlineQueries, base.dataview.inlineQueries)
  base.dataview.inlineFields = booleanValue(dataview.inlineFields, base.dataview.inlineFields)
  base.dataview.jsBlocks = booleanValue(dataview.jsBlocks, base.dataview.jsBlocks)
  base.dataview.includeArchived = booleanValue(dataview.includeArchived, base.dataview.includeArchived)
  base.dataview.showErrorDetails = booleanValue(dataview.showErrorDetails, base.dataview.showErrorDetails)
  base.dataview.liveRefresh = booleanValue(dataview.liveRefresh, base.dataview.liveRefresh)
  base.dataview.renderNullAs = trimmedText(dataview.renderNullAs, 24)
  base.dataview.dateFormat = trimmedText(dataview.dateFormat, 40) || DEFAULT_SETTINGS.dataview.dateFormat
  base.dataview.datetimeFormat = trimmedText(dataview.datetimeFormat, 40) || DEFAULT_SETTINGS.dataview.datetimeFormat
  base.dataview.durationFormat = enumValue(dataview.durationFormat, DURATION_FORMATS, base.dataview.durationFormat)
  base.dataview.maxRows = integerInRange(dataview.maxRows, 10, 2000, base.dataview.maxRows)
  base.dataview.bodyLimit = integerInRange(dataview.bodyLimit, 20, 5000, base.dataview.bodyLimit)
  base.dataview.tableIdColumnName = trimmedText(dataview.tableIdColumnName, 40) || DEFAULT_SETTINGS.dataview.tableIdColumnName
  base.dataview.tableGroupColumnName = trimmedText(dataview.tableGroupColumnName, 40) || DEFAULT_SETTINGS.dataview.tableGroupColumnName
  base.dataview.maxRecursiveRenderDepth = integerInRange(dataview.maxRecursiveRenderDepth, 1, 12, base.dataview.maxRecursiveRenderDepth)
  base.dataview.showResultCount = booleanValue(dataview.showResultCount, base.dataview.showResultCount)
  base.dataview.warnOnEmptyResult = booleanValue(dataview.warnOnEmptyResult, base.dataview.warnOnEmptyResult)
  base.dataview.inlineJsQueries = booleanValue(dataview.inlineJsQueries, base.dataview.inlineJsQueries)
  // A stored settings blob written before this setting existed has no key at all, which must mean the
  // default prefix rather than "off"; an explicit empty string is the reader turning it off. A prefix
  // starting with `=` would turn every inline query into code, so that shape falls back too.
  const inlineJsPrefix = dataview.inlineJsQueryPrefix === undefined
    ? DEFAULT_SETTINGS.dataview.inlineJsQueryPrefix
    : trimmedText(dataview.inlineJsQueryPrefix, 8)
  base.dataview.inlineJsQueryPrefix = inlineJsPrefix.startsWith('=') ? DEFAULT_SETTINGS.dataview.inlineJsQueryPrefix : inlineJsPrefix
  base.dataview.inlineQueriesInCodeblocks = booleanValue(dataview.inlineQueriesInCodeblocks, base.dataview.inlineQueriesInCodeblocks)
  base.dataview.prettyInlineFieldsLivePreview = booleanValue(dataview.prettyInlineFieldsLivePreview, base.dataview.prettyInlineFieldsLivePreview)
  base.dataview.allowHtmlInExports = booleanValue(dataview.allowHtmlInExports, base.dataview.allowHtmlInExports)
  base.dataview.savedQueries = savedDataviewQueries(dataview.savedQueries)
  base.dataview.taskCompletionTracking = booleanValue(dataview.taskCompletionTracking, base.dataview.taskCompletionTracking)
  base.dataview.taskCompletionUseEmojiShorthand = booleanValue(dataview.taskCompletionUseEmojiShorthand, base.dataview.taskCompletionUseEmojiShorthand)
  base.dataview.recursiveSubTaskCompletion = booleanValue(dataview.recursiveSubTaskCompletion, base.dataview.recursiveSubTaskCompletion)
  base.dataview.taskCompletionText = trimmedText(dataview.taskCompletionText, 40) || DEFAULT_SETTINGS.dataview.taskCompletionText
  base.dataview.taskCompletionDateFormat = trimmedText(dataview.taskCompletionDateFormat, 40) || DEFAULT_SETTINGS.dataview.taskCompletionDateFormat

  // The task section is the one place a reader describes characters that then get written into every
  // note they tick, so each row is checked to the shape the status registry accepts: one character for
  // the symbol and its successor, a type from the fixed list, and no symbol twice. Anything else is
  // dropped rather than repaired, because a half-valid status row would decide what a click does.
  const tasks = (src.tasks ?? {}) as Partial<TasksSettings>
  base.tasks.statuses = taskStatusList(tasks.statuses)
  base.tasks.setCancelledDate = booleanValue(tasks.setCancelledDate, base.tasks.setCancelledDate)
  base.tasks.setCreatedDate = booleanValue(tasks.setCreatedDate, base.tasks.setCreatedDate)
  base.tasks.recurrenceOnNextLine = booleanValue(tasks.recurrenceOnNextLine, base.tasks.recurrenceOnNextLine)
  base.tasks.globalFilter = trimmedText(tasks.globalFilter, 40)
  base.tasks.defaultHiddenFields = taskFieldList(tasks.defaultHiddenFields)
  base.tasks.autoSuggestMinMatch = integerInRange(tasks.autoSuggestMinMatch, 0, 10, DEFAULT_SETTINGS.tasks.autoSuggestMinMatch)
  base.tasks.autoSuggestMaxItems = integerInRange(tasks.autoSuggestMaxItems, 1, 20, DEFAULT_SETTINGS.tasks.autoSuggestMaxItems)

  // The reading section is small and every one of its values is a choice the panel offers, so an
  // out-of-range or unknown spelling falls back rather than being clamped into a setting the
  // reader cannot name. A refresh interval of 0 is a real answer ("only when I ask"), which is
  // why the interval keeps its zero and the measure width keeps only its three widths.
  base.rss.refreshIntervalMinutes = integerInRange(rss.refreshIntervalMinutes, 0, 720, DEFAULT_SETTINGS.rss.refreshIntervalMinutes)
  base.rss.defaultFilter = enumValue(rss.defaultFilter, RSS_DEFAULT_FILTERS, DEFAULT_SETTINGS.rss.defaultFilter)
  base.rss.markReadOnOpen = booleanValue(rss.markReadOnOpen, DEFAULT_SETTINGS.rss.markReadOnOpen)
  base.rss.images = enumValue(rss.images, RSS_IMAGE_MODES, DEFAULT_SETTINGS.rss.images)
  base.rss.showThumbnails = booleanValue(rss.showThumbnails, DEFAULT_SETTINGS.rss.showThumbnails)
  base.rss.readingFont = enumValue(rss.readingFont, RSS_READING_FONTS, DEFAULT_SETTINGS.rss.readingFont)
  base.rss.fontSize = integerInRange(rss.fontSize, RSS_FONT_SIZE_RANGE[0], RSS_FONT_SIZE_RANGE[1], DEFAULT_SETTINGS.rss.fontSize)
  base.rss.lineHeight = numberInRange(rss.lineHeight, RSS_LINE_HEIGHT_RANGE[0], RSS_LINE_HEIGHT_RANGE[1], DEFAULT_SETTINGS.rss.lineHeight)
  base.rss.columnWidth = RSS_COLUMN_WIDTHS.includes(Number(rss.columnWidth) as 28) ? Number(rss.columnWidth) as 28 | 36 | 44 : DEFAULT_SETTINGS.rss.columnWidth
  base.rss.sortOrder = enumValue(rss.sortOrder, RSS_SORT_ORDERS, DEFAULT_SETTINGS.rss.sortOrder)
  base.rss.density = enumValue(rss.density, RSS_LIST_DENSITIES, DEFAULT_SETTINGS.rss.density)
  base.rss.readingTheme = enumValue(rss.readingTheme, RSS_READING_THEMES, DEFAULT_SETTINGS.rss.readingTheme)
  base.rss.listWidth = integerInRange(rss.listWidth, RSS_LIST_WIDTH_RANGE[0], RSS_LIST_WIDTH_RANGE[1], DEFAULT_SETTINGS.rss.listWidth)
  base.rss.customFont = typeof rss.customFont === 'string' ? rss.customFont.slice(0, 80) : DEFAULT_SETTINGS.rss.customFont
  base.rss.markReadOnScroll = booleanValue(rss.markReadOnScroll, DEFAULT_SETTINGS.rss.markReadOnScroll)
  base.rss.keyboardShortcuts = booleanValue(rss.keyboardShortcuts, DEFAULT_SETTINGS.rss.keyboardShortcuts)
  base.rss.articleFolder = trimmedText(rss.articleFolder, 120)
  base.rss.dailyNoteTitle = trimmedText(rss.dailyNoteTitle, 60) || DEFAULT_SETTINGS.rss.dailyNoteTitle
  base.rss.aiEnabled = booleanValue(rss.aiEnabled, DEFAULT_SETTINGS.rss.aiEnabled)
  base.rss.aiLanguage = enumValue(rss.aiLanguage, RSS_AI_LANGUAGES, DEFAULT_SETTINGS.rss.aiLanguage)
  base.rss.savedViews = rssSavedViews(rss.savedViews)

  base.templater = normalizeTemplaterSettings(src.templater)

  return base
}

/**
 * The templater section, rebuilt from the reader's blob rather than patched onto defaults.
 *
 * The lists are the reason. Each one is a set of references — a folder id, a template id, a chord — and a
 * reference that points at nothing is a rule that silently never fires, which is worse than a rule that is
 * gone: the reader would keep looking for the trigger they think they set. So an entry missing its id, or
 * carrying one longer than the ceiling, is dropped here, and a list past its ceiling keeps the entries that
 * fit in the order the reader wrote them. Nothing is repaired into a half-valid row.
 *
 * Ids are not checked against the note and template tables: this module is shared with the worker, which
 * has no view of them, and a row that has since been deleted is answered where it is read (a trigger whose
 * template is gone does nothing, and the settings screen says so).
 */
function normalizeTemplaterSettings(value: unknown): TemplaterSettings {
  const source = asRecord(value)
  const defaults = DEFAULT_SETTINGS.templater
  return {
    syntaxHighlighting: booleanValue(source.syntaxHighlighting, defaults.syntaxHighlighting),
    syntaxHighlightingMobile: booleanValue(source.syntaxHighlightingMobile, defaults.syntaxHighlightingMobile),
    autoJumpToCursor: booleanValue(source.autoJumpToCursor, defaults.autoJumpToCursor),
    jumpToContentAfterCreate: booleanValue(source.jumpToContentAfterCreate, defaults.jumpToContentAfterCreate),
    intellisenseRender: enumValue(source.intellisenseRender, TEMPLATER_INTELLISENSE_RENDER, defaults.intellisenseRender),
    fileCreationMode: enumValue(source.fileCreationMode, TEMPLATER_FILE_CREATION_MODES, defaults.fileCreationMode),
    folderTemplates: templaterFolderTriggers(source.folderTemplates),
    fileTemplates: templaterFileTriggers(source.fileTemplates),
    ignoreFoldersOnCreation: templaterIds(source.ignoreFoldersOnCreation, LIMITS.templaterIgnoredFoldersMax),
    startupTemplates: templaterIds(source.startupTemplates, LIMITS.templaterStartupMax),
    templateHotkeys: templaterHotkeys(source.templateHotkeys),
    // Upstream stores the empty string for "no scripts folder"; one empty answer here is `null`, so a
    // settings blob written by an older build cannot leave two ways of saying the same thing in play.
    userScriptsFolderId: trimmedText(source.userScriptsFolderId, LIMITS.titleMaxLength) || null,
    communityScriptPolicy: enumValue(source.communityScriptPolicy, TEMPLATER_SCRIPT_POLICIES, defaults.communityScriptPolicy),
    webRequestsEnabled: booleanValue(source.webRequestsEnabled, defaults.webRequestsEnabled),
  }
}

/** A list of ids: strings only, each within the ceiling, no repeats, capped at `max` in the reader's order. */
function templaterIds(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const kept: string[] = []
  for (const entry of value) {
    const id = typeof entry === 'string' ? entry.trim() : ''
    if (id === '' || id.length > LIMITS.templaterIdMaxLength || seen.has(id)) continue
    seen.add(id)
    kept.push(id)
    if (kept.length === max) break
  }
  return kept
}

/**
 * The folder trigger rows.
 *
 * A row needs a template to apply — that is the row's purpose — while its folder may be the tree root,
 * which is a real choice a reader can make rather than a missing half.
 */
function templaterFolderTriggers(value: unknown): TemplaterFolderTrigger[] {
  if (!Array.isArray(value)) return []
  const kept: TemplaterFolderTrigger[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    const row = asRecord(entry)
    const templateId = typeof row.templateId === 'string' ? row.templateId.trim() : ''
    if (templateId === '' || templateId.length > LIMITS.templaterIdMaxLength || seen.has(templateId)) continue
    const rawFolder = typeof row.folderId === 'string' ? row.folderId.trim() : ''
    // A folder id too long to be one is not "the root": filing the rule at the root would make it fire on
    // every new note, which is the opposite of what the reader wrote. The row goes instead.
    if (rawFolder.length > LIMITS.templaterIdMaxLength) continue
    const folderId = rawFolder === '' ? null : rawFolder
    seen.add(templateId)
    kept.push({ folderId, templateId })
    if (kept.length === LIMITS.templaterFolderTriggersMax) break
  }
  return kept
}

/** The pattern trigger rows. A rule with no pattern would match every path, so such a row is dropped. */
function templaterFileTriggers(value: unknown): TemplaterFileTrigger[] {
  if (!Array.isArray(value)) return []
  const kept: TemplaterFileTrigger[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    const row = asRecord(entry)
    const templateId = typeof row.templateId === 'string' ? row.templateId.trim() : ''
    const regex = typeof row.regex === 'string' ? row.regex.trim() : ''
    if (templateId === '' || templateId.length > LIMITS.templaterIdMaxLength || seen.has(templateId)) continue
    if (regex === '' || regex.length > LIMITS.templaterRegexMaxLength) continue
    seen.add(templateId)
    kept.push({ regex, templateId })
    if (kept.length === LIMITS.templaterFileTriggersMax) break
  }
  return kept
}

/**
 * The chord rows, keyed by template: one template can have one chord, because two on one id would be a
 * row the settings screen cannot draw without asking which one the reader means.
 */
function templaterHotkeys(value: unknown): TemplaterHotkey[] {
  if (!Array.isArray(value)) return []
  const kept: TemplaterHotkey[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    const row = asRecord(entry)
    const templateId = typeof row.templateId === 'string' ? row.templateId.trim() : ''
    if (templateId === '' || templateId.length > LIMITS.templaterIdMaxLength || seen.has(templateId)) continue
    const rawCombo = typeof row.combo === 'string' ? row.combo.trim() : ''
    // A chord longer than any key-catcher can produce is a corrupted row, and a sliced chord is a shortcut
    // that fires on keys nobody pressed. The row keeps its actions and answers "no chord", which the
    // settings screen draws as the empty state the reader can fill in again.
    const combo = rawCombo === '' || rawCombo.length > LIMITS.templaterComboMaxLength ? null : rawCombo
    seen.add(templateId)
    kept.push({
      templateId,
      combo,
      // A chord with neither action chosen is a row the reader is still filling in, and it must survive
      // the round trip as the default pair rather than being read as "insert and create".
      insert: booleanValue(row.insert, false),
      create: booleanValue(row.create, false),
    })
    if (kept.length === LIMITS.templaterHotkeysMax) break
  }
  return kept
}


const DURATION_FORMATS: DurationFormatName[] = ['long', 'short', 'tiny']

/**
 * A saved query is a name and its text with a stable id, so reordering the list reads as an edit
 * rather than a delete plus an insert to the account snapshot. Both strings are capped because the
 * whole list travels inside the settings document.
 */
function savedDataviewQueries(value: unknown): SavedDataviewQuery[] {
  if (!Array.isArray(value)) return []
  const out: SavedDataviewQuery[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const record = asRecord(item)
    const name = trimmedText(record.name, 60)
    const query = typeof record.query === 'string' ? record.query.slice(0, 4000) : ''
    if (!name || !query) continue
    // The id is a local identifier, not a database row: a saved query that lost its id would be a
    // different entry to the account snapshot, so a shape-matching one is kept and a stray is dropped.
    const id = /^[a-z0-9][a-z0-9-]{3,63}$/i.test(String(record.id ?? '')) ? String(record.id).toLowerCase() : ''
    const key = id || `${name}\u0000${query}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ id: key, name, query })
    if (out.length >= 40) break
  }
  return out
}

/**
 * The saved filter lines, as the account keeps them.
 *
 * A line with no name or no query is not a filter anyone can reopen, so it is dropped rather than kept
 * as a blank row. The id is a local identifier like a saved query's: a shape-matching one is kept so a
 * rename is one entry, and a stray one is derived from the name and the line. The ceilings are what
 * keep a few dozen shortcuts from turning the settings blob into a library.
 */
function savedTodoFilters(value: unknown): SavedTodoFilter[] {
  if (!Array.isArray(value)) return []
  const out: SavedTodoFilter[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const record = asRecord(item)
    const name = trimmedText(record.name, TODO_SAVED_FILTER_NAME_MAX)
    const query = typeof record.query === 'string'
      ? record.query.trim().slice(0, TODO_SAVED_FILTER_QUERY_MAX)
      : ''
    if (!name || !query) continue
    const id = /^[a-z0-9][a-z0-9-]{3,63}$/i.test(String(record.id ?? '')) ? String(record.id).toLowerCase() : ''
    const key = id || `${name}\u0000${query}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ id: key, name, query })
    if (out.length >= TODO_SAVED_FILTER_MAX) break
  }
  return out
}

function savedNoteSearches(value: unknown): SavedNoteSearch[] {
  if (!Array.isArray(value)) return []
  const out: SavedNoteSearch[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const record = asRecord(item)
    const name = trimmedText(record.name, NOTE_SAVED_SEARCH_NAME_MAX)
    const query = typeof record.query === 'string'
      ? record.query.trim().slice(0, NOTE_SAVED_SEARCH_QUERY_MAX)
      : ''
    if (!name || !query) continue
    const id = /^[a-z0-9][a-z0-9-]{3,63}$/i.test(String(record.id ?? '')) ? String(record.id).toLowerCase() : ''
    const key = id || `${name}\u0000${query}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ id: key, name, query })
    if (out.length >= NOTE_SAVED_SEARCH_MAX) break
  }
  return out
}

function rssSavedViews(value: unknown): RssSavedView[] {
  if (!Array.isArray(value)) return []
  const out: RssSavedView[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const record = asRecord(item)
    const name = trimmedText(record.name, 80)
    const channel = typeof record.channel === 'string' ? record.channel : ''
    const query = typeof record.query === 'string' ? record.query.trim().slice(0, 200) : ''
    const sort = enumValue(record.sort, RSS_SORT_ORDERS, DEFAULT_SETTINGS.rss.sortOrder)
    if (!name || !/^(?:all|unread|starred|later|recent|hidden|feed:.{1,80}|group:.{1,80}|tag:.{1,120}|vault:.{1,80})$/.test(channel)) continue
    const id = /^[a-z0-9][a-z0-9-]{3,63}$/i.test(String(record.id ?? '')) ? String(record.id).toLowerCase() : ''
    const key = id || `${name}\u0000${channel}\u0000${query}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ id: key, name, channel, query, sort })
    if (out.length >= 20) break
  }
  return out
}

/** The kept task shapes, rebuilt from the stored blob. */
function todoTemplates(value: unknown): TodoTemplate[] {
  if (!Array.isArray(value)) return []
  const out: TodoTemplate[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const record = asRecord(item)
    const name = trimmedText(record.name, TODO_TEMPLATE_NAME_MAX)
    const title = trimmedText(record.title, TODO_TEMPLATE_TITLE_MAX)
    if (!name || !title) continue
    const id = /^[a-z0-9][a-z0-9-]{3,63}$/i.test(String(record.id ?? '')) ? String(record.id).toLowerCase() : ''
    const key = id || `${name}\u0000${title}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      id: key,
      name,
      title,
      description: trimmedText(record.description, TODO_TEMPLATE_DESCRIPTION_MAX),
      priority: enumValue(record.priority, TASK_PRIORITIES, 'medium'),
      listId: typeof record.listId === 'string' && record.listId.trim() ? record.listId.trim().slice(0, 64) : null,
      tags: stringList(record.tags, TODO_TEMPLATE_TAG_MAX, 40),
      steps: stringList(record.steps, TODO_TEMPLATE_STEP_MAX, 200),
      timeEstimate: typeof record.timeEstimate === 'number' && Number.isFinite(record.timeEstimate) && record.timeEstimate > 0
        ? record.timeEstimate
        : null,
    })
    if (out.length >= TODO_TEMPLATE_MAX) break
  }
  return out
}

function stringList(value: unknown, max: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const text = trimmedText(item, maxLength)
    if (!text) continue
    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(text)
    if (out.length >= max) break
  }
  return out
}

function offlineNoteIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const id = typeof item === 'string' && /^[0-9a-hjkmnp-tv-z]{26}$/.test(item) ? item : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
    if (out.length >= OFFLINE_NOTES_MAX) break
  }
  return out
}

/** The board marks one account may keep; a mark naming a board that no longer exists is dropped by the reader. */
const PROJECT_BOARD_MARKS_MAX = 200

function projectBoardIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const id = typeof item === 'string' ? item.trim().slice(0, 64) : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
    if (out.length >= PROJECT_BOARD_MARKS_MAX) break
  }
  return out
}

export const PROJECT_NOTIFICATION_LEVELS = ['all', 'mentions', 'off'] as const
export type ProjectNotificationLevel = (typeof PROJECT_NOTIFICATION_LEVELS)[number]

/** Per-board choice: everything worth telling, only an @mention or assignment, or nothing at all. */
function projectNotificationSettings(value: unknown): Record<string, ProjectNotificationLevel> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, ProjectNotificationLevel> = {}
  let count = 0
  for (const [rawId, level] of Object.entries(value as Record<string, unknown>)) {
    if (count >= PROJECT_BOARD_MARKS_MAX) break
    const id = rawId.trim().slice(0, 64)
    if (!id || !(PROJECT_NOTIFICATION_LEVELS as readonly string[]).includes(String(level))) continue
    out[id] = level as ProjectNotificationLevel
    count += 1
  }
  return out
}

const PROJECT_PERSONAL_VIEWS_MAX = 50
const PROJECT_PERSONAL_VIEWS_MAX_BYTES = 12 * 1024

function projectPersonalViews(value: unknown): Record<string, Partial<ProjectViewFields>> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, Partial<ProjectViewFields>> = {}
  const encoder = new TextEncoder()
  let count = 0
  let bytes = 0
  for (const [key, fields] of Object.entries(value as Record<string, unknown>)) {
    if (count >= PROJECT_PERSONAL_VIEWS_MAX) break
    if (!key || key.length > 160 || !key.includes(':') || /[\u0000-\u001f]/.test(key)) continue
    const parsed = ProjectPersonalViewFieldsSchema.safeParse(fields)
    if (!parsed.success) continue
    const entryBytes = encoder.encode(`${key}:${JSON.stringify(parsed.data)}`).byteLength
    if (bytes + entryBytes > PROJECT_PERSONAL_VIEWS_MAX_BYTES) continue
    out[key] = parsed.data
    bytes += entryBytes
    count += 1
  }
  return out
}

function halfStepInRange(value: unknown, range: readonly [number, number], fallback: number): number {
  const clamped = numberInRange(value, range[0], range[1], fallback)
  return Math.round(clamped * 2) / 2
}

function uniqueFolderPaths(value: readonly unknown[], max: number): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const path = typeof item === 'string' ? item.trim().replace(/^\/+|\/+$/g, '').slice(0, 120) : ''
    // The server compares folder names with COLLATE NOCASE, so two spellings of one folder would
    // otherwise occupy two slots that downrank exactly the same notes.
    const key = path.toLowerCase()
    if (!path || seen.has(key)) continue
    seen.add(key)
    out.push(path)
    if (out.length >= max) break
  }
  return out
}


/**
 * A handle's glyph or a style's icon: invisible code points go, because the glyph is painted into a
 * fixed box where a control character would leave an empty handle the reader cannot find.
 */
function draggerGlyph(value: unknown, fallback: string, max: number): string {
  if (typeof value !== 'string') return fallback
  const kept = Array.from(value).filter((character) => !/[\p{Cc}\p{Cf}]/u.test(character)).slice(0, max).join('')
  return kept === '' ? fallback : kept
}

/**
 * A style's template keeps its line breaks — a multi-line block is the point of the field — but
 * nothing else invisible survives, so a stored template cannot smuggle a tab-run or a control byte
 * into a note.
 */
function draggerTemplate(value: unknown, max: number, keepLineBreaks: boolean): string {
  if (typeof value !== 'string') return ''
  return Array.from(value)
    .filter((character) => keepLineBreaks && (character === '\n' || character === '\t')
      || !/[\p{Cc}\p{Cf}]/u.test(character))
    .slice(0, max)
    .join('')
}

function draggerBlockStyles(value: unknown): DraggerBlockStyle[] {
  const styles = sanitizeBlockStyles(value)
  // A patch that left the editor alone is detected by comparing its keys by reference, so a stored
  // list that is already in the shape the sanitizer would write goes back out as the same array.
  return sameBlockStyles(value, styles) ? (value as DraggerBlockStyle[]) : styles
}

function sanitizeBlockStyles(value: unknown): DraggerBlockStyle[] {
  if (!Array.isArray(value)) return []
  const styles: DraggerBlockStyle[] = []
  const seen = new Set<string>()
  for (const entry of value.slice(0, DRAGGER_BLOCK_STYLES_MAX)) {
    // A non-record reads as an empty one, and an empty record fails the id and token checks below.
    const record = asRecord(entry)
    const id = typeof record.id === 'string' ? record.id : ''
    const template = draggerTemplate(record.template, DRAGGER_STYLE_TEMPLATE_MAX, true)
    if (!DRAGGER_STYLE_ID.test(id) || seen.has(id)) continue
    if (!template.includes(DRAGGER_CONTENT_TOKEN)) continue
    const label = draggerTemplate(record.label, DRAGGER_STYLE_LABEL_MAX, false).trim()
    if (label === '') continue
    const style: DraggerBlockStyle = { id, label, icon: draggerGlyph(record.icon, '', DRAGGER_STYLE_ICON_MAX), template }
    const linePrefix = draggerTemplate(record.linePrefix, DRAGGER_STYLE_PREFIX_MAX, false)
    if (linePrefix !== '') style.linePrefix = linePrefix
    const variables = draggerStyleVariables(record.variables)
    if (Object.keys(variables).length > 0) style.variables = variables
    seen.add(id)
    styles.push(style)
  }
  return styles
}

function draggerStyleVariables(value: unknown): Record<string, string> {
  const source = asRecord(value)
  const kept: Record<string, string> = {}
  for (const name of Object.keys(source).sort()) {
    if (Object.keys(kept).length >= DRAGGER_STYLE_VARIABLES_MAX) break
    if (name === 'content' || !DRAGGER_VARIABLE_NAME.test(name)) continue
    kept[name] = draggerTemplate(source[name], DRAGGER_STYLE_VALUE_MAX, true)
  }
  return kept
}

/**
 * One menu list: unknown, repeated, or non-string rows drop the whole list back to its default, so a
 * tampered order cannot hide a command the reader still expects. Missing rows are re-appended in
 * canonical order, which lets a new command join a list an older device already arranged.
 */
function draggerMenuOrder(value: unknown, expected: readonly string[], fallback: readonly string[]): string[] {
  if (!Array.isArray(value)) return [...expected]
  const seen = new Set<string>()
  for (const entry of value) {
    if (typeof entry !== 'string' || !expected.includes(entry) || seen.has(entry)) return [...fallback]
    seen.add(entry)
  }
  return [...value as string[], ...expected.filter((id) => !seen.has(id))]
}

function draggerMenuOrders(value: unknown, styleIds: readonly string[]): DraggerMenuOrders {
  const source = asRecord(value)
  const next: DraggerMenuOrders = {
    root: draggerMenuOrder(source.root, DRAGGER_MENU_ROOT_IDS, DEFAULT_SETTINGS.editor.draggerMenuOrders.root) as DraggerMenuRootItemId[],
    heading: draggerMenuOrder(source.heading, DRAGGER_HEADING_ITEM_IDS, DEFAULT_SETTINGS.editor.draggerMenuOrders.heading),
    list: draggerMenuOrder(source.list, DRAGGER_LIST_ITEM_IDS, DEFAULT_SETTINGS.editor.draggerMenuOrders.list),
    callout: draggerMenuOrder(source.callout, DRAGGER_CALLOUT_ITEM_IDS, DEFAULT_SETTINGS.editor.draggerMenuOrders.callout),
    custom: draggerKnownStyleOrder(source.custom, styleIds),
  }
  return sameMenuOrders(value, next) ? (value as DraggerMenuOrders) : next
}

/** Every list in `value` spelled exactly as `next` spells it — same rows, same order. */
function sameMenuOrders(value: unknown, next: DraggerMenuOrders): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const source = value as Record<string, unknown>
  return (Object.keys(next) as (keyof DraggerMenuOrders)[]).every((key) => {
    const stored = source[key]
    return Array.isArray(stored) && stored.length === next[key].length
      && next[key].every((id, index) => stored[index] === id)
  })
}

/** Every style in `value` carrying the same fields, in the same order, as `next` writes them. */
function sameBlockStyles(value: unknown, next: DraggerBlockStyle[]): boolean {
  if (!Array.isArray(value) || value.length !== next.length) return false
  return next.every((style, index) => {
    const stored = asRecord(value[index])
    const keys = ['id', 'label', 'icon', 'template', 'linePrefix', 'variables'] as const
    return keys.every((key) => sameStyleField(stored[key], style[key]))
  })
}

function sameStyleField(stored: unknown, wanted: unknown): boolean {
  if (wanted === undefined) return stored === undefined || stored === null || stored === ''
  if (wanted && typeof wanted === 'object') {
    const source = asRecord(stored)
    const keys = Object.keys(wanted as Record<string, unknown>)
    return Object.keys(source).length === keys.length
      && keys.every((key) => source[key] === (wanted as Record<string, unknown>)[key])
  }
  return stored === wanted
}

function draggerKnownStyleOrder(value: unknown, styleIds: readonly string[]): string[] {
  const kept: string[] = []
  const seen = new Set<string>()
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry !== 'string' || !styleIds.includes(entry) || seen.has(entry)) continue
      seen.add(entry)
      kept.push(entry)
    }
  }
  // A style the order never heard of would be a menu row nobody can reach, so it joins the end: an
  // order can be re-arranged, a style the menu lost cannot be found again.
  return [...kept, ...styleIds.filter((id) => !seen.has(id))]
}

/**
 * Every group a settings patch may carry.
 *
 * Read off the defaults rather than written out by hand: a group named here and not there is a panel
 * whose switches move and never save, which is exactly how `tasks` was lost the first time.
 */
const SETTINGS_SECTIONS = Object.keys(DEFAULT_SETTINGS) as (keyof UserSettings)[]

export function normalizeTodoTags(value: unknown): string {
  if (typeof value !== 'string')
    return ''
  const seen = new Set<string>()
  for (const part of value.split(',')) {
    const tag = part.trim().replace(/^#/, '').slice(0, LIMITS.tagNameMaxLength)
    if (tag)
      seen.add(tag)
    if (seen.size === TODO_TAG_LIST_MAX)
      break
  }
  return [...seen].join(',')
}

/**
 * The reader's default reminder tier.
 *
 * Read from the one list rather than a copy of it: a validator that has never heard of a tier folds the
 * setting to null, and the panel keeps showing the choice the merge silently threw away — which is the
 * shape this function's four-item list used to be. `none` is not a default, so it means "no reminder".
 */
function todoRemindOffset(value: unknown): TodoSettings['defaultRemind'] {
  return isRemindOffset(value) && value !== 'none' ? value : null
}

/**
 * A stored daily or weekly goal: a whole count inside `TODO_GOAL_RANGE`, or null for no goal.
 *
 * Zero, a negative number, an empty field and anything that is not a finite number all read as
 * "off": a goal of nothing is not a goal, and one spelling for that is what keeps every reader of
 * the settings from testing two shapes. A fraction is rounded because a goal counts tasks, and an
 * over-long number is held to the same ceiling the field offers.
 */
function todoGoal(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return null
  const rounded = Math.round(value)
  if (rounded <= TODO_GOAL_RANGE[0])
    return null
  return Math.min(TODO_GOAL_RANGE[1], rounded)
}

/**
 * The focus subgroup, rebuilt from whatever the account blob carried.
 *
 * Every key is read out of the stored object rather than kept as it arrived, so a blob that names a
 * strategy the overlay does not implement, or a length outside the field's own edges, reads back as
 * something the overlay can actually run: a word that is not a strategy or a sound is the default,
 * a number too long or too short is held to the edge it crossed, and anything that is not a finite
 * number at all is the documented default. A missing subgroup, a half-written one and one that
 * arrived as a string all take the same path, so no reader is left holding a session with no length.
 */
function todoFocusSettings(value: unknown): TodoFocusSettings {
  const src = asRecord(value)
  const pomodoro = asRecord(src.pomodoro)
  const flowtime = asRecord(src.flowtime)
  return {
    enabled: booleanValue(src.enabled, DEFAULT_TODO_FOCUS.enabled),
    strategy: enumValue(src.strategy, TODO_FOCUS_STRATEGIES, DEFAULT_TODO_FOCUS.strategy),
    defaultMinutes: focusMinutes(src.defaultMinutes, DEFAULT_TODO_FOCUS.defaultMinutes),
    pomodoro: {
      work: focusMinutes(pomodoro.work, DEFAULT_TODO_FOCUS.pomodoro.work),
      short: focusMinutes(pomodoro.short, DEFAULT_TODO_FOCUS.pomodoro.short),
      long: focusMinutes(pomodoro.long, DEFAULT_TODO_FOCUS.pomodoro.long),
      every: integerInRange(
        pomodoro.every,
        TODO_POMODORO_EVERY_RANGE[0],
        TODO_POMODORO_EVERY_RANGE[1],
        DEFAULT_TODO_FOCUS.pomodoro.every,
      ),
    },
    flowtime: {
      breakEnabled: booleanValue(flowtime.breakEnabled, DEFAULT_TODO_FOCUS.flowtime.breakEnabled),
      breakPercentage: integerInRange(
        flowtime.breakPercentage,
        TODO_FLOWTIME_BREAK_PERCENT_RANGE[0],
        TODO_FLOWTIME_BREAK_PERCENT_RANGE[1],
        DEFAULT_TODO_FOCUS.flowtime.breakPercentage,
      ),
    },
    pauseTrackingDuringBreak: booleanValue(
      src.pauseTrackingDuringBreak,
      DEFAULT_TODO_FOCUS.pauseTrackingDuringBreak,
    ),
    // Every level is stored even while the overlay is the only thing that would play one: the panel
    // shows this row once the cues exist, and a setting the merge skipped is one it could never save.
    sound: enumValue(src.sound, TODO_FOCUS_SOUNDS, DEFAULT_TODO_FOCUS.sound),
  }
}

/**
 * The finish-day subgroup.
 *
 * `dailyEstimateMinutes` shares {@link todoGoal}'s spelling of "none" — zero, an empty field and
 * anything that is not a number all store null — because a day with no plan is not a day planned for
 * zero minutes, and the load the page divides by needs one way to say it has no denominator.
 */
function todoWorkdaySettings(value: unknown): TodoWorkdaySettings {
  const src = asRecord(value)
  const estimate = src.dailyEstimateMinutes
  return {
    dailyEstimateMinutes: typeof estimate === 'number' && Number.isFinite(estimate)
      ? todoWorkdayEstimate(estimate)
      : null,
    finishDayEnabled: booleanValue(src.finishDayEnabled, DEFAULT_TODO_WORKDAY.finishDayEnabled),
  }
}

/**
 * A stored daily estimate: a whole number of minutes inside `TODO_WORKDAY_ESTIMATE_RANGE`, or null for
 * no plan. Zero and anything below the floor read as none, a fraction rounds to the minute it was
 * meant to be, and a number over the ceiling is held to it — the same three edges the field offers.
 */
function todoWorkdayEstimate(value: number): number | null {
  const rounded = Math.round(value)
  if (rounded < TODO_WORKDAY_ESTIMATE_RANGE[0])
    return null
  return Math.min(TODO_WORKDAY_ESTIMATE_RANGE[1], rounded)
}

/** A whole-minute focus length held to `TODO_FOCUS_MINUTES_RANGE`; see {@link todoFocusSettings}. */
function focusMinutes(value: unknown, fallback: number): number {
  return integerInRange(value, TODO_FOCUS_MINUTES_RANGE[0], TODO_FOCUS_MINUTES_RANGE[1], fallback)
}

function sameFlatRecord(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key])
}

export function mergeSettingsPatch(current: unknown, patch: unknown): UserSettings {
  const previous = asRecord(current)
  const incoming = asRecord(patch)
  const combined: Record<string, unknown> = { ...previous }
  for (const section of SETTINGS_SECTIONS) {
    const delta = asRecord(incoming[section])
    combined[section] = Object.keys(delta).length
      ? { ...asRecord(previous[section]), ...delta }
      : previous[section]
  }
  // A board-keyed map is patched one entry at a time; a shallow merge would drop the other boards.
  const notificationPatch = asRecord(asRecord(incoming.project).notifications)
  if (Object.keys(notificationPatch).length) {
    combined.project = {
      ...asRecord(previous.project),
      ...asRecord(incoming.project),
      notifications: { ...asRecord(asRecord(previous.project).notifications), ...notificationPatch },
    }
  }
  const personalViewsPatch = asRecord(asRecord(incoming.project).personalViews)
  if (Object.keys(personalViewsPatch).length) {
    combined.project = {
      ...asRecord(previous.project),
      ...asRecord(incoming.project),
      personalViews: { ...asRecord(asRecord(previous.project).personalViews), ...personalViewsPatch },
    }
  }
  const next: Record<string, unknown> = { ...mergeSettings(combined) }
  for (const section of SETTINGS_SECTIONS) {
    const before = asRecord(previous[section])
    if (Object.keys(before).length && sameFlatRecord(asRecord(next[section]), before))
      next[section] = before
  }
  return next as unknown as UserSettings
}

function cloneDefaultSettings(): UserSettings {
  return {
    appearance: { ...DEFAULT_SETTINGS.appearance },
    editor: {
      ...DEFAULT_SETTINGS.editor,
      draggerMenuOrders: {
        root: [...DEFAULT_SETTINGS.editor.draggerMenuOrders.root],
        heading: [...DEFAULT_SETTINGS.editor.draggerMenuOrders.heading],
        list: [...DEFAULT_SETTINGS.editor.draggerMenuOrders.list],
        callout: [...DEFAULT_SETTINGS.editor.draggerMenuOrders.callout],
        custom: [...DEFAULT_SETTINGS.editor.draggerMenuOrders.custom],
      },
      draggerBlockStyles: [],
    },
    linter: {
      ...DEFAULT_LINTER_SETTINGS,
      ruleConfigs: {},
      customRegexes: [],
      foldersToIgnore: [],
      filesToIgnore: [],
      commonStyles: { ...DEFAULT_LINTER_SETTINGS.commonStyles },
    },
    preview: { ...DEFAULT_SETTINGS.preview },
    properties: {
      ...DEFAULT_SETTINGS.properties,
      coverProperties: [...DEFAULT_SETTINGS.properties.coverProperties],
      hidden: [...DEFAULT_SETTINGS.properties.hidden],
      hiddenWhenEmpty: [...DEFAULT_SETTINGS.properties.hiddenWhenEmpty],
      colors: {},
      progress: {},
      formats: {},
      selectOptions: {},
    },
    backup: { ...DEFAULT_SETTINGS.backup },
    emailBackup: { ...DEFAULT_SETTINGS.emailBackup },
    sync: { ...DEFAULT_SETTINGS.sync },
    notes: { ...DEFAULT_SETTINGS.notes, offlineNoteIds: [] },
    search: {
      ...DEFAULT_SETTINGS.search,
      weightCustomProperties: [],
      downrankedFolders: [],
      savedSearches: [],
    },
    dataview: {
      ...DEFAULT_SETTINGS.dataview,
      savedQueries: [],
    },
    tasks: {
      ...DEFAULT_SETTINGS.tasks,
      statuses: [],
      defaultHiddenFields: [],
    },
    rss: { ...DEFAULT_SETTINGS.rss, savedViews: [] },
    templater: {
      ...DEFAULT_SETTINGS.templater,
      folderTemplates: [],
      fileTemplates: [],
      ignoreFoldersOnCreation: [],
      startupTemplates: [],
      templateHotkeys: [],
    },
    todo: {
      ...DEFAULT_SETTINGS.todo,
      savedFilters: [],
      templates: [],
      // A nested subgroup needs its own copy: a shallow spread would hand every clone the same
      // `pomodoro` object, and one reader's edit would show up in the next one's defaults.
      focus: {
        ...DEFAULT_TODO_FOCUS,
        pomodoro: { ...DEFAULT_TODO_FOCUS.pomodoro },
        flowtime: { ...DEFAULT_TODO_FOCUS.flowtime },
      },
      workday: { ...DEFAULT_TODO_WORKDAY },
    },
    project: {
      pinnedBoards: [...DEFAULT_SETTINGS.project.pinnedBoards],
      starredBoards: [...DEFAULT_SETTINGS.project.starredBoards],
      notifications: { ...DEFAULT_SETTINGS.project.notifications },
      personalViews: { ...DEFAULT_SETTINGS.project.personalViews },
      capacityMinutesPerWeek: DEFAULT_SETTINGS.project.capacityMinutesPerWeek,
    },
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function enumValue<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return typeof value === 'string' && allowed.includes(value as T) ? (value as T) : fallback
}

/**
 * A hand-typed accent colour, or the previous one.
 *
 * Settings arrive as JSON a reader can edit anywhere, so the value is matched rather than trusted: a stray
 * `#` would otherwise reach `--accent` and silently leave the interface without a highlight colour.
 */
export function isAccentColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/.test(value.toLowerCase())
}

function accentColorValue(value: unknown, fallback: string): string {
  return isAccentColor(value) ? value.toLowerCase() : fallback
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function numberInRange(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback
}

function integerInRange(value: unknown, min: number, max: number, fallback: number): number {
  return Math.round(numberInRange(value, min, max, fallback))
}
