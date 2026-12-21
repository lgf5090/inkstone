/** QuickAdd data schema, limits, choice types and setting contracts. */

export const QUICKADD_APP = 'inkstone'
export const QUICKADD_KIND = 'quickadd'
export const QUICKADD_VERSION = 1

export const QUICKADD_LIMITS = {
  maxChoices: 400,
  maxDepth: 5,
  maxNameLength: 120,
  maxTextLength: 240,
  maxFormatLength: 20_000,
  maxPathLength: 400,
  maxSteps: 60,
  maxScriptLength: 60_000,
  maxGlobalVars: 100,
  maxRecent: 12,
  maxIdLength: 64,
  maxEachLineEntries: 500,
  maxPayloadLength: 4 * 1024 * 1024,
} as const

export type QuickAddChoiceType = 'template' | 'capture' | 'macro' | 'group'
export type QuickAddDateOrigin = 'run' | 'note' | 'ask'
export type QuickAddTemplateMode = 'new-note' | 'insert-here'
/** Use the template named on the choice, or pick one from the library every run. */
export type QuickAddTemplatePick = 'fixed' | 'ask'
export type QuickAddFolderMode = 'default' | 'fixed' | 'ask' | 'source'
export type QuickAddExistingAction = 'ask' | 'number' | 'overwrite' | 'cancel' | 'appendTop' | 'appendBottom'
/**
 * Where a template lands in a note that already exists: where the caret is, below the note's own
 * properties, past its last line, or in place of everything in it.
 */
export type QuickAddTemplateDrop = 'cursor' | 'top' | 'bottom' | 'replace'
export type QuickAddCaptureTargetMode = 'active' | 'note'
export type QuickAddPosition = 'bottom' | 'top' | 'insertAfter' | 'insertBefore' | 'cursor' | 'lineAbove' | 'lineBelow'
export type QuickAddCreateAt = 'top' | 'bottom' | 'cursor' | 'ordered'
export type QuickAddBlankLineMode = 'auto' | 'skip' | 'none'
export type QuickAddOrderKey = 'lexical' | 'date' | 'numeric' | 'semver' | 'insertion'
export type QuickAddDirection = 'asc' | 'desc'
/** Where a heading the ordering key cannot be read from belongs: the reference parks them at the
 * bottom, but a changelog that opens with an `Unreleased` band wants them at the top instead. */
export type QuickAddUnparseablePolicy = 'top' | 'bottom'
export type QuickAddOnePageMode = 'always' | 'auto' | 'never'

export type QuickAddStartupScope = 'session' | 'day'
/** Which pane the finished note goes to: the one the reader is in, or the one beside it. */
export type QuickAddOpenPane = 'active' | 'other'
/**
 * Where the link back to the note the run started from is written: the bottom of that note, the end of
 * the line the caret was on, or a property of it.
 */
export type QuickAddLinkPlacement = 'noteEnd' | 'lineEnd' | 'property'
/** How the app renders it there: leave the reader's own choice, or ask for a specific mode. */
export type QuickAddOpenLayout = 'inherit' | 'live' | 'split' | 'preview'
export type QuickAddPeriod = 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'yearly'
/**
 * What an editor step does to the note on screen. `pasteWithFormat` from the reference has no twin
 * here: this app has no rich-text paste to reach for, and its “paste as link” is an app command a
 * `command` step can already name.
 */
export const QUICKADD_EDITOR_ACTIONS = [
  'cut', 'copy', 'paste', 'selectLine', 'selectLink', 'lineStart', 'lineEnd', 'fileStart', 'fileEnd',
] as const
export type QuickAddEditorAction = typeof QUICKADD_EDITOR_ACTIONS[number]
export type QuickAddConditionOperator = 'eq' | 'ne' | 'has' | 'empty' | 'gt' | 'lt'

export interface QuickAddChoiceBase {
  id: string
  name: string
  parentId: string | null
  position: number
  icon: string | null
  color: string | null
  enabled: boolean
  asCommand: boolean
  hotkey: string | null
  dateOrigin: QuickAddDateOrigin
  /**
   * A second palette command that asks which day the run measures its dates from. Absent means the
   * choice has one command, which is what every record written before this field means.
   */
  pickDayCommand?: boolean
  /** Ask everything on one page, one at a time, or follow the account setting when absent. */
  onePage?: QuickAddOnePageMode
  /** Offer a copy of the created note's link on the clipboard once the run is done. */
  copyText?: string
}

export interface QuickAddTemplateChoice extends QuickAddChoiceBase {
  type: 'template'
  templateId: string | null
  templatePick: QuickAddTemplatePick
  /** When the pick asks, only templates in this library category are offered. */
  templatePickCategory: string | null
  mode: QuickAddTemplateMode
  folderMode: QuickAddFolderMode
  folderPath: string
  nameFormat: { enabled: boolean; format: string }
  existing: QuickAddExistingAction
  /** Where the template lands when this choice writes into the note the reader is in. */
  insertPosition?: QuickAddTemplateDrop
  openAfter: boolean
  /** Absent means the app decides, which is what every record written before these fields means. */
  openPane?: QuickAddOpenPane
  openLayout?: QuickAddOpenLayout
  openFocus?: boolean
  linkToSource: boolean
  linkPlacement?: QuickAddLinkPlacement
  /** The property the link goes into when `linkPlacement` says so; `source` when absent. */
  linkProperty?: string
  /** Write the link as a transclusion (`![[…]]`) instead of a plain link. */
  linkEmbed?: boolean
  copyLink: boolean
  tags: string[]
}

