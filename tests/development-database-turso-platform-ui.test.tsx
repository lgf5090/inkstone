// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DatabaseConnectionView } from '../src/shared/development/database/types'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { ConnectionDialog } from '../src/client/features/development/database/ConnectionDialog'
import { StudioSidebar } from '../src/client/features/development/database/StudioSidebar'

const mocks = vi.hoisted(() => ({
  getTursoPlatformOverview: vi.fn(),
  createTursoDatabase: vi.fn(),
  deleteTursoDatabase: vi.fn(),
  listTursoPlatformTokens: vi.fn(),
  createTursoPlatformToken: vi.fn(),
  revokeTursoPlatformToken: vi.fn(),
  createTursoDatabaseToken: vi.fn(),
  saveTursoPlatformCredentials: vi.fn(),
  updateTursoConnectionCredentials: vi.fn(),
  createConnection: vi.fn(),
  listD1Databases: vi.fn(),
  testConnection: vi.fn(),
  updateConnection: vi.fn(),
  confirm: vi.fn(),
}))

vi.mock('../src/client/features/development/database/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/development/database/api')>(),
  getTursoPlatformOverview: mocks.getTursoPlatformOverview,
  createTursoDatabase: mocks.createTursoDatabase,
  deleteTursoDatabase: mocks.deleteTursoDatabase,
  listTursoPlatformTokens: mocks.listTursoPlatformTokens,
  createTursoPlatformToken: mocks.createTursoPlatformToken,
  revokeTursoPlatformToken: mocks.revokeTursoPlatformToken,
  createTursoDatabaseToken: mocks.createTursoDatabaseToken,
  saveTursoPlatformCredentials: mocks.saveTursoPlatformCredentials,
  updateTursoConnectionCredentials: mocks.updateTursoConnectionCredentials,
  createConnection: mocks.createConnection,
  listD1Databases: mocks.listD1Databases,
  testConnection: mocks.testConnection,
  updateConnection: mocks.updateConnection,
}))

vi.mock('../src/client/features/development/database/drivers', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/development/database/drivers')>(),
  isLocalSqliteFileName: (name: string) => /\.(?:db|sqlite|sqlite3|db3)$/i.test(name),
  MAX_LOCAL_SQLITE_FILE_BYTES: 100 * 1024 * 1024,
}))

vi.mock('../src/client/components/overlay', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/components/overlay')>(),
  confirm: mocks.confirm,
}))

