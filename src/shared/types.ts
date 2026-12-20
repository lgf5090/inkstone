


import type { CoverPosition, CoverShape } from './property-decorations'
import type { ProjectViewFields } from './project/model'
import type { RemindOffset, TodoTask } from './todos/model'

export type UserRole = 'owner' | 'member'

export interface PublicUser {
  id: string
  login: string
  name: string
  avatarUrl: string
  role: UserRole
  createdAt: number

  username: string
}

export interface SiteInfo {
  name: string

  initialized: boolean

  registrationOpen: boolean

  r2Enabled: boolean

  kvEnabled: boolean

  attachmentStorage: 'r2' | 'kv' | null

  realtimeEnabled: boolean
  version?: string
}

export interface SessionInfo {
  user: PublicUser | null
  site: SiteInfo
  settings: UserSettings | null
}

export interface TotpLoginChallenge {
  twoFactorRequired: true
  challengeToken: string
  expiresAt: number
}

export type PasswordLoginResult = SessionInfo | TotpLoginChallenge

export type TotpLoginResult = SessionInfo & {
  recoveryCodeUsed: boolean
  recoveryCodesRemaining: number | null
}

export interface TotpStatus {
  available: boolean
  enabled: boolean
  enabledAt: number | null
  recoveryCodesRemaining: number
}

export interface TotpSetupInfo {
  setupToken: string
  secret: string
  uri: string
  expiresAt: number
}

export interface TotpRecoveryCodesResult {
  recoveryCodes: string[]
  recoveryCodesRemaining: number
  generatedAt: number
}

export type UpdateCheckStatus = 'ok' | 'unavailable'

export interface UpdateCheckResponse {
  currentVersion: string
  latestVersion: string | null
  updateUrl: string | null
  checkedAt: number | null
  status: UpdateCheckStatus
}


export type ThemePref = 'light' | 'dark' | 'system'
export type AppLocale = 'zh-CN' | 'en-US'
export type AccentName = 'cinnabar' | 'indigo' | 'celadon' | 'amber' | 'terracotta' | 'wisteria' | 'graphite' | 'custom'
export type BackgroundName = 'paper' | 'white'
export type UiDensity = 'comfortable' | 'compact'
export type ProseFont = 'sans' | 'serif'
export type ProseWidth = 'narrow' | 'normal' | 'wide' | 'full'
export type EditorLayout = 'live' | 'split' | 'preview'
export type BackupSchedule = 'off' | 'hourly' | 'sixHourly' | 'daily' | 'weekly' | 'monthly' | 'yearly'

import type { LinterSettings } from './linter'

export interface AppearanceSettings {
  language: AppLocale
  theme: ThemePref
  accent: AccentName
  /**
   * The colour behind `accent: 'custom'`, as `#rrggbb`.
   *
   * Only the *name* is an enum, so the picked colour has nowhere to live without this: a reader who chose
   * their own accent on one device would get the default back on the next.
   */
  accentColor: string
  background: BackgroundName
  density: UiDensity
  proseFont: ProseFont
  proseSize: number
  proseWidth: ProseWidth
  proseLineHeight: number
}

export interface EditorSettings {
  fontSize: number
  fontFamily: 'mono' | 'sans'
  lineNumbers: boolean
  typewriter: boolean
  focusMode: boolean
  spellcheck: boolean
  showToolbar: boolean
  livePreview: boolean
  tabSize: number
  autoSaveDelay: number
  codeFormatKeywordCase: CodeFormatKeywordCase
  emojiToolbarButton: boolean
  emojiInsertFormat: EmojiInsertFormat
  emojiSkinTone: SkinTone
  linkEditor: boolean
  linkEditorTrigger: LinkEditorTrigger
  linkEditorModifier: LinkEditorModifier
  linkEditorSuggest: boolean
  linkEditorValidate: boolean
  linkEditorSyncAlias: boolean
  linkEditorAliasMode: LinkEditorAliasMode
  linkEditorAliasSeparator: string
  linkEditorKeepsText: boolean
  linkEditorEmbedToggle: boolean
  linkEditorPadNew: boolean
  linkEditorQuickSelect: boolean
  pasteLink: boolean
  pasteLinkReverse: boolean
  pasteLinkNothing: PasteLinkNothing
  pasteLinkImageEmbed: boolean
  pasteLinkBareAddress: boolean
  pasteLinkInternalNote: boolean
  pasteLinkRetarget: boolean
  outliner: boolean
  outlinerEnter: boolean
  outlinerShiftEnter: boolean
  outlinerTab: boolean
  outlinerCursor: OutlinerCursorStick
  outlinerSelectAll: boolean
  outlinerMoveKeys: boolean
  outlinerFoldKeys: boolean
  outlinerGuides: boolean
  outlinerGuideClick: OutlinerGuideClick
  outlinerDrag: boolean
  dragger: boolean
  draggerHandles: DraggerHandleVisibility
  draggerHandleIcon: DraggerHandleIcon
  draggerHandleGlyph: string
  draggerHandleSize: number
  draggerHandleOffset: number
  draggerHandleSide: DraggerGutterSide
  draggerHandleColorMode: DraggerColorMode
  draggerHandleColor: string
  draggerIndicatorColorMode: DraggerColorMode
  draggerIndicatorColor: string
  draggerMultiSelect: boolean
  draggerMultiSelectMs: number
  draggerMobileArmMs: number
  draggerAutoScroll: boolean
  draggerAutoScrollEdge: number
  draggerAutoScrollSpeed: number
  draggerHighlight: boolean
  draggerSelectionStyle: DraggerSelectionStyle
  draggerMobileTextDrag: boolean
  draggerExitDragModeAfterDrop: boolean
  draggerDragModeButton: boolean
  draggerMoveKeys: boolean
  draggerMenuOrders: DraggerMenuOrders
  draggerBlockStyles: DraggerBlockStyle[]
}

/** When the block handle shows itself: on the hovered block, on every block, or never. */
export type DraggerHandleVisibility = 'hover' | 'always' | 'hidden'

/** The handle's drawn shape. `custom` renders `draggerHandleGlyph` instead of a built-in. */
export type DraggerHandleIcon = 'dot' | 'grip-dots' | 'grip-lines' | 'square' | 'custom'

/** Which side of the text the handle sits on. */
export type DraggerGutterSide = 'left' | 'right'

/** Theme follows the account's accent; custom uses the stored hex color. */
export type DraggerColorMode = 'theme' | 'custom'

/** How the block being dragged, and a list drop area, are painted. */
export type DraggerSelectionStyle = 'outline' | 'subtle' | 'filled'

/** One entry of the handle's popup menu, in the order the reader wants them. */
export type DraggerMenuRootItemId =
  | 'paragraph'
  | 'heading'
  | 'list'
  | 'quote'
  | 'callout'
  | 'code-block'
  | 'math-block'
  | 'custom'

/** The four submenus' rows: heading levels, list marker kinds, callout flavors, saved styles. */
export type DraggerMenuGroupId = 'heading' | 'list' | 'callout' | 'custom'

export interface DraggerMenuOrders {
  root: DraggerMenuRootItemId[]
  heading: string[]
  list: string[]
  callout: string[]
  custom: string[]
}

