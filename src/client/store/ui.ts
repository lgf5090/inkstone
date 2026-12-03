import { create } from 'zustand'
import type { AttachmentHubScope } from '@shared/attachment-hub'
import type { AccentName, BackgroundName, DateRangeFilter, EditorLayout, SidebarTab, SortKey, SortOrder, ThemePref, UiDensity, ViewKind } from '@shared/types'
import { ACCENTS, isAccentColor, LIMITS, SIDEBAR_TABS, VIEW_KINDS } from '@shared/constants'
import { truncateText } from '@shared/text-utils'
import { tagKey } from '@shared/markdown-utils'
import { UI_STORAGE_KEY } from '../lib/runtime'
import { applyCustomAccent, clearCustomAccent } from '../lib/custom-accent'
import { isDateKey } from '../lib/time'
import { t } from '../lib/i18n'


const STORAGE_KEY = UI_STORAGE_KEY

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

interface UiState {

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

export const PANEL_WIDTHS = {
  navigation: { min: 196, max: 380 },
  noteList: { min: 260, max: 520 },
  emailNav: { min: 208, max: 360 },
  emailList: { min: 300, max: 560 },
  assistantDock: { min: 300, max: 680 },
  chatRail: { min: 200, max: 380 },
  chatResources: { min: 280, max: 560 },
  todoNav: { min: 200, max: 360 },
  subscriptionsRail: { min: 180, max: 320 },
  subscriptionsDetail: { min: 300, max: 560 },
  memoSidebar: { min: 200, max: 360 },
  memoDetail: { min: 300, max: 560 },
} as const

export const DEFAULT_LAYOUT = {
  navWidth: PANEL_WIDTHS.navigation.min,
  listWidth: PANEL_WIDTHS.noteList.min,
  emailNavWidth: 232,
  emailListWidth: 380,
  assistantDockWidth: 380,
  chatRailWidth: 256,
  chatResourcesWidth: 360,
  todoNavWidth: 232,
  subscriptionsRailWidth: 220,
  subscriptionsDetailWidth: 380,
  memoSidebarWidth: 248,
  memoDetailWidth: 400,
  splitRatio: null as number | null,
  outlineFloatingPosition: null as { x: number; y: number } | null,
} as const

const DEFAULTS = {
  ...DEFAULT_LAYOUT,
  navCollapsed: false,
  emailNavCollapsed: false,
  emailListCollapsed: false,
  emailListDensity: 'cozy' as 'cozy' | 'compact',
  listCollapsed: true,
  view: 'all' as ViewKind,
  sidebarTab: 'library' as SidebarTab,
  folderId: null,
  tags: [] as string[],
  excludedTags: [] as string[],
  dateFilter: null as DateRangeFilter | null,
  calendarJump: null as { year: number; month: number; nonce: number } | null,
  sort: 'updated' as SortKey,
  order: 'desc' as SortOrder,
  density: 'comfortable' as UiDensity,
  expandedFolders: [] as string[],
  activeNoteId: null,
  workspaceSplitRatio: null as number | null,
  workspacePrimaryNoteId: null as string | null,
  workspaceSecondaryNoteId: null as string | null,
  activeWorkspacePane: 'primary' as WorkspacePane,
  workspacePaneLayouts: { primary: 'live', secondary: 'live' } as Record<WorkspacePane, EditorLayout>,
  recentNoteIds: [] as string[],
  theme: 'system' as ThemePref,
  accent: 'indigo' as AccentName,
  accentColor: '',
  background: 'paper' as BackgroundName,
  fontScale: 16,
}

const PERSISTED_KEYS = [
  'navWidth',
  'listWidth',
  'navCollapsed',
  'emailNavWidth',
  'emailListWidth',
  'assistantDockWidth',
  'chatRailWidth',
  'chatResourcesWidth',
  'todoNavWidth',
  'subscriptionsRailWidth',
  'subscriptionsDetailWidth',
  'memoSidebarWidth',
  'memoDetailWidth',
  'emailNavCollapsed',
  'emailListCollapsed',
  'emailListDensity',
  'splitRatio',
  'outlineFloatingPosition',
  'workspaceSplitRatio',
  'workspacePrimaryNoteId',
  'workspaceSecondaryNoteId',
  'activeWorkspacePane',
  'workspacePaneLayouts',
  'view',
  'sidebarTab',
  'folderId',
  'tags',
  'excludedTags',
  'sort',
  'order',
  'density',
  'expandedFolders',
  'activeNoteId',
  'recentNoteIds',
  'theme',
  'accent',
  'accentColor',
  'background',
  'fontScale',
  'assistantDockOpen',
] as const

function loadPersisted(): Partial<UiState> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const value = parsed as Record<string, unknown>
    const out: Partial<UiState> = {}

