// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { initI18n, setLocale, t } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { QueryTab } from './QueryTab'
import type { StudioDriver } from './drivers'

const mocks = vi.hoisted(() => ({ getSettings: vi.fn() }))

vi.mock('./api', async (importOriginal) => ({
  ...await importOriginal<typeof import('./api')>(),
  getSettings: mocks.getSettings,
}))
vi.mock('./SqlEditor', () => ({ SqlEditor: () => <textarea aria-label="SQL editor" /> }))
vi.mock('./AiSqlPanel', () => ({ AiSqlPanel: () => <button type="button">AI prompt</button> }))
vi.mock('./AgentPanel', () => ({ AgentPanel: () => <button type="button">Agent prompt</button> }))

const originalWidth = window.innerWidth
let view: RenderedElement | null = null
let onError: Mock<(message: string) => void>

const driver: StudioDriver = {
  type: 'sqlite',
  label: 'Local database',
  query: vi.fn(async () => ({ columns: [], rows: [], durationMs: 0 })),
  transaction: vi.fn(async () => undefined),
  isDirty: vi.fn(() => false),
  markSaved: vi.fn(),
  close: vi.fn(),
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let turn = 0; turn < 6; turn += 1) await Promise.resolve()
  })
}

async function mount(): Promise<void> {
  view = renderElement(
    <QueryTab
      driver={driver}
      connectionId="local:test.sqlite"
      connectionType="sqlite"
      schemaModel={{ tables: [], views: [], triggers: [], indexes: [] }}
      initialSql="SELECT 1"
      onError={onError}
    />,
  )
  await settle()
}

function aiButton(): HTMLButtonElement {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((entry) => entry.textContent?.trim() === t('development.database.query.ai'))
  if (!button) throw new Error('Missing AI button')
  return button
}

beforeAll(async () => {
  await initI18n()
  await setLocale('en-US', false)
})

beforeEach(() => {
  localStorage.clear()
  mocks.getSettings.mockReset().mockResolvedValue({ historyLimit: 30 })
  onError = vi.fn<(message: string) => void>()
  vi.mocked(driver.query).mockClear()
  vi.mocked(driver.transaction).mockClear()
})

afterEach(() => {
  view?.unmount()
  view = null
  document.body.innerHTML = ''
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth })
})

describe('QueryTab multi-statement execution', () => {
  function mountScript(sql: string): void {
    view = renderElement(
      <QueryTab
        driver={driver}
        connectionId="local:test.sqlite"
        connectionType="sqlite"
        schemaModel={{ tables: [], views: [], triggers: [], indexes: [] }}
        initialSql={sql}
        onError={onError}
      />,
    )
  }

  function runAll(): HTMLButtonElement {
    const button = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find((entry) => entry.textContent?.trim() === t('development.database.query.run_all'))
    if (!button) throw new Error('Missing Run All button')
    return button
  }

  it('runs a multi-statement write script as one transaction', async () => {
    mountScript('INSERT INTO t VALUES (1);\nINSERT INTO t VALUES (2)')
    await settle()
    await act(async () => { runAll().click() })
    await settle()

    expect(driver.transaction).toHaveBeenCalledTimes(1)
    expect(vi.mocked(driver.transaction).mock.calls[0]![0].map((statement) => statement.sql)).toEqual([
      'INSERT INTO t VALUES (1);',
      'INSERT INTO t VALUES (2)',
    ])
    expect(driver.query).not.toHaveBeenCalled()
  })

  it('reports that a failed transactional script rolled everything back', async () => {
    vi.mocked(driver.transaction).mockRejectedValueOnce(new Error('boom'))
    mountScript('INSERT INTO t VALUES (1);\nINSERT INTO t VALUES (2)')
    await settle()
    await act(async () => { runAll().click() })
    await settle()

    expect(document.body.textContent).toContain(t('development.database.query.transaction_rolled_back'))
  })
})

describe('QueryTab AI panel surfaces', () => {
  it('uses a scrimmed modal Drawer on mobile and returns focus after Escape or scrim click', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    await mount()
    const trigger = aiButton()
    trigger.focus()
    await act(async () => { trigger.click() })
    await settle()

    const drawer = document.querySelector<HTMLElement>('[data-surface="drawer"]')
    expect(drawer).not.toBeNull()
    expect(drawer?.getAttribute('role')).toBe('dialog')
    expect(drawer?.getAttribute('aria-modal')).toBe('true')
    expect(drawer?.getAttribute('aria-labelledby')).toBeTruthy()
    expect(drawer?.parentElement?.querySelector('[aria-hidden="true"]')).not.toBeNull()
    expect(drawer?.contains(document.activeElement)).toBe(true)

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    await settle()
    expect(document.querySelector('[data-surface="drawer"]')).toBeNull()
    expect(document.activeElement).toBe(trigger)

    await act(async () => { trigger.click() })
    await settle()
    const reopened = document.querySelector<HTMLElement>('[data-surface="drawer"]')!
    const scrim = reopened.previousElementSibling as HTMLElement
    await act(async () => { scrim.click() })
    await settle()
    expect(document.querySelector('[data-surface="drawer"]')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('keeps the desktop AI panel as a non-modal complementary sidebar', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 })
    await mount()
    await act(async () => { aiButton().click() })
    await settle()

    const sidebar = document.querySelector<HTMLElement>(`aside[aria-label="${t('development.database.query.ai_panel')}"]`)
    expect(sidebar).not.toBeNull()
    expect(sidebar?.classList.contains('hidden')).toBe(false)
    expect(sidebar?.textContent).toContain('AI prompt')
    expect(document.querySelector('[data-surface="drawer"]')).toBeNull()
  })
})
