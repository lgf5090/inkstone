// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DatabaseConnectionView, SchemaModel } from '../src/shared/development/database/types'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'

interface MockQueryTabProps {
  connectionId: string
  connectionType: 'd1' | 'turso' | 'sqlite'
  onDraftChange?: (sql: string) => void
  onDraftStateChange?: (state: { sql: string; dirty: boolean; revision: number }) => void
}

const state = vi.hoisted(() => ({
  connections: [] as DatabaseConnectionView[],
  pending: new Map<string, (schema: SchemaModel) => void>(),
  queryProps: new Map<number, MockQueryTabProps>(),
  queryRenders: 0,
  saveStudioLayout: vi.fn(),
  confirm: vi.fn(),
  listRecentLocalSqliteFiles: vi.fn(async () => []),
}))

vi.mock('../src/client/lib/hooks', () => ({ useBreakpoint: () => 'desktop' }))
vi.mock('../src/client/lib/runtime', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/lib/runtime')>(),
  IS_DEMO_MODE: true,
}))
vi.mock('../src/client/store/ui', () => {
  const ui = { assistantDockOpen: false, toast: vi.fn(), toggleAssistantDock: vi.fn() }
  return {
    useUi: Object.assign(
      (selector: (value: unknown) => unknown) => selector(ui),
      { getState: () => ui },
    ),
  }
})
vi.mock('../src/client/features/chat/assistant-store', () => ({
  useAssistant: (selector: (value: unknown) => unknown) => selector({ turn: null }),
}))
vi.mock('../src/client/features/chat/AssistantDock', () => ({ AssistantDock: () => null }))

vi.mock('../src/client/features/development/database/QueryTab', async () => {
  const { useState } = await import('react')
  let nextId = 0
  return {
    QueryTab: (props: MockQueryTabProps) => {
      const [id] = useState(() => ++nextId)
      state.queryRenders += 1
      state.queryProps.set(id, props)
      return <div data-testid="query-tab" data-query-id={id} />
    },
  }
})

vi.mock('../src/client/components/overlay', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/components/overlay')>(),
  confirm: state.confirm,
}))
vi.mock('../src/client/features/development/database/DataTable', () => ({ DataTable: () => null }))
vi.mock('../src/client/features/development/database/SchemaEditor', () => ({ SchemaEditor: () => null }))

