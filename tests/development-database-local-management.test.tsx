// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DatabaseConnectionView, SchemaModel } from '../src/shared/development/database/types'
import { initI18n, setLocale, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import type { DriverSource, LocalSqliteRecent, StudioDriver } from '../src/client/features/development/database/drivers'

const mocks = vi.hoisted(() => ({
  connections: [] as DatabaseConnectionView[],
  recent: [] as LocalSqliteRecent[],
  sources: [] as DriverSource[],
  createDriver: vi.fn(),
  createLocalSqliteFile: vi.fn(),
  openLocalSqliteFile: vi.fn(),
  openRecentLocalSqliteFile: vi.fn(),
  removeRecentLocalSqliteFile: vi.fn(),
  listRecentLocalSqliteFiles: vi.fn(),
  confirm: vi.fn(),
  toast: vi.fn(),
  downloadBlob: vi.fn(),
}))

vi.mock('../src/client/lib/hooks', () => ({ useBreakpoint: () => 'desktop' }))
vi.mock('../src/client/lib/runtime', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/lib/runtime')>(),
  IS_DEMO_MODE: true,
}))
vi.mock('../src/client/store/ui', () => ({
  useUi: Object.assign(
    (selector: (value: unknown) => unknown) => selector({ assistantDockOpen: false }),
    { getState: () => ({ toast: mocks.toast }) },
  ),
}))
vi.mock('../src/client/features/chat/assistant-store', () => ({
  useAssistant: (selector: (value: unknown) => unknown) => selector({ turn: null }),
}))
vi.mock('../src/client/features/chat/AssistantDock', () => ({ AssistantDock: () => null }))
vi.mock('../src/client/features/development/database/QueryTab', () => ({ QueryTab: () => null }))
vi.mock('../src/client/features/development/database/DataTable', () => ({ DataTable: () => null }))
vi.mock('../src/client/features/development/database/SchemaEditor', () => ({ SchemaEditor: () => null }))
vi.mock('../src/client/components/overlay', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/components/overlay')>(),
  confirm: mocks.confirm,
}))
vi.mock('../src/client/features/development/database/api', () => ({
  listConnections: async () => mocks.connections,
  deleteConnection: vi.fn(),
  saveConnectionOrder: vi.fn(),
  unlockConnection: vi.fn(),
  updateConnectionFlags: vi.fn(),
}))
vi.mock('../src/client/features/development/database/drivers', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/development/database/drivers')>(),
  createDriver: mocks.createDriver,
  createLocalSqliteFile: mocks.createLocalSqliteFile,
  openLocalSqliteFile: mocks.openLocalSqliteFile,
  openRecentLocalSqliteFile: mocks.openRecentLocalSqliteFile,
  removeRecentLocalSqliteFile: mocks.removeRecentLocalSqliteFile,
  listRecentLocalSqliteFiles: mocks.listRecentLocalSqliteFiles,
  validateLocalSqliteHeader: async (file: File) => {
    const bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer())
    const header = [83, 81, 76, 105, 116, 101, 32, 102, 111, 114, 109, 97, 116, 32, 51, 0]
    if (header.some((byte, index) => bytes[index] !== byte)) throw new Error('The selected file does not have a valid SQLite header.')
  },
}))
vi.mock('../src/client/features/development/database/schema-utils', () => ({
  loadSchema: async (): Promise<SchemaModel> => ({ tables: [], views: [], triggers: [], indexes: [] }),
}))
vi.mock('../src/client/features/development/database/layout', () => ({
  loadStudioLayout: () => ({}),
  saveStudioLayout: vi.fn(),
  DRAFT_MAX_CHARS: 20_000,
  STUDIO_SIDEBAR_WIDTH: { min: 170, max: 420, default: 240, collapsed: 48 },
}))
vi.mock('../src/client/features/development/database/export-utils', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/development/database/export-utils')>(),
  downloadBlob: mocks.downloadBlob,
}))

import { StudioApp } from '../src/client/features/development/database/StudioApp'
import { ConnectionDialog } from '../src/client/features/development/database/ConnectionDialog'

