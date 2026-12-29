// @vitest-environment jsdom
import { act, createElement, createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicDriveR2Entry } from '../src/shared/music/api'
import type { MusicCloudEntry } from '../src/client/features/music/api'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicText } from '../src/client/features/music/components/labels'
import { R2DrivePane, type R2SortField, type R2SortOrder } from '../src/client/features/music/pages/parts/CloudDriveR2Pane'
import { WebdavDrivePane } from '../src/client/features/music/pages/parts/CloudDriveWebdavPane'

function entry(index: number): MusicDriveR2Entry {
  return {
    key: `music/track-${index}.mp3`,
    trackId: `track-${index}`,
    title: `Track ${index}`,
    displayName: '',
    folderPath: 'music',
    artists: ['Artist'],
    format: 'mp3',
    size: 1_000_000,
    createdAt: 1_700_000_000_000,
  }
}

const ENTRIES = [entry(1), entry(2), entry(3)]

function r2Props(overrides: Record<string, unknown> = {}) {
  return {
    data: { drive: { r2: { bytes: 3_000_000, objects: 3 } }, entries: ENTRIES, page: 1, truncated: false, dir: 'music', folders: [] },
    tracks: [],
    entries: ENTRIES,
    selectedKeys: new Set<string>(),
    selectedCount: 0,
    selectedVisibleCount: 0,
    filtered: false,
    uploadTask: null,
    dragging: false,
    dropProps: {},
    inputRef: createRef<HTMLInputElement>(),
    folderInputRef: createRef<HTMLInputElement>(),
    onUpload: vi.fn(),
    onUploadFolder: vi.fn(),
    sort: 'name' as R2SortField,
    sortOrder: 'asc' as R2SortOrder,
    onSortChange: vi.fn(),
    onSelectAll: vi.fn(),
    onToggle: vi.fn(),
    onEdit: vi.fn(),
    onDelete: vi.fn(),
    onTrashEntry: vi.fn(),
    onPlayEntry: vi.fn(),
    onDownloadEntry: vi.fn(),
    onPlaySelected: vi.fn(),
    onDownloadSelected: vi.fn(),
    onAddToPlaylist: vi.fn(),
    dir: 'music',
    folders: [],
    onNavigate: vi.fn(),
    onCreateFolder: vi.fn(),
    onDeleteFolder: vi.fn(),
    onRename: vi.fn(),
    onMoveSelected: vi.fn(),
    onClear: vi.fn(),
    onEditTrack: vi.fn(),
    onRemoveTrack: vi.fn(),
    onPage: vi.fn(),
    loading: false,
    trashOpen: false,
    trashEntries: [],
    trashLoading: false,
    trashPage: 1,
    trashTruncated: false,
    trashSelected: new Set<string>(),
    onTrashPage: vi.fn(),
    onToggleTrash: vi.fn(),
    onToggleAllTrash: vi.fn(),
    onOpenTrash: vi.fn(),
    onCloseTrash: vi.fn(),
    onRestore: vi.fn(),
    onPurge: vi.fn(),
    onBatchRestore: vi.fn(),
    onBatchPurge: vi.fn(),
    ...overrides,
  }
}

// jsdom does not synthesize button click activation from keydown; model the browser's default
// activation only when no container handler called preventDefault on the key event.
function pressEnterOnButton(button: HTMLButtonElement): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  act(() => { button.dispatchEvent(event) })
  if (!event.defaultPrevented) act(() => { button.click() })
  return event
}

