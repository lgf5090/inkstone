/** Dataview and task view settings contracts. */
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