function recent(id: string, name: string): LocalSqliteRecent {
  return { id, name, size: 4096, updatedAt: 2, storage: 'opfs' }
}

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')].find((entry) => (
    entry.getAttribute('aria-label') === label || entry.textContent?.trim() === label
  )) as HTMLButtonElement | undefined
  if (!found) throw new Error(`Missing button: ${label}`)
  return found
}

function namedButton(name: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')].find((entry) => entry.textContent?.includes(name)) as HTMLButtonElement | undefined
  if (!found) throw new Error(`Missing file button: ${name}`)
  return found
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 12; index += 1) await Promise.resolve()
  })
}

async function click(element: HTMLButtonElement): Promise<void> {
  await act(async () => { element.click() })
  await settle()
}

function latestLocalSource(): Extract<DriverSource, { kind: 'local' }> {
  const source = mocks.sources.filter((entry) => entry.kind === 'local').at(-1)
  if (!source || source.kind !== 'local') throw new Error('Missing local driver source')
  return source
}

function latestDriver(): StudioDriver {
  const source = latestLocalSource()
  const driver = mocks.createDriver.mock.results.map((result) => result.value as StudioDriver)
    .findLast((entry) => entry.label === source.label)
  if (!driver) throw new Error('Missing local driver')
  return driver
}

let rendered: RenderedElement | null = null

beforeAll(async () => {
  await initI18n()
  await setLocale('en-US', false)
})