/**
 * A block style the reader defined: the markdown the menu writes, and the copy the menu shows.
 *
 * `template` holds the block's text as `${content}` and may name other tokens that `variables`
 * fills in; `linePrefix` is put in front of every line of the content, which is what makes a
 * callout's `> ` run down the block instead of only its first line.
 */
export interface DraggerBlockStyle {
  id: string
  label: string
  /** A glyph the menu shows before the label — emoji or short text, never markup. */
  icon: string
  template: string
  linePrefix?: string
  variables?: Record<string, string>
}

/** What a paste does when the author selected nothing: the plain paste, the word under the caret, an
 * empty `[](url)` with the caret waiting inside the brackets, or the bare `<url>` autolink. */
export type PasteLinkNothing = 'plain' | 'word' | 'inline' | 'bare'

export type OutlinerCursorStick = 'never' | 'bullet' | 'bullet-and-checkbox'

export type OutlinerGuideClick = 'none' | 'fold'

/** Which gesture opens the inline link editor over a link. */
export type LinkEditorTrigger = 'click' | 'double-click'

/** The key that has to be held for that gesture to open the editor. */
export type LinkEditorModifier = 'none' | 'ctrl' | 'alt' | 'shift'

/** How a picked heading names itself in the display-text field. */
export type LinkEditorAliasMode = 'heading' | 'note-then-heading' | 'heading-then-note'

export type CodeFormatKeywordCase = 'upper' | 'lower' | 'keep'

/** 0 draws the glyph as the set ships it; 1-5 are the Fitzpatrick modifiers, light to dark. */
export type SkinTone = 0 | 1 | 2 | 3 | 4 | 5

/** What picking an emoji writes: the glyph itself, or the `:code:` that stands for it. */
export type EmojiInsertFormat = 'native' | 'shortcode'

export type PinnedWindowSizeName = 'small' | 'medium' | 'large' | 'custom'
export type OutlineModeName = 'sidebar' | 'floating-always' | 'floating-hover' | 'floating-circle'
export type OutlineAutoExpandName = 'off' | 'ancestors'
export type OutlineTextDirectionName = 'system' | 'text'

export interface PreviewSettings {
  layout: EditorLayout
  syncScroll: boolean
  showToc: boolean
  outlineMode: OutlineModeName
  outlineDefaultLevel: number
  outlineShowProgress: boolean
  outlineAutoExpand: OutlineAutoExpandName
  outlineTooltipSide: 'left' | 'right'
  outlineTruncateLength: number
  outlineMarkdownLabels: boolean
  outlineHoverPeek: boolean
  outlineTextDirection: OutlineTextDirectionName
  outlineShowReadingTime: boolean
  outlineReadingSpeed: number
  outlineDragEdits: boolean
  outlineKeepSearch: boolean
  outlineLocateByCursor: boolean
  /** Right-click (or a long press) opens the note's own menu instead of the browser's. */
  contextMenu: boolean
  /** The clipboard and history strip above the menu's rows. */
  contextMenuToolbar: boolean
  /** The filter box that narrows the menu to what the query matches. */
  contextMenuSearch: boolean
  math: boolean
  mermaid: boolean
  chart: boolean
  emojiShortcodes: boolean
  codeBlockCollapse: boolean
  codeBlockCollapseLines: number
  remoteImages: 'allow' | 'click'
  codeFormatButton: boolean
  /**
   * Which face a a json fence block opens with. The block can still be switched per fence with `view=`, and
   * this only says what a block that does not say for itself shows.
   */
  jsonView: 'source' | 'tree' | 'map'
  /** How deep the structure and mind-map faces arrive folded; 0 folds everything below the root. */
  jsonFold: number
  /** Whether those faces may write back into the note, or only read it. */
  jsonEditable: boolean
  /** Accept the shapes `JSON.parse` refuses — comments, trailing commas, unquoted keys — and say so. */
  jsonTolerant: boolean
  tableBubbleMenu: boolean
  /** The settings bar and drag handles on a `::: media` layout block. */
  mediaToolbar: boolean
  /** Pictures dropped or pasted together are bundled into one layout block. */
  mediaAutoBundle: boolean
  /** A bundled block starts floated, so the note's text runs beside it. */
  mediaAutoBundleWrap: boolean
  linkHover: boolean
  /** Plain links, bare addresses and pictures get a preview card of their own. */
  linkHoverLinks: boolean
  linkHoverDelayMs: number
  linkPreviewLength: number
  pinnedWindowSize: PinnedWindowSizeName
  pinnedWindowWidth: number
  pinnedWindowHeight: number
  /** Whether a show opens with the slide list already beside it. The room still
   * decides the ceiling: a phone never gets one it has no space for. */
  presentationSlideList: boolean
  /** Whether a chart plays its entrance on the projector, or arrives drawn. */
  presentationChartAnimation: boolean
  /** Whether the controls and the list fade out while the presenter is idle. */
  presentationAutoHideChrome: boolean
}

export interface PropertyColorChoice {
  pill?: string | null
  text?: string | null
}

export interface PropertyProgressChoice {
  max?: number | null
  maxProperty?: string | null
  variant?: 'bar' | 'circle'
}

export interface PropertyFormatChoice {
  template?: string | null
  markdown?: boolean
}

export type PropertyQuickSearchKey = 'off' | 'ctrl' | 'alt' | 'meta'

export interface PropertySettings {
  enabled: boolean
  showBanner: boolean
  showCover: boolean
  showIcon: boolean
  bannerProperty: string
  iconProperty: string
  coverProperties: string[]
  coverShapeProperty: string
  coverPositionProperty: string
  bannerPositionProperty: string
  coverShape: CoverShape
  coverPosition: CoverPosition
  coverWidth: number
  coverWidth2: number
  coverWidth3: number
  coverMaxHeight: number
  bannerHeight: number
  bannerFade: boolean
  bannerPosition: number
  iconSize: number
  iconInline: boolean
  coloredValues: boolean
  hideHeader: boolean
  hideAddButton: boolean
  hideWholeBlockWhenEmpty: boolean
  revealHidden: boolean
  hidden: string[]
  hiddenWhenEmpty: string[]
  hideAllEmpty: boolean
  colors: Record<string, Record<string, PropertyColorChoice>>
  useCustomDateFormats: boolean
  dateFormat: string
  dateTimeFormat: string
  relativeDateColors: boolean
  datePastColor: string | null
  datePresentColor: string | null
  dateFutureColor: string | null
  progress: Record<string, PropertyProgressChoice>
  formats: Record<string, PropertyFormatChoice>
  selectOptions: Record<string, string[]>
  quickSearchKey: PropertyQuickSearchKey
}

export interface BackupSettings {
  schedule: BackupSchedule
  retentionCount: number
}

export interface EmailBackupSettings {
  enabled: boolean
  includeAttachments: boolean
}
export interface SyncSettings {
  realtime: boolean
  pollIntervalMs: number
}

export interface NotesSettings {
  todoTag: string
  /**
   * Inserted at the top of every new note. Empty or whitespace-only yields a
   * blank note. Capped by `NEW_NOTE_TEMPLATE_MAX_LENGTH`, which is also the
   * limit the server applies when persisting settings.
   */
  newNoteTemplate: string
  /** Rewrite the front matter `title` property whenever the note title changes. */
  syncTitleToFrontMatter: boolean
  /** Adopt a changed front matter `title` property as the note title. */
  syncFrontMatterTitle: boolean
  /** Minutes an unlocked note stays readable before it locks again. */
  lockTimeoutMinutes: number
  versionRetentionCount: number
  offlineNoteIds: string[]
}

