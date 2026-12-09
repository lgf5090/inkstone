// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DatabaseConnectionView, SchemaModel } from '../src/shared/development/database/types'
import { initI18n, t } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { StudioSidebar, type StudioSidebarProps } from '../src/client/features/development/database/StudioSidebar'
import { StudioCommandPalette, type StudioCommandPaletteProps } from '../src/client/features/development/database/StudioCommandPalette'
import { useState } from 'react'

function connection(id: string, name: string, overrides: Partial<DatabaseConnectionView> = {}): DatabaseConnectionView {
  return {
    id,
    name,
    type: 'd1',
    d1AccountId: 'private-account-id',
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
    ...overrides,
  }
}

const schema: SchemaModel = {
  tables: [{
    name: 'items',
    sql: 'CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT)',
    columns: [
      { name: 'id', type: 'INTEGER', notNull: false, pk: true, pkPosition: 1, default: null, unique: false, check: null, collate: null, generated: null, autoIncrement: false },
      { name: 'name', type: 'TEXT', notNull: false, pk: false, pkPosition: 0, default: null, unique: false, check: null, collate: null, generated: null, autoIncrement: false },
    ],
    tableConstraints: [],
    withoutRowid: false,
    strict: false,
  }],
  views: [{ name: 'item_view', sql: 'CREATE VIEW item_view AS SELECT * FROM items' }],
  triggers: [{ name: 'item_trigger', sql: 'CREATE TRIGGER item_trigger AFTER INSERT ON items BEGIN SELECT 1; END' }],
  indexes: [],
}

function sidebarProps(overrides: Partial<StudioSidebarProps> = {}): StudioSidebarProps {
  return {
    connections: [connection('alpha', 'Alpha'), connection('beta', 'Beta')],
    loading: false,
    selection: { kind: 'saved', id: 'alpha' },
    schema,
    schemaLoading: false,
    tableSearch: '',
    onTableSearch: vi.fn(),
    connSearch: '',
    onConnSearch: vi.fn(),
    connFilter: 'all',
    onConnFilter: vi.fn(),
    onSelectSaved: vi.fn(),
    onSelectLocal: vi.fn(),
    onNewLocal: vi.fn(),
    onNew: vi.fn(),
    onEdit: vi.fn(),
    onDelete: vi.fn(),
    onToggleFavorite: vi.fn(),
    onTogglePinned: vi.fn(),
    onReorder: vi.fn(),
    onMove: vi.fn(),
    onOpenData: vi.fn(),
    onOpenSchema: vi.fn(),
    onViewSql: vi.fn(),
    ...overrides,
  }
}

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')].find((entry) => (
    entry.getAttribute('aria-label') === label || entry.textContent?.trim() === label
  ))
  if (!found) throw new Error(`missing button ${label}`)
  return found
}

function setInput(input: HTMLInputElement, value: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 12; index += 1) await Promise.resolve()
  })
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  await initI18n()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

describe('StudioSidebar connection organization', () => {
  it('persists only non-credential metadata and restores group, color, environment and recency', async () => {
    const alpha = Object.assign(connection('alpha', 'Alpha'), { secret: 'never-persist-this-token' })
    const props = sidebarProps({ connections: [alpha, connection('beta', 'Beta')], selection: null })
    rendered = renderElement(<StudioSidebar {...props} />)
    await settle()

    act(() => document.querySelector<HTMLButtonElement>(`button[aria-label="${t('common.settings')} · Alpha"]`)!.click())
    await settle()
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    const groupInput = dialog.querySelector<HTMLInputElement>(`input[aria-label="${t('development.database.connection.group')}"]`)!
    const environmentInput = dialog.querySelector<HTMLInputElement>(`input[aria-label="${t('development.database.connection.environment')}"]`)!
    setInput(groupInput, 'Payments')
    setInput(environmentInput, 'Production')
    act(() => dialog.querySelector<HTMLButtonElement>(`button[aria-label="${t('development.database.connection.color_success')}"]`)!.click())
    act(() => [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((entry) => entry.textContent?.trim() === t('common.save'))!.click())
    await settle()

    rendered.rerender(<StudioSidebar {...props} selection={{ kind: 'saved', id: 'alpha' }} />)
    await settle()
    const key = Object.keys(localStorage).find((entry) => entry.includes('connection-metadata'))!
    expect(key).toBeTruthy()
    const raw = localStorage.getItem(key)!
    expect(raw).not.toContain('never-persist-this-token')
    expect(raw).not.toContain('private-account-id')
    expect(JSON.parse(raw).alpha).toMatchObject({ group: 'Payments', color: 'success', environment: 'Production' })
    expect(JSON.parse(raw).alpha.lastUsedAt).toBeGreaterThan(0)

    rendered.unmount()
    rendered = renderElement(<StudioSidebar {...props} selection={{ kind: 'saved', id: 'alpha' }} />)
    await settle()
    expect(document.body.textContent).toContain('Payments')
    expect(document.body.textContent).toContain('Production')
    expect(document.querySelector('[data-connection-id="alpha"]')?.getAttribute('data-connection-color')).toBe('success')
  })
})

function NavigationHarness(props: Pick<StudioCommandPaletteProps, 'onOpenData' | 'onOpenSchema' | 'onViewSql'>) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <StudioSidebar {...sidebarProps()} />
      <button type="button" onClick={() => setOpen(true)}>Open palette</button>
      <StudioCommandPalette
        open={open}
        onClose={() => setOpen(false)}
        connections={[connection('alpha', 'Alpha')]}
        hasLocal={false}
        schema={schema}
        onSelectSaved={vi.fn()}
        onSelectLocal={vi.fn()}
        onNewQuery={vi.fn()}
        onExportSchema={vi.fn()}
        onRefreshSchema={vi.fn()}
        onShowShortcuts={vi.fn()}
        {...props}
      />
    </>
  )
}