beforeEach(() => {
  mocks.connections = []
  mocks.recent = [recent('recent-one', 'one.sqlite'), recent('recent-two', 'two.sqlite')]
  mocks.sources = []
  mocks.createDriver.mockReset().mockImplementation((source: DriverSource) => {
    mocks.sources.push(source)
    let dirty = false
    const driver: StudioDriver = {
      type: source.kind === 'local' ? 'sqlite' : source.type,
      label: source.label,
      query: vi.fn(async () => ({ columns: [], rows: [], durationMs: 0 })),
      transaction: vi.fn(async () => undefined),
      exportFile: vi.fn(async () => new Uint8Array([83, 81, 76, 105, 116, 101, 32, 102, 111, 114, 109, 97, 116, 32, 51, 0])),
      isDirty: () => dirty,
      markSaved: () => { dirty = false },
      close: vi.fn(),
    }
    if (source.kind === 'local') {
      driver.rebindStorage = vi.fn()
      driver.save = vi.fn(async (options?: { handle?: FileSystemFileHandle; saveAs?: boolean }) => {
        dirty = false
        source.onDirtyChange?.(false)
        const id = options?.saveAs ? 'saved-as-id' : source.opfsId ?? 'saved-id'
        return {
          id,
          name: options?.handle?.name ?? source.label,
          size: 4096,
          updatedAt: 3,
          storage: options?.handle ? 'handle' as const : 'opfs' as const,
          ...(options?.handle ? { handle: options.handle } : {}),
          ...(options?.handle ? {} : { opfsId: id }),
        }
      })
    }
    return driver
  })
  mocks.createLocalSqliteFile.mockReset().mockImplementation(async (name: string) => {
    const entry = recent('new-id', name)
    mocks.recent = [entry, ...mocks.recent]
    return { name, opfsId: entry.id, recent: entry }
  })
  mocks.openLocalSqliteFile.mockReset().mockImplementation(async (file: File) => {
    const entry = recent('opened-id', file.name)
    mocks.recent = [entry, ...mocks.recent]
    return { name: file.name, opfsId: entry.id, recent: entry }
  })
  mocks.openRecentLocalSqliteFile.mockReset().mockImplementation(async (id: string) => {
    const entry = mocks.recent.find((item) => item.id === id)
    if (!entry) throw new Error('Missing recent file')
    return { name: entry.name, opfsId: entry.id, recent: entry }
  })
  mocks.listRecentLocalSqliteFiles.mockReset().mockImplementation(async () => mocks.recent)
  mocks.removeRecentLocalSqliteFile.mockReset().mockImplementation(async (id: string) => {
    mocks.recent = mocks.recent.filter((entry) => entry.id !== id)
  })
  mocks.confirm.mockReset().mockResolvedValue(true)
  mocks.toast.mockReset()
  mocks.downloadBlob.mockReset()
  Reflect.deleteProperty(window, 'showSaveFilePicker')
  Reflect.deleteProperty(window, 'showOpenFilePicker')
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function mountStudio(): Promise<void> {
  rendered = renderElement(<StudioApp />)
  await settle()
}

async function newLocal(): Promise<void> {
  await click(button(t('development.database.app.new_local')))
}

describe('StudioApp local file management', () => {
  it('lists recent files and opens them through a local driver', async () => {
    await mountStudio()
    expect(document.body.textContent).toContain('one.sqlite')
    await click(namedButton('one.sqlite'))
    expect(mocks.openRecentLocalSqliteFile).toHaveBeenCalledWith('recent-one')
    expect(latestLocalSource()).toMatchObject({ opfsId: 'recent-one', label: 'one.sqlite' })
  })

  it('creates a local database and surfaces an explicit in-memory fallback notice', async () => {
    mocks.createLocalSqliteFile.mockResolvedValue({
      name: 'untitled.sqlite',
      file: new File([new Uint8Array([83, 81, 76])], 'untitled.sqlite'),
      notice: 'OPFS is unavailable; download to keep a copy.',
    })
    await mountStudio()
    await newLocal()
    expect(mocks.createLocalSqliteFile).toHaveBeenCalledWith('untitled.sqlite')
    expect(latestLocalSource()).toMatchObject({ label: 'untitled.sqlite' })
    expect(latestLocalSource().file).toBeInstanceOf(File)
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: 'warning', description: expect.stringMatching(/OPFS/) }))
  })

  it('clears local dirty only after a successful save', async () => {
    await mountStudio()
    await newLocal()
    act(() => latestLocalSource().onDirtyChange?.(true))
    await settle()
    expect(document.body.textContent).toContain(t('development.database.app.local_dirty'))

    await click(button(t('common.save')))
    expect(latestDriver().save).toHaveBeenCalled()
    expect(document.body.textContent).not.toContain(t('development.database.app.local_dirty'))

    act(() => latestLocalSource().onDirtyChange?.(true))
    vi.mocked(latestDriver().save!).mockRejectedValueOnce(new Error('save denied'))
    await click(button(t('common.save')))
    expect(document.body.textContent).toContain(t('development.database.app.local_dirty'))
    expect(mocks.toast).toHaveBeenLastCalledWith(expect.objectContaining({ tone: 'danger', description: 'save denied' }))
  })

  it('still asks before leaving a dirty local database', async () => {
    await mountStudio()
    await newLocal()
    act(() => latestLocalSource().onDirtyChange?.(true))
    mocks.confirm.mockResolvedValue(false)
    await click(namedButton('two.sqlite'))
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: t('development.database.app.local_discard_title') }))
    expect(document.body.textContent).toContain('untitled.sqlite')

    mocks.confirm.mockResolvedValue(true)
    await click(namedButton('two.sqlite'))
    expect(document.body.textContent).toContain('two.sqlite')
  })

  it('leaves a dirty local database without raising the browser leave-page dialog', async () => {
    await mountStudio()
    await newLocal()
    act(() => latestLocalSource().onDirtyChange?.(true))
    await settle()
    const beforeUnload = new Event('beforeunload', { cancelable: true })
    const pageHide = new Event('pagehide', { cancelable: true })
    window.dispatchEvent(beforeUnload)
    window.dispatchEvent(pageHide)
    // Native leave-page prompts are banned across the app; the unload listener flushes the pending
    // draft instead of blocking the navigation or asking the in-app discard dialog.
    expect(beforeUnload.defaultPrevented).toBe(false)
    expect(pageHide.defaultPrevented).toBe(false)
    expect(mocks.confirm).not.toHaveBeenCalled()
  })

  it('downloads explicitly when File System Access is unavailable without clearing dirty', async () => {
    await mountStudio()
    await newLocal()
    act(() => latestLocalSource().onDirtyChange?.(true))
    await click(button(t('development.database.app.download_sqlite')))
    expect(mocks.downloadBlob).toHaveBeenCalledWith('untitled.sqlite', expect.any(Blob))
    expect(document.body.textContent).toContain(t('development.database.app.local_dirty'))
  })

  it('uses a selected handle for Save As and keeps the live session intact', async () => {
    const handle = { name: 'copy.sqlite' } as FileSystemFileHandle
    const picker = vi.fn(async () => handle)
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: picker })
    await mountStudio()
    await newLocal()
    const sourceDriver = latestDriver()
    const tabId = document.querySelector('[role="tab"]')!.getAttribute('data-tab-id')
    const driverCalls = mocks.createDriver.mock.calls.length
    act(() => latestLocalSource().onDirtyChange?.(true))
    await click(button(t('development.database.app.download_sqlite')))
    expect(picker).toHaveBeenCalledWith(expect.objectContaining({ suggestedName: 'untitled.sqlite' }))
    expect(sourceDriver.save).toHaveBeenCalledWith({ handle, saveAs: true })
    expect(mocks.downloadBlob).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toContain(t('development.database.app.local_dirty'))
    // Save As rebinds the storage pointers instead of rebuilding the Studio session.
    expect(mocks.createDriver).toHaveBeenCalledTimes(driverCalls)
    expect(sourceDriver.rebindStorage).toHaveBeenCalledWith({ handle })
    expect(document.querySelector('[role="tab"]')!.getAttribute('data-tab-id')).toBe(tabId)
  })

  it('removes a recent entry after confirmation', async () => {
    await mountStudio()
    await click(button(`${t('development.database.local.remove_recent')} · one.sqlite`))
    const remove = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((entry) => entry.textContent?.includes(t('development.database.local.remove_recent')))
    if (!remove) throw new Error('Missing remove menu item')
    await click(remove)

    expect(mocks.confirm).toHaveBeenCalledTimes(1)
    expect(mocks.removeRecentLocalSqliteFile).toHaveBeenCalledWith('recent-one')
    expect(document.body.textContent).not.toContain('one.sqlite')
  })

  it('announces picker failure and falls back to a download', async () => {
    const failure = new Error('picker blocked')
    failure.name = 'SecurityError'
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: vi.fn(async () => { throw failure }) })
    await mountStudio()
    await newLocal()
    await click(button(t('development.database.app.download_sqlite')))
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: 'warning', description: expect.stringMatching(/picker blocked/) }))
    expect(mocks.downloadBlob).toHaveBeenCalled()
  })
})

