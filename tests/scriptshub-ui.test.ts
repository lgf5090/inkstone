// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { initI18n, t } from '../src/client/lib/i18n'
import { ImportDialog } from '../src/client/features/scriptshub/import-dialog'
import { RevisionsPanel } from '../src/client/features/scriptshub/revisions-panel'
import { SnippetList } from '../src/client/features/scriptshub/snippet-list'
import { SnippetRow } from '../src/client/features/scriptshub/snippet-list-rows'
import { SnippetEditor } from '../src/client/features/scriptshub/snippet-editor'
import { PublishPanel } from '../src/client/features/scriptshub/publish-panel'
import { PublicationsPage } from '../src/client/features/scriptshub/publications-page'
import { TagPickerDialog } from '../src/client/features/scriptshub/tag-picker'
import { localDateInput, parseLocalDayEnd } from '../src/client/features/scriptshub/snippet-list-support'
import { useScriptsHub } from '../src/client/features/scriptshub/store'
import { useUi } from '../src/client/store/ui'
import type { ScriptPublicationPatch, ScriptSnippetDetail, ScriptSnippetSummary } from '../src/shared/scriptshub/types'

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  revisions: vi.fn(),
  readRevision: vi.fn(),
  restoreRevision: vi.fn(),
  setRevisionProtected: vi.fn(),
  importEntries: vi.fn(),
  assets: vi.fn(),
  publications: vi.fn(),
}))

vi.mock('../src/client/components/overlay', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/components/overlay')>()
  return { ...actual, confirm: mocks.confirm }
})

vi.mock('../src/client/features/scriptshub/api', () => ({
  scriptshubApi: {
    revisions: mocks.revisions,
    readRevision: mocks.readRevision,
    restoreRevision: mocks.restoreRevision,
    setRevisionProtected: mocks.setRevisionProtected,
    importEntries: mocks.importEntries,
    assets: mocks.assets,
    publications: mocks.publications,
  },
}))

vi.mock('../src/client/features/scriptshub/script-code-editor', () => ({
  ScriptCodeEditor: () => null,
}))

let view: RenderedElement | null = null

beforeAll(async () => {
  await initI18n()
})

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset()
  mocks.confirm.mockResolvedValue(true)
  mocks.revisions.mockResolvedValue({ revisions: [] })
  mocks.readRevision.mockResolvedValue(null)
  mocks.restoreRevision.mockResolvedValue({ id: 'snippet' })
  mocks.setRevisionProtected.mockResolvedValue({ version: 1, isProtected: false })
  mocks.importEntries.mockResolvedValue({ created: 0, overwritten: 0, skipped: 0, renamed: 0, tags: 0 })
  mocks.assets.mockResolvedValue({ assets: [] })
  mocks.publications.mockResolvedValue({ publications: [] })
})

afterEach(() => {
  view?.unmount()
  view = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((node) => node.textContent?.trim() === label)
  if (!found) throw new Error(`Missing button ${label}`)
  return found
}

async function waitFor(assertion: () => void | Promise<void>): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    let passed = false
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      try {
        await assertion()
        passed = true
      } catch {
        // The assertion is retried on the next act-flushed tick.
      }
    })
    if (passed) return
  }
  await assertion()
}

async function pickFile(input: HTMLInputElement, file: File): Promise<void> {
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await Promise.resolve()
  })
}

function file(name: string, text: () => Promise<string>): File {
  return { name, text } as File
}

const detail = {
  id: 'snippet',
  title: 'Script',
  description: '',
  folderId: null,
  language: 'shell',
  sourceUrl: '',
  notes: '',
  tags: [],
  files: [],
  publications: [],
  isFavorite: false,
  isPinned: false,
  isDeprecated: false,
  copyCount: 0,
  downloadCount: 0,
  fileCount: 0,
  preview: '',
  charCount: 0,
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  deletedAt: null,
  rev: 2,
  rowVersion: 2,
  revisionCount: 2,
} as ScriptSnippetDetail