    if (isFiniteNumber(value.navWidth)) {
      out.navWidth = clamp(value.navWidth, PANEL_WIDTHS.navigation.min, PANEL_WIDTHS.navigation.max)
    }
    if (isFiniteNumber(value.listWidth)) {
      out.listWidth = clamp(value.listWidth, PANEL_WIDTHS.noteList.min, PANEL_WIDTHS.noteList.max)
    }
    if (typeof value.navCollapsed === 'boolean') out.navCollapsed = value.navCollapsed
    if (isFiniteNumber(value.emailNavWidth)) {
      out.emailNavWidth = clamp(value.emailNavWidth, PANEL_WIDTHS.emailNav.min, PANEL_WIDTHS.emailNav.max)
    }
    if (isFiniteNumber(value.emailListWidth)) {
      out.emailListWidth = clamp(value.emailListWidth, PANEL_WIDTHS.emailList.min, PANEL_WIDTHS.emailList.max)
    }
    if (value.emailListDensity === 'cozy' || value.emailListDensity === 'compact') {
      out.emailListDensity = value.emailListDensity
    }
    if (isFiniteNumber(value.assistantDockWidth)) {
      out.assistantDockWidth = clamp(value.assistantDockWidth, PANEL_WIDTHS.assistantDock.min, PANEL_WIDTHS.assistantDock.max)
    }
    if (isFiniteNumber(value.chatRailWidth)) {
      out.chatRailWidth = clamp(value.chatRailWidth, PANEL_WIDTHS.chatRail.min, PANEL_WIDTHS.chatRail.max)
    }
    if (isFiniteNumber(value.chatResourcesWidth)) {
      out.chatResourcesWidth = clamp(value.chatResourcesWidth, PANEL_WIDTHS.chatResources.min, PANEL_WIDTHS.chatResources.max)
    }
    if (isFiniteNumber(value.todoNavWidth)) {
      out.todoNavWidth = clamp(value.todoNavWidth, PANEL_WIDTHS.todoNav.min, PANEL_WIDTHS.todoNav.max)
    }
    if (isFiniteNumber(value.subscriptionsRailWidth)) {
      out.subscriptionsRailWidth = clamp(value.subscriptionsRailWidth, PANEL_WIDTHS.subscriptionsRail.min, PANEL_WIDTHS.subscriptionsRail.max)
    }
    if (isFiniteNumber(value.subscriptionsDetailWidth)) {
      out.subscriptionsDetailWidth = clamp(value.subscriptionsDetailWidth, PANEL_WIDTHS.subscriptionsDetail.min, PANEL_WIDTHS.subscriptionsDetail.max)
    }
    if (isFiniteNumber(value.memoSidebarWidth)) {
      out.memoSidebarWidth = clamp(value.memoSidebarWidth, PANEL_WIDTHS.memoSidebar.min, PANEL_WIDTHS.memoSidebar.max)
    }
    if (isFiniteNumber(value.memoDetailWidth)) {
      out.memoDetailWidth = clamp(value.memoDetailWidth, PANEL_WIDTHS.memoDetail.min, PANEL_WIDTHS.memoDetail.max)
    }
    if (typeof value.emailNavCollapsed === 'boolean') out.emailNavCollapsed = value.emailNavCollapsed
    if (typeof value.emailListCollapsed === 'boolean') out.emailListCollapsed = value.emailListCollapsed
    if (isFiniteNumber(value.splitRatio)) out.splitRatio = clamp(value.splitRatio, 0.2, 0.8)
    if (isRatioPoint(value.outlineFloatingPosition)) out.outlineFloatingPosition = value.outlineFloatingPosition
    if (isFiniteNumber(value.workspaceSplitRatio)) {
      out.workspaceSplitRatio = clamp(value.workspaceSplitRatio, 0.2, 0.8)
    }
    if (isChoice(value.view, VIEW_KINDS)) out.view = value.view as ViewKind
    if (isChoice(value.sidebarTab, SIDEBAR_TABS)) out.sidebarTab = value.sidebarTab as SidebarTab
    if (value.folderId === null || typeof value.folderId === 'string') {
      out.folderId = value.folderId?.slice(0, 128) ?? null
    }
    if (Array.isArray(value.tags)) {
      out.tags = tagFilter(value.tags)
    }
    if (Array.isArray(value.excludedTags)) {
      out.excludedTags = tagFilter(value.excludedTags)
    }
    if (isChoice(value.sort, ['updated', 'created', 'title'])) out.sort = value.sort as SortKey
    if (isChoice(value.order, ['asc', 'desc'])) out.order = value.order as SortOrder
    if (isChoice(value.density, ['comfortable', 'compact'])) out.density = value.density as UiDensity
    if (Array.isArray(value.expandedFolders)) {
      out.expandedFolders = uniqueStrings(value.expandedFolders, 500)
    }
    if (value.activeNoteId === null || typeof value.activeNoteId === 'string') {
      out.activeNoteId = value.activeNoteId?.slice(0, 128) ?? null
    }
    if (value.workspacePrimaryNoteId === null || typeof value.workspacePrimaryNoteId === 'string') {
      out.workspacePrimaryNoteId = value.workspacePrimaryNoteId?.slice(0, 128) ?? null
    }
    if (value.workspaceSecondaryNoteId === null || typeof value.workspaceSecondaryNoteId === 'string') {
      out.workspaceSecondaryNoteId = value.workspaceSecondaryNoteId?.slice(0, 128) ?? null
    }
    if (isChoice(value.activeWorkspacePane, ['primary', 'secondary'])) {
      out.activeWorkspacePane = value.activeWorkspacePane as WorkspacePane
    }
    if (value.workspacePaneLayouts && typeof value.workspacePaneLayouts === 'object' && !Array.isArray(value.workspacePaneLayouts)) {
      const layouts = value.workspacePaneLayouts as Record<string, unknown>
      out.workspacePaneLayouts = {
        primary: layouts.primary === 'preview' ? 'preview' : layouts.primary === 'split' ? 'split' : 'live',
        secondary: layouts.secondary === 'preview' ? 'preview' : layouts.secondary === 'split' ? 'split' : 'live',
      }
    }
    if (Array.isArray(value.recentNoteIds)) {
      out.recentNoteIds = uniqueStrings(value.recentNoteIds, 24)
    }
    if (isChoice(value.theme, ['light', 'dark', 'system'])) out.theme = value.theme as ThemePref
    if (isChoice(value.accent, ACCENTS.map((accent) => accent.name))) {
      out.accent = value.accent as AccentName
    }
    // Same guard the settings merge uses: a cached value that is not a plain hex would otherwise be read as
    // black by the derivation, and a reader would see their accent change colour on reload with nothing said.
    if (isAccentColor(value.accentColor)) out.accentColor = value.accentColor.toLowerCase()
    if (isChoice(value.background, ['paper', 'white'])) {
      out.background = value.background as BackgroundName
    }
    if (isFiniteNumber(value.fontScale)) out.fontScale = clamp(Math.round(value.fontScale), 13, 22)
    if (typeof value.assistantDockOpen === 'boolean') out.assistantDockOpen = value.assistantDockOpen
    if (!out.workspaceSecondaryNoteId) {
      out.workspacePrimaryNoteId = null
      out.activeWorkspacePane = 'primary'
    } else if (!out.workspacePrimaryNoteId) {
      out.workspacePrimaryNoteId = out.activeNoteId ?? null
    }
    if (out.workspaceSecondaryNoteId && out.workspacePrimaryNoteId) {
      out.activeNoteId = out.activeWorkspacePane === 'secondary'
        ? out.workspaceSecondaryNoteId
        : out.workspacePrimaryNoteId
    }
    return out
  } catch {
    return {}
  }
}