export interface NoteTemplateCategory {
  id: string
  name: string
  /** True for categories shipped with the app; they cannot be renamed or deleted. */
  builtin: boolean
  position: number
  createdAt: number
  /** Appearance is optional because stored libraries predate it; absent means "derive it". */
  icon?: string | null
  color?: string | null
}

export interface NoteTemplate {
  id: string
  categoryId: string | null
  name: string
  description: string
  content: string
  /** True for templates shipped with the app; they can be edited but not deleted. */
  builtin: boolean
  isPinned: boolean
  isStarred: boolean
  /** Free-form labels shown in the gallery and used as a filter. */
  tags: string[]
  /** Manual sort position within the category; falls back to recency when absent. */
  position?: number
  createdAt: number
  updatedAt: number
}

export interface CommunityTemplate {
  id: string
  authorId: string
  authorName: string
  name: string
  description: string
  content: string
  tags: string[]
  category: string
  /** How many other accounts added this template to their own library. */
  uses: number
  createdAt: number
}

export interface CommunityTemplateInput {
  id?: string
  name: string
  description: string
  content: string
  tags: string[]
  category: string
}

/**
 * How far the local index bends to meet a mistyped word: `0` exact, `1` up to one edit on a long
 * word, `2` up to two.
 */
export type OmnisearchFuzziness = '0' | '1' | '2'

/** The window inside which a recently edited note is lifted in the ranking. */
export type OmnisearchRecencyCutoff = 'disabled' | 'day' | 'week' | 'month'

export interface SearchWeightProperty {
  /** A front matter property whose values should lift the notes that carry them. */
  name: string
  weight: number
}

export interface SavedNoteSearch {
  id: string
  name: string
  query: string
}

export interface SearchSettings {
  /** Turning the local index off leaves the note list's server search untouched. */
  enabled: boolean
  /** Keep the built index between sessions instead of rebuilding it on every start. */
  useCache: boolean
  ribbonButton: boolean
  showExcerpt: boolean
  /** Strip Markdown markup from the excerpt instead of showing the source. */
  plainExcerpt: boolean
  renderLineReturnInExcerpts: boolean
  showCreateButton: boolean
  showPreviousQueryResults: boolean
  /** How many embedded documents a result may pull in; `0` hides them. */
  maxEmbeds: number
  maxResults: number
  fuzziness: OmnisearchFuzziness
  /** Prefix only from three characters, which trades recall for speed on a big vault. */
  simpleSearch: boolean
  ignoreDiacritics: boolean
  splitCamelCase: boolean
  /** Index adjacent Han pairs, so a two-character word is found as a word. */
  cjkBigrams: boolean
  pinyinSearch: boolean
  recencyBoost: OmnisearchRecencyCutoff
  weightTitle: number
  weightFolder: number
  weightH1: number
  weightH2: number
  weightH3: number
  weightTags: number
  weightCustomProperties: SearchWeightProperty[]
  /** Folder paths whose notes stay searchable but rank lower. */
  downrankedFolders: string[]
  /** Archived notes are usually noise: hide them instead of only ranking them lower. */
  hideArchived: boolean
  /** A front matter key, `#heading`, or empty for the note title. */
  displayTitleProperty: string
  maxIndexedNotes: number
  maxContentChars: number
  pdfOcrEnabled: boolean
  /** Ceiling on the note bodies kept on this device for excerpts. */
  indexStorageMb: number
  savedSearches?: SavedNoteSearch[]
}

/** Which parts of a template function's documentation the completion popup shows. Upstream numbers these `0`–`4`. */
export type TemplaterIntellisenseRender = '0' | '1' | '2' | '3' | '4'

/** How a template is picked for a note the reader just created. `none` never applies one. */
export type TemplaterFileCreationMode = 'none' | 'folder' | 'regex'

/** Whether a community template may carry a user script that runs, or only one that is read. */
export type TemplaterScriptPolicy = 'readonly' | 'trusted'

/** One folder rule: a new note filed here gets this template applied. */
export interface TemplaterFolderTrigger {
  /** `null` is the tree root, which is a folder the reader can pick. */
  folderId: string | null
  templateId: string
}

/** One pattern rule: a new note whose path matches this regex gets this template applied. */
export interface TemplaterFileTrigger {
  regex: string
  templateId: string
}

/**
 * The chords a reader bound to one template, and what each chord does.
 *
 * `combo` is `null` rather than absent or empty because the settings screen shows one row per template:
 * a row that exists but has no chord yet is a state the reader is in the middle of, not a different shape.
 */
export interface TemplaterHotkey {
  templateId: string
  combo: string | null
  insert: boolean
  create: boolean
}

/**
 * The templater section.
 *
 * What a reader *runs* is not here: templates are rows in the template library, like RSS feeds are rows in
 * their own library. This section carries the switches, the trigger lists and the chords — the small,
 * always-needed part — because the whole blob is read on every start and written as one request.
 *
 * Two upstream settings are deliberately missing: the dangerous ones that decide *whether a template runs at
 * all* on this device (`triggerOnFileCreation`, `enableStartupTemplates`) live in
 * `client/lib/templater/device-prefs.ts` instead, so a reader's phone cannot start executing templates on
 * their desktop just because they enabled it there once.
 */
export interface TemplaterSettings {
  syntaxHighlighting: boolean
  /** Mobile gets its own switch because upstream found the decorations costly on a small screen. */
  syntaxHighlightingMobile: boolean
  /** After a run, jump straight to the first `tp.file.cursor()` spot without waiting for the command. */
  autoJumpToCursor: boolean
  /** After creating a note from a template, focus the body rather than the title field. */
  jumpToContentAfterCreate: boolean
  intellisenseRender: TemplaterIntellisenseRender
  fileCreationMode: TemplaterFileCreationMode
  folderTemplates: TemplaterFolderTrigger[]
  fileTemplates: TemplaterFileTrigger[]
  /** Folders whose new notes are never triggered on, whatever the mode says. */
  ignoreFoldersOnCreation: string[]
  startupTemplates: string[]
  templateHotkeys: TemplaterHotkey[]
  /** The folder user scripts are read from; `null` is "no scripts", and the empty string normalises to it. */
  userScriptsFolderId: string | null
  communityScriptPolicy: TemplaterScriptPolicy
  /** The reader's switch for `tp.web.*`. Off means a template's web calls are refused, not proxied. */
  webRequestsEnabled: boolean
}

export interface UserSettings {
  appearance: AppearanceSettings
  /** The markdown linter: which rules are on, what each one wants, and what to leave alone. */
  linter: LinterSettings
  editor: EditorSettings
  preview: PreviewSettings
  properties: PropertySettings
  backup: BackupSettings
  emailBackup: EmailBackupSettings
  sync: SyncSettings
  notes: NotesSettings
  search: SearchSettings
  dataview: DataviewSettings
  tasks: TasksSettings
  rss: RssSettings
  templater: TemplaterSettings
  todo: TodoSettings
  project: ProjectSettings
}

