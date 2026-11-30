// @vitest-environment jsdom
import { useState } from 'react'
import { act } from 'react'
import { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueryResult, SchemaModel } from '../src/shared/development/database/types'
import { initI18n, t } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import type { StudioDriver } from '../src/client/features/development/database/drivers'
import { QueryTab, type QueryDraftState } from '../src/client/features/development/database/QueryTab'
import SqlEditorImpl from '../src/client/features/development/database/SqlEditorImpl'

const mocks = vi.hoisted(() => ({
  formatSql: vi.fn(),
}))

vi.mock('../src/client/store/ui', () => ({
  useUi: { getState: () => ({ toast: vi.fn() }) },
}))

vi.mock('../src/client/features/development/database/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/development/database/api')>(),
  getSettings: vi.fn(async () => ({ historyLimit: 30 })),
  listHistory: vi.fn(async () => []),
  listSavedQueries: vi.fn(async () => []),
}))

vi.mock('../src/client/features/development/database/format-sql', () => ({
  formatSql: mocks.formatSql,
}))

vi.mock('../src/client/features/development/database/SqlEditor', () => ({
  SqlEditor: ({ value, onChange, onFormat, ariaLabel }: {
    value: string
    onChange: (value: string) => void
    onFormat?: () => void
    ariaLabel: string
  }) => (
    <div>
      <textarea aria-label={ariaLabel} value={value} onChange={(event) => onChange(event.target.value)} />
      <button type="button" onClick={onFormat}>Format query</button>
    </div>
  ),
}))

vi.mock('../src/client/features/development/database/ResultGrid', () => ({ ResultGrid: () => null }))
vi.mock('../src/client/features/development/database/ExportPanel', () => ({ ExportPanel: () => null }))
vi.mock('../src/client/features/development/database/StructurePeekDialog', () => ({ StructurePeekDialog: () => null }))
vi.mock('../src/client/features/development/database/ResultChart', () => ({ ResultChart: () => null }))
vi.mock('../src/client/features/development/database/AggregatePanel', () => ({ AggregatePanel: () => null }))
vi.mock('../src/client/features/development/database/AiSqlPanel', () => ({ AiSqlPanel: () => null }))
vi.mock('../src/client/features/development/database/AgentPanel', () => ({ AgentPanel: () => null }))

let rendered: RenderedElement | null = null

const emptySchema: SchemaModel = { tables: [], views: [], triggers: [], indexes: [] }
const emptyResult: QueryResult = { columns: [], rows: [], durationMs: 0 }

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

function driverWith(query: StudioDriver['query']): StudioDriver {
  return {
    type: 'sqlite',
    label: 'test',
    query,
    transaction: async () => undefined,
    isDirty: () => false,
    markSaved: () => undefined,
    close: () => undefined,
  }
}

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

