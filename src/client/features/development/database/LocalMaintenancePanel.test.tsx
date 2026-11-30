// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, setLocale, t } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { LocalMaintenancePanel } from './LocalMaintenancePanel'
import type { StudioDriver } from './drivers'

let view: RenderedElement | null = null
let query: ReturnType<typeof vi.fn<StudioDriver['query']>>
let onSchemaChanged: ReturnType<typeof vi.fn<() => void>>

beforeAll(async () => {
  await initI18n()
  await setLocale('en-US', false)
})

beforeEach(() => {
  query = vi.fn<StudioDriver['query']>(async (sql: string) => sql === 'PRAGMA database_list'
    ? { columns: ['name', 'file'], rows: [['main', '/tmp/main.sqlite']], durationMs: 0 }
    : { columns: [], rows: [], durationMs: 0 })
  onSchemaChanged = vi.fn()
})

afterEach(() => {
  view?.unmount()
  view = null
  document.body.innerHTML = ''
})

async function settle(): Promise<void> {
  await act(async () => {
    for (let turn = 0; turn < 6; turn += 1) await Promise.resolve()
  })
}

async function mount(): Promise<void> {
  const driver: StudioDriver = {
    type: 'sqlite',
    label: 'Local database',
    query,
    transaction: vi.fn(async () => undefined),
    isDirty: () => false,
    markSaved: () => {},
    close: () => {},
  }
  view = renderElement(
    <LocalMaintenancePanel
      driver={driver}
      schema={{ tables: [], views: [], triggers: [], indexes: [] }}
      ensureWritable={async () => true}
      onSchemaChanged={onSchemaChanged}
      onError={() => undefined}
    />,
  )
  await settle()
}

async function type(label: string, value: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
  if (!input) throw new Error(`Missing input ${label}`)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function click(label: string): Promise<void> {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((entry) => entry.textContent?.trim() === label)
  if (!button) throw new Error(`Missing button ${label}`)
  await act(async () => { button.click() })
  await settle()
}

describe('LocalMaintenancePanel', () => {
  it('lists attached databases and binds the ATTACH path', async () => {
    await mount()
    expect(document.body.textContent).toContain('/tmp/main.sqlite')
    await type(t('development.database.local.attach_path'), '/tmp/archive.sqlite')
    await type(t('development.database.local.attach_alias'), 'archive')
    await click(t('development.database.local.attach_action'))

    expect(query).toHaveBeenCalledWith('ATTACH DATABASE ? AS "archive"', ['/tmp/archive.sqlite'], { confirmProduction: true })
  })

  it('creates a validated FTS5 table and refreshes schema', async () => {
    await mount()
    await type(t('development.database.local.fts_name'), 'documents_fts')
    await type(t('development.database.local.fts_columns'), 'title, body')
    await type(t('development.database.local.fts_content'), 'documents')
    await click(t('development.database.local.fts_create'))

    expect(query).toHaveBeenCalledWith(
      'CREATE VIRTUAL TABLE "documents_fts" USING fts5("title", "body", content=\'documents\')',
      undefined,
      { confirmProduction: true },
    )
    expect(onSchemaChanged).toHaveBeenCalledTimes(1)
  })
})
