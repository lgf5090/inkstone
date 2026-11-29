// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SavedQuery, SchemaModel } from '../src/shared/development/database/types'
import { initI18n, t } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { QueryTab } from '../src/client/features/development/database/QueryTab'
import type { StudioDriver } from '../src/client/features/development/database/drivers'

const mocks = vi.hoisted(() => ({
  listSavedQueries: vi.fn(),
  createSavedQuery: vi.fn(),
  updateSavedQuery: vi.fn(),
  deleteSavedQuery: vi.fn(),
  toast: vi.fn(),
  downloadTextFile: vi.fn(),
}))

vi.mock('../src/client/store/ui', () => ({
  useUi: { getState: () => ({ toast: mocks.toast }) },
}))

vi.mock('../src/client/features/development/database/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/development/database/api')>(),
  getSettings: vi.fn(async () => ({ historyLimit: 30 })),
  listHistory: vi.fn(async () => []),
  listSavedQueries: mocks.listSavedQueries,
  createSavedQuery: mocks.createSavedQuery,
  updateSavedQuery: mocks.updateSavedQuery,
  deleteSavedQuery: mocks.deleteSavedQuery,
}))

vi.mock('../src/client/features/development/database/export-utils', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/development/database/export-utils')>(),
  downloadTextFile: mocks.downloadTextFile,
}))

vi.mock('../src/client/features/development/database/SqlEditor', () => ({
  SqlEditor: ({ value, onChange, ariaLabel }: { value: string; onChange: (value: string) => void; ariaLabel: string }) => (
    <textarea aria-label={ariaLabel} value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}))
vi.mock('../src/client/features/development/database/ResultGrid', () => ({ ResultGrid: () => null }))
vi.mock('../src/client/features/development/database/ExportPanel', () => ({ ExportPanel: () => null }))
vi.mock('../src/client/features/development/database/StructurePeekDialog', () => ({ StructurePeekDialog: () => null }))
vi.mock('../src/client/features/development/database/ResultChart', () => ({ ResultChart: () => null }))
vi.mock('../src/client/features/development/database/AggregatePanel', () => ({ AggregatePanel: () => null }))
vi.mock('../src/client/features/development/database/AiSqlPanel', () => ({ AiSqlPanel: () => null }))
vi.mock('../src/client/features/development/database/AgentPanel', () => ({ AgentPanel: () => null }))

const emptySchema: SchemaModel = { tables: [], views: [], triggers: [], indexes: [] }
const driver: StudioDriver = {
  type: 'sqlite',
  label: 'test',
  query: vi.fn(async () => ({ columns: [], rows: [], durationMs: 0 })),
  transaction: async () => undefined,
  isDirty: () => false,
  markSaved: () => undefined,
  close: () => undefined,
}

let rendered: RenderedElement | null = null

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 16; index += 1) await Promise.resolve()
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

async function saveDialog(): Promise<void> {
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  const save = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((entry) => entry.textContent?.trim() === t('common.save'))
  if (!save) throw new Error(`missing dialog save button: ${dialog.textContent}`)
  act(() => save.click())
  await settle()
}

