/** Local named workspace snapshots of the UI layout, open panes and note views. */
import type { DateRangeFilter, EditorLayout, SidebarTab, SortKey, SortOrder, UiDensity, ViewKind } from '@shared/types'
import type { WorkspacePane } from '../store/ui-types'
import { useNotes } from '../store/notes'
import { useSession } from '../store/session'
import { useUi } from '../store/ui'

export interface NoteWorkspaceSnapshot {
  name: string
  savedAt: number
  navWidth: number
  listWidth: number
  navCollapsed: boolean
  listCollapsed: boolean
  splitRatio: number | null
  workspaceSplitRatio: number | null
  workspacePrimaryNoteId: string | null
  workspaceSecondaryNoteId: string | null
  activeWorkspacePane: WorkspacePane
  workspacePaneLayouts: Record<WorkspacePane, EditorLayout>
  view: ViewKind
  sidebarTab: SidebarTab
  folderId: string | null
  tags: string[]
  excludedTags: string[]
  dateFilter: DateRangeFilter | null
  sort: SortKey
  order: SortOrder
  density: UiDensity
  expandedFolders: string[]
  outlineOpen: boolean
  backlinksOpen: boolean
  localGraphOpen: boolean
  panel: ReturnType<typeof useUi.getState>['panel']
}

function storageKey(): string {
  const userId = useSession.getState().user?.id ?? 'local'
  return `inkstone:note-workspaces:${userId}`
}

export function listNoteWorkspaces(): NoteWorkspaceSnapshot[] {
  try {
    const raw = globalThis.localStorage?.getItem(storageKey())
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((entry): entry is NoteWorkspaceSnapshot => Boolean(entry) && typeof entry === 'object' && typeof (entry as NoteWorkspaceSnapshot).name === 'string')
  } catch {
    return []
  }
}

export function captureNoteWorkspace(name: string): NoteWorkspaceSnapshot {
  const ui = useUi.getState()
  return {
    name,
    savedAt: Date.now(),
    navWidth: ui.navWidth,
    listWidth: ui.listWidth,
    navCollapsed: ui.navCollapsed,
    listCollapsed: ui.listCollapsed,
    splitRatio: ui.splitRatio,
    workspaceSplitRatio: ui.workspaceSplitRatio,
    workspacePrimaryNoteId: ui.workspacePrimaryNoteId,
    workspaceSecondaryNoteId: ui.workspaceSecondaryNoteId,
    activeWorkspacePane: ui.activeWorkspacePane,
    workspacePaneLayouts: ui.workspacePaneLayouts,
    view: ui.view,
    sidebarTab: ui.sidebarTab,
    folderId: ui.folderId,
    tags: [...ui.tags],
    excludedTags: [...ui.excludedTags],
    dateFilter: ui.dateFilter,
    sort: ui.sort,
    order: ui.order,
    density: ui.density,
    expandedFolders: [...ui.expandedFolders],
    outlineOpen: ui.outlineOpen,
    backlinksOpen: ui.backlinksOpen,
    localGraphOpen: ui.localGraphOpen,
    panel: ui.panel,
  }
}

export function saveNoteWorkspace(name: string): NoteWorkspaceSnapshot {
  const snapshot = captureNoteWorkspace(name)
  const existing = listNoteWorkspaces().filter((entry) => entry.name !== name)
  const next = [...existing, snapshot].slice(-50)
  try {
    globalThis.localStorage?.setItem(storageKey(), JSON.stringify(next))
  } catch (error) {
    console.warn('[inkstone] note workspace save failed:', error)
  }
  return snapshot
}

export function applyNoteWorkspace(snapshot: NoteWorkspaceSnapshot): void {
  useUi.setState({
    navWidth: snapshot.navWidth,
    listWidth: snapshot.listWidth,
    navCollapsed: snapshot.navCollapsed,
    listCollapsed: snapshot.listCollapsed,
    splitRatio: snapshot.splitRatio,
    workspaceSplitRatio: snapshot.workspaceSplitRatio,
    workspacePrimaryNoteId: snapshot.workspacePrimaryNoteId,
    workspaceSecondaryNoteId: snapshot.workspaceSecondaryNoteId,
    activeWorkspacePane: snapshot.activeWorkspacePane,
    workspacePaneLayouts: snapshot.workspacePaneLayouts,
    view: snapshot.view,
    sidebarTab: snapshot.sidebarTab,
    folderId: snapshot.folderId,
    tags: [...snapshot.tags],
    excludedTags: [...snapshot.excludedTags],
    dateFilter: snapshot.dateFilter,
    sort: snapshot.sort,
    order: snapshot.order,
    density: snapshot.density,
    expandedFolders: [...snapshot.expandedFolders],
    outlineOpen: snapshot.outlineOpen,
    backlinksOpen: snapshot.backlinksOpen,
    localGraphOpen: snapshot.localGraphOpen,
    panel: snapshot.panel,
  })
  const primary = snapshot.workspacePrimaryNoteId
  if (primary && useNotes.getState().notes[primary] && !useNotes.getState().notes[primary]?.deletedAt) {
    void useNotes.getState().openNote(primary)
  }
}