vi.mock('../src/client/features/development/database/api', () => ({
  listConnections: async () => state.connections,
  listRecentLocalSqliteFiles: state.listRecentLocalSqliteFiles,
  deleteConnection: vi.fn(),
  saveConnectionOrder: vi.fn(),
  unlockConnection: vi.fn(),
  updateConnectionFlags: vi.fn(),
}))
vi.mock('../src/client/features/development/database/drivers', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/development/database/drivers')>(),
  listRecentLocalSqliteFiles: state.listRecentLocalSqliteFiles,
  createLocalSqliteFile: async (name: string) => ({
    name,
    file: new File([new Uint8Array([83, 81, 76, 105, 116, 101, 32, 102, 111, 114, 109, 97, 116, 32, 51, 0])], name),
  }),
  createDriver: ({ connectionId, label, type }: { connectionId?: string; label: string; type?: 'd1' | 'turso' }) => ({
    type: type ?? 'sqlite',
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
  saveStudioLayout: state.saveStudioLayout,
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

function schema(): SchemaModel {
  return {
    tables: [{
      name: 'items',
      sql: 'CREATE TABLE items (id INTEGER PRIMARY KEY)',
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
    for (let index = 0; index < 10; index += 1) await Promise.resolve()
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
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')].find((entry) => entry.textContent?.includes(name))
  if (!found) throw new Error(`missing connection ${name}: ${JSON.stringify({
    text: document.body.textContent,
    spinners: document.querySelectorAll('.animate-spin').length,
    groups: document.querySelectorAll('[data-connection-group]').length,
    items: document.querySelectorAll('[data-connection-id]').length,
    recentCalls: state.listRecentLocalSqliteFiles.mock.calls.length,
  })}`)
  return found
}

function latestQueryProps(): MockQueryTabProps {
  const entry = [...state.queryProps.entries()].toSorted((left, right) => right[0] - left[0])[0]
  if (!entry) throw new Error('missing query tab')
  return entry[1]
}

async function openAlpha(): Promise<void> {
  act(() => connectionButton('Alpha').click())
  await settle()
  await act(async () => state.pending.get('Alpha')!(schema()))
  await settle()
}

beforeEach(async () => {
  state.connections = [connection('alpha-id', 'Alpha'), connection('beta-id', 'Beta')]
  state.pending.clear()
  state.queryProps.clear()
  state.queryRenders = 0
  state.saveStudioLayout.mockReset()
  state.confirm.mockReset().mockResolvedValue(false)
  state.listRecentLocalSqliteFiles.mockClear()
  await initI18n()
  rendered = renderElement(<StudioApp />)
  await settle()
}, 30_000)

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('StudioApp query draft persistence and dirty coordination', () => {
  it('flushes the latest saved-connection draft when unmounted before 400ms', async () => {
    await openAlpha()
    state.saveStudioLayout.mockClear()
    act(() => latestQueryProps().onDraftChange?.('SELECT latest'))
    rendered!.unmount()
    rendered = null
    expect(state.saveStudioLayout).toHaveBeenCalledWith(expect.objectContaining({ draft: 'SELECT latest' }))
  })

  it('persists a saved-connection draft after the 400ms debounce', async () => {
    await openAlpha()
    state.saveStudioLayout.mockClear()
    vi.useFakeTimers()
    act(() => latestQueryProps().onDraftChange?.('SELECT debounced'))
    act(() => vi.advanceTimersByTime(399))
    expect(state.saveStudioLayout).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(state.saveStudioLayout).toHaveBeenCalledWith(expect.objectContaining({ draft: 'SELECT debounced' }))
  })

  it('flushes a pending saved-connection draft on pagehide before the debounce', async () => {
    await openAlpha()
    state.saveStudioLayout.mockClear()
    vi.useFakeTimers()
    act(() => latestQueryProps().onDraftChange?.('SELECT leave'))
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    expect(state.saveStudioLayout).toHaveBeenCalledWith(expect.objectContaining({ draft: 'SELECT leave' }))
  })

  it('keeps local query drafts in memory only and does not flush them to layout storage', async () => {
    act(() => button(t('development.database.app.new_local')).click())
    await settle()
    expect(latestQueryProps().connectionType).toBe('sqlite')
    state.saveStudioLayout.mockClear()
    act(() => latestQueryProps().onDraftChange?.('SELECT local_only'))
    rendered!.unmount()
    rendered = null
    expect(state.saveStudioLayout.mock.calls.some(([layout]) => layout && 'draft' in layout)).toBe(false)
  })

  it('does not re-render the Studio tree for every keystroke while the tab stays dirty', async () => {
    await openAlpha()
    const before = state.queryRenders
    act(() => {
      for (let index = 0; index < 20; index += 1) {
        latestQueryProps().onDraftStateChange?.({
          sql: `SELECT ${index}`,
          dirty: true,
          revision: index + 1,
        })
      }
    })
    await settle()
    // The first update flips the tab to dirty; the remaining 19 stay in the ref and must not
    // re-render the sidebar or sibling tabs.
    expect(state.queryRenders - before).toBeLessThanOrEqual(2)
  })

  it('keeps a dirty query tab open until discard is confirmed', async () => {
    await openAlpha()
    const originalTabId = document.querySelector<HTMLElement>('[data-tab-id]')!.dataset.tabId
    act(() => latestQueryProps().onDraftStateChange?.({ sql: 'SELECT dirty', dirty: true, revision: 1 }))
    await settle()
    act(() => button(`${t('development.database.app.close_tab')} ${t('development.database.app.query')}`).click())
    await settle()
    expect(state.confirm).toHaveBeenCalledTimes(1)
    expect(document.querySelector<HTMLElement>('[data-tab-id]')!.dataset.tabId).toBe(originalTabId)

    state.confirm.mockResolvedValue(true)
    act(() => button(`${t('development.database.app.close_tab')} ${t('development.database.app.query')}`).click())
    await settle()
    expect(state.confirm).toHaveBeenCalledTimes(2)
    expect(document.querySelector<HTMLElement>('[data-tab-id]')!.dataset.tabId).not.toBe(originalTabId)
  })

  it('does not switch connections with a dirty query until discard is confirmed', async () => {
    await openAlpha()
    act(() => latestQueryProps().onDraftStateChange?.({ sql: 'SELECT dirty', dirty: true, revision: 1 }))
    await settle()
    act(() => connectionButton('Beta').click())
    await settle()
    expect(state.confirm).toHaveBeenCalledTimes(1)
    expect(state.pending.has('Beta')).toBe(false)
    expect(latestQueryProps().connectionId).toBe('alpha-id')

    state.confirm.mockResolvedValue(true)
    act(() => connectionButton('Beta').click())
    await settle()
    expect(state.confirm).toHaveBeenCalledTimes(2)
    expect(state.pending.has('Beta')).toBe(true)
    expect(latestQueryProps().connectionId).toBe('beta-id')
  })
})
