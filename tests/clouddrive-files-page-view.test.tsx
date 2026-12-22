// @vitest-environment jsdom
import { act, createElement, createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseCloudDrivePrefs } from '../src/shared/clouddrive/model'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { FilesPageView, type FilesPageViewProps } from '../src/client/features/clouddrive/files/FilesPageView'

vi.mock('../src/client/features/preview/MarkdownBody', () => ({ MarkdownBody: () => null }))
vi.mock('katex/dist/katex.min.css?inline', () => ({ default: '' }))

function controller(overrides: Partial<FilesPageViewProps> = {}): FilesPageViewProps {
  return {
    rootRef: createRef<HTMLDivElement>(),
    prefs: parseCloudDrivePrefs(null),
    handleRootKeyDown: vi.fn(),
    swallowTapClick: createRef(),
    swallowTapClickTimer: createRef(),
    backButtonRef: createRef(),
    toolbarIconClass: 'size-9 shrink-0 md:size-9',
    onNavigate: vi.fn(),
    path: '/',
    searchInputRef: createRef(),
    search: '',
    setSearch: vi.fn(),
    query: '',
    searchSummaryId: 'summary',
    clearSearch: vi.fn(),
    external: false,
    searchScope: 'folder',
    setSearchScope: vi.fn(),
    viewMode: 'list',
    setPrefs: vi.fn(),
    sortButtonRef: createRef(),
    toolbarControlClass: 'h-9 shrink-0 md:h-9',
    sortOpen: false,
    setSortOpen: vi.fn(),
    columnsButtonRef: createRef(),
    columnsOpen: false,
    setColumnsOpen: vi.fn(),
    writable: true,
    actions: { busy: false } as unknown as FilesPageViewProps['actions'],
    fileInputRef: createRef(),
    setDialog: vi.fn(),
    conflictButtonRef: createRef(),
    conflictOpen: false,
    setConflictOpen: vi.fn(),
    folderInputRef: createRef(),
    inspectorButtonRef: createRef(),
    assistantDockOpen: false,
    toggleAssistantDock: vi.fn(),
    toolbarOverflowRef: createRef(),
    toolbarOverflowOpen: false,
    setToolbarOverflowOpen: vi.fn(),
    toolbarOverflowItems: [],
    handleUploadPicked: vi.fn(),
    handleFolderPicked: vi.fn(),
    setQuery: vi.fn(),
    searchSummary: '',
    crumbDrop: null,
    setCrumbDrop: vi.fn(),
    dragOverTarget: vi.fn(() => false),
    dropOnTarget: vi.fn(),
    mountName: 'Primary',
    pathSegments: [],
    readOnly: false,
    conflictItems: [],
    sortItems: [],
    columnItems: [],
    status: 'ready',
    listing: null,
    error: null,
    load: vi.fn(),
    entries: [],
    emptyStateRef: createRef(),
    selected: new Set(),
    focusedId: null,
    entryIndicators: { sharedIds: new Set<string>(), offlineIds: new Set<string>(), versionCounts: {}, reload: vi.fn(), refreshVersions: vi.fn() },
    driveSearch: false,
    sortBy: vi.fn(),
    setFocusedId: vi.fn(),
    selectEntry: vi.fn(),
    openEntry: vi.fn(),
    previewEntry: vi.fn(),
    selectAll: vi.fn(),
    clearSelection: vi.fn(),
    handleContextMenu: vi.fn(),
    handleKeyCommand: vi.fn(),
    startDrag: vi.fn(),
    onPointerDownEntry: vi.fn(),
    nextCursor: null,
    more: 'idle',
    selectedEntries: [],
    folderSummary: false,
    requestShare: vi.fn(),
    pageContext: {} as FilesPageViewProps['pageContext'],
    writableSelection: true,
    rememberClipboard: vi.fn(),
    requestDelete: vi.fn(),
    focusFirstEntry: vi.fn(),
    contextTarget: null,
    menuTargets: [],
    canPaste: false,
    setMenuTarget: vi.fn(),
    pasteClipboard: vi.fn(),
    dialog: null,
    primaryMounts: [],
    mountId: 'primary',
    refreshVersions: vi.fn(),
    applyLocalChange: vi.fn(),
    shareTargets: vi.fn(),
    lockPath: null,
    setLockPath: vi.fn(),
    setLockPassword: vi.fn(),
    lockBusy: false,
    unlockFolder: vi.fn(),
    lockPassword: '',
    touchGhost: null,
    announcement: '',
    ...overrides,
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

describe('FilesPageView controller smoke', () => {
  it('renders the files shell from a single controller prop', () => {
    rendered = renderElement(createElement(FilesPageView, { controller: controller() }))
    expect(rendered.container.querySelector('[data-clouddrive-files]')).not.toBeNull()
    expect(rendered.container.querySelector('[role="region"]')).not.toBeNull()
  })

  it('forwards root keydown events to the controller handler', () => {
    const handleRootKeyDown = vi.fn()
    rendered = renderElement(createElement(FilesPageView, { controller: controller({ handleRootKeyDown }) }))
    const root = rendered.container.querySelector('[data-clouddrive-files]')!
    act(() => { root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(handleRootKeyDown).toHaveBeenCalledOnce()
  })
})