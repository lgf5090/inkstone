/** Hydration and serialization for persisted UI preferences. */
import { ACCENTS, isAccentColor, SIDEBAR_TABS, VIEW_KINDS } from '@shared/constants'
import type { AccentName, BackgroundName, SidebarTab, SortKey, SortOrder, ThemePref, UiDensity, ViewKind } from '@shared/types'
import { UI_STORAGE_KEY } from '../lib/runtime'
import { PANEL_WIDTHS, PERSISTED_KEYS } from './ui-store-defaults'
import { clamp, isChoice, isFiniteNumber, isRatioPoint, tagFilter, uniqueStrings } from './ui-store-helpers'
import type { UiState, WorkspacePane } from './ui-types'

const STORAGE_KEY = UI_STORAGE_KEY

export function loadPersisted(): Partial<UiState> {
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

export function serializedPersistedState(state: UiState): string {
  const out: Record<string, unknown> = {}
  for (const key of PERSISTED_KEYS) out[key] = state[key]
  return JSON.stringify(out)
}