function setInput(input: HTMLInputElement, value: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function dialogInput(label: string): HTMLInputElement {
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  const exact = dialog.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
  if (exact) return exact
  const field = [...dialog.querySelectorAll<HTMLLabelElement>('label')].find((entry) => entry.textContent?.trim().replace(/\*$/, '').trim() === label)
  if (!field) throw new Error(`missing dialog input ${label}: ${dialog.textContent}`)
  const control = field.htmlFor ? dialog.querySelector<HTMLInputElement>(`#${CSS.escape(field.htmlFor)}`) : field.querySelector('input')
  if (!control) throw new Error(`missing dialog control ${label}`)
  return control
}

async function openSaved(): Promise<void> {
  await click(t('development.database.query.more'))
  await click(t('development.database.query.saved_queries'))
}

function seedSaved(entries: SavedQuery[]): void {
  localStorage.setItem('inkstone.development.database.saved.local', JSON.stringify(entries))
}

function savedEntry(id: string, name: string, namespace: string, overrides: Partial<SavedQuery> = {}): SavedQuery {
  return { id, connectionId: 'local', name, sql: 'SELECT 1', namespace, updatedAt: 1, ...overrides }
}

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  await initI18n()
  mocks.listSavedQueries.mockReset().mockResolvedValue([])
  mocks.createSavedQuery.mockReset()
  mocks.updateSavedQuery.mockReset()
  mocks.deleteSavedQuery.mockReset().mockResolvedValue(undefined)
  mocks.toast.mockReset()
  mocks.downloadTextFile.mockReset()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

describe('QueryTab saved query templates', () => {
  it('saves placeholder defaults, restores them on open, and persists favorites', async () => {
    rendered = renderElement(
      <QueryTab
        driver={driver}
        connectionId="local"
        connectionType="sqlite"
        schemaModel={emptySchema}
        initialSql="SELECT * FROM items WHERE status = :status AND kind = :kind"
        onError={() => undefined}
      />,
    )
    await settle()
    await click(t('development.database.query.save'))
    setInput(dialogInput(t('development.database.query.name')), 'Active items')
    setInput(dialogInput(t('development.database.query.namespace')), 'operations')
    setInput(dialogInput(':status'), 'active')
    setInput(dialogInput(':kind'), 'sale')
    await saveDialog()

    const stored = JSON.parse(localStorage.getItem('inkstone.development.database.saved.local')!) as SavedQuery[]
    expect(stored[0]).toMatchObject({ name: 'Active items', namespace: 'operations', parameters: { status: 'active', kind: 'sale' } })

    await openSaved()
    await click(t('development.database.app.favorite'))
    expect(JSON.parse(localStorage.getItem('inkstone.development.database.saved.local')!)[0].isFavorite).toBe(true)
    await click(t('development.database.query.library_export'))
    const exported = JSON.parse(String(mocks.downloadTextFile.mock.calls.at(-1)?.[1])) as { queries: SavedQuery[] }
    expect(exported.queries[0]).toMatchObject({ name: 'Active items', parameters: { status: 'active', kind: 'sale' }, isFavorite: true })
    await click('Active items')
    const editor = rendered.container.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${t('development.database.query.editor_label')}"]`)!
    expect(editor.value).toContain(':status')
    const statusInput = [...rendered.container.querySelectorAll('label')].find((entry) => entry.textContent?.includes(':status'))?.querySelector('input')
    const kindInput = [...rendered.container.querySelectorAll('label')].find((entry) => entry.textContent?.includes(':kind'))?.querySelector('input')
    expect(statusInput?.value).toBe('active')
    expect(kindInput?.value).toBe('sale')
  })

  it('sorts namespaces alphabetically and favorites before newer non-favorites', async () => {
    seedSaved([
      savedEntry('z1', 'Zeta newest', 'zeta', { updatedAt: 30 }),
      savedEntry('d1', 'Default item', 'default', { updatedAt: 20 }),
      savedEntry('a2', 'Alpha newer', 'alpha', { updatedAt: 50 }),
      savedEntry('a1', 'Alpha favorite', 'alpha', { updatedAt: 10, isFavorite: true }),
    ])
    rendered = renderElement(<QueryTab driver={driver} connectionId="local" connectionType="sqlite" schemaModel={emptySchema} onError={() => undefined} />)
    await settle()
    await openSaved()

    expect([...document.querySelectorAll<HTMLElement>('[data-saved-namespace]')].map((entry) => entry.dataset.savedNamespace)).toEqual(['alpha', 'default', 'zeta'])
    expect([...document.querySelectorAll<HTMLElement>('[data-saved-query-name]')].map((entry) => entry.dataset.savedQueryName)).toEqual([
      'Alpha favorite', 'Alpha newer', 'Default item', 'Zeta newest',
    ])
  })

  it('deduplicates imports against saved queries and within the file, including templates and favorites', async () => {
    seedSaved([savedEntry('existing', 'Existing', 'default')])
    rendered = renderElement(<QueryTab driver={driver} connectionId="local" connectionType="sqlite" schemaModel={emptySchema} onError={() => undefined} />)
    await settle()
    await openSaved()

    const file = {
      text: async () => JSON.stringify({
        version: 1,
        queries: [
          { name: ' existing ', sql: 'SELECT 1', namespace: ' DEFAULT ' },
          { name: 'Imported', sql: 'SELECT :status', namespace: 'ops', parameters: { status: 'open', ignored: 'drop-me' }, isFavorite: true },
          { name: 'imported', sql: 'SELECT 2', namespace: 'OPS' },
        ],
      }),
    } as File
    const input = document.querySelector<HTMLInputElement>(`input[aria-label="${t('development.database.query.library_import')}"]`)!
    act(() => {
      Object.defineProperty(input, 'files', { configurable: true, value: [file] })
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle()

    const stored = JSON.parse(localStorage.getItem('inkstone.development.database.saved.local')!) as SavedQuery[]
    expect(stored).toHaveLength(2)
    expect(stored[0]).toMatchObject({ name: 'Imported', namespace: 'ops', parameters: { status: 'open' }, isFavorite: true })
    expect(stored[0].parameters).not.toHaveProperty('ignored')
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: t('development.database.query.library_done', { created: 1, skipped: 2 }) }))

    await click('Imported')
    const statusInput = [...rendered.container.querySelectorAll('label')].find((entry) => entry.textContent?.includes(':status'))?.querySelector('input')
    expect(statusInput?.value).toBe('open')
  })

  it('keeps remote templates and favorites in a credential-free device overlay across reloads', async () => {
    const remote = savedEntry('remote-1', 'Remote query', 'default', { connectionId: 'remote', sql: 'SELECT :limit' })
    const remoteEntries: SavedQuery[] = []
    mocks.listSavedQueries.mockImplementation(async () => remoteEntries)
    mocks.createSavedQuery.mockImplementation(async (input: { name: string; sql: string; namespace?: string }) => {
      const created = { ...remote, id: 'remote-created', ...input }
      remoteEntries.unshift(created)
      return created
    })
    const props = { driver, connectionId: 'remote', connectionType: 'd1' as const, schemaModel: emptySchema, initialSql: 'SELECT :limit', onError: () => undefined }
    rendered = renderElement(<QueryTab {...props} />)
    await settle()
    await click(t('development.database.query.save'))
    setInput(dialogInput(t('development.database.query.name')), 'Remote query')
    setInput(dialogInput(':limit'), '25')
    await saveDialog()
    await openSaved()
    await click(t('development.database.app.favorite'))

    const metadataKey = Object.keys(localStorage).find((entry) => entry.includes('saved-metadata'))!
    expect(metadataKey).toBeTruthy()
    expect(localStorage.getItem(metadataKey)).not.toContain('connectionId')
    rendered.unmount()
    rendered = renderElement(<QueryTab {...props} />)
    await settle()
    await openSaved()
    expect(button(t('development.database.app.unfavorite'))).toBeTruthy()
    await click('Remote query')
    const limitInput = [...rendered.container.querySelectorAll('label')].find((entry) => entry.textContent?.includes(':limit'))?.querySelector('input')
    expect(limitInput?.value).toBe('25')
  })
})