/**
 * The project app's per-reader board marks. They live in the account settings rather than in one
 * browser's storage so a pin or a favourite follows the reader to the next device.
 */
export interface ProjectSettings {
  pinnedBoards: string[]
  starredBoards: string[]
  notifications: Record<string, 'all' | 'mentions' | 'off'>
  personalViews: Record<string, Partial<ProjectViewFields>>
  capacityMinutesPerWeek: number
}

/**
 * A filter line kept under a name, so the to-do sidebar can reopen it.
 *
 * `query` is the line exactly as the reader typed it in the search box, not the parameters it was read
 * into: the grammar can grow without rewriting what was saved. `id` is stable so a rename or a
 * reorder does not look like a delete plus an insert to the account snapshot.
 */
export interface SavedTodoFilter {
  id: string
  name: string
  query: string
}

/**
 * A task's shape, kept under a name so the same kind of work can be started again.
 *
 * It holds what a template is *for* — the words, the list, the tags, the steps, the estimate — and
 * deliberately none of what makes one occasion: no due date, no start date, no plan day and no
 * reminders. A template that carried yesterday's date would file today's work in the past, which is the
 * one mistake a template exists to avoid. `TaskDraft` is what it turns into, and that function is a
 * pure one in `features/todos/todo-templates.ts` so the mapping can be read on its own.
 */
export interface TodoTemplate {
  id: string
  name: string
  title: string
  description: string
  priority: TodoTask['priority']
  listId: string | null
  tags: string[]
  steps: string[]
  /** What the work is planned to take, in milliseconds, or null for no plan. */
  timeEstimate: number | null
}

/**
 * The to-do app's own preferences.
 *
 * `defaultRemind` is a rule for tasks not yet written, so it stores an offset rather than an instant:
 * there is no due date to measure from until one exists. Null means "no default reminder"; `none` is
 * folded to null by the merge so there is one spelling for nothing.
 */
export interface TodoSettings {
  defaultRemind: RemindOffset | null
  /**
   * A day's completion target, or null when the reader keeps none.
   *
   * Zero and an empty field both mean "off", and the settings merge stores that as null so there is
   * one spelling for no goal. Optional in the type for the same reason {@link savedFilters} is: a
   * settings object written by hand, or by a build before this field, may leave it out; the merge
   * fills it in, and every read of account settings goes through that merge.
   */
  dailyGoal?: number | null
  /** A week's completion target; {@link dailyGoal} says how off is spelled. */
  weeklyGoal?: number | null
  /**
   * The filter lines kept under a name.
   *
   * Optional in the type because a settings object written by hand (or by a build before this field)
   * may leave it out; `mergeSettings` always fills it in, and every read of account settings goes
   * through that merge.
   */
  savedFilters?: SavedTodoFilter[]
  singleKeyShortcuts?: boolean
  /**
   * How the focus overlay runs: which strategy, how long, and whether a break keeps counting.
   *
   * Optional for the same reason {@link savedFilters} is — the merge rebuilds the whole subgroup from
   * whatever the stored blob carried, so a blob from before this field reads as the documented
   * defaults rather than as half an object. `sound` is stored with the rest even while no cue plays
   * it: the four levels are the overlay's contract, and a setting the merge forgets is one the panel
   * cannot save.
   */
  focus?: TodoFocusSettings
  /** The finish-day page's inputs: the planned length of a working day, and whether the page is offered. */
  workday?: TodoWorkdaySettings
  /**
   * The shapes kept under a name, offered when a task is created.
   *
   * Optional for the same reason {@link savedFilters} is: the merge rebuilds this list from the stored
   * blob, so a settings object from before the field reads as no templates rather than as a missing
   * key the panel would then fail to save.
   */
  templates?: TodoTemplate[]
}

/** How a focus session is measured. See `TODO_FOCUS_STRATEGIES` for what each one means. */
export type TodoFocusStrategy = 'countdown' | 'pomodoro' | 'flowtime'

/**
 * What a focus session says out loud. `'off'` is the default; see D9 — the cues are synthesised on the
 * spot by WebAudio, so there is no audio asset behind any of these.
 */
export type TodoFocusSound = 'off' | 'tick' | 'chime' | 'both'

/** The four numbers a pomodoro cycle needs: three lengths and the round a long break comes at. */
export interface TodoPomodoroSettings {
  work: number
  short: number
  long: number
  every: number
}

/** Flowtime's only rule: after how much of the work just done a break is suggested. */
export interface TodoFlowtimeSettings {
  breakEnabled: boolean
  breakPercentage: number
}

export interface TodoFocusSettings {
  enabled: boolean
  strategy: TodoFocusStrategy
  /** The length a countdown session takes when the task it was opened from names no remaining estimate. */
  defaultMinutes: number
  pomodoro: TodoPomodoroSettings
  flowtime: TodoFlowtimeSettings
  /** Whether time entries keep running across a break, or the break is left out of the worklog. */
  pauseTrackingDuringBreak: boolean
  sound: TodoFocusSound
}

export interface TodoWorkdaySettings {
  /**
   * How many minutes of work a day plans for, or null when the reader names none.
   *
   * This is the denominator the finish-day page divides its load by. Zero and an empty field both
   * mean "no plan", stored as null so there is one spelling for it, exactly as {@link dailyGoal} does.
   */
  dailyEstimateMinutes: number | null
  finishDayEnabled: boolean
}

/** Where an article's pictures come from. `relay` keeps the reader's browser off the author's host. */
export type RssImageMode = 'relay' | 'direct' | 'off'

/** The face an article is read in. `ui` is the interface face; `serif` is the notebook's own. */
export type RssReadingFont = 'ui' | 'serif' | 'sans' | 'songti' | 'kaiti' | 'fangsong' | 'mono' | 'custom'

/** How much of each row the list shows. Compact fits about twice as many. */
export type RssListDensity = 'comfortable' | 'compact'

/** The paper an article is set on. `auto` follows the app's own light or dark scheme. */
export type RssReadingTheme = 'auto' | 'light' | 'paper' | 'sage' | 'mist' | 'dark' | 'black'

export type RssSortOrder = 'newest' | 'oldest' | 'source'

/** What the reader's own list of settings starts with when the RSS app is opened. */
export type RssDefaultFilter = 'all' | 'unread' | 'starred'

/** How a saved article's language is chosen when the model is asked to summarise it. */
export type RssAiLanguage = 'source' | 'interface'

export interface RssSavedView {
  id: string
  name: string
  channel: string
  query: string
  sort: RssSortOrder
}

/**
 * The reading preferences, as one section of the account settings.
 *
 * What a reader *subscribes to* is not here: that is the RSS library, which has its own row
 * because a few hundred feeds would crowd every other preference out of the settings column.
 */