describe('ConnectionDialog local file validation and recents', () => {
  it('rejects a bad SQLite header before opening the file', async () => {
    const onLocalFile = vi.fn()
    const onError = vi.fn()
    rendered = renderElement(
      <ConnectionDialog
        open
        onOpenChange={vi.fn()}
        editing={null}
        onSaved={vi.fn()}
        onLocalFile={onLocalFile}
        onError={onError}
      />,
    )
    await settle()
    await click(button(t('development.database.conn.type_sqlite')))
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['not sqlite'], 'bad.sqlite')] })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    await settle()
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/SQLite header/i))
    expect(onLocalFile).not.toHaveBeenCalled()
    expect(button(t('development.database.conn.connect')).disabled).toBe(true)
  })

  it('offers recent files and opens the chosen entry', async () => {
    const onOpenRecentLocal = vi.fn()
    rendered = renderElement(
      <ConnectionDialog
        open
        onOpenChange={vi.fn()}
        editing={null}
        onSaved={vi.fn()}
        onLocalFile={vi.fn()}
        onError={vi.fn()}
        recentLocalFiles={[recent('recent-one', 'one.sqlite')]}
        onOpenRecentLocal={onOpenRecentLocal}
      />,
    )
    await settle()
    await click(button(t('development.database.conn.type_sqlite')))
    await click(namedButton('one.sqlite'))
    expect(onOpenRecentLocal).toHaveBeenCalledWith('recent-one')
  })
})
