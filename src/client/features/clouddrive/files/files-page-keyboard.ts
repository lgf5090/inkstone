/** Cloud drive files page keyboard actions and inspector shortcut helpers. */
import type { KeyboardEvent as ReactKeyboardEvent, Dispatch, SetStateAction } from 'react'
import { isImeComposing } from '../../../lib/ime'
import type { CloudDriveEntry } from '@shared/clouddrive/model'
import type { ContextMenuTarget } from './ContextMenu'
import type { DialogState } from './files-page-support'

interface FileKeyCommandParams {
  selected: ReadonlySet<string>
  clearSelection: () => void
  selectAll: () => void
  selectEntry: (entry: CloudDriveEntry, mode: 'toggle') => void
  previewEntry: (entry: CloudDriveEntry) => void
  openEntry: (entry: CloudDriveEntry) => void
  isMutable: (entry: CloudDriveEntry) => boolean
  setDialog: (state: DialogState) => void
  requestDelete: (targets: CloudDriveEntry[]) => void
  targetsFor: (entry: CloudDriveEntry) => CloudDriveEntry[]
  setSelected: Dispatch<SetStateAction<ReadonlySet<string>>>
  setAnchorId: Dispatch<SetStateAction<string | null>>
  setFocusedId: Dispatch<SetStateAction<string | null>>
  setMenuTarget: Dispatch<SetStateAction<ContextMenuTarget | null>>
}

export function runFileEntryKeyCommand(event: ReactKeyboardEvent<HTMLElement>, entry: CloudDriveEntry, params: FileKeyCommandParams): boolean {
  const { selected, clearSelection, selectAll, selectEntry, previewEntry, openEntry, isMutable, setDialog, requestDelete, targetsFor, setSelected, setAnchorId, setFocusedId, setMenuTarget } = params
    if (isImeComposing(event)) return false
    const target = event.target as HTMLElement
    const onCheckbox = target instanceof HTMLInputElement && target.type === 'checkbox'
    if (onCheckbox && (event.key === ' ' || event.key === 'Enter')) return false
    if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === 'a') {
      event.preventDefault()
      selectAll()
      return true
    }
    if (event.key === 'Escape') {
      if (selected.size > 0) {
        event.preventDefault()
        clearSelection()
      }
      return true
    }
    if (event.key === ' ') {
      event.preventDefault()
      selectEntry(entry, 'toggle')
      return true
    }
    if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key.toLocaleLowerCase() === 'p') {
      event.preventDefault()
      previewEntry(entry)
      return true
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      openEntry(entry)
      return true
    }
    if (event.key === 'F2') {
      if (isMutable(entry)) {
        event.preventDefault()
        setDialog({ kind: 'rename', entry })
        return true
      }
      return false
    }
    if (event.key === 'Delete') {
      if (isMutable(entry)) {
        event.preventDefault()
        requestDelete(targetsFor(entry))
        return true
      }
      return false
    }
    if (event.shiftKey && event.key === 'F10') {
      event.preventDefault()
      const rect = event.currentTarget.getBoundingClientRect()
      setSelected((current) => (current.has(entry.id) ? current : new Set([entry.id])))
      setAnchorId((current) => (selected.has(entry.id) ? current : entry.id))
      setFocusedId(entry.id)
      setMenuTarget({ entry, point: { x: rect.left + 8, y: rect.bottom } })
      return true
    }
    return false
}

export function handleInspectorShortcut(
  event: ReactKeyboardEvent<HTMLDivElement>,
  inspectorVisible: boolean,
  setPrefs: (patch: { inspectorVisible: boolean }) => void,
): void {
  if (!(event.metaKey || event.ctrlKey) || event.key.toLocaleLowerCase() !== 'i') return
  const target = event.target as HTMLElement
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target.isContentEditable) return
  event.preventDefault()
  setPrefs({ inspectorVisible: !inspectorVisible })
}

