// @vitest-environment jsdom
import { act, createElement, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CloudDriveEntry } from '../src/shared/clouddrive/model'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { FileList } from '../src/client/features/clouddrive/files/FileList'
import { runFileEntryKeyCommand } from '../src/client/features/clouddrive/files/files-page-keyboard'
import { isMatchingTapClick } from '../src/client/features/clouddrive/files/files-page-support'

vi.mock('../src/client/features/clouddrive/files/FileIcon', () => ({ FileIcon: () => null }))

const entry: CloudDriveEntry = {
  id: 'file-1', kind: 'file', name: 'notes.txt', path: '/notes.txt', mountId: 'm1', mountName: 'Primary',
  category: 'documents', mime: 'text/plain', size: 12, uploadedAt: 1, modifiedAt: 1, starredAt: null,
  readOnly: false, hasThumbnail: false, storage: 'r2', storageKind: 'r2', color: null, tags: [],
}

function keyEvent(key: string): ReactKeyboardEvent<HTMLElement> {
  const target = document.createElement('span')
  const currentTarget = document.createElement('tr')
  return {
    key, keyCode: 0, isComposing: false, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false,
    target, currentTarget, nativeEvent: { isComposing: false, key },
    preventDefault: vi.fn(), stopPropagation: vi.fn(),
  } as unknown as ReactKeyboardEvent<HTMLElement>
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
})

describe('cloud drive files page keyboard handling', () => {
  it('forwards Space from a file row to the page instead of previewing locally', () => {
    const onKeyCommand = vi.fn<(event: ReactKeyboardEvent<HTMLElement>, entry: CloudDriveEntry) => boolean>(() => true)
    rendered = renderElement(createElement(FileList, {
      entries: [entry], selected: new Set<string>(), focusedId: entry.id, showCheckboxes: true,
      indicators: { sharedIds: new Set<string>(), offlineIds: new Set<string>(), versionCounts: {} }, readOnly: false,
      sortKey: 'name', sortDir: 'asc', columns: ['size'],
      onFocusEntry: vi.fn(), onSelect: vi.fn(), onOpen: vi.fn(),
      onSelectAll: vi.fn(), onClearSelection: vi.fn(), onContextMenu: vi.fn(), onKeyCommand,
    }))
    const row = rendered.container.querySelector('tbody tr')!
    act(() => { row.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })) })
    expect(onKeyCommand).toHaveBeenCalledOnce()
    expect(onKeyCommand.mock.calls[0]?.[0]?.key).toBe(' ')
  })

  it('toggles the row selection when Space reaches the page command handler', () => {
    const selectEntry = vi.fn()
    const event = keyEvent(' ')
    const handled = runFileEntryKeyCommand(event, entry, {
      selected: new Set(), clearSelection: vi.fn(), selectAll: vi.fn(), selectEntry,
      previewEntry: vi.fn(), openEntry: vi.fn(), isMutable: () => true, setDialog: vi.fn(),
      requestDelete: vi.fn(), targetsFor: () => [entry], setSelected: vi.fn(), setAnchorId: vi.fn(),
      setFocusedId: vi.fn(), setMenuTarget: vi.fn(),
    })
    expect(handled).toBe(true)
    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(selectEntry).toHaveBeenCalledWith(entry, 'toggle')
  })

  it('only swallows a click that matches the handled touch tap in time, distance and target', () => {
    const row = document.createElement('tr')
    const child = document.createElement('span')
    row.appendChild(child)
    const tap = { timeStamp: 1000, clientX: 20, clientY: 30, target: row }
    expect(isMatchingTapClick(tap, { timeStamp: 1050, clientX: 24, clientY: 33, target: child })).toBe(true)
    expect(isMatchingTapClick(tap, { timeStamp: 1400, clientX: 20, clientY: 30, target: row })).toBe(false)
    expect(isMatchingTapClick(tap, { timeStamp: 1050, clientX: 28, clientY: 30, target: row })).toBe(false)
    expect(isMatchingTapClick(tap, { timeStamp: 1050, clientX: 20, clientY: 30, target: document.body })).toBe(false)
  })
})