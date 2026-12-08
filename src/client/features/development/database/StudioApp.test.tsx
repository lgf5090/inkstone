// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DatabaseConnectionView } from '@shared/development/database/types'
import { initI18n, setLocale, t } from '../../../lib/i18n'
import { renderElement, stubBreakpoint, type RenderedElement } from '../../../lib/test-render'
import { StudioApp } from './StudioApp'

const mocks = vi.hoisted(() => ({
  createDriver: vi.fn(),
  listConnections: vi.fn(),
  loadSchema: vi.fn(),
  saveStudioLayout: vi.fn(),
}))

vi.mock('./drivers', () => ({ createDriver: mocks.createDriver }))
vi.mock('./schema-utils', () => ({ loadSchema: mocks.loadSchema }))
vi.mock('./api', async (importOriginal) => ({
  ...await importOriginal<typeof import('./api')>(),
  listConnections: mocks.listConnections,
}))
vi.mock('./layout', async (importOriginal) => ({
  ...await importOriginal<typeof import('./layout')>(),
  loadStudioLayout: () => ({ activeConnectionId: 'saved-1' }),
  saveStudioLayout: mocks.saveStudioLayout,
}))
vi.mock('./QueryTab', () => ({ QueryTab: () => <div data-testid="query-tab-content" /> }))
vi.mock('./DataTable', () => ({ DataTable: () => null }))
vi.mock('./SchemaEditor', () => ({ SchemaEditor: () => null }))
vi.mock('./MassDropPanel', () => ({ MassDropPanel: () => null }))
vi.mock('./ErdView', () => ({ ErdView: () => null }))
vi.mock('./StudioSidebar', () => ({ StudioSidebar: () => <div data-testid="studio-sidebar" /> }))
vi.mock('./ConnectionDialog', () => ({ ConnectionDialog: () => null }))
vi.mock('./DatabaseSearchPanel', () => ({ DatabaseSearchPanel: () => null }))
vi.mock('./DatabaseDumpDialog', () => ({ DatabaseDumpDialog: () => null }))
vi.mock('./DataTransferDialog', () => ({ DataTransferDialog: () => null }))
vi.mock('./CompareDialog', () => ({ CompareDialog: () => null }))
vi.mock('./StudioCommandPalette', () => ({ StudioCommandPalette: () => null }))
vi.mock('../../chat/AssistantDock', () => ({ AssistantDock: () => null }))
vi.mock('../../shell/Resizer', () => ({ Resizer: () => null }))

const connection: DatabaseConnectionView = {
  id: 'saved-1',
  name: 'Saved database',
  type: 'd1',
  d1AccountId: '',
  d1DatabaseId: '',
  d1DatabaseName: '',
  tursoUrl: '',
  hasSecret: false,
  sort: 0,
  isFavorite: false,
  isPinned: false,
  readOnly: false,
  production: false,
  unlockedUntil: 0,
  createdAt: 0,
  updatedAt: 0,
}

let view: RenderedElement | null = null

async function settle(): Promise<void> {
  await act(async () => {
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve()
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  })
}

function tabs(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
}

function closeButtons(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>(`button[aria-label^="${t('development.database.app.close_tab')}"]`)]
}

async function mount(): Promise<void> {
  view = renderElement(<StudioApp />)
  await settle()
}

async function openQueryTab(): Promise<void> {
  const add = document.querySelector<HTMLButtonElement>(`button[aria-label="${t('development.database.app.new_tab')}"]`)!
  await act(async () => { add.click() })
  const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find((entry) => entry.textContent?.trim() === t('development.database.app.new_query'))!
  await act(async () => { item.click() })
  await settle()
}

beforeAll(async () => {
  await initI18n()
  await setLocale('en-US', false)
})

beforeEach(() => {
  localStorage.clear()
  stubBreakpoint(true)
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => window.setTimeout(() => callback(0), 0))
  mocks.createDriver.mockReset().mockReturnValue({
    type: 'd1',
    label: 'Saved database',
    query: vi.fn(async () => ({ columns: [], rows: [], durationMs: 0 })),
    transaction: vi.fn(async () => undefined),
    isDirty: vi.fn(() => false),
    markSaved: vi.fn(),
    close: vi.fn(),
  })
  mocks.listConnections.mockReset().mockResolvedValue([connection])
  mocks.loadSchema.mockReset().mockResolvedValue({ tables: [], views: [], triggers: [], indexes: [] })
  mocks.saveStudioLayout.mockReset()
})

afterEach(() => {
  view?.unmount()
  view = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('StudioApp tab semantics and focus', () => {
  it('renders as a labeled region instead of a second main landmark', async () => {
    await mount()
    expect(document.querySelectorAll('main')).toHaveLength(0)
    expect(document.querySelector(`section[aria-label="${t('development.database.app.title')}"]`)).not.toBeNull()
  })

  it('labels every tabpanel from its tab and points each tab at its panel', async () => {
    await mount()
    await openQueryTab()

    expect(tabs()).toHaveLength(2)
    expect(tabs()[1]?.getAttribute('aria-selected')).toBe('true')
    for (const tab of tabs()) {
      const panel = document.getElementById(tab.getAttribute('aria-controls')!)
      expect(panel?.getAttribute('role')).toBe('tabpanel')
      expect(panel?.getAttribute('aria-labelledby')).toBe(tab.id)
      expect(tab.id).not.toBe('')
    }
    expect(closeButtons()[0]?.className).toContain('focus-visible:outline')
  })

  it('moves focus to the adjacent tab after closing the active tab', async () => {
    await mount()
    await openQueryTab()
    const active = tabs()[1]!
    expect(active.getAttribute('aria-selected')).toBe('true')
    const close = closeButtons()[1]!
    close.focus()
    await act(async () => { close.click() })
    await settle()

    expect(tabs()).toHaveLength(1)
    expect(tabs()[0]?.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tabs()[0])
  })

  it('focuses the replacement tab when the last tab is closed', async () => {
    await mount()
    const originalId = tabs()[0]!.id
    const close = closeButtons()[0]!
    close.focus()
    await act(async () => { close.click() })
    await settle()

    expect(tabs()).toHaveLength(1)
    expect(tabs()[0]?.id).not.toBe(originalId)
    expect(document.activeElement).toBe(tabs()[0])
  })
})