export interface RssSettings {
  /** Minutes between automatic refreshes. 0 reads the list only when the reader asks. */
  refreshIntervalMinutes: number
  defaultFilter: RssDefaultFilter
  /** Opening an article marks it read. Off leaves the marking to the reader. */
  markReadOnOpen: boolean
  images: RssImageMode
  showThumbnails: boolean
  readingFont: RssReadingFont
  /** The article body size, in px. */
  fontSize: number
  lineHeight: number
  /** Measure width, in characters. */
  columnWidth: 28 | 36 | 44
  /** What a channel with no remembered order opens at. Each channel keeps its own choice. */
  sortOrder: RssSortOrder
  density: RssListDensity
  readingTheme: RssReadingTheme
  /** The article list's width in px; the reader takes the rest. */
  listWidth: number
  /** A font name typed by the reader, used only when {@link readingFont} is `custom`. */
  customFont: string
  /** Scrolling past a row marks it read, which is how a reader finishes a channel. */
  markReadOnScroll: boolean
  /** Character-key shortcuts are optional because they can conflict with assistive input. */
  keyboardShortcuts: boolean
  /** The folder a saved article is written to, by name. Empty asks the notebook's current one. */
  articleFolder: string
  /** The title of the note an article link is appended to, as a date pattern. Empty turns it off. */
  dailyNoteTitle: string
  aiEnabled: boolean
  aiLanguage: RssAiLanguage
  savedViews: RssSavedView[]
}

/** How a duration renders in a result cell. */
export type DurationFormatName = 'long' | 'short' | 'tiny'

/**
 * A saved query the Dataview panel can re-run. `id` is stable so a reordering write does not look
 * like a delete plus an insert to the account snapshot.
 */
export interface SavedDataviewQuery {
  id: string
  name: string
  query: string
}

export interface DataviewSettings {
  /** Turning the query blocks off leaves the source text in place, as with the other render switches. */
  enabled: boolean
  /** `= 2 + 2` and `= this.file.name` lines answer inline instead of showing their source. */
  inlineQueries: boolean
  /** `[key:: value]` renders as a labelled value; the note keeps the brackets either way. */
  inlineFields: boolean
  /** ```dataviewjs``` blocks run their own code, inside the same worker sandbox as runnable examples. */
  jsBlocks: boolean
  /** What an unset property shows as, so a blank cell is not mistaken for a broken query. */
  renderNullAs: string
  /** The token pattern for a date without a time, and for one with. */
  dateFormat: string
  datetimeFormat: string
  durationFormat: DurationFormatName
  /** Rows a single block may draw; a query that matches more says so rather than freezing the page. */
  maxRows: number
  /** Bodies one query may read, which is what keeps the throttled note endpoint ahead of a runaway list. */
  bodyLimit: number
  /** Archived notes are outside every other list, so they are outside a query too unless asked. */
  includeArchived: boolean
  /** Whether a failed block prints the error text or only says the query did not run. */
  showErrorDetails: boolean
  /** Re-run a block while the reader types, rather than only when the note is saved. */
  liveRefresh: boolean
  /** Ticking a task in a result writes the tick back into its note. */
  taskCompletionTracking: boolean
  /** Record that tick as `✅ 2026-10-08` rather than as an inline field. */
  taskCompletionUseEmojiShorthand: boolean
  /** The inline field the completion date is written to when it is not the emoji. */
  taskCompletionText: string
  /** Pattern for that date. */
  taskCompletionDateFormat: string
  /** A parent task's tick carries down to the tasks indented under it. */
  recursiveSubTaskCompletion: boolean
  /** The header a `TABLE`'s first column gets when the rows are notes rather than groups. */
  tableIdColumnName: string
  /** Header for a grouped table's key column when the query gave the group no name of its own. */
  tableGroupColumnName: string
  /** How many levels deep a value's own arrays and objects are expanded before they become `…`. */
  maxRecursiveRenderDepth: number
  /** Print how many rows a block matched under its answer. */
  showResultCount: boolean
  /** Say so when a block matched nothing, rather than leaving a gap that reads as a broken page. */
  warnOnEmptyResult: boolean
  /** `$= …` lines run JavaScript against the same sandbox a ```dataviewjs``` block uses. */
  inlineJsQueries: boolean
  /** The prefix that makes an inline line a JavaScript query. Empty means inline JS is off. */
  inlineJsQueryPrefix: string
  /** Evaluate `= …` lines inside fenced code too, which rewrites the author's own example. */
  inlineQueriesInCodeblocks: boolean
  /** The `[key:: value]` chips also appear inside a live-preview block, not only in prose. */
  prettyInlineFieldsLivePreview: boolean
  /** `dv.markdownTable` may put HTML in a cell; off keeps every exported cell plain text. */
  allowHtmlInExports: boolean
  savedQueries: SavedDataviewQuery[]
}

/** One row of the reader's own status table, in the shape the reference plugin stores it. */
export interface TaskStatusSetting {
  /** The single character between the brackets. */
  symbol: string
  name: string
  /** What the next click moves to, which is how a cycle of more than two states is expressed. */
  nextStatusSymbol: string
  /** What this state means to a query: done, cancelled, in progress, and so on. */
  type: 'TODO' | 'DONE' | 'IN_PROGRESS' | 'ON_HOLD' | 'CANCELLED' | 'NON_TASK'
  /** Offered by the "change status" command, which is how a state stays reachable by keyboard. */
  availableAsCommand: boolean
}

/**
 * The task feature's own settings.
 *
 * Deliberately small: the completion marker a tick writes belongs to the query module's panel
 * (`dataview.taskCompletion*`), and the two are joined at the point of use rather than copied here,
 * so a reader never finds the same switch in two places with different answers.
 */
export interface TasksSettings {
  /** The reader's status characters, on top of the four everyone gets. */
  statuses: TaskStatusSetting[]
  /** Stamp the cancelled date when a task moves to a cancelled state. */
  setCancelledDate: boolean
  /** Stamp the creation date the first time a task is moved at all. */
  setCreatedDate: boolean
  /** Put the next occurrence below the finished one rather than above it. */
  recurrenceOnNextLine: boolean
  /** The word a task line must carry to be a task at all. Empty means every checkbox is one. */
  globalFilter: string
  /** Fields a `tasks` block hides unless the query asks for them with `show`. */
  defaultHiddenFields: string[]
  /** Characters the editor's field menu waits for before it narrows to them. */
  autoSuggestMinMatch: number
  /** The ceiling on that menu. */
  autoSuggestMaxItems: number
}


export interface DateRangeFilter {
  start: string
  end: string
}

export interface NoteSummary {
  id: string
  title: string
  excerpt: string
  /**
   * True when `title` and `content` are client-sealed envelopes rather than readable text.
   *
   * The server sets this on every row it sends; it is optional because a shell snapshot persisted
   * before locks existed has no such key, and an absent value means the ordinary plaintext note.
   * Search, AI indexing, shares and the assistant stop reading the note while it is true.
   */
  isEncrypted?: boolean
  folderId: string | null
  tags: string[]
  isPinned: boolean
  isStarred: boolean
  isArchived: boolean
  wordCount: number
  charCount: number
  rev: number
  position: number
  createdAt: number
  updatedAt: number
  deletedAt: number | null
}

export interface Note extends NoteSummary {
  content: string
}

export interface Folder {
  id: string
  parentId: string | null
  name: string
  icon: string | null
  color: string | null
  position: number
  createdAt: number
  updatedAt: number

  noteCount?: number
}

export interface Tag {
  id: string
  name: string
  color: string | null
  isPinned?: boolean
  count: number
  createdAt: number
}

export interface NoteVersionMeta {
  id: string
  noteId: string
  title: string
  size: number
  createdAt: number
}

export interface NoteVersion extends NoteVersionMeta {
  content: string
}

