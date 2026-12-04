export interface NotesShellLayoutInput {
  width: number
  navVisible: boolean
  navWidth: number
  listRequested: boolean
  listWidth: number
  assistantRequested: boolean
  assistantWidth: number
  splitRequested: boolean
  isDesktop: boolean
}

export interface NotesShellLayout {
  showList: boolean
  showAssistant: boolean
  showWorkspaceSplit: boolean
  workspaceWidth: number
}

export interface NotesShellWidthHint {
  blocked: 'dock' | 'list'
  action: 'close-split' | 'hide-list' | 'reset-dock' | 'hide-dock'
}

/**
 * Which column narrow widths swallowed, and the cheapest way to win it back.
 *
 * The layout drops the assistant dock before the note list, so a suppressed request means the shell
 * never had the room in the first place; silence there reads as a broken toggle.
 */
export function notesShellWidthHint(input: {
  dockRequested: boolean
  dockShown: boolean
  listRequested: boolean
  listShown: boolean
  splitActive: boolean
}): NotesShellWidthHint | null {
  if (input.dockRequested && !input.dockShown) {
    if (input.splitActive) return { blocked: 'dock', action: 'close-split' }
    if (input.listRequested) return { blocked: 'dock', action: 'hide-list' }
    return { blocked: 'dock', action: 'reset-dock' }
  }
  if (input.listRequested && !input.listShown) {
    if (input.splitActive) return { blocked: 'list', action: 'close-split' }
    return { blocked: 'list', action: 'hide-dock' }
  }
  return null
}

export function computeNotesShellLayout(input: NotesShellLayoutInput): NotesShellLayout {
  const navWidth = input.navVisible ? input.navWidth : 0
  const splitActive = input.isDesktop && input.splitRequested
  const workspaceMinimum = splitActive ? 800 : 360
  let showList = input.listRequested
  let showAssistant = input.assistantRequested
  if (showAssistant && input.width - navWidth - (showList ? input.listWidth : 0) - input.assistantWidth < workspaceMinimum) {
    showAssistant = false
  }
  if (showList && input.width - navWidth - (showAssistant ? input.assistantWidth : 0) - input.listWidth < workspaceMinimum) {
    showList = false
  }
  const workspaceWidth = Math.max(0, input.width - navWidth - (showList ? input.listWidth : 0) - (showAssistant ? input.assistantWidth : 0))
  return {
    showList,
    showAssistant,
    showWorkspaceSplit: splitActive && workspaceWidth >= 800,
    workspaceWidth,
  }
}