describe('ScriptsHub import reads', () => {
  it('clears the previous preview and disables import when the next file cannot be read', async () => {
    view = renderElement(createElement(ImportDialog, { open: true, folders: [], onClose: vi.fn(), onImported: vi.fn() }))
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
    const text = vi.fn(async () => JSON.stringify([
      { title: 'Good', description: '', tags: [], files: [{ name: 'good.sh', language: 'shell', content: 'echo good' }] },
    ]))
    await pickFile(input, { name: 'good.json', size: 120, text } as unknown as File)
    await waitFor(() => expect(document.body.textContent).toContain('good.json'))
    expect(button(t('scriptshub.import.run')).disabled).toBe(false)

    await pickFile(input, file('bad.json', async () => { throw new Error('injected read failure') }))
    await waitFor(() => expect(document.body.textContent).toContain('injected read failure'))
    expect(document.body.textContent).not.toContain('good.json')
    expect(button(t('scriptshub.import.run')).disabled).toBe(true)
    expect(mocks.importEntries).not.toHaveBeenCalled()
  })

  it('rejects an oversized file before reading it and clears the input value after picking', async () => {
    view = renderElement(createElement(ImportDialog, { open: true, folders: [], onClose: vi.fn(), onImported: vi.fn() }))
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
    expect(input.getAttribute('tabindex')).toBe('-1')
    const oversizedText = vi.fn(async () => '{}')
    await pickFile(input, { name: 'huge.json', size: 9 * 1024 * 1024, text: oversizedText } as unknown as File)
    await waitFor(() => expect(document.body.textContent).toContain(t('scriptshub.import.too_large')))
    expect(oversizedText).not.toHaveBeenCalled()
    expect(button(t('scriptshub.import.run')).disabled).toBe(true)
    expect(input.value).toBe('')
  })

  it('imports JSON pasted from the clipboard with the same preview and detection', async () => {
    const copied = JSON.stringify([
      { title: 'Copied', description: '', tags: [], files: [{ name: 'copied.sh', language: 'shell', content: 'echo copied' }] },
    ])
    const readText = vi.fn(async () => copied)
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText } })
    try {
      view = renderElement(createElement(ImportDialog, { open: true, folders: [], onClose: vi.fn(), onImported: vi.fn() }))
      await act(async () => { button(t('scriptshub.import.clipboard')).click() })
      await waitFor(() => expect(document.body.textContent).toContain(t('scriptshub.import.clipboard_label')))
      expect(document.body.textContent).toContain(t('scriptshub.import.preview', { count: 1 }))
      await act(async () => { button(t('scriptshub.import.run')).click() })
      await waitFor(() => expect(mocks.importEntries).toHaveBeenCalledWith({
        source: 'generic',
        conflict: 'skip',
        folderId: null,
        entries: [{
          title: 'Copied',
          description: '',
          tags: [],
          files: [{ name: 'copied.sh', language: 'shell', content: 'echo copied' }],
          folder: null,
          sourceUrl: '',
          notes: '',
          isFavorite: false,
          isPinned: false,
          isDeprecated: false,
        }],
      }))
    } finally {
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard)
      else Reflect.deleteProperty(navigator, 'clipboard')
    }
  })
})