export interface Backlink {
  id: string
  title: string
  context: string
}

export type NoteAttachmentEncryption = 'none' | 'note-lock-v1'

export interface Attachment {
  id: string
  noteId: string | null
  filename: string
  mime: string
  size: number
  width: number | null
  height: number | null
  url: string
  createdAt: number
  encryption?: NoteAttachmentEncryption
  plaintextSize?: number
  sha256?: string
}

export interface AttachmentWithUsage extends Attachment {
  references: number
}


export type ViewKind =
  | 'all'
  | 'blog'
  | 'recent'
  | 'starred'
  | 'pinned'
  | 'unfiled'
  | 'untagged'
  | 'archived'
  | 'trash'
  | 'folder'
  | 'tag'

/** Which panel the sidebar's tab strip is showing. One panel owns the full height. */
export type SidebarTab = 'library' | 'tags' | 'recent' | 'graph' | 'backlinks' | 'outlinks' | 'history'

export type SortKey = 'updated' | 'created' | 'title'
export type SortOrder = 'asc' | 'desc'

export interface ListNotesQuery {
  view?: ViewKind
  folderId?: string
  tag?: string
  sort?: SortKey
  order?: SortOrder
  limit?: number
  cursor?: string
}

export interface ListNotesResponse {
  notes: NoteSummary[]
  nextCursor: string | null
  /** Only computed on the first page of a listing; later keyset pages return null. */
  total: number | null
}

export interface CreateNoteBody {
  id?: string
  title?: string
  content?: string
  folderId?: string | null
  isStarred?: boolean
  isPinned?: boolean
}

export interface PatchNoteBody {
  rev: number
  title?: string
  content?: string
  folderId?: string | null
  isPinned?: boolean
  isStarred?: boolean
  isArchived?: boolean
  /**
   * The client sealed (true) or opened (false) this note's title and content.
   *
   * When true the server stores the two strings as ciphertext envelopes and strips every index and
   * public projection that would have exposed the text; when false the strings are plaintext again
   * and the ordinary derivation resumes. Absent on an encrypted note refuses a plaintext write.
   */
  isEncrypted?: boolean

  quiet?: boolean
  preserveVersion?: boolean
}

export interface NoteWebhook {
  id: string
  title: string
  url: string
  events: string[]
  enabled: boolean
  createdAt: number
  updatedAt: number
  pending: number
  lastError: string
}

export interface NoteWebhookCreateResult {
  webhook: NoteWebhook
  signingSecret: string
}

export interface NotePropertyTableRow {
  note: NoteSummary
  properties: Record<string, unknown>
}

export interface NotePropertyTablePage {
  rows: NotePropertyTableRow[]
  nextCursor: string | null
}

export interface MergeNotesBody {
  rev: number
  sources: Array<{ id: string; rev: number }>
}

export interface ConflictPayload {
  code: 'conflict'
  message: string
  server: Note
}


export type SearchMode = 'fts' | 'like'

export interface SearchHit {
  note: NoteSummary
  snippet: string
  score: number
}

/** One note as the client-side index wants it: the body plus enough metadata to build a document. */
export interface SearchDocumentItem {
  id: string
  title: string
  updatedAt: number
  archived: boolean
  starred: boolean
  folderId: string | null
  content: string
  /** The character count of the whole body, so a truncated one can be reported. */
  chars: number
}

export interface SearchDocumentsResponse {
  items: SearchDocumentItem[]
  /** Requested ids that are gone, archived by the caller's own rules, or over the page budget. */
  missing: string[]
}

export interface SearchResponse {
  results: SearchHit[]
  mode: SearchMode
  took: number
  query: {
    text: string
    tags: string[]
    excludedTags: string[]
    folder: string | null
    starred: boolean | null
    archived: boolean | null
  }
}

export interface GraphNode {
  id: string
  title: string
  /** `tag` nodes are synthesized from note tags, `unresolved` from links to missing notes. */
  kind: 'note' | 'unresolved' | 'tag'
  degree: number
  inDegree: number
  outDegree: number
  folderId: string | null
  folderName: string | null
  folderColor: string | null
  tags: Array<{ name: string; color: string | null }>
}

export interface GraphEdge {
  source: string
  target: string
}

export interface GraphResponse {
  nodes: GraphNode[]
  edges: GraphEdge[]
  meta: {
    mode: 'global' | 'local'
    centerId: string | null
    depth: number
    totalNodes: number
    totalEdges: number
    truncated: boolean
    limit: number
    nextCursor?: string | null
  }
}

export interface GraphQuery {
  mode?: 'global' | 'local'
  center?: string
  depth?: number
  q?: string
  folderId?: string
  tag?: string
  /** Tags to filter by. Overrides `tag`; sent comma-separated. */
  tags?: string[]
  /** How multiple tags combine: `any` (default) for union, `all` for intersection. */
  tagsMatch?: 'any' | 'all'
  includeOrphans?: boolean
  includeUnresolved?: boolean
  /** Draw each tag as its own node, linking the notes that carry it. Sent as `1`. */
  showTagNodes?: boolean
  /** Notes the reader took out of the graph. Sent comma-separated, like `tags`. */
  excluded?: string[]
  /** Which side of a link a local graph walks. Only meaningful with `mode: 'local'`. */
  direction?: 'both' | 'incoming' | 'outgoing'
  limit?: number
  cursor?: string
}


export interface SyncDeletion {
  entity: 'note' | 'folder' | 'tag'
  id: string
}

export interface SyncResponse {
  cursor: number
  full: boolean

  hasMore: boolean

  nextKey: string | null

  facetsFull: boolean

  settingsChanged: boolean
  profileChanged?: boolean
  siteChanged?: boolean
  notes: NoteSummary[]
  folders: Folder[]
  tags: Tag[]
  deletions: SyncDeletion[]
  /**
   * The task delta, present when the request named `todosSince` (or on a full snapshot).
   *
   * Tasks move on their own clock: `updated_at` is the cursor, not the change-log sequence notes use.
   * A deleted row is still a row (a soft tombstone), so the delta names it in `todosDeleted` rather
   * than shipping a task the client should never show.
   */
  todos?: TodoTask[]
  todosDeleted?: string[]
  todosCursor?: number
  serverTime: number
}

/** One page of the task delta, served on its own so a poll never re-reads the note library. */
export interface TodosSyncResponse {
  todos: TodoTask[]
  deleted: string[]
  /** The newest `updated_at` in this page; send it back as `todosSince`. */
  cursor: number
  serverTime: number
}

export type ProjectRealtimeEntity = 'board' | 'card' | 'comment' | 'content' | 'view'

export type RealtimeMessage =
  | { type: 'changed'; cursor: number; origin: string | null }
  | {
      type: 'project-changed'
      cursor: number
      origin: string | null
      boardId: string
      entity: ProjectRealtimeEntity
      cardId?: string
      commentId?: string
    }
  | { type: 'music-room-changed'; playlistId: string; revision: number; origin: string | null }
  | { type: 'ping' }
  | { type: 'pong'; serverTime: number }


export type BackupTargetType = 'webdav' | 's3'
export type BackupMode = 'archive' | 'mirror'

export interface S3Config {
  endpoint: string
  region: string
  bucket: string
  prefix: string
  pathStyle: boolean
  mode: BackupMode
}