vi.mock('../src/client/components/select-menu', () => ({
  SelectMenu: ({ label, value, options, onChange }: {
    label: string
    value: string
    options: Array<{ value: string; label: string }>
    onChange: (value: string) => void
  }) => (
    <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  ),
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

function input(label: string): HTMLInputElement {
  const found = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
  if (!found) throw new Error(`missing input ${label}`)
  return found
}

function typeInto(target: HTMLInputElement, value: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(target, value)
    target.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function connection(patch: Partial<DatabaseConnectionView> = {}): DatabaseConnectionView {
  return {
    id: '0123456789abcdefghjkmnpqrs',
    name: 'Primary',
    type: 'turso',
    d1AccountId: '',
    d1DatabaseId: '',
    d1DatabaseName: '',
    tursoUrl: 'libsql://main-acme.turso.io',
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

const overview = {
  organization: 'acme',
  databases: [{
    name: 'main', id: 'main-id', hostname: 'main-acme.turso.io', group: 'default', primaryRegion: 'aws-us-east-1',
    deleteProtection: false, blockReads: false, blockWrites: false, parent: null,
  }],
  quota: { plan: 'scaler', used: 1, limit: 10, limitKnown: true },
  retention: { pitr: 'Free: 24 hours; Developer: 10 days; Scaler: 30 days; Pro: 90 days.', deletedDatabase: 'Paid plans: 5 days.' },
  requiresNewDatabaseToken: true,
  capabilities: {
    databaseManagement: true, branching: true, pointInTimeRecovery: true, apiTokenManagement: true, databaseTokenCreation: true,
  },
}

function renderDialog(editing: DatabaseConnectionView | null, onSaved = vi.fn(), onOpenChange = vi.fn()): void {
  rendered = renderElement(
    <ConnectionDialog
      open
      onOpenChange={onOpenChange}
      editing={editing}
      onSaved={onSaved}
      onLocalFile={() => undefined}
      onError={() => undefined}
    />,
  )
}

beforeEach(async () => {
  await initI18n()
  for (const mock of Object.values(mocks)) mock.mockReset()
  mocks.getTursoPlatformOverview.mockResolvedValue(overview)
  mocks.createTursoDatabase.mockResolvedValue({
    database: { ...overview.databases[0], name: 'main-dev', id: 'branch-id', hostname: 'main-dev-acme.turso.io' },
    operation: 'branch', requiresNewDatabaseToken: true,
  })
  mocks.deleteTursoDatabase.mockResolvedValue({ deleted: true })
  mocks.listTursoPlatformTokens.mockResolvedValue([{ id: 'token-id', name: 'studio', organization: 'acme', scopes: ['read'], createdAt: '2026-11-01' }])
  mocks.createTursoPlatformToken.mockResolvedValue({
    token: 'one-time-platform-secret',
    tokenInfo: { id: 'new-id', name: 'new-studio', organization: 'acme', scopes: ['read'], createdAt: '2026-11-02' },
  })
  mocks.revokeTursoPlatformToken.mockResolvedValue({ revoked: true })
  mocks.createTursoDatabaseToken.mockResolvedValue({ token: 'one-time-database-secret' })
  mocks.saveTursoPlatformCredentials.mockResolvedValue({ configured: true, organization: 'acme' })
  mocks.createConnection.mockResolvedValue(connection({ name: 'main-dev', tursoUrl: 'libsql://main-dev-acme.turso.io' }))
  mocks.updateTursoConnectionCredentials.mockResolvedValue(connection())
  mocks.confirm.mockReset().mockResolvedValue(false)
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('Turso platform connection UI', () => {
  it('shows platform operations only for the Turso capability and explains the separate credential', async () => {
    renderDialog(connection({ type: 'd1', d1AccountId: 'acct', d1DatabaseId: 'db' }))
    await settle()
    expect(document.body.textContent).not.toContain('Turso Platform')

    rendered?.unmount()
    renderDialog(null)
    await settle()
    await click(t('development.database.conn.type_turso'))
    await settle()
    expect(document.body.textContent).toContain('Turso Platform')
    expect(document.body.textContent).toContain('separate organization-scoped Platform API token')
    expect(input('Turso organization')).toBeTruthy()
    expect(input('Turso Platform API token').type).toBe('password')
  })

  it('rotates the SQL credential through the bundle-preserving endpoint', async () => {
    const onSaved = vi.fn()
    renderDialog(connection(), onSaved)
    await settle()
    const databaseToken = document.querySelector<HTMLInputElement>('input[type="password"]')!
    typeInto(databaseToken, 'rotated-database-token')
    await click(t('development.database.conn.save'))
    expect(mocks.updateTursoConnectionCredentials).toHaveBeenCalledWith(connection().id, expect.objectContaining({
      name: 'Primary', databaseToken: 'rotated-database-token',
    }))
    expect(mocks.updateConnection).not.toHaveBeenCalled()
    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  it('loads quota and creates a branch as a new database rather than replacing the source', async () => {
    renderDialog(connection())
    await settle()
    await click(t('development.database.conn.load_databases'))
    expect(mocks.getTursoPlatformOverview).toHaveBeenCalledWith({ connectionId: connection().id })
    expect(document.body.textContent).toContain('1 / 10')
    expect(document.body.textContent).toContain('30 days')

    await click('Branch')
    typeInto(input('New database name'), 'main-dev')
    const form = document.querySelector<HTMLFormElement>('form')!
    act(() => form.requestSubmit())
    await settle()
    expect(mocks.createTursoDatabase).toHaveBeenCalledWith(expect.objectContaining({
      connectionId: connection().id,
      name: 'main-dev',
      group: 'default',
      sourceDatabaseName: 'main',
    }))
    expect(mocks.createTursoDatabase.mock.calls[0]?.[0]).not.toHaveProperty('timestamp')
    expect(document.body.textContent).toContain('needs a new database token')
  })

  it('sends an explicit PITR timestamp and keeps the source database untouched', async () => {
    mocks.createTursoDatabase.mockResolvedValue({
      database: { ...overview.databases[0], id: 'restored-id', name: 'main-restored' }, operation: 'pitr', requiresNewDatabaseToken: true,
    })
    renderDialog(connection())
    await settle()
    await click(t('development.database.conn.load_databases'))
    await click('PITR')
    typeInto(input('New database name'), 'main-restored')
    typeInto(input('Recovery timestamp'), '2026-11-20T12:00')
    act(() => document.querySelector<HTMLFormElement>('form')!.requestSubmit())
    await settle()
    expect(mocks.createTursoDatabase).toHaveBeenCalledWith(expect.objectContaining({
      name: 'main-restored', sourceDatabaseName: 'main', timestamp: new Date('2026-11-20T12:00').toISOString(),
    }))
    expect(mocks.deleteTursoDatabase).not.toHaveBeenCalled()
  })

  it('mints a new SQL token and saves it through the existing vault-backed connection flow', async () => {
    const onSaved = vi.fn()
    const onOpenChange = vi.fn()
    renderDialog(connection(), onSaved, onOpenChange)
    await settle()
    await click(t('development.database.conn.load_databases'))
    await click('Branch')
    typeInto(input('New database name'), 'main-dev')
    act(() => document.querySelector<HTMLFormElement>('form')!.requestSubmit())
    await settle()
    await click('Connect')
    expect(mocks.createTursoDatabaseToken).toHaveBeenCalledWith(expect.objectContaining({
      connectionId: connection().id, databaseName: 'main-dev', authorization: 'full-access',
    }))
    expect(mocks.createConnection).toHaveBeenCalledWith(expect.objectContaining({
      type: 'turso', tursoUrl: 'libsql://main-dev-acme.turso.io', secret: 'one-time-database-secret',
    }))
    expect(document.body.textContent).not.toContain('one-time-database-secret')
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('confirms destructive database deletion and token revocation before calling the API', async () => {
    renderDialog(connection())
    await settle()
    await click(t('development.database.conn.load_databases'))

    await click('Delete')
    expect(mocks.deleteTursoDatabase).not.toHaveBeenCalled()
    mocks.confirm.mockResolvedValueOnce(true)
    await click('Delete')
    expect(mocks.deleteTursoDatabase).toHaveBeenCalledWith(expect.objectContaining({
      connectionId: connection().id, name: 'main', confirmation: 'main',
    }))

    await click('Load tokens')
    await click('Revoke')
    expect(mocks.revokeTursoPlatformToken).not.toHaveBeenCalled()
    mocks.confirm.mockResolvedValueOnce(true)
    await click('Revoke')
    expect(mocks.revokeTursoPlatformToken).toHaveBeenCalledWith(expect.objectContaining({
      connectionId: connection().id, tokenId: 'token-id',
    }))
  })

  it('stores a newly created platform token without rendering the one-time secret', async () => {
    renderDialog(connection())
    await settle()
    await click(t('development.database.conn.load_databases'))
    await click('Load tokens')
    typeInto(input('Platform token name'), 'new-studio')
    const forms = document.querySelectorAll<HTMLFormElement>('form')
    act(() => forms[1]!.requestSubmit())
    await settle()
    expect(mocks.createTursoPlatformToken).toHaveBeenCalledWith(expect.objectContaining({
      connectionId: connection().id, name: 'new-studio', organization: 'acme',
    }))
    expect(mocks.saveTursoPlatformCredentials).toHaveBeenCalledWith(
      connection().id, 'acme', 'one-time-platform-secret',
    )
    expect(document.body.textContent).not.toContain('one-time-platform-secret')
    expect([...document.querySelectorAll<HTMLInputElement>('input[type="password"]')].every((entry) => (
      entry.value !== 'one-time-platform-secret'
    ))).toBe(true)
  })
})

describe('Turso platform sidebar entry', () => {
  it('offers management only on Turso connections and reuses the existing edit entry point', async () => {
    const onEdit = vi.fn()
    rendered = renderElement(
      <StudioSidebar
        connections={[connection()]}
        loading={false}
        selection={{ kind: 'saved', id: connection().id }}
        schema={null}
        schemaLoading={false}
        tableSearch=""
        onTableSearch={() => undefined}
        connSearch=""
        onConnSearch={() => undefined}
        connFilter="all"
        onConnFilter={() => undefined}
        onSelectSaved={() => undefined}
        onSelectLocal={() => undefined}
        onNewLocal={() => undefined}
        onNew={() => undefined}
        onEdit={onEdit}
        onDelete={() => undefined}
        onToggleFavorite={() => undefined}
        onTogglePinned={() => undefined}
        onReorder={() => undefined}
        onMove={() => undefined}
        onOpenData={() => undefined}
        onOpenSchema={() => undefined}
        onViewSql={() => undefined}
      />,
    )
    await settle()
    await click(`${t('development.database.connection.actions')} · Primary`)
    const platform = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((entry) => entry.textContent?.includes(t('development.database.platform.turso.title')))!
    act(() => platform.click())
    await settle()
    expect(onEdit).toHaveBeenCalledWith(connection())

    rendered.unmount()
    rendered = renderElement(
      <StudioSidebar
        connections={[connection({ type: 'd1', d1AccountId: 'acct', d1DatabaseId: 'db' })]}
        loading={false}
        selection={{ kind: 'saved', id: connection().id }}
        schema={null}
        schemaLoading={false}
        tableSearch=""
        onTableSearch={() => undefined}
        connSearch=""
        onConnSearch={() => undefined}
        connFilter="all"
        onConnFilter={() => undefined}
        onSelectSaved={() => undefined}
        onSelectLocal={() => undefined}
        onNewLocal={() => undefined}
        onNew={() => undefined}
        onEdit={onEdit}
        onDelete={() => undefined}
        onToggleFavorite={() => undefined}
        onTogglePinned={() => undefined}
        onReorder={() => undefined}
        onMove={() => undefined}
        onOpenData={() => undefined}
        onOpenSchema={() => undefined}
        onViewSql={() => undefined}
      />,
    )
    await settle()
    expect([...document.querySelectorAll('button')].some((entry) => entry.getAttribute('aria-label') === 'Turso Platform')).toBe(false)
  })
})