function typeInto(input: HTMLTextAreaElement, value: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  mocks.formatSql.mockReset()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

describe('QueryTab draft identity', () => {
  it('reports an independent dirty state and monotonic input revision', async () => {
    const states: QueryDraftState[] = []
    rendered = renderElement(
      <QueryTab
        driver={driverWith(async () => emptyResult)}
        connectionId="local"
        connectionType="sqlite"
        schemaModel={emptySchema}
        onError={() => undefined}
        onDraftStateChange={(state) => states.push(state)}
      />,
    )
    await settle()
    expect(states.at(-1)).toEqual({ sql: '', dirty: false, revision: 0 })

    const editor = rendered.container.querySelector<HTMLTextAreaElement>('textarea')!
    typeInto(editor, 'SELECT 1')
    await settle()
    expect(states.at(-1)).toEqual({ sql: 'SELECT 1', dirty: true, revision: 1 })

    typeInto(editor, '')
    await settle()
    expect(states.at(-1)).toEqual({ sql: '', dirty: false, revision: 2 })
  })

  it('keeps dirty and revision state isolated between query tabs', async () => {
    const firstStates: QueryDraftState[] = []
    const secondStates: QueryDraftState[] = []
    rendered = renderElement(
      <>
        <QueryTab
          driver={driverWith(async () => emptyResult)}
          connectionId="local"
          connectionType="sqlite"
          schemaModel={emptySchema}
          initialSql="SELECT 1"
          onError={() => undefined}
          onDraftStateChange={(state) => firstStates.push(state)}
        />
        <QueryTab
          driver={driverWith(async () => emptyResult)}
          connectionId="local"
          connectionType="sqlite"
          schemaModel={emptySchema}
          initialSql="SELECT 2"
          initialDirty={false}
          onError={() => undefined}
          onDraftStateChange={(state) => secondStates.push(state)}
        />
      </>,
    )
    await settle()
    const editors = rendered.container.querySelectorAll<HTMLTextAreaElement>('textarea')
    typeInto(editors[0]!, 'SELECT 10')
    await settle()
    expect(firstStates.at(-1)).toEqual({ sql: 'SELECT 10', dirty: true, revision: 1 })
    expect(secondStates.at(-1)).toEqual({ sql: 'SELECT 2', dirty: false, revision: 0 })
  })

  it('does not apply a format result after the editor input changes', async () => {
    const pending = deferred<{ ok: true; sql: string }>()
    mocks.formatSql.mockReturnValueOnce(pending.promise)
    rendered = renderElement(
      <QueryTab
        driver={driverWith(async () => emptyResult)}
        connectionId="local"
        connectionType="sqlite"
        schemaModel={emptySchema}
        initialSql="select 1"
        onError={() => undefined}
      />,
    )
    await click('Format query')
    const editor = rendered.container.querySelector<HTMLTextAreaElement>('textarea')!
    typeInto(editor, 'select 2')
    await act(async () => pending.resolve({ ok: true, sql: 'SELECT 1' }))
    await settle()
    expect(editor.value).toBe('select 2')
  })

  it('commits only the newest format request when input is unchanged', async () => {
    const first = deferred<{ ok: true; sql: string }>()
    const second = deferred<{ ok: true; sql: string }>()
    mocks.formatSql.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    rendered = renderElement(
      <QueryTab
        driver={driverWith(async () => emptyResult)}
        connectionId="local"
        connectionType="sqlite"
        schemaModel={emptySchema}
        initialSql="select 1"
        onError={() => undefined}
      />,
    )
    await click('Format query')
    await click('Format query')
    await act(async () => second.resolve({ ok: true, sql: 'SELECT 1' }))
    await settle()
    await act(async () => first.resolve({ ok: true, sql: 'select    1' }))
    await settle()
    expect(rendered.container.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('SELECT 1')
  })

  it('synchronizes executedSql after Explain so Show SQL cannot show a stale query', async () => {
    const query = vi.fn(async () => ({ columns: ['id'], rows: [[1]], durationMs: 0 }))
    rendered = renderElement(
      <QueryTab
        driver={driverWith(query)}
        connectionId="local"
        connectionType="sqlite"
        schemaModel={emptySchema}
        initialSql="SELECT 3"
        onError={() => undefined}
      />,
    )
    await click(t('development.database.query.explain'))
    await click(t('development.database.grid.show_sql'))
    expect(document.body.textContent).toContain('SELECT 3')
    expect(query).toHaveBeenCalledWith('EXPLAIN QUERY PLAN SELECT 3', [], expect.objectContaining({ recordHistory: true }))
  })
})

describe('SqlEditorImpl format identity', () => {
  function ControlledEditor() {
    const [value, setValue] = useState('select 1')
    return (
      <SqlEditorImpl
        value={value}
        onChange={setValue}
        schema={{}}
        onExecute={() => undefined}
        ariaLabel="SQL editor"
      />
    )
  }

  it('does not overwrite newer CodeMirror input with an older fallback format result', async () => {
    const pending = deferred<{ ok: true; sql: string }>()
    mocks.formatSql.mockReturnValueOnce(pending.promise)
    rendered = renderElement(<ControlledEditor />)
    await settle()
    const content = rendered.container.querySelector<HTMLElement>('.cm-content')!
    const view = EditorView.findFromDOM(content)
    expect(view).toBeTruthy()

    act(() => content.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'F',
      code: 'KeyF',
      keyCode: 70,
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })))
    await settle()
    expect(mocks.formatSql).toHaveBeenCalledWith('select 1')

    act(() => view!.dispatch({ changes: { from: 0, to: view!.state.doc.length, insert: 'select 2' } }))
    await act(async () => pending.resolve({ ok: true, sql: 'SELECT 1' }))
    await settle()
    expect(view!.state.doc.toString()).toBe('select 2')
  })
})
