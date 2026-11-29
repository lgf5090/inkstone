// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DatabaseConnectionView, SchemaModel } from '../src/shared/development/database/types'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'

const state = vi.hoisted(() => ({
  connections: [] as DatabaseConnectionView[],
  pending: new Map<string, (schema: SchemaModel) => void>(),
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
  QueryTab: () => <div data-testid="query-tab" />,
}))

vi.mock('../src/client/features/development/database/api', () => ({
  listConnections: async () => state.connections,
  deleteConnection: vi.fn(),
  saveConnectionOrder: vi.fn(),
  unlockConnection: vi.fn(),
  updateConnectionFlags: vi.fn(),
}))

vi.mock('../src/client/features/development/database/drivers', () => ({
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
      indexes: [],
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

beforeEach(async () => {
  state.connections = [connection('0123456789abcdefghjkmnpqrs', 'Alpha'), connection('0123456789abcdefghjkmnpqrst', 'Beta')]
  state.pending.clear()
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
})
