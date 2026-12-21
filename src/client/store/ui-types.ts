/** Shared UI store state and value contracts. */
import type { AttachmentHubScope } from '@shared/attachment-hub'
import type { AccentName, BackgroundName, DateRangeFilter, EditorLayout, SidebarTab, SortKey, SortOrder, ThemePref, UiDensity, ViewKind } from '@shared/types'

export type PanelName =
  | 'command'
  | 'settings'
  | 'shortcuts'
  | 'graph'
  | 'notes-table'
  | 'notes-webhooks'
  | 'folders'
  | 'templates'
  | 'versions'
  | 'share'
  | 'share-hub'
  | 'quickadd'

export type WorkspacePane = 'primary' | 'secondary'

/** Palette/hotkey actions the outline panel owns but the shell has to trigger. */
export type OutlineCommand = 'focus-search' | 'reset-level' | 'expand-all' | 'collapse-all' | 'level-up' | 'level-down'

export interface ToastItem {
  id: string
  title: string
  description?: string
  tone: 'default' | 'success' | 'danger' | 'warning'
  action?: { label: string; run: () => void }
  duration: number
}

/** What a caller may say about a toast; the store supplies the id, the tone default and the timing. */
export type ToastInput = Omit<ToastItem, 'id' | 'duration' | 'tone'> & { tone?: ToastItem['tone']; duration?: number }

/**
 * Rendered template text the workspace editor should insert for one note, and where the caret goes.
 *
 * `cursor` carries two shapes because the two features that use this signal need two things. The `{{ }}`
 * gallery path hands back one offset counted from the start of the text it inserted. A Templater run writes
 * its whole document through the note store instead, so it arrives with no text and a *list* of absolute
 * offsets in the note as written — `tp.file.cursor(1)` may ask for several carets in one jump, and this
 * signal is the only channel that still works when the note's editor has not mounted yet.
 */
export interface TemplateInsert {
  noteId: string
  content: string
  cursor: number | number[] | null
}

export interface UiState {

  navWidth: number
  listWidth: number
  navCollapsed: boolean
  emailNavWidth: number
  emailListWidth: number
  emailListDensity: 'cozy' | 'compact'
  assistantDockWidth: number
  chatRailWidth: number
  chatResourcesWidth: number
  todoNavWidth: number
  subscriptionsRailWidth: number
  subscriptionsDetailWidth: number
  memoSidebarWidth: number
  memoDetailWidth: number
  emailNavCollapsed: boolean
  emailListCollapsed: boolean
  listCollapsed: boolean
  searchList: boolean
  searchQuery: string
  searchRequest: number

  navDrawerOpen: boolean
  splitRatio: number | null
  /** A 0…1 ratio of the travel space, so resizing the window keeps the panel where the reader put it. */
  outlineFloatingPosition: { x: number; y: number } | null
  workspaceSplitRatio: number | null
  workspacePrimaryNoteId: string | null
  workspaceSecondaryNoteId: string | null
  activeWorkspacePane: WorkspacePane
  workspacePaneLayouts: Record<WorkspacePane, EditorLayout>
  mobilePane: 'nav' | 'list' | 'editor' | 'preview' | 'account'
  /** On a touch screen, holding a line carries its block instead of selecting its text. Ephemeral: a
   * reader turns it on for one round of rearranging, and a drop or a note switch turns it back off. */
  draggerDragMode: boolean


  view: ViewKind
  /** Which panel the sidebar tab strip shows; only one is mounted at a time. */
  sidebarTab: SidebarTab
  folderId: string | null
  /** Tag filters in effect; one tag also matches its subtree, and several combine with AND. */
  tags: string[]
  /** Tags hidden from every view, matched subtree-wide exactly like `tags`. */
  excludedTags: string[]
  dateFilter: DateRangeFilter | null
  calendarJump: { year: number; month: number; nonce: number } | null
  sort: SortKey
  order: SortOrder
  density: UiDensity
  expandedFolders: string[]


  activeNoteId: string | null
  selectedIds: string[]
  recentNoteIds: string[]


