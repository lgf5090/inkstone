// @vitest-environment jsdom
import { act, createElement, createRef, type ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicDriveR2Entry } from '../src/shared/music/api'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicText } from '../src/client/features/music/components/labels'
import { R2DrivePane } from '../src/client/features/music/pages/parts/CloudDriveR2Pane'
import { WebdavDrivePane } from '../src/client/features/music/pages/parts/CloudDriveWebdavPane'
import { CloudDriveSearch } from '../src/client/features/music/pages/parts/CloudDriveToolbar'

const r2Entry: MusicDriveR2Entry = {
  key: 'uploads/song.mp3', trackId: 'track-1', title: 'R2 song', displayName: 'R2 song', folderPath: '', artists: ['Artist'], format: 'mp3', size: 1_000, createdAt: 0,
}
const mediaEntry = {
  name: 'song.mp3', path: '/song.mp3', isDirectory: false, sizeBytes: 1_000,
  modifiedAt: null, mime: 'audio/mpeg', isMedia: true,
}
const folderEntry = {
  name: 'Folder', path: '/Folder', isDirectory: true, sizeBytes: 0,
  modifiedAt: null, mime: null, isMedia: false,
}
const listing = { configured: true, dir: '/', path: '', entries: [folderEntry, mediaEntry], truncated: false, reason: null }

function buttonByText(scope: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === text)
}

function r2Props(): ComponentProps<typeof R2DrivePane> {
  return {
    data: { drive: { r2: { bytes: 2_000, objects: 1 } }, entries: [r2Entry], page: 1, truncated: true },
    tracks: [], entries: [r2Entry], selectedKeys: new Set(), selectedCount: 0, selectedVisibleCount: 0,
    filtered: false, uploadTask: null, dragging: false, dropProps: {}, inputRef: createRef<HTMLInputElement>(),
    onUpload: vi.fn(), onSelectAll: vi.fn(), onToggle: vi.fn(), onEdit: vi.fn(),
    onDelete: vi.fn(), onClear: vi.fn(), onEditTrack: vi.fn(), onRemoveTrack: vi.fn(), onPage: vi.fn(), loading: false,
    trashOpen: false, trashEntries: [], trashLoading: false, onOpenTrash: vi.fn(), onCloseTrash: vi.fn(), onRestore: vi.fn(), onPurge: vi.fn(),
    folderInputRef: createRef<HTMLInputElement>(), onUploadFolder: vi.fn(), sort: 'created', sortOrder: 'desc', onSortChange: vi.fn(),
    onTrashEntry: vi.fn(), onPlayEntry: vi.fn(), onDownloadEntry: vi.fn(), onPlaySelected: vi.fn(), onDownloadSelected: vi.fn(),
    onAddToPlaylist: vi.fn(), dir: '', folders: [], onNavigate: vi.fn(), onCreateFolder: vi.fn(), onDeleteFolder: vi.fn(),
    onRename: vi.fn(), onMoveSelected: vi.fn(), trashPage: 1, trashTruncated: false, trashSelected: new Set(),
    onTrashPage: vi.fn(), onToggleTrash: vi.fn(), onToggleAllTrash: vi.fn(), onBatchRestore: vi.fn(), onBatchPurge: vi.fn(),
  }
}

function webdavProps(): ComponentProps<typeof WebdavDrivePane> {
  return {
    listing, path: '', tracks: [], entries: listing.entries, selectableEntries: [mediaEntry], selectedEntries: [],
    selectedCount: 0, importableCount: 0, filtered: false, pendingPath: null, uploadTask: null, dragging: false,
    dropProps: {}, inputRef: createRef<HTMLInputElement>(), onUpload: vi.fn(), onNavigate: vi.fn(), onToggle: vi.fn(),
    onSelectAll: vi.fn(), onImport: vi.fn(), onDelete: vi.fn(), onClear: vi.fn(), onImportEntry: vi.fn(),
    onRemoveEntry: vi.fn(), onEditTrack: vi.fn(), onRemoveTrack: vi.fn(), onMovedTrack: vi.fn(),
    folderInputRef: createRef<HTMLInputElement>(), onUploadFolder: vi.fn(), onBatchMove: vi.fn(), onRemoteChanged: vi.fn(),
  }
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

describe('cloud drive presentation boundaries', () => {
  it('opens the R2 trash and restores or purges a trashed entry', () => {
    const props = r2Props()
    rendered = renderElement(createElement(R2DrivePane, props))
    buttonByText(rendered.container, musicText('music.cloud.trash_open'))!.click()
    expect(props.onOpenTrash).toHaveBeenCalledOnce()

    rendered.unmount()
    rendered = renderElement(createElement(R2DrivePane, { ...props, trashOpen: true, trashEntries: [r2Entry] }))
    buttonByText(rendered.container, musicText('music.cloud.restore'))!.click()
    buttonByText(rendered.container, musicText('music.cloud.purge'))!.click()
    expect(props.onRestore).toHaveBeenCalledWith(r2Entry)
    expect(props.onPurge).toHaveBeenCalledWith(r2Entry)
  })

  it('keeps R2 selection, editing and paging as callbacks', () => {
    const props = r2Props()
    rendered = renderElement(createElement(R2DrivePane, props))
    buttonByText(rendered.container, musicText('music.cloud.select_all'))!.click()
    rendered.container.querySelector<HTMLButtonElement>('button[role="checkbox"]')!.click()
    const more = rendered.container.querySelector<HTMLButtonElement>('button[aria-label^="' + musicText('music.cloud.row_actions') + '"]')!
    act(() => { more.click() })
    const editItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((item) => item.textContent?.trim() === musicText('music.cloud.edit_track'))!
    act(() => { editItem.click() })
    buttonByText(rendered.container, musicText('music.pager.next'))!.click()
    expect(props.onSelectAll).toHaveBeenCalledOnce()
    expect(props.onToggle).toHaveBeenCalledWith(r2Entry.key)
    expect(props.onEdit).toHaveBeenCalledWith(r2Entry)
    expect(props.onPage).toHaveBeenCalledWith(2)
    expect(rendered.container.textContent).toContain('R2 song')
  })

  it('keeps WebDAV media names inert while delegating row actions', () => {
    const props = webdavProps()
    rendered = renderElement(createElement(WebdavDrivePane, props))
    const name = [...rendered.container.querySelectorAll<HTMLElement>('span')].find((element) => element.textContent === 'song.mp3')!
    expect(name.closest('button')).toBeNull()
    buttonByText(rendered.container, 'Folder')!.click()
    buttonByText(rendered.container, musicText('music.cloud.import'))!.click()
    rendered.container.querySelector<HTMLButtonElement>('button[aria-label="' + musicText('music.cloud.delete_remote') + '"]')!.click()
    rendered.container.querySelector<HTMLButtonElement>('button[role="checkbox"]')!.click()
    expect(props.onNavigate).toHaveBeenCalledWith('/Folder')
    expect(props.onImportEntry).toHaveBeenCalledWith(mediaEntry)
    expect(props.onRemoveEntry).toHaveBeenCalledWith(mediaEntry)
    expect(props.onToggle).toHaveBeenCalledWith('/song.mp3')
  })

  it('clears the search field through the clear button', () => {
    const onChange = vi.fn()
    rendered = renderElement(createElement('div', null,
      createElement(CloudDriveSearch, { filter: 'song', searchCount: 2, onChange }),
    ))
    rendered.container.querySelector<HTMLButtonElement>('button[aria-label="' + musicText('music.cloud.clear_search') + '"]')!.click()
    expect(onChange).toHaveBeenCalledWith('')
  })
})