describe('ScriptsHub revision restore', () => {
  beforeEach(() => {
    mocks.revisions.mockResolvedValue({ revisions: [
      { version: 2, title: 'Script', description: '', source: 'save', isProtected: false, fileCount: 1, charCount: 1, added: 1, removed: 0, createdAt: 2 },
      { version: 1, title: 'Script', description: '', source: 'create', isProtected: false, fileCount: 1, charCount: 0, added: 0, removed: 0, createdAt: 1 },
    ] })
    mocks.readRevision.mockImplementation(async (_id: string, version: number) => ({
      version, title: 'Script', description: '', source: version === 1 ? 'create' : 'save', isProtected: false,
      fileCount: 1, charCount: 1, added: 1, removed: 0, createdAt: version,
      files: [{ id: 'file', name: 'main.sh', language: 'shell', content: version === 1 ? 'one' : 'two', position: 0, updatedAt: version }],
    }))
    vi.spyOn(useScriptsHub.getState(), 'select').mockResolvedValue(undefined)
  })

  it('does not ask to discard a draft when the restore confirmation is cancelled', async () => {
    mocks.confirm.mockResolvedValue(false)
    const confirmDiscard = vi.fn(async () => true)
    const onRestored = vi.fn()
    view = renderElement(createElement(RevisionsPanel, { detail, activeFileId: null, confirmDiscard, onRestored, onClose: vi.fn() }))
    await waitFor(() => expect(button(t('scriptshub.revisions.restore'))).toBeTruthy())
    await act(async () => { button(t('scriptshub.revisions.restore')).click() })
    expect(confirmDiscard).not.toHaveBeenCalled()
    expect(mocks.restoreRevision).not.toHaveBeenCalled()
    expect(onRestored).not.toHaveBeenCalled()
  })

  it('keeps the draft when the confirmed restore fails', async () => {
    mocks.restoreRevision.mockRejectedValue(new Error('restore failed'))
    const onRestored = vi.fn()
    view = renderElement(createElement(RevisionsPanel, { detail, activeFileId: null, confirmDiscard: async () => true, onRestored, onClose: vi.fn() }))
    await waitFor(() => expect(button(t('scriptshub.revisions.restore'))).toBeTruthy())
    await act(async () => {
      button(t('scriptshub.revisions.restore')).click()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(mocks.restoreRevision).toHaveBeenCalled()
    expect(onRestored).not.toHaveBeenCalled()
  })

  it('removes the old snapshot while another version is loading', async () => {
    let release: (() => void) | undefined
    let secondReads = 0
    mocks.readRevision.mockImplementation(async (_id: string, version: number) => {
      if (version === 2 && secondReads++ > 0) await new Promise<void>((resolve) => { release = resolve })
      return {
        version, title: 'Script', description: '', source: 'save', isProtected: false,
        fileCount: 1, charCount: 1, added: 1, removed: 0, createdAt: version,
        files: [{ id: 'file', name: 'main.sh', language: 'shell', content: `v${version}`, position: 0, updatedAt: version }],
      }
    })
    view = renderElement(createElement(RevisionsPanel, { detail, activeFileId: null, onClose: vi.fn() }))
    await waitFor(() => expect(document.body.textContent).toContain('v2'))
    const older = [...document.querySelectorAll<HTMLButtonElement>('aside button')]
      .find((node) => node.textContent?.includes(t('scriptshub.revisions.version', { version: 1 })))!
    await act(async () => { older.click() })
    await waitFor(() => expect(document.body.textContent).toContain('v1'))
    const newer = [...document.querySelectorAll<HTMLButtonElement>('aside button')]
      .find((node) => node.textContent?.includes(t('scriptshub.revisions.version', { version: 2 })))!
    await act(async () => { newer.click() })
    await waitFor(() => expect(release).toBeTypeOf('function'))
    expect(() => button(t('scriptshub.revisions.restore'))).toThrow()
    await act(async () => {
      release?.()
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
  })

  it('filters revisions by search and jumps to the first match on Enter', async () => {
    view = renderElement(createElement(RevisionsPanel, { detail, activeFileId: null, onClose: vi.fn() }))
    const revisionButtons = () => [...document.querySelectorAll<HTMLButtonElement>('aside button[aria-pressed]')]
    await waitFor(() => expect(revisionButtons()).toHaveLength(2))
    const search = document.querySelector<HTMLInputElement>(`input[aria-label="${t('scriptshub.revisions.search_label')}"]`)!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(search, '1')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await waitFor(() => expect(revisionButtons()).toHaveLength(1))
    await act(async () => {
      search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await waitFor(() => expect(revisionButtons()[0]?.getAttribute('aria-pressed')).toBe('true'))
  })
})

describe('ScriptsHub publications page', () => {
  it('paginates long distribution lists and resets to page one when searching', async () => {
    const publications = Array.from({ length: 21 }, (_, index) => ({
      id: `publication-${index + 1}`,
      snippetId: 'snippet',
      snippetTitle: index === 20 ? 'Special snippet' : `Snippet ${index + 1}`,
      fileId: 'file',
      fileName: `file-${index + 1}.sh`,
      path: `tools/file-${index + 1}.sh`,
      isEnabled: true,
      visibility: 'public' as const,
      allowVersions: false,
      hasToken: false,
      shortSlug: null,
      shortlinkActive: false,
      expiresAt: null,
      downloadCount: 0,
      uniqueVisitors: 0,
      createdAt: index + 1,
      updatedAt: index + 1,
      lastServedAt: null,
    }))
    mocks.publications.mockResolvedValue({ publications })
    view = renderElement(createElement(PublicationsPage, { onBack: vi.fn() }))
    await waitFor(() => expect(document.body.textContent).toContain(t('scriptshub.publications.page', { page: 1, total: 2 })))
    expect(document.body.textContent).not.toContain('/tools/file-21.sh')
    await act(async () => { button(t('scriptshub.publications.next')).click() })
    expect(document.body.textContent).toContain('/tools/file-21.sh')

    const search = document.querySelector<HTMLInputElement>(`input[aria-label="${t('scriptshub.publications.search_label')}"]`)!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(search, 'special')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await waitFor(() => expect(document.body.textContent).toContain('Special snippet'))
    expect(document.body.textContent).toContain(t('scriptshub.publications.page', { page: 1, total: 1 }))
    expect(document.body.textContent).not.toContain('/tools/file-1.sh')
  })
})

describe('ScriptsHub list selection', () => {
  it('marks the open snippet independently of bulk selection', () => {
    const snippet = {
      id: 'a'.repeat(26), title: 'Open snippet', description: '', folderId: null, language: 'shell',
      isFavorite: false, isPinned: false, isDeprecated: false, copyCount: 0, downloadCount: 0,
      fileCount: 1, preview: 'echo ok', charCount: 7, tags: [], publications: [],
      createdAt: 1, updatedAt: 1, lastUsedAt: null, deletedAt: null,
    } as ScriptSnippetSummary
    useScriptsHub.setState({
      snippets: [snippet], total: 1, selectedId: snippet.id, listLoading: false, listError: null,
      overview: null, query: { search: '', folderId: null, tagId: null, quick: 'all', sort: 'updated', limit: 50, offset: 0 },
      loadList: vi.fn(),
    })
    view = renderElement(createElement(SnippetList, { searchRef: { current: null }, onSelectRow: vi.fn() }))
    const row = document.querySelector('[data-scriptshub-row]')!
    expect(row.getAttribute('data-active')).toBe('true')
    expect(row.getAttribute('aria-current')).toBe('true')
    expect(row.querySelector('input[type="checkbox"]')?.getAttribute('aria-checked')).not.toBe('true')
  })

  it('opens a row from a real button and keeps right-click from changing the selection', async () => {
    const snippet = {
      id: 'b'.repeat(26), title: 'Row snippet', description: '', folderId: null, language: 'shell',
      isFavorite: false, isPinned: false, isDeprecated: false, copyCount: 0, downloadCount: 0,
      fileCount: 1, preview: 'echo ok', charCount: 7, tags: [], publications: [],
      createdAt: 1, updatedAt: 1, lastUsedAt: null, deletedAt: null,
    } as ScriptSnippetSummary
    const onOpen = vi.fn()
    const onToggle = vi.fn()
    view = renderElement(createElement(SnippetRow, {
      snippet, layout: 'list', density: 'comfortable', on: false, active: false,
      folders: [], tags: [], onOpen, onToggle, onListChanged: vi.fn(),
    }))
    const row = document.querySelector('[role="listitem"]')!
    expect(row.getAttribute('tabindex')).toBeNull()
    const open = row.querySelector<HTMLButtonElement>('button[aria-labelledby]')!
    expect(document.getElementById(open.getAttribute('aria-labelledby')!)?.textContent).toBe('Row snippet')
    await act(async () => { open.click() })
    expect(onOpen).toHaveBeenCalledTimes(1)
    await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
    expect(onToggle).not.toHaveBeenCalled()
    await act(async () => { open.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true })) })
    expect(row.querySelector('input:not([type="checkbox"])')).toBeTruthy()
  })
})

describe('ScriptsHub editor file tabs', () => {
  it('keeps the tablist to tabs only and exposes the panel to focus', async () => {
    const files = [
      { id: 'file-a', name: 'main.sh', language: 'shell' as const, content: 'echo a', position: 0, updatedAt: 1 },
      { id: 'file-b', name: 'run.py', language: 'python' as const, content: 'print(1)', position: 1, updatedAt: 1 },
    ]
    const editorDetail = { ...detail, files } as ScriptSnippetDetail
    view = renderElement(createElement(SnippetEditor, {
      detail: editorDetail, folders: [], tags: [], mobile: false, onBack: vi.fn(),
    }))
    await waitFor(() => expect(document.querySelector('[role="tablist"]')).toBeTruthy())
    const tablist = document.querySelector('[role="tablist"]')!
    const tabs = [...tablist.children]
    expect(tabs).toHaveLength(2)
    expect(tabs.every((node) => node.getAttribute('role') === 'tab')).toBe(true)
    expect(tablist.querySelector('input, [role="button"]')).toBeNull()
    expect(tablist.textContent).not.toContain('remove')
    expect(document.querySelector('#scriptshub-file-panel')?.getAttribute('tabindex')).toBe('0')
    expect(document.querySelector<HTMLInputElement>('input[type="file"]')?.getAttribute('tabindex')).toBe('-1')
    const second = tabs[1] as HTMLButtonElement
    await act(async () => { second.click() })
    expect(second.getAttribute('aria-selected')).toBe('true')
  })
})

describe('ScriptsHub publish panel and tag picker', () => {
  it('requests a shortlink when a token publication is switched to public', async () => {
    const publication = {
      id: 'p'.repeat(26), path: 'ops/run.sh', isEnabled: true, visibility: 'token' as const,
      allowVersions: false, hasToken: true, expiresAt: null, shortSlug: null, shortlinkActive: false,
      fileId: 'file-a', createdAt: 1, updatedAt: 1, lastServedAt: null,
    }
    const panelDetail = {
      ...detail,
      files: [{ id: 'file-a', name: 'run.sh', language: 'shell', content: 'echo ok', position: 0, updatedAt: 1 }],
      publications: [publication],
    } as ScriptSnippetDetail
    const updatePublication = vi.fn(async (_id: string, _input: ScriptPublicationPatch) => {
      void _id
      void _input
      return { ...publication, visibility: 'public' as const, hasToken: false, shortSlug: 'abc', shortlinkActive: true, snippetId: 'snippet-a', snippetTitle: 'Snippet A', fileName: 'run.sh', downloadCount: 0, uniqueVisitors: 0 }
    })
    const original = useScriptsHub.getState().updatePublication
    useScriptsHub.setState({ updatePublication })
    try {
      view = renderElement(createElement(PublishPanel, { detail: panelDetail, activeFileId: 'file-a' }))
      const edit = document.querySelector<HTMLButtonElement>(`button[aria-label="${t('scriptshub.publish.edit')}"]`)!
      await act(async () => { edit.click() })
      const visibility = document.querySelector<HTMLButtonElement>(`button[aria-label="${t('scriptshub.publish.visibility')}"]`)!
      await act(async () => { visibility.click() })
      const publicOption = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemcheckbox"]')]
        .find((node) => node.textContent?.trim() === t('scriptshub.publish.public'))!
      await act(async () => { publicOption.click() })
      const shortlink = [...document.querySelectorAll<HTMLButtonElement>('button[role="switch"]')]
        .find((node) => node.getAttribute('aria-label') === t('scriptshub.publish.shortlink'))!
      expect(shortlink.getAttribute('aria-checked')).toBe('false')
      await act(async () => { shortlink.click() })
      await act(async () => { button(t('scriptshub.common.save')).click() })
      await waitFor(() => expect(updatePublication).toHaveBeenCalledWith(publication.id, expect.objectContaining({
        visibility: 'public',
        createShortlink: true,
      })))
    } finally {
      await act(async () => { useScriptsHub.setState({ updatePublication: original }) })
    }
  })

  it('reports tag creation and selection failures without closing the dialog', async () => {
    const onClose = vi.fn()
    const onConfirm = vi.fn(async () => { throw new Error('apply failed') })
    const onCreate = vi.fn(async () => { throw new Error('create failed') })
    view = renderElement(createElement(TagPickerDialog, {
      open: true, tags: [], selected: [], title: 'Tags', onClose, onConfirm, onCreate,
    }))
    const input = document.querySelector<HTMLInputElement>(`input[aria-label="${t('scriptshub.dialog.new_tag')}"]`)!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, 'ops')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { button(t('scriptshub.common.add')).click() })
    await waitFor(() => expect(useUi.getState().toasts.at(-1)?.title).toBe(t('scriptshub.toast.tag_create_failed')))
    expect(input.value).toBe('ops')
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => { button(t('scriptshub.common.apply')).click() })
    await waitFor(() => expect(useUi.getState().toasts.at(-1)?.title).toBe(t('scriptshub.toast.action_failed')))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('round-trips a local expiry day through the end-of-day timestamp', () => {
    const expiresAt = parseLocalDayEnd('2026-12-31')!
    const local = new Date(expiresAt)
    expect([local.getFullYear(), local.getMonth() + 1, local.getDate(), local.getHours(), local.getMinutes(), local.getSeconds()])
      .toEqual([2026, 12, 31, 23, 59, 59])
    expect(localDateInput(expiresAt)).toBe('2026-12-31')
  })
})