function pressKey(target: Element, key: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  act(() => { target.dispatchEvent(event) })
  return event
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

describe('R2DrivePane keyboard isolation and focus hint', () => {
  it('activates the row download action from the More menu without container play or rename', async () => {
    const props = r2Props()
    rendered = renderElement(createElement(R2DrivePane, props))

    const moreButton = rendered.container.querySelector<HTMLButtonElement>(
      `button[aria-label^="${musicText('music.cloud.row_actions')}"]`,
    )!
    act(() => { moreButton.click() })
    const downloadButton = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((item) => item.textContent?.trim() === musicText('music.cloud.download_file'))!
    expect(downloadButton).toBeDefined()
    act(() => { downloadButton.click() })

    expect(props.onDownloadEntry).toHaveBeenCalledTimes(1)
    expect(props.onPlayEntry).not.toHaveBeenCalled()
    expect(props.onRename).not.toHaveBeenCalled()
  })

  it('does not hijack Delete, Backspace or ArrowDown from row buttons or checkboxes', async () => {
    const props = r2Props({ selectedKeys: new Set([ENTRIES[0]!.key]), selectedCount: 1 })
    rendered = renderElement(createElement(R2DrivePane, props))

    const trashButton = rendered.container.querySelector<HTMLButtonElement>(
      `button[aria-label^="${musicText('music.cloud.row_actions')}"]`,
    )!
    act(() => { trashButton.focus() })
    expect(pressKey(trashButton, 'Delete').defaultPrevented).toBe(false)
    expect(pressKey(trashButton, 'Backspace').defaultPrevented).toBe(false)
    expect(pressKey(trashButton, 'ArrowDown').defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(trashButton)

    const checkbox = rendered.container.querySelector<HTMLButtonElement>('[role="checkbox"]')!
    act(() => { checkbox.focus() })
    expect(pressKey(checkbox, 'Delete').defaultPrevented).toBe(false)
    expect(pressKey(checkbox, 'Backspace').defaultPrevented).toBe(false)
    expect(pressKey(checkbox, 'Escape').defaultPrevented).toBe(false)

    expect(props.onTrashEntry).not.toHaveBeenCalled()
    expect(props.onNavigate).not.toHaveBeenCalled()
    expect(props.onClear).not.toHaveBeenCalled()
  })

  it('makes the list container focusable, linked to its keyboard hint, and active for shortcuts itself', async () => {
    const props = r2Props()
    rendered = renderElement(createElement(R2DrivePane, props))

    const list = rendered.container.querySelector<HTMLUListElement>(`ul[aria-label="${musicText('music.cloud.r2_files')}"]`)!
    expect(list.tabIndex).toBe(0)
    const describedBy = list.getAttribute('aria-describedby')
    expect(describedBy).toBeTruthy()
    const hint = document.getElementById(describedBy!)
    expect(hint).not.toBeNull()
    expect(hint?.textContent).toContain(musicText('music.cloud.keyboard_hint'))

    act(() => { list.focus() })
    pressKey(list, 'Delete')
    expect(props.onTrashEntry).toHaveBeenCalledWith(ENTRIES[0])
    pressKey(list, 'Backspace')
    expect(props.onNavigate).toHaveBeenCalledWith('')
  })

  it('removes the 32px Checkbox override so shared touch sizing applies', async () => {
    rendered = renderElement(createElement(R2DrivePane, r2Props()))
    const checkbox = rendered.container.querySelector<HTMLButtonElement>('[role="checkbox"]')!
    const classes = checkbox.className.split(/\s+/)
    expect(classes).not.toContain('size-8')
    expect(classes).not.toContain('min-h-0')
    expect(classes).toContain('min-h-10')
    expect(classes).toContain('w-10')
  })
})

describe('WebdavDrivePane breadcrumb and checkbox touch sizing', () => {
  it('renders breadcrumbs with shared Button sizing and aria-current on the current segment', async () => {
    const fileEntry: MusicCloudEntry = {
      name: 'song.mp3', path: 'music/pop/song.mp3', isDirectory: false, isMedia: true,
      sizeBytes: 2048, modifiedAt: null, mime: 'audio/mpeg',
    }
    const onNavigate = vi.fn()
    rendered = renderElement(createElement(WebdavDrivePane, {
      listing: { configured: true, dir: '/', path: 'music/pop', entries: [fileEntry], truncated: false, reason: null },
      path: 'music/pop',
      tracks: [],
      entries: [fileEntry],
      selectableEntries: [fileEntry],
      selectedEntries: [],
      selectedCount: 0,
      importableCount: 0,
      filtered: false,
      pendingPath: null,
      uploadTask: null,
      dragging: false,
      dropProps: {},
      inputRef: createRef<HTMLInputElement>(),
      folderInputRef: createRef<HTMLInputElement>(),
      onUpload: vi.fn(),
      onUploadFolder: vi.fn(),
      onNavigate,
      onToggle: vi.fn(),
      onSelectAll: vi.fn(),
      onImport: vi.fn(),
      onDelete: vi.fn(),
      onClear: vi.fn(),
      onImportEntry: vi.fn(),
      onRemoveEntry: vi.fn(),
      onEditTrack: vi.fn(),
      onRemoveTrack: vi.fn(),
      onMovedTrack: vi.fn(),
      onBatchMove: vi.fn(),
      onRemoteChanged: vi.fn(),
    }))

    const buttonByLabel = (label: string): HTMLButtonElement => {
      const found = [...rendered!.container.querySelectorAll<HTMLButtonElement>('button')]
        .find((button) => button.textContent?.trim() === label)
      expect(found, `breadcrumb button ${label}`).toBeDefined()
      return found!
    }

    const root = buttonByLabel('/')
    const middle = buttonByLabel('music')
    const current = buttonByLabel('pop')
    for (const crumb of [root, middle, current]) {
      expect(crumb.className).toContain('min-h-11')
      expect(crumb.className).toContain('sm:min-h-8')
    }
    expect(root.getAttribute('aria-current')).toBeNull()
    expect(middle.getAttribute('aria-current')).toBeNull()
    expect(current.getAttribute('aria-current')).toBe('page')

    act(() => { middle.click() })
    expect(onNavigate).toHaveBeenCalledWith('music')

    const checkbox = rendered.container.querySelector<HTMLButtonElement>('[role="checkbox"]')!
    const classes = checkbox.className.split(/\s+/)
    expect(classes).not.toContain('size-8')
    expect(classes).not.toContain('min-h-0')
  })
})
