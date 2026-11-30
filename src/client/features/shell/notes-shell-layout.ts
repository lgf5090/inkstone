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
