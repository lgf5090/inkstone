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
    expect(workspace).toContain('offlineGateMenuItem(offline, offlineReason)')
    expect(workspace).toContain('disabled={offline}')

    const explorer = read('src/client/features/sidebar/ExplorerNote.tsx')
    expect(explorer).toContain('offlineGateMenuItem(offline, offlineReason)')
  })
})