// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DatabaseConnectionView, SchemaModel } from '../src/shared/development/database/types'
import { D1_PLATFORM_CAPABILITIES } from '../src/shared/development/database/types'
import { initI18n, t } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { ConnectionDialog } from '../src/client/features/development/database/ConnectionDialog'
import { StudioSidebar } from '../src/client/features/development/database/StudioSidebar'

const PLATFORM_LABEL = 'D1 platform & Time Travel'
const SQL = 'CREATE TABLE items (id INTEGER PRIMARY KEY);'

const mocks = vi.hoisted(() => ({
  listD1DatabasePage: vi.fn(),
  createD1Database: vi.fn(),
  deleteD1Database: vi.fn(),
  getD1TimeTravelInfo: vi.fn(),
  restoreD1TimeTravel: vi.fn(),
  exportD1Sql: vi.fn(),
  importD1Sql: vi.fn(),
  confirm: vi.fn(),
}))

vi.mock('../src/client/features/development/database/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/development/database/api')>(),
  listD1DatabasePage: mocks.listD1DatabasePage,
  createD1Database: mocks.createD1Database,
  deleteD1Database: mocks.deleteD1Database,
  getD1TimeTravelInfo: mocks.getD1TimeTravelInfo,
  restoreD1TimeTravel: mocks.restoreD1TimeTravel,
  exportD1Sql: mocks.exportD1Sql,
  importD1Sql: mocks.importD1Sql,
}))

vi.mock('../src/client/components/overlay', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/components/overlay')>(),
  confirm: mocks.confirm,
}))

let rendered: RenderedElement | null = null

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 12; index += 1) await Promise.resolve()
  })
}

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')].find((entry) => (
    entry.getAttribute('aria-label') === label || entry.textContent?.trim() === label
  ))
  if (!found) throw new Error(`missing button ${label}`)
  return found
}

async function click(label: string): Promise<void> {
  act(() => button(label).click())
  await settle()
}

