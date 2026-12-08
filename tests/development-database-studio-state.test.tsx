// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DatabaseConnectionView, SchemaModel } from '../src/shared/development/database/types'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'

const state = vi.hoisted(() => ({
  connections: [] as DatabaseConnectionView[],
  pending: new Map<string, (schema: SchemaModel) => void>(),
  confirm: vi.fn(),
}))

vi.mock('../src/client/lib/hooks', () => ({
  useBreakpoint: () => 'desktop',
}))

vi.mock('../src/client/lib/runtime', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/lib/runtime')>(),
  IS_DEMO_MODE: true,
}))

vi.mock('../src/client/store/ui', () => ({
  useUi: (selector: (value: unknown) => unknown) => selector({ assistantDockOpen: false }),
}))

vi.mock('../src/client/features/chat/assistant-store', () => ({
  useAssistant: (selector: (value: unknown) => unknown) => selector({ turn: null }),
}))

vi.mock('../src/client/features/chat/AssistantDock', () => ({
  AssistantDock: () => null,
}))

vi.mock('../src/client/features/development/database/QueryTab', () => ({
  QueryTab: ({ writesBlocked }: { writesBlocked?: boolean }) => (
    <div data-testid="query-tab" data-writes-blocked={writesBlocked ? 'true' : 'false'} />
  ),
}))

vi.mock('../src/client/components/overlay', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/components/overlay')>(),
  confirm: state.confirm,
}))

vi.mock('../src/client/features/development/database/DataTable', () => ({
  DataTable: ({ onDirtyChange }: { onDirtyChange?: (dirty: boolean) => void }) => (
    <div data-testid="data-table">
      <button type="button" onClick={() => onDirtyChange?.(true)}>Mark data dirty</button>
    </div>
  ),
}))

vi.mock('../src/client/features/development/database/SchemaEditor', () => ({
  SchemaEditor: ({ onDirtyChange }: { onDirtyChange?: (dirty: boolean) => void }) => (
    <div data-testid="schema-editor">
      <button type="button" onClick={() => onDirtyChange?.(true)}>Mark schema dirty</button>
    </div>
  ),
}))

vi.mock('../src/client/features/development/database/StudioSidebar', () => ({
  StudioSidebar: ({ connections, schema, onSelectSaved, onOpenData, onOpenSchema }: {
    connections: DatabaseConnectionView[]
    schema: SchemaModel | null
    onSelectSaved: (id: string) => void
    onOpenData: (table: string) => void
    onOpenSchema: (table: string) => void
  }) => (
    <aside>
      {connections.map((connection) => (
        <button key={connection.id} type="button" onClick={() => onSelectSaved(connection.id)}>{connection.name}</button>
      ))}
      {schema?.tables.map((table) => (
        <div key={table.name}>
          <button type="button" onClick={() => onOpenData(table.name)}>{table.name}</button>
          <button type="button" aria-label="edit-schema" onClick={() => onOpenSchema(table.name)}>{table.name} schema</button>
        </div>
      ))}
    </aside>
  ),
}))

vi.mock('../src/client/features/development/database/api', () => ({
  listConnections: async () => state.connections,
  deleteConnection: vi.fn(),
  saveConnectionOrder: vi.fn(),
  unlockConnection: vi.fn(),
  updateConnectionFlags: vi.fn(),
}))

vi.mock('../src/client/features/development/database/drivers', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/development/database/drivers')>(),
  createDriver: ({ connectionId, label, type }: { connectionId: string; label: string; type: 'd1' | 'turso' }) => ({
    type,
    label,
    query: vi.fn(),
    transaction: vi.fn(),
    isDirty: () => false,
    markSaved: () => undefined,
    close: () => undefined,
  }),
}))

vi.mock('../src/client/features/development/database/schema-utils', () => ({
  loadSchema: (driver: { label: string }) => new Promise<SchemaModel>((resolve) => {
    state.pending.set(driver.label, resolve)
  }),
}))

vi.mock('../src/client/features/development/database/layout', () => ({
  loadStudioLayout: () => ({}),
  saveStudioLayout: vi.fn(),
  DRAFT_MAX_CHARS: 20_000,
  STUDIO_SIDEBAR_WIDTH: { min: 170, max: 420, default: 240, collapsed: 48 },
}))

import { StudioApp } from '../src/client/features/development/database/StudioApp'

let rendered: RenderedElement | null = null

function connection(id: string, name: string): DatabaseConnectionView {
  return {
    id,
    name,
    type: 'd1',
    d1AccountId: 'acct',
    d1DatabaseId: id,
    d1DatabaseName: name,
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
  }
}

function schema(name: string): SchemaModel {
  return {
    tables: [{
      name,
      sql: `CREATE TABLE ${name} (id INTEGER PRIMARY KEY)`,
      columns: [{ name: 'id', type: 'INTEGER', notNull: false, pk: true, pkPosition: 1, default: null, unique: false, check: null, collate: null, generated: null, autoIncrement: false }],
      tableConstraints: [],
      withoutRowid: false,
      strict: false,
    }],
    views: [],
    triggers: [],
    indexes: [],
  }
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve()
  })
}

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')].find((entry) => (
    entry.getAttribute('aria-label') === label || entry.textContent?.trim() === label
  ))
  if (!found) throw new Error(`missing button ${label}`)
  return found
}