  panel: PanelName | null
  outlineOpen: boolean
  outlineCommand: { action: OutlineCommand; seq: number } | null
  backlinksOpen: boolean
  localGraphOpen: boolean
  /**
   * Whether the assistant's panel is docked beside the notebook.
   *
   * The notebook is where the reader writes, so asking about what they are writing should not cost them
   * the page: the panel is a column of the notebook's own frame rather than a trip to the chat tab, and
   * the note they have open rides along as context exactly as it does there.
   */
  assistantDockOpen: boolean
  toasts: ToastItem[]
  lightbox: { src: string; alt: string } | null
  /**
   * Which application's attachment hub is open, or null while none is.
   *
   * A scope rather than a boolean because one host serves four applications and has to know which
   * one to ask. Ephemeral on purpose: a hub reopened after a reload would be showing a listing
   * whose counts have already moved.
   */
  attachmentHub: AttachmentHubScope | null


  theme: ThemePref
  accent: AccentName
  /** The colour behind `accent: 'custom'`; the derived variables are written from it on every apply. */
  accentColor: string
  background: BackgroundName
  fontScale: number


  setLayout: (patch: Partial<Pick<UiState, 'navWidth' | 'listWidth' | 'emailNavWidth' | 'emailListWidth' | 'emailListDensity' | 'assistantDockWidth' | 'chatRailWidth' | 'chatResourcesWidth' | 'todoNavWidth' | 'subscriptionsRailWidth' | 'subscriptionsDetailWidth' | 'memoSidebarWidth' | 'memoDetailWidth' | 'splitRatio' | 'workspaceSplitRatio' | 'outlineFloatingPosition'>>) => void
  setWorkspacePaneLayout: (pane: WorkspacePane, layout: EditorLayout) => void
  setWorkspaceNote: (pane: WorkspacePane, id: string | null, activate?: boolean, revealOnMobile?: boolean) => void
  activateWorkspacePane: (pane: WorkspacePane) => void
  closeSecondaryNote: () => void
  removeWorkspaceNote: (id: string) => void
  toggleNav: () => void
  toggleEmailNav: () => void
  toggleEmailList: () => void
  toggleNavDrawer: (open?: boolean) => void
  toggleList: () => void
  openSearchList: (seed?: string) => void
  setSearchQuery: (value: string) => void
  openExplorer: (folderId?: string | null) => void
  setMobilePane: (pane: UiState['mobilePane']) => void
  setDraggerDragMode: (on: boolean) => void
  openView: (view: ViewKind, options?: { folderId?: string | null; tag?: string | null; tags?: readonly string[] }) => void
  setSidebarTab: (tab: SidebarTab) => void
  toggleTagFilter: (tag: string, additive: boolean) => void
  toggleTagExclusion: (tag: string) => void
  setDateFilter: (value: DateRangeFilter | null) => void
  requestCalendarJump: (year: number, month: number) => void
  consumeCalendarJump: (nonce: number) => void
  setSort: (sort: SortKey, order?: SortOrder) => void
  setDensity: (density: UiDensity) => void
  toggleFolder: (id: string) => void
  expandFolder: (id: string) => void
  setActiveNote: (id: string | null) => void
  setSelected: (ids: string[]) => void
  toggleSelected: (id: string, additive: boolean) => void
  openPanel: (panel: PanelName) => void
  closePanel: () => void
  togglePanel: (panel: PanelName) => void
  toggleOutline: () => void
  sendOutlineCommand: (action: OutlineCommand) => void
  toggleBacklinks: () => void
  clearRecentNotes: () => void
  toggleLocalGraph: () => void
  toggleAssistantDock: () => void
  setAssistantDock: (open: boolean) => void
  showBacklinks: () => void
  setLightbox: (value: UiState['lightbox']) => void
  setAttachmentHub: (scope: AttachmentHubScope | null) => void
  /**
   * A template the gallery asked the open editor to swallow. The gallery is a panel
   * over the workspace, so it has no view of its own; the workspace applies this and
   * clears it, which keeps the one-transaction undo contract in the editor.
   */
  templateInsert: TemplateInsert | null
  /**
   * Markdown the attachment centre asked the open note to swallow.
   *
   * Carries the note it was meant for, and is applied only by the workspace holding that note: the
   * centre is hosted above the container switch, so without the id a file inserted while reading
   * one note could land in whichever note happens to be open when the request is next consumed.
   */
  noteInsert: { noteId: string; text: string } | null
  requestNoteInsert: (insert: { noteId: string; text: string }) => void
  clearNoteInsert: () => void
  requestTemplateInsert: (insert: TemplateInsert) => void
  clearTemplateInsert: () => void
  toast: (input: ToastInput) => string
  dismissToast: (id: string) => void
  applyAppearance: (patch: { theme?: ThemePref; accent?: AccentName; accentColor?: string; background?: BackgroundName; fontScale?: number }) => void
}