export interface QuickAddCaptureChoice extends QuickAddChoiceBase {
  type: 'capture'
  targetMode: QuickAddCaptureTargetMode
  targetTitle: string
  createIfMissing: boolean
  createTemplateId: string | null
  writePosition: QuickAddPosition
  after: string
  before: string
  atSectionEnd: boolean
  considerSubsections: boolean
  createLineIfMissing: boolean
  createAt: QuickAddCreateAt
  inline: boolean
  replaceExisting: boolean
  /** Ask which heading to insert under, from the target note's own headings, at run time. */
  promptHeading: boolean
  blankLine: QuickAddBlankLineMode
  orderBy: { by: QuickAddOrderKey; direction: QuickAddDirection; dateFormat: string; unparseable: QuickAddUnparseablePolicy }
  format: { enabled: boolean; format: string }
  task: boolean
  /**
   * Where a capture that adds to the task list files its line.
   *
   * Absent reads as `'note'`, which is what every choice stored before this field existed did: the
   * line is written into the note as `- [ ] …`. `'todo'` files it in the to-do app instead, parsed
   * by the board's own quick-add grammar, and the note is never resolved or touched. The field is
   * additive on purpose — an older reader ignores it and keeps writing the note it always wrote.
   */
  destination?: 'note' | 'todo'
  eachLine: boolean
  useSelectionAsValue: boolean | null
  openAfter: boolean
  openPane?: QuickAddOpenPane
  openLayout?: QuickAddOpenLayout
  openFocus?: boolean
  linkToSource: boolean
  linkPlacement?: QuickAddLinkPlacement
  linkProperty?: string
  linkEmbed?: boolean
  copyLink: boolean
  property: {
    enabled: boolean
    prompted: boolean
    name: string
    action: 'set' | 'append'
    createIfMissing: boolean
    format: { enabled: boolean; format: string }
  }
}

export type QuickAddStep =
  | { kind: 'choice'; choiceId: string }
  | { kind: 'ask'; variable: string; label: string; options: string }
  | { kind: 'set'; variable: string; value: string }
  | { kind: 'insert'; text: string }
  | { kind: 'create'; title: string; templateId: string | null; folderPath: string; openAfter: boolean }
  | { kind: 'capture'; title: string; text: string; position: 'bottom' | 'top' }
  | { kind: 'copy'; text: string }
  | { kind: 'editor'; action: QuickAddEditorAction }
  | { kind: 'command'; commandId: string }
  | { kind: 'open'; title: string }
  | { kind: 'notify'; text: string }
  | { kind: 'wait'; ms: number }
  | { kind: 'script'; name: string; code: string }
  | { kind: 'if'; variable: string; operator: QuickAddConditionOperator; value: string; then: QuickAddStep[]; else: QuickAddStep[] }

export interface QuickAddMacroChoice extends QuickAddChoiceBase {
  type: 'macro'
  steps: QuickAddStep[]
  /** Fire this macro when the notebook finishes loading, without anyone asking. */
  runOnStartup: boolean
}

export interface QuickAddGroupChoice extends QuickAddChoiceBase {
  type: 'group'
  collapsed: boolean
}

export type QuickAddChoice =
  | QuickAddTemplateChoice
  | QuickAddCaptureChoice
  | QuickAddMacroChoice
  | QuickAddGroupChoice

export interface QuickAddPeriodicSettings {
  folder: string
  format: string
  templateId: string | null
}

export interface QuickAddGlobalVar {
  name: string
  value: string
}

export interface QuickAddRecentRun {
  id: string
  at: number
}

export interface QuickAddSettings {
  enabled: boolean
  notifications: boolean
  /** Say that a run stopped because the reader closed the question, rather than saying nothing. */
  cancelNotice: boolean
  selectionAsValue: boolean
  /** The launcher's filter also looks inside groups and lists what it finds with its path. */
  searchNestedChoices: boolean
  onePage: QuickAddOnePageMode
  drafts: boolean
  /** How often a macro flagged "run on startup" may fire: once per load, or once per day. */
  startupScope: QuickAddStartupScope
  defaultFolder: string
  dateFormat: string
  timeFormat: string
  globalVars: QuickAddGlobalVar[]
  periodic: Record<QuickAddPeriod, QuickAddPeriodicSettings>
  recent: QuickAddRecentRun[]
}

export interface QuickAddLibrary {
  version: number
  settings: QuickAddSettings
  choices: QuickAddChoice[]
}

/** The one shape used by the account record, a downloaded file and an upload, so all three parse alike. */
export interface QuickAddPayload extends QuickAddLibrary {
  app: typeof QUICKADD_APP
  kind: typeof QUICKADD_KIND
  exportedAt: number
}

export interface QuickAddParseResult {
  data: QuickAddLibrary | null
  dropped: number
  truncated: boolean
}

export const PERIODS: readonly QuickAddPeriod[] = ['daily', 'weekly', 'monthly', 'quarterly', 'yearly']
export const DEFAULT_PERIODIC: Record<QuickAddPeriod, QuickAddPeriodicSettings> = {
  daily: { folder: 'Daily', format: 'YYYY-MM-DD', templateId: null },
  weekly: { folder: 'Weekly', format: 'YYYY-[W]ww', templateId: null },
  monthly: { folder: 'Monthly', format: 'YYYY-MM', templateId: null },
  quarterly: { folder: 'Quarterly', format: 'YYYY-[Q]q', templateId: null },
  yearly: { folder: 'Yearly', format: 'YYYY', templateId: null },
}

export const QUICKADD_PERIODS = PERIODS
export const QUICKADD_CONDITION_OPERATORS: readonly QuickAddConditionOperator[] = [
  'eq', 'ne', 'has', 'empty', 'gt', 'lt',
]