function connectionButton(name: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((entry) => entry.textContent?.includes(name))
  if (!found) throw new Error(`missing connection ${name}`)
  return found
}

async function openAlpha(): Promise<void> {
  act(() => connectionButton('Alpha').click())
  await settle()
  await act(async () => state.pending.get('Alpha')!(schema('items')))
  await settle()
}

beforeEach(async () => {
  localStorage.clear()
  state.connections = [connection('0123456789abcdefghjkmnpqrs', 'Alpha'), connection('0123456789abcdefghjkmnpqrst', 'Beta')]
  state.pending.clear()
  state.confirm.mockReset().mockResolvedValue(true)
  await initI18n()
  rendered = renderElement(<StudioApp />)
  await settle()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('StudioApp schema requests', () => {
  it('keeps the newest connection schema when an older request finishes late', async () => {
    const alpha = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Alpha'))
    const beta = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Beta'))
    expect(alpha).toBeTruthy()
    expect(beta).toBeTruthy()

    act(() => alpha!.click())
    await settle()
    act(() => beta!.click())
    await settle()

    await act(async () => state.pending.get('Beta')!(schema('beta_table')))
    await settle()
    expect(document.body.textContent).toContain('beta_table')
    expect(document.body.textContent).not.toContain('alpha_table')

    await act(async () => state.pending.get('Alpha')!(schema('alpha_table')))
    await settle()
    expect(document.body.textContent).toContain('beta_table')
    expect(document.body.textContent).not.toContain('alpha_table')
  })

  it('keeps a dirty schema tab open until discard is confirmed', async () => {
    await openAlpha()
    act(() => button('edit-schema').click())
    await settle()
    act(() => button('Mark schema dirty').click())
    await settle()
    const title = t('development.database.app.tab_with_table', {
      title: t('development.database.app.schema'),
      table: 'items',
    })
    state.confirm.mockResolvedValue(false)

    act(() => button(`${t('development.database.app.close_tab')} ${title}`).click())
    await settle()
    expect(state.confirm).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-testid="schema-editor"]')).toBeTruthy()

    state.confirm.mockResolvedValue(true)
    act(() => button(`${t('development.database.app.close_tab')} ${title}`).click())
    await settle()
    expect(state.confirm).toHaveBeenCalledTimes(2)
    expect(document.querySelector('[data-testid="schema-editor"]')).toBeNull()
  })

  it('keeps a dirty data tab open until discard is confirmed', async () => {
    await openAlpha()
    act(() => connectionButton('items').click())
    await settle()
    act(() => button('Mark data dirty').click())
    await settle()
    const title = t('development.database.app.tab_with_table', {
      title: t('development.database.app.data'),
      table: 'items',
    })
    state.confirm.mockResolvedValue(false)

    act(() => button(`${t('development.database.app.close_tab')} ${title}`).click())
    await settle()
    expect(state.confirm).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-testid="data-table"]')).toBeTruthy()

    state.confirm.mockResolvedValue(true)
    act(() => button(`${t('development.database.app.close_tab')} ${title}`).click())
    await settle()
    expect(state.confirm).toHaveBeenCalledTimes(2)
    expect(document.querySelector('[data-testid="data-table"]')).toBeNull()
  })

  it('restores the saved tab strip when a connection is opened again', async () => {
    localStorage.setItem(`inkstone.development.database.session.saved:${state.connections[0]!.id}`, JSON.stringify({
      tabs: [{ kind: 'data', table: 'items' }, { kind: 'query', sql: 'select 1' }],
      activeIndex: 0,
    }))
    await openAlpha()
    expect(document.querySelectorAll('[role="tab"]')).toHaveLength(2)
    expect(document.querySelector('[data-testid="data-table"]')).toBeTruthy()
  })

  it('marks query writes blocked while the session read-only lock is on', async () => {
    await openAlpha()
    expect(document.querySelector('[data-testid="query-tab"]')?.getAttribute('data-writes-blocked')).toBe('false')
    act(() => button(t('development.database.app.read_only_off')).click())
    await settle()
    expect(document.querySelector('[data-testid="query-tab"]')?.getAttribute('data-writes-blocked')).toBe('true')
    act(() => button(t('development.database.app.read_only_on')).click())
    await settle()
    expect(document.querySelector('[data-testid="query-tab"]')?.getAttribute('data-writes-blocked')).toBe('false')
  })

  it('does not switch connections with a dirty data tab until discard is confirmed', async () => {
    await openAlpha()
    act(() => connectionButton('items').click())
    await settle()
    act(() => button('Mark data dirty').click())
    await settle()
    state.confirm.mockResolvedValue(false)

    act(() => connectionButton('Beta').click())
    await settle()
    expect(state.confirm).toHaveBeenCalledTimes(1)
    expect(state.pending.has('Beta')).toBe(false)
    expect(document.querySelector('[data-testid="data-table"]')).toBeTruthy()

    state.confirm.mockResolvedValue(true)
    act(() => connectionButton('Beta').click())
    await settle()
    expect(state.confirm).toHaveBeenCalledTimes(2)
    expect(state.pending.has('Beta')).toBe(true)
    expect(document.querySelector('[data-testid="data-table"]')).toBeNull()
  })
})