export interface WebdavConfig {
  url: string
  username: string
  prefix: string
  mode: BackupMode
}

export type BackupTargetConfig = S3Config | WebdavConfig

export interface BackupTarget {
  id: string
  type: BackupTargetType
  name: string
  enabled: boolean
  config: BackupTargetConfig
  hasSecret: boolean
  lastRunAt: number | null
  lastStatus: 'success' | 'failed' | null
  lastError: string | null
  createdAt: number
  updatedAt: number
}

export interface BackupTargetInput {
  type: BackupTargetType
  name: string
  enabled?: boolean
  config: Partial<S3Config> & Partial<WebdavConfig>

  secret?: {
    password?: string
    accessKeyId?: string
    secretAccessKey?: string
  }
}

export type BackupTargetPatchInput = Partial<BackupTargetInput> & {
  expectedUpdatedAt?: number
}

export interface BackupTargetResult {
  targetId: string
  targetName: string
  targetType: BackupTargetType
  ok: boolean
  warning?: string
  files: number
  bytes: number
  ms: number
  error: string | null
}

export interface BackupRun {
  id: string
  trigger: 'manual' | 'cron'
  status: 'running' | 'success' | 'partial' | 'failed'
  startedAt: number
  finishedAt: number | null
  noteCount: number
  fileCount: number
  bytes: number
  results: BackupTargetResult[]
}

export interface TestConnectionResult {
  ok: boolean
  message: string
  detail?: string
  latencyMs?: number
}


export interface ShareInfo {
  slug: string
  noteId: string
  url: string
  hasPassword: boolean
  expiresAt: number | null
  views: number
  createdAt: number
  /** Whether the link answers a reader. A paused link exists, keeps its address, and serves a 410. */
  isEnabled: boolean
  /** When a reader last opened the link, or null for a link nobody has ever reached. */
  lastViewedAt: number | null
  /** The share's own organizer folder, not the note's — see `@shared/share-selection`. */
  folderId: string | null
  /** The share's own tag names, as stored on the row. */
  tags: string[]
}

export interface ShareListItem extends ShareInfo {
  noteTitle: string
  deletedAt: number | null
  isPinned: boolean
  isStarred: boolean
}

export interface PublicNote {
  title: string
  content: string
  updatedAt: number
  createdAt: number
  author: { name: string; avatarUrl: string }
  site: { name: string }
  share: { slug: string }
}


export interface ExportBundle {

  format: string
  version: 1
  exportedAt: number
  user: { login: string; name: string }
  folders: Folder[]
  tags: Tag[]
  quickadd?: unknown
  youtube?: unknown
  scriptshub?: unknown
  notes: Note[]

  attachments: ExportAttachment[]
}

export interface ExportAttachment {
  id: string
  noteId: string | null
  filename: string
  mime: string
  size: number
  width: number | null
  height: number | null
  createdAt: number
  path: string
  sha256: string
}

export interface ImportResult {
  createdNotes: number
  updatedNotes: number
  skippedNotes: number
  createdFolders: number
  createdAttachments: number
  skippedAttachments: number
  warnings: string[]
  emailAccounts?: number
  emailMessages?: number
  emailCreatedMessages?: number
  emailSkippedMessages?: number
  emailAttachments?: number
  emailMissingAttachments?: number
  musicTracks?: number
  musicPlaylists?: number
  musicFavorites?: number
  musicHistory?: number
  musicObjects?: number
  calendarEvents?: number
  subscriptionItems?: number
  subscriptionPayments?: number
  subscriptionRules?: number
  subscriptionLabels?: number
}


export interface McpPreferences {
  writeEnabled: boolean
  trashEnabled: boolean
  /**
   * Whether a key may read tasks at all.
   *
   * Absent reads as on: a payload from an older server, or the demo, predates the switch — and on is the
   * default the column carries, so a reader who has never seen the switch keeps what keys already had.
   */
  todoReadEnabled?: boolean
  emailEnabled?: boolean
  /**
   * The server's own tools the reader has switched off, by the name the server registers them under.
   *
   * Kept as the switched-off set rather than the enabled one so that a tool a later build adds arrives
   * usable: a reader who has switched two tools off has not thereby switched off the fortieth.
   */
  disabledTools: string[]
  updatedAt: number
}

/**
 * One tool the Inkstone MCP server can publish.
 *
 * The settings screen lists these so a reader can switch one off by name; the names are the server's own,
 * because that is what an MCP client asks for and what a switch has to match.
 */
export interface McpServerToolInfo {
  name: string
  title: string
  description: string
}

export interface McpGrant {
  id: string
  clientId: string
  clientName: string
  clientUri: string | null
  scopes: string[]
  createdAt: number
  expiresAt: number | null
}

export interface McpApiKey {
  id: string
  name: string
  scopes: string[]
  createdAt: number
  lastUsedAt: number | null
}

export interface McpAiSearchStatus {
  available: boolean
  enabled: boolean
  model: string
  indexedCount: number
  pendingCount: number
  reason: 'no_ai_binding' | null
}

export interface McpSettingsInfo {
  enabled: boolean
  canManageGlobal: boolean
  endpoint: string
  oauth: true
  preferences: McpPreferences
  /** Every tool this server can publish, so the screen can offer a switch for each. */
  tools: McpServerToolInfo[]
  apiKeys: McpApiKey[]
  aiSearch: McpAiSearchStatus
  grants: McpGrant[]
  privacy: {
    publicEndpoint: false
    perUserIndex: true
    externalClientReceivesSelectedContent: true
  }
}


export interface ApiErrorBody {
  error: {
    code: string
    message: string
    details?: unknown
  }
}

/** How much of the account's shelf budget is in use, as the reader sees it in the shelf's sync line. */
export interface ReaderUsage {
  books: number
  bytes: number
  covers: number
  quotaBytes: number
  maxBooks: number
}

