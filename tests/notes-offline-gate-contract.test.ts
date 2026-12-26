import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')

describe('offline action gating', () => {
  it('disables online-only note actions with a reason while offline', () => {
    const notes = read('src/client/features/notes/offline-notes.tsx')
    expect(notes).toContain('export function useOfflineGate()')
    expect(notes).toContain("notes.offline_action_unavailable")
    expect(notes).toContain('export function offlineGateMenuItem(')

    const list = read('src/client/features/list/NoteList.tsx') + read('src/client/features/list/NoteListRows.tsx')
    expect(list).toContain('offlineGateMenuItem(offline, offlineReason)')
    expect(list).toContain('disabled={busy || offline}')
    expect(list).toContain('disabled={emptyingTrash || offline}')

    const workspace = read('src/client/features/workspace/Workspace.tsx')
      + read('src/client/features/workspace/workspace-menus.tsx')
    expect(workspace).toContain('offlineNoteMenuItems(note)')
    expect(workspace).not.toContain('disabled={offline}')

    const explorer = read('src/client/features/sidebar/ExplorerNote.tsx')
    expect(explorer).toContain('offlineGateMenuItem(offline, offlineReason)')
  })

  it('disables folder and tag mutations with a reason while offline', () => {
    const tagMenu = read('src/client/features/tags/useTagMenuItems.tsx')
    expect(tagMenu).toContain('useOfflineGate()')
    expect(tagMenu).toContain('offlineGateMenuItem(offline, offlineReason)')
    expect(tagMenu).toContain('...offlineGate')

    const folders = read('src/client/features/folders/ManageFoldersPanel.tsx')
    expect(folders).toContain('useOfflineGate()')
    expect(folders).toContain('disabled={offline}')
    expect(folders).toContain('offlineTooltip')

    const folderTree = read('src/client/features/sidebar/FolderSection.tsx')
    expect(folderTree).toContain('useOfflineGate()')
    expect(folderTree).toContain('offlineGateMenuItem(offline, offlineReason)')
    expect(folderTree).toContain('disabled={creating || offline}')

    const tagsModal = read('src/client/features/tags/ManageTagsModal.tsx')
    expect(tagsModal).toContain('useOfflineGate()')
    expect(tagsModal).toContain('offlineGateMenuItem(offline, offlineReason)')
    expect(tagsModal).toContain('disabled={offline}')

    const tagsTree = read('src/client/features/tags/SidebarTags.tsx')
    expect(tagsTree).toContain('useOfflineGate()')
    expect(tagsTree).toContain('disabled={offline}')
    expect(tagsTree).toContain('draggable={!node.isVirtual && !offline}')

    const chatTaxonomy = read('src/client/features/chat/ChatTaxonomyMenus.tsx')
    expect(chatTaxonomy).toContain('useOfflineGate()')
    expect(chatTaxonomy).toContain('offlineGateMenuItem(offline, offlineReason)')
  })
})