async function choose(text: string): Promise<void> {
  act(() => button('Open palette').click())
  await settle()
  const input = document.querySelector<HTMLInputElement>(`input[placeholder="${t('development.database.palette.placeholder')}"]`)!
  setInput(input, text)
  await settle()
  act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  await settle()
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  })
}

describe('StudioCommandPalette definition navigation', () => {
  it('opens table and column definitions and locates the expanded sidebar object', async () => {
    const onOpenSchema = vi.fn()
    rendered = renderElement(<NavigationHarness onOpenData={vi.fn()} onOpenSchema={onOpenSchema} onViewSql={vi.fn()} />)
    await settle()

    await choose('items.id')
    expect(onOpenSchema).toHaveBeenCalledWith('items')
    expect(document.querySelector('[data-studio-object="table"][data-object-name="items"]')?.querySelector('[aria-expanded]')?.getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelector('[data-studio-object="column"][data-object-name="id"]')?.getAttribute('data-located')).toBe('true')

    act(() => button('Open palette').click())
    await settle()
    act(() => document.querySelector<HTMLButtonElement>('button[data-command-id="schema-items"]')!.click())
    await settle()
    expect(onOpenSchema).toHaveBeenCalledTimes(2)
    expect(document.querySelector('[data-studio-object="table"][data-object-name="items"]')?.getAttribute('data-located')).toBe('true')
  })

  it('opens view and trigger definitions and locates their sidebar entries', async () => {
    const onViewSql = vi.fn()
    rendered = renderElement(<NavigationHarness onOpenData={vi.fn()} onOpenSchema={vi.fn()} onViewSql={onViewSql} />)
    await settle()

    await choose('item_view')
    expect(onViewSql).toHaveBeenCalledWith({ kind: 'view', name: 'item_view', sql: schema.views[0]!.sql })
    expect(document.querySelector('[data-studio-object="view"][data-object-name="item_view"]')?.getAttribute('data-located')).toBe('true')

    await choose('item_trigger')
    expect(onViewSql).toHaveBeenCalledWith({ kind: 'trigger', name: 'item_trigger', sql: schema.triggers[0]!.sql })
    expect(document.querySelector('[data-studio-object="trigger"][data-object-name="item_trigger"]')?.getAttribute('data-located')).toBe('true')
  })

  it('retains a definition location until a closed mobile sidebar mounts', async () => {
    rendered = renderElement(
      <StudioCommandPalette
        open
        onClose={vi.fn()}
        connections={[]}
        hasLocal={false}
        schema={schema}
        onSelectSaved={vi.fn()}
        onSelectLocal={vi.fn()}
        onOpenData={vi.fn()}
        onOpenSchema={vi.fn()}
        onViewSql={vi.fn()}
        onNewQuery={vi.fn()}
        onExportSchema={vi.fn()}
        onRefreshSchema={vi.fn()}
        onShowShortcuts={vi.fn()}
      />,
    )
    await settle()
    const input = document.querySelector<HTMLInputElement>(`input[placeholder="${t('development.database.palette.placeholder')}"]`)!
    setInput(input, 'item_view')
    await settle()
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    await settle()
    rendered.unmount()

    rendered = renderElement(<StudioSidebar {...sidebarProps()} />)
    await settle()
    expect(document.querySelector('[data-studio-object="view"][data-object-name="item_view"]')?.getAttribute('data-located')).toBe('true')
  })
})