function validDateFilter(value: DateRangeFilter | null): DateRangeFilter | null {
  if (!value || !isDateKey(value.start) || !isDateKey(value.end))
    return null
  return value.start <= value.end ? { start: value.start, end: value.end } : { start: value.end, end: value.start }
}
function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isRatioPoint(value: unknown): value is { x: number; y: number } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const point = value as Record<string, unknown>
  return isFiniteNumber(point.x) && isFiniteNumber(point.y)
}

function tagFilter(value: readonly unknown[]): string[] {
  const names = value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => truncateText(item.trim(), LIMITS.tagNameMaxLength))
    .filter(Boolean)
  return uniqueStrings(names, LIMITS.tagFilterMax)
}

// Tag identity is tagKey-folded everywhere else (facets, subtree matching, the worker's
// `COLLATE NOCASE`), so a filter list has to compare names the same way: a width- or
// case-variant would otherwise occupy two slots that match exactly the same notes.
function hasTag(list: readonly string[], name: string): boolean {
  const key = tagKey(name)
  return list.some((item) => tagKey(item) === key)
}

function dropTag(list: readonly string[], name: string): string[] {
  const key = tagKey(name)
  return list.filter((item) => tagKey(item) !== key)
}

function isChoice(value: unknown, choices: readonly string[]): value is string {
  return typeof value === 'string' && choices.includes(value)
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function uniqueStrings(value: unknown[], limit: number): string[] {
  return [...new Set(value.filter((item): item is string => typeof item === 'string'))]
    .slice(0, limit)
    .map((item) => item.slice(0, 128))
}

function activatedNoteFields(state: UiState, id: string | null, pane: WorkspacePane, revealOnMobile = true): Partial<UiState> {
  return {
    activeNoteId: id,
    activeWorkspacePane: pane,
    selectedIds: id ? [id] : [],
    recentNoteIds: id
      ? [id, ...state.recentNoteIds.filter((recentId) => recentId !== id)].slice(0, 24)
      : state.recentNoteIds,
    mobilePane: id && revealOnMobile ? 'preview' : state.mobilePane,
  }
}

let persistTimer: number | undefined
let lastPersisted = ''

function serializedPersistedState(state: UiState): string {
  const out: Record<string, unknown> = {}
  for (const key of PERSISTED_KEYS) out[key] = state[key]
  return JSON.stringify(out)
}

function schedulePersist(): void {
  // The subscriber fires on every notification, including the ones that change nothing
  // persisted (toasts, selection). Serializing 22 keys per keystroke cost more than the
  // localStorage write the 220 ms debounce already coalesces, so serialization waits too.
  window.clearTimeout(persistTimer)
  persistTimer = window.setTimeout(() => {
    const serialized = serializedPersistedState(useUi.getState())
    if (serialized === lastPersisted) return
    // Persistence of state the store already holds: these keys are read back out of the store at runtime,
    // and `lastPersisted` only advances on a successful write, so the next change retries this one. The
    // reader's action is reflected on screen whether or not the browser accepts the quota.
    try {
      localStorage.setItem(STORAGE_KEY, serialized)
      lastPersisted = serialized
    } catch {

    }
  }, 220)
}

let toastSeq = 0

export const useUi = create<UiState>((set, get) => ({
  ...DEFAULTS,
  selectedIds: [],
  navDrawerOpen: false,
  panel: null,
  outlineOpen: false,
  outlineCommand: null as { action: OutlineCommand; seq: number } | null,
  backlinksOpen: false,
  localGraphOpen: false,
  assistantDockOpen: false,
  toasts: [],
  lightbox: null,
  attachmentHub: null as AttachmentHubScope | null,
  templateInsert: null as TemplateInsert | null,
  noteInsert: null as { noteId: string; text: string } | null,
  mobilePane: 'list',
  draggerDragMode: false,
  searchList: false,
  searchQuery: '',
  searchRequest: 0,
  ...loadPersisted(),

  setLayout: (patch) => set(patch),
  setWorkspacePaneLayout: (pane, layout) => set((state) => ({
    workspacePaneLayouts: { ...state.workspacePaneLayouts, [pane]: layout },
  })),
  setWorkspaceNote: (pane, id, activate = true, revealOnMobile = true) => set((state) => {
    if (pane === 'secondary') {
      if (!id) {
        const primaryId = state.workspacePrimaryNoteId ??
          (state.activeWorkspacePane === 'primary' ? state.activeNoteId : null)
        return {
          workspacePrimaryNoteId: null,
          workspaceSecondaryNoteId: null,
          ...activatedNoteFields(state, primaryId, 'primary', revealOnMobile),
        }
      }
      const primaryId = state.workspaceSecondaryNoteId
        ? state.workspacePrimaryNoteId
        : state.activeNoteId
      return {
        workspacePrimaryNoteId: primaryId,
        workspaceSecondaryNoteId: id,
        outlineOpen: false,
        ...(activate ? activatedNoteFields(state, id, 'secondary', revealOnMobile) : {}),
      }
    }

    if (!id && state.workspaceSecondaryNoteId) {
      return {
        workspacePrimaryNoteId: null,
        workspaceSecondaryNoteId: null,
        ...activatedNoteFields(state, state.workspaceSecondaryNoteId, 'primary', revealOnMobile),
      }
    }
    if (state.workspaceSecondaryNoteId) {
      return {
        workspacePrimaryNoteId: id,
        ...(activate ? activatedNoteFields(state, id, 'primary', revealOnMobile) : {}),
      }
    }
    return activatedNoteFields(state, id, 'primary', revealOnMobile)
  }),
  activateWorkspacePane: (pane) => set((state) => {
    const targetId = pane === 'secondary'
      ? state.workspaceSecondaryNoteId
      : state.workspaceSecondaryNoteId
        ? state.workspacePrimaryNoteId
        : state.activeNoteId
    if (!targetId) return state
    return {
      ...activatedNoteFields(state, targetId, pane),
      outlineOpen: false,
    }
  }),
  closeSecondaryNote: () => set((state) => {
    if (!state.workspaceSecondaryNoteId) return state
    const primaryId = state.workspacePrimaryNoteId ??
      (state.activeWorkspacePane === 'primary' ? state.activeNoteId : null)
    return {
      workspacePrimaryNoteId: null,
      workspaceSecondaryNoteId: null,
      ...activatedNoteFields(state, primaryId, 'primary'),
    }
  }),
  removeWorkspaceNote: (id) => set((state) => {
    const primaryId = state.workspacePrimaryNoteId
    const secondaryId = state.workspaceSecondaryNoteId
    if (primaryId === id && secondaryId === id) {
      return {
        workspacePrimaryNoteId: null,
        workspaceSecondaryNoteId: null,
        ...activatedNoteFields(state, null, 'primary'),
      }
    }
    if (primaryId === id && secondaryId) {
      return {
        workspacePrimaryNoteId: null,
        workspaceSecondaryNoteId: null,
        ...activatedNoteFields(state, secondaryId, 'primary'),
      }
    }
    if (secondaryId === id) {
      const remainingId = primaryId ?? (state.activeWorkspacePane === 'primary' ? state.activeNoteId : null)
      return {
        workspacePrimaryNoteId: null,
        workspaceSecondaryNoteId: null,
        ...activatedNoteFields(state, remainingId, 'primary'),
      }
    }
    if (!secondaryId && state.activeNoteId === id) {
      return activatedNoteFields(state, null, 'primary')
    }
    return state
  }),
  toggleNav: () => set((s) => ({ navCollapsed: !s.navCollapsed })),
  toggleEmailNav: () => set((s) => ({ emailNavCollapsed: !s.emailNavCollapsed })),
  toggleEmailList: () => set((s) => ({ emailListCollapsed: !s.emailListCollapsed })),
  toggleNavDrawer: (open) => set((s) => ({ navDrawerOpen: open ?? !s.navDrawerOpen })),
  toggleList: () => set((s) => ({ listCollapsed: !s.listCollapsed })),
  openSearchList: (seed) => set((s) => ({
    view: 'all', folderId: null, tags: [], selectedIds: [], dateFilter: null,
    searchList: true, searchRequest: s.searchRequest + 1, listCollapsed: false,
    mobilePane: 'list', navDrawerOpen: false, panel: null,
    ...(seed === undefined ? {} : { searchQuery: seed }),
  })),
  // The list search box holds this string and forwards it to /api/search verbatim, so an
  // expression written from a tag menu is the same grammar a person can type by hand.
  setSearchQuery: (value) => set({ searchQuery: truncateText(value, 512) }),
  openExplorer: (folderId = null) => set({
    view: folderId ? 'folder' : 'all', folderId, tags: [],
    searchList: false, listCollapsed: true, selectedIds: [], navDrawerOpen: false,
    dateFilter: null,
  }),
  setMobilePane: (mobilePane) => set({ mobilePane }),
  setDraggerDragMode: (draggerDragMode) => set({ draggerDragMode }),

  openView: (view, options) => {
    const tags = tagFilter(options?.tags ?? (options?.tag ? [options.tag] : []))
    return set({
      view: view === 'tag' && !tags.length ? 'all' : view,
      folderId: options?.folderId ?? null,
      tags,
      selectedIds: [],
      dateFilter: null,
      mobilePane: 'list',
      listCollapsed: false,
      searchList: false,

      navDrawerOpen: false,
    })
  },

  toggleTagExclusion: (tag) => set((s) => {
    const name = tag.trim()
    if (!name) return {}
    const excludedTags = hasTag(s.excludedTags, name) ? dropTag(s.excludedTags, name) : tagFilter([...s.excludedTags, name])
    const tags = tagFilter(dropTag(s.tags, name))
    return { excludedTags, tags, view: tags.length ? 'tag' : s.view === 'tag' ? 'all' : s.view }
  }),

  toggleTagFilter: (tag, additive) => set((s) => {
    const name = tag.trim()
    if (!name) return {}
    if (!additive) return { view: 'tag', tags: [name], selectedIds: [] }
    const tags = hasTag(s.tags, name) ? dropTag(s.tags, name) : tagFilter([...s.tags, name])
    return { view: tags.length ? 'tag' : 'all', tags, selectedIds: [] }
  }),

  setSidebarTab: (tab) => set({ sidebarTab: tab }),
  setSort: (sort, order) => set((s) => ({ sort, order: order ?? s.order })),
  setDensity: (density) => set({ density }),
  // A malformed key reaches Intl.DateTimeFormat as an Invalid Date, which throws inside the list
  // header and the error boundary answers by reloading the page forever. A reversed range is not
  // an error, just a drag the other way round.
  setDateFilter: (dateFilter) => set({ dateFilter: validDateFilter(dateFilter) }),
  requestCalendarJump: (year, month) => set((s) => ({
    calendarJump: { year, month, nonce: (s.calendarJump?.nonce ?? 0) + 1 },
  })),
  // The jump is a one-shot instruction: leaving it in the store would let any later
  // remount of the calendar obey it again and overwrite what the user chose since.
  consumeCalendarJump: (nonce) => set((s) => (s.calendarJump?.nonce === nonce ? { calendarJump: null } : {})),

  toggleFolder: (id) =>
    set((s) => ({
      expandedFolders: s.expandedFolders.includes(id)
        ? s.expandedFolders.filter((f) => f !== id)
        : [...s.expandedFolders, id],
    })),

  expandFolder: (id) =>
    set((s) =>
      s.expandedFolders.includes(id) ? s : { expandedFolders: [...s.expandedFolders, id] },
    ),

  setActiveNote: (id) => {
    const state = get()
    const pane = state.workspaceSecondaryNoteId ? state.activeWorkspacePane : 'primary'
    state.setWorkspaceNote(pane, id)
  },

  setSelected: (ids) => set({ selectedIds: ids }),

  toggleSelected: (id, additive) =>
    set((s) => {
      if (!additive) return { selectedIds: [id] }
      return {
        selectedIds: s.selectedIds.includes(id)
          ? s.selectedIds.filter((x) => x !== id)
          : [...s.selectedIds, id],
      }
    }),

  openPanel: (panel) => set({ panel }),
  closePanel: () => set({ panel: null }),
  togglePanel: (panel) => set((s) => ({ panel: s.panel === panel ? null : panel })),
  toggleOutline: () => set((s) => ({ outlineOpen: !s.outlineOpen })),
  sendOutlineCommand: (action) => set((s) => ({ outlineCommand: { action, seq: (s.outlineCommand?.seq ?? 0) + 1 } })),
  toggleBacklinks: () => set((s) => ({ backlinksOpen: !s.backlinksOpen })),
  /**
   * Empty the trail behind the recent-files tab. Nothing is deleted: the list is this device's
   * reading history, and it refills from the next note the reader opens.
   */
  clearRecentNotes: () => set({ recentNoteIds: [] }),
  toggleLocalGraph: () => set((s) => ({ localGraphOpen: !s.localGraphOpen })),
  toggleAssistantDock: () => set((s) => ({ assistantDockOpen: !s.assistantDockOpen })),
  setAssistantDock: (open) => set({ assistantDockOpen: open }),
  showBacklinks: () => set({ backlinksOpen: true }),
  setLightbox: (lightbox) => set({ lightbox }),
  setAttachmentHub: (attachmentHub) => set({ attachmentHub }),

  requestTemplateInsert: (templateInsert) => set({ templateInsert }),
  clearTemplateInsert: () => set({ templateInsert: null }),
  requestNoteInsert: (noteInsert) => set({ noteInsert }),
  clearNoteInsert: () => set({ noteInsert: null }),

  toast: (input) => {
    const id = `t${++toastSeq}`
    const item: ToastItem = {
      id,
      title: input.title,
      description: input.description,
      tone: input.tone ?? 'default',
      action: input.action,
      duration: input.duration ?? (input.tone === 'danger' ? 6000 : 3800),
    }
    set((s) => ({ toasts: [...s.toasts.slice(-4), item] }))
    return id
  },

  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  applyAppearance: (patch) => {
    const current = get()
    if (Object.entries(patch).some(([key, value]) => current[key as keyof typeof patch] !== value)) {
      set(patch)
    }
    applyThemeToDom(get())
  },
}))

lastPersisted = serializedPersistedState(useUi.getState())
useUi.subscribe(schedulePersist)

export function applyThemeToDom(state: Pick<UiState, 'theme' | 'accent' | 'accentColor' | 'background' | 'fontScale'>): void {
  const root = document.documentElement
  const dark =
    state.theme === 'dark' ||
    (state.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  const theme = dark ? 'dark' : 'light'
  if (root.dataset.theme !== theme) root.dataset.theme = theme
  if (root.dataset.accent !== state.accent) root.dataset.accent = state.accent
  // A named accent is a selector; a custom one is four properties written over the cascade, refreshed on
  // every theme change because the lightness it needs is different in each.
  if (state.accent === 'custom' && state.accentColor) applyCustomAccent(root, state.accentColor, theme)
  else clearCustomAccent(root)
  if (root.dataset.background !== state.background) root.dataset.background = state.background
}

let themeTransitionTimer: number | undefined

export function switchThemeWithTransition(
  next: ThemePref,
  origin?: { x: number; y: number },
  commit?: () => void,
): void {
  const ui = useUi.getState()
  const apply = commit ?? (() => ui.applyAppearance({ theme: next }))
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { ready: Promise<void> }
  }
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const root = document.documentElement
  window.clearTimeout(themeTransitionTimer)
  themeTransitionTimer = undefined
  root.classList.remove('theme-transition')

  if (!doc.startViewTransition || reduced || !origin) {
    root.classList.add('theme-transition')
    apply()
    themeTransitionTimer = window.setTimeout(() => {
      root.classList.remove('theme-transition')
      themeTransitionTimer = undefined
    }, 300)
    return
  }

  const transition = doc.startViewTransition(() => {
    apply()
  })

  // The reveal is decoration over a change already made: `apply()` ran inside the transition callback, so
  // the theme is on screen. `ready` rejects when the browser skips or supersedes the transition, and the
  // only thing a reader loses then is the circle growing from the button they pressed.
  void transition.ready.then(() => {
    const radius = Math.hypot(
      Math.max(origin.x, innerWidth - origin.x),
      Math.max(origin.y, innerHeight - origin.y),
    )
    document.documentElement.animate(
      {
        clipPath: [`circle(0px at ${origin.x}px ${origin.y}px)`, `circle(${radius}px at ${origin.x}px ${origin.y}px)`],
      },
      {
        duration: 460,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        pseudoElement: '::view-transition-new(root)',
      },
    )
  }).catch(() => {})
}

/**
 * A notice that offers to take the action back. The undo is a closure over the state to put back,
 * so this has to be called from wherever that closure still exists — a board that dropped a card
 * hands over the patch that restores it, and nothing here remembers the board.
 */
export function toastWithUndo(title: string, undo: () => void, options?: { duration?: number }): void {
  const input: ToastInput = { title, action: { label: t('common.undo'), run: undo } }
  if (options?.duration !== undefined) input.duration = options.duration
  useUi.getState().toast(input)
}