export type ApiErrorCode =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'bad_request'
  | 'payload_too_large'
  | 'xget_token_length'
  | 'xget_token_charset'
  | 'xget_path_prefix'
  | 'xget_invalid_origin'
  | 'xget_unsupported_method'
  | 'xget_methods_required'
  | 'xget_owner_only'
  | 'xget_invalid_settings'
  | 'xget_invalid_days'
  | 'xget_demo_readonly'
  | 'storage_unavailable'
  | 'session_not_ready'
  | 'egress_mode_unavailable'
  | 'sftp_error'
  | 'invalid_path'
  | 'file_too_large'
  | 'invalid_file_type'
  | 'too_many_parts'
  | 'moderation_unavailable'
  | 'no_channel'
  | 'invalid_external_url'
  | 'password_length'
  | 'block_too_large'
  | 'invalid_range'
  | 'size_mismatch'
  | 'upload_not_found'
  | 'upload_incomplete'
  | 'forward_blocked'
  | 'forward_expired'
  | 'forward_error'
  | 'dns_provider_missing'
  | 'dns_token_invalid'
  | 'dns_global_key'
  | 'dns_token_format'
  | 'dns_zone_forbidden'
  | 'dns_zone_mismatch'
  | 'dns_network'
  | 'dns_rate_limited'
  | 'forward_open_failed'
  | 'forward_bad_response'
  | 'forward_method_blocked'
  | 'forward_response_too_large'
  | 'forward_timeout'
  | 'internal'
  | 'invalid_username'
  | 'invalid_profile_name'
  | 'invalid_avatar'
  | 'invalid_timezone'
  | 'weak_password'
  | 'username_taken'
  | 'invalid_credentials'
  | 'invalid_two_factor_code'
  | 'wrong_password'
  | 'reauth_required'
  | 'unsupported_backup_version'
  | 'backup_key_mismatch'
  | 'hibp_unavailable'
  | 'restore_rollback_failed'
  | 'reset_rollback_failed'
  | 'verifier_unusable'
  | 'verifier_changed'
  | 'too_many_attempts'
  | 'registration_closed'
  | 'setup_token_required'
  | 'note_quota_exceeded'
  | 'icons_quota_exceeded'
  | 'icons_invalid_format'
  | 'icons_file_too_large'
  | 'icons_svg_rejected'
  | 'icons_not_found'
  | 'icons_import_incomplete'
  | 'icons_export_expired'
  | 'icons_job_not_found'
  | 'icons_job_conflict'
  | 'icons_job_canceled'
  | 'icons_wasm_unavailable'
  | 'icons_zip_rejected'
  | 'icons_settings_invalid'
  | 'organizer_quota_exceeded'
  | 'reader_book_quota_exceeded'
  | 'reader_space_exceeded'
  | 'reader_upload_conflict'
  | 'reader_book_too_large'
  | 'reader_fetch_failed'
  | 'realtime_refused'
  | 'credential_unreadable'
  | 'server_misconfigured'
  | 'two_factor_already_enabled'
  | 'two_factor_challenge_expired'
  | 'two_factor_not_enabled'
  | 'two_factor_setup_expired'
  | 'two_factor_unavailable'
  | 'email_account_not_found'
  | 'email_account_exists'
  | 'email_delete_failed'
  | 'email_address_invalid'
  | 'email_address_reserved'
  | 'email_domain_not_allowed'
  | 'email_forbidden'
  | 'email_mailbox_unavailable'
  | 'email_folder_not_found'
  | 'email_folder_exists'
  | 'email_folder_reserved'
  | 'email_folder_not_deletable'
  | 'email_message_not_found'
  | 'email_attachment_not_found'
  | 'email_attachment_locked'
  | 'email_attachment_too_large'
  | 'email_settings_invalid'
  | 'email_draft_invalid'
  | 'email_send_unavailable'
  | 'email_send_failed'
  | 'email_image_failed'
  | 'email_image_type'
  | 'email_unsubscribe_failed'
  | 'email_rate_limited'
  | 'email_quota_exceeded'
  | 'email_not_in_trash'
  | 'email_not_retryable'
  | 'email_auto_draft_unavailable'
  | 'email_export_too_large'
  | 'email_backup_no_target'
  | 'email_contact_exists'
  | 'email_group_exists'
  | 'music_provider_unavailable'
  | 'music_provider_auth_required'
  | 'music_heart_unavailable'
  | 'music_source_unavailable'
  | 'music_preview_only'
  | 'music_storage_unavailable'
  | 'music_relocation_failed'
  | 'music_quota_exceeded'
  | 'music_upload_invalid'
  | 'music_lyrics_unavailable'
  | 'music_lyric_match_not_found'
  | 'music_lyric_match_unsupported'
  | 'music_ai_unavailable'
  | 'music_ai_quota'
  | 'music_ai_mismatch'
  | 'music_ai_upstream'
  | 'webssh_ai_unavailable'
  | 'webssh_ai_quota'
  | 'webssh_ai_upstream'
  | 'webssh_ai_invalid_output'
  | 'webssh_ai_too_large'
  | 'cloudflare_upstream'
  | 'cloudflare_not_configured'
  | 'client_closed_request'
  | 'cloudflare_auth_missing'
  | 'cloudflare_secret_pending'
  | 'cloudflare_credential_refused'
  | 'cloudflare_oauth_expired'
  | 'cloudflare_oauth_upstream'
  | 'cloudflare_oauth_no_accounts'
  | 'cloudflare_oauth_no_refresh_token'
  | 'cloudflare_scope_insufficient'
  | 'cloudflare_load_balancing_unavailable'
  | 'cloudflare_quota_exceeded'
  | 'apitester_invalid_name'
  | 'apitester_workspace_limit'
  | 'apitester_last_workspace'
  | 'clouddrive_path_invalid'
  | 'clouddrive_quota_exceeded'
  | 'clouddrive_read_only'
  | 'clouddrive_driver_auth'
  | 'clouddrive_driver_rate_limit'
  | 'clouddrive_driver_unsupported'
  | 'clouddrive_driver_not_found'
  | 'clouddrive_driver_invalid'
  | 'clouddrive_folder_summary_disabled'
  | 'clouddrive_folder_too_large'
  | 'clouddrive_meta_locked'
  | 'clouddrive_vault_locked'
  | 'clouddrive_mount_unavailable'
  | 'clouddrive_upload_expired'
  | 'clouddrive_share_locked'
  | 'clouddrive_share_expired'
  | 'clouddrive_share_disabled'
  | 'clouddrive_policy_readonly'
  | 'clouddrive_member_shares_disabled'
  | 'clouddrive_member_sync_disabled'
  | 'nav_ai_unavailable'
  | 'nav_ai_invalid_response'
  | 'nav_metadata_unavailable'
  | 'nav_metadata_invalid'
  | 'nav_archive_unavailable'
  | 'nav_archive_invalid'
  | 'nav_blocked_target'
  | 'nav_default_password_not_configured'
  | 'nav_webdav_failed'
  | 'nav_icon_invalid'
  | 'nav_icon_not_found'
  | 'nav_order_mismatch'
  | 'nav_locked_categories'
  | 'nav_import_limit'
  | 'apitester_state_conflict'
  | 'apitester_state_version_unsupported'
  | 'apitester_state_too_large'
  | 'apitester_history_too_large'
  | 'apitester_history_conflict'
  | 'apitester_blocked_target'
  | 'database_read_only'
  | 'database_production_confirm'
  | 'database_connection_limit'
  | 'database_credential_missing'
  | 'database_query_timeout'
  | 'apitester_upstream_unreachable'
  | 'apitester_request_timeout'
  | 'apitester_token_redirect'
  | 'apitester_ticket_not_found'
  | 'apitester_ticket_expired'
  | 'apitester_origin_not_trusted'
  | 'apitester_upgrade_required'
  | 'apitester_too_many_sockets'
  | 'apitester_quota_exceeded'
  | 'apitester_file_too_large'
  | 'github_rate_limited'
  | 'github_forbidden'
  | 'github_invalid_query'
  | 'github_token_invalid'
  | 'github_token_required'
  | 'github_not_found'
  | 'github_upstream'
  | 'gist_truncated'
  | 'youtube_not_configured'
  | 'youtube_quota_exceeded'
  | 'youtube_upstream'
  | 'youtube_not_found'
  | 'youtube_invalid_input'
  | 'quota_exceeded'
  | 'ca_rate_limited'
  | 'ca_unavailable'
  | 'acme_error'
  | 'dns_error'
  | 'config_unavailable'
  | 'vault_unavailable'
  | 'order_state_conflict'
  | 'upstream_unavailable'