function typeInto(input: HTMLInputElement, value: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function connection(patch: Partial<DatabaseConnectionView> = {}): DatabaseConnectionView {
  return {
    id: '0123456789abcdefghjkmnpqrs',
    name: 'Primary',
    type: 'd1',
    d1AccountId: 'acct-a',
    d1DatabaseId: 'db-a',
    d1DatabaseName: 'Database A',
    tursoUrl: '',
    hasSecret: true,
    sort: 0,
    isFavorite: false,
    isPinned: false,
    readOnly: false,
    production: false,
    unlockedUntil: 0,
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  }
}

function renderDialog(editing: DatabaseConnectionView | null = connection()): void {
  rendered = renderElement(
    <ConnectionDialog
      open
      onOpenChange={() => undefined}
      editing={editing}
      onSaved={() => undefined}
      onLocalFile={() => undefined}
      onError={() => undefined}
    />,
  )
}

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  mocks.listD1DatabasePage.mockReset().mockResolvedValue({
    databases: [{ uuid: 'db-a', name: 'Database A' }, { uuid: 'db-b', name: 'Database B' }],
    pagination: { page: 1, perPage: 20, totalCount: 42, totalPages: 3 },
  })
  mocks.createD1Database.mockReset().mockResolvedValue({ uuid: 'db-new', name: 'new-db' })
  mocks.deleteD1Database.mockReset().mockResolvedValue(undefined)
  mocks.getD1TimeTravelInfo.mockReset().mockResolvedValue({
    supported: true,
    databaseVersion: 'production',
    bookmark: '00000085-bookmark',
    retention: { freeDays: 7, paidDays: 30 },
  })
  mocks.restoreD1TimeTravel.mockReset().mockResolvedValue({
    bookmark: 'restored-bookmark',
    previousBookmark: 'undo-bookmark',
  })
  mocks.exportD1Sql.mockReset().mockResolvedValue({
    filename: 'main.sql',
    signedUrl: 'https://r2.example/main.sql?sig=secret',
    expiresInSeconds: 3600,
  })
  mocks.importD1Sql.mockReset().mockResolvedValue({ finalBookmark: 'after-import', numQueries: 2 })
  mocks.confirm.mockReset().mockResolvedValue(false)
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

describe('D1 platform UI', () => {
  it('shows official capabilities, paginates, creates and confirms database deletion', async () => {
    renderDialog()
    await click(PLATFORM_LABEL)

    expect(document.body.textContent).toContain(D1_PLATFORM_CAPABILITIES.unavailableReasons.renameDatabase)
    expect(document.body.textContent).toContain('7')
    expect(document.body.textContent).toContain('30')
    await click('Next D1 database page')
    expect(mocks.listD1DatabasePage).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }))

    const nameInput = document.body.querySelector<HTMLInputElement>('input[aria-label="New D1 database name"]')!
    typeInto(nameInput, 'new-db')
    await click('Create D1 database')
    expect(mocks.createD1Database).toHaveBeenCalledWith(connection().id, 'new-db')

    mocks.confirm.mockResolvedValueOnce(true)
    await click('Delete D1 database Database B')
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ tone: 'danger' }))
    expect(mocks.deleteD1Database).toHaveBeenCalledWith(connection().id, 'db-b')
  })

  it('requires a danger confirmation before restoring a bookmark', async () => {
    renderDialog()
    await click(PLATFORM_LABEL)

    await click('Restore D1 bookmark')
    expect(mocks.restoreD1TimeTravel).not.toHaveBeenCalled()
    expect(mocks.confirm).toHaveBeenLastCalledWith(expect.objectContaining({
      tone: 'danger',
      description: expect.stringMatching(/overwrite|destructive/i),
    }))

    mocks.confirm.mockResolvedValueOnce(true)
    await click('Restore D1 bookmark')
    expect(mocks.restoreD1TimeTravel).toHaveBeenCalledWith(connection().id, '00000085-bookmark')
    expect(document.body.textContent).toContain('undo-bookmark')
  })

  it('distinguishes native R2 SQL export from the limited Studio dump', async () => {
    renderDialog()
    await click(PLATFORM_LABEL)
    await click('Export native D1 SQL')

    expect(mocks.exportD1Sql).toHaveBeenCalledWith(connection().id, expect.any(AbortSignal))
    const link = document.body.querySelector<HTMLAnchorElement>('a[download="main.sql"]')!
    expect(link.href).toBe('https://r2.example/main.sql?sig=secret')
    expect(document.body.textContent).toMatch(/native|R2/i)
    expect(document.body.textContent).toMatch(/not.*Studio|different.*Studio/i)
  })

  it('confirms and imports a selected native SQL file', async () => {
    renderDialog()
    await click(PLATFORM_LABEL)
    const input = document.body.querySelector<HTMLInputElement>('input[accept=".sql,text/plain"]')!
    const file = new File([SQL], 'backup.sql', { type: 'text/plain' })
    Object.defineProperty(file, 'text', { value: async () => SQL })
    Object.defineProperty(input, 'files', { configurable: true, value: [file] })
    act(() => input.dispatchEvent(new Event('change', { bubbles: true })))
    await settle()

    mocks.confirm.mockResolvedValueOnce(true)
    await click('Import native D1 SQL')
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ tone: 'danger' }))
    expect(mocks.importD1Sql).toHaveBeenCalledWith(connection().id, SQL, expect.any(AbortSignal))
    expect(document.body.textContent).toContain('after-import')
  })

  it('adds a sidebar entry only for the selected D1 connection', async () => {
    const onEdit = vi.fn()
    const baseProps = {
      connections: [connection()],
      loading: false,
      selection: { kind: 'saved' as const, id: connection().id },
      schema: null as SchemaModel | null,
      schemaLoading: false,
      tableSearch: '',
      onTableSearch: () => undefined,
      connSearch: '',
      onConnSearch: () => undefined,
      connFilter: 'all' as const,
      onConnFilter: () => undefined,
      onSelectSaved: () => undefined,
      onSelectLocal: () => undefined,
      onNewLocal: () => undefined,
      onNew: () => undefined,
      onEdit,
      onDelete: () => undefined,
      onToggleFavorite: () => undefined,
      onTogglePinned: () => undefined,
      onReorder: () => undefined,
      onMove: () => undefined,
      onOpenData: () => undefined,
      onOpenSchema: () => undefined,
      onViewSql: () => undefined,
    }
    rendered = renderElement(<StudioSidebar {...baseProps} />)
    await click(PLATFORM_LABEL)
    expect(onEdit).toHaveBeenCalledWith(connection())

    rendered.unmount()
    rendered = renderElement(
      <StudioSidebar
        {...baseProps}
        connections={[connection({ type: 'turso', tursoUrl: 'libsql://example.test' })]}
      />,
    )
    expect([...document.querySelectorAll('button')].some((entry) => entry.getAttribute('aria-label') === PLATFORM_LABEL)).toBe(false)
    expect(document.body.textContent).toContain(t('development.database.app.title'))
  })
})
