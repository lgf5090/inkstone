// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DatabaseConnectionView, QueryResult } from '../src/shared/development/database/types'
import type { AiStreamEvent } from '../src/client/features/development/database/types'
import { initI18n, t } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { parseCreateTable } from '../src/client/features/development/database/schema-parse'
import type { StudioDriver } from '../src/client/features/development/database/drivers'
import { ConnectionDialog } from '../src/client/features/development/database/ConnectionDialog'
import { DatabaseSearchPanel } from '../src/client/features/development/database/DatabaseSearchPanel'
import { AiSqlPanel } from '../src/client/features/development/database/AiSqlPanel'

const mocks = vi.hoisted(() => ({
  listD1Databases: vi.fn(),
  testConnection: vi.fn(),
  streamAiChat: vi.fn(),
}))

vi.mock('../src/shared/development/database/types', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/development/database/types')>()
  return {
    ...actual,
    TURSO_PLATFORM_CAPABILITIES: { ...actual.TURSO_PLATFORM_CAPABILITIES, databaseManagement: false },
  }
})

vi.mock('../src/client/features/development/database/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/development/database/api')>(),
  listD1Databases: mocks.listD1Databases,
  testConnection: mocks.testConnection,
  streamAiChat: mocks.streamAiChat,
}))

vi.mock('../src/client/features/development/database/drivers', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/development/database/drivers')>(),
  isLocalSqliteFileName: (name: string) => /\.(?:db|sqlite|sqlite3|db3)$/i.test(name),
  MAX_LOCAL_SQLITE_FILE_BYTES: 100 * 1024 * 1024,
}))

vi.mock('../src/client/features/development/database/useAiStatus', () => ({
  useAiStatus: () => ({ configured: true, modelLabel: 'test', failed: false, reload: vi.fn() }),
}))

vi.mock('../src/client/store/ui', () => ({
  useUi: { getState: () => ({ openPanel: vi.fn() }) },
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

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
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

function typeInto(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  act(() => {
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function connection(patch: Partial<DatabaseConnectionView> = {}): DatabaseConnectionView {
  return {
    id: 'connection',
    name: 'Connection',
    type: 'd1',
    d1AccountId: 'acct-a',
    d1DatabaseId: 'db-a',
    d1DatabaseName: 'Database A',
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
    ...patch,
  }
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

function table(name: string) {
  const parsed = parseCreateTable(`CREATE TABLE ${name} (id INTEGER PRIMARY KEY, value TEXT)`)
  if (!parsed) throw new Error(`could not parse ${name}`)
  return parsed
}

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  mocks.listD1Databases.mockReset()
  mocks.testConnection.mockReset()
  mocks.streamAiChat.mockReset()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

describe('ConnectionDialog request identity', () => {
  it('drops an older D1 database list after the account changes', async () => {
    const oldList = deferred<Array<{ uuid: string; name: string }>>()
    const newList = deferred<Array<{ uuid: string; name: string }>>()
    mocks.listD1Databases.mockImplementation((input: { accountId?: string }) => (
      input.accountId === 'acct-a' ? oldList.promise : newList.promise
    ))
    rendered = renderElement(
      <ConnectionDialog
        open
        onOpenChange={() => undefined}
        editing={null}
        onSaved={() => undefined}
        onLocalFile={() => undefined}
        onError={() => undefined}
      />,
    )
    await settle()
    const account = document.body.querySelector<HTMLInputElement>(`input[placeholder="${t('development.database.conn.account_placeholder')}"]`)!
    const token = document.body.querySelector<HTMLInputElement>('input[type="password"]')!
    typeInto(account, 'acct-a')
    typeInto(token, 'secret')
    await click(t('development.database.conn.load_databases'))

    typeInto(account, 'acct-b')
    await settle()
    expect(button(t('development.database.conn.load_databases')).disabled).toBe(false)
    await click(t('development.database.conn.load_databases'))
    await act(async () => newList.resolve([{ uuid: 'db-new', name: 'New database' }]))
    await settle()
    await act(async () => oldList.resolve([{ uuid: 'db-old', name: 'Old database' }]))
    await settle()

    const select = document.body.querySelector<HTMLElement>(`select[aria-label="${t('development.database.conn.d1_database')}"]`) as HTMLSelectElement | null
    expect(select).not.toBeNull()
    expect(select!.value).toBe('db-new')
    expect([...select!.options].map((option) => option.value)).toEqual(['db-new'])
  })

  it('drops an older connection test after the Turso URL changes', async () => {
    const oldTest = deferred<{ latencyMs: number }>()
    const newTest = deferred<{ latencyMs: number }>()
    mocks.testConnection.mockReturnValueOnce(oldTest.promise).mockReturnValueOnce(newTest.promise)
    rendered = renderElement(
      <ConnectionDialog
        open
        onOpenChange={() => undefined}
        editing={connection({ type: 'turso', tursoUrl: 'libsql://old.example' })}
        onSaved={() => undefined}
        onLocalFile={() => undefined}
        onError={() => undefined}
      />,
    )
    await settle()
    await click(t('development.database.conn.test'))
    const url = document.body.querySelector<HTMLInputElement>(`input[placeholder="${t('development.database.conn.turso_url_placeholder')}"]`)!
    const token = document.body.querySelector<HTMLInputElement>('input[type="password"]')!
    typeInto(url, 'libsql://new.example')
    typeInto(token, 'new-secret')
    await settle()
    expect(button(t('development.database.conn.test')).disabled).toBe(false)
    await click(t('development.database.conn.test'))
    await act(async () => newTest.resolve({ latencyMs: 12 }))
    await settle()
    await act(async () => oldTest.reject(new Error('old account failed')))
    await settle()

    const status = [...document.body.querySelectorAll('[role="status"]')]
      .find((entry) => entry.textContent?.includes(t('development.database.conn.test_ok', { ms: 12 })))
    expect(status).toBeTruthy()
    expect(document.body.textContent).not.toContain('old account failed')
  })
})

describe('DatabaseSearchPanel cancellation identity', () => {
  it('locks search inputs, reports partial cancellation, and ignores the stopped request after restart', async () => {
    const firstTable = deferred<QueryResult>()
    const stoppedSecondTable = deferred<QueryResult>()
    const restartedFirstTable = deferred<QueryResult>()
    const query = vi.fn()
      .mockReturnValueOnce(firstTable.promise)
      .mockReturnValueOnce(stoppedSecondTable.promise)
      .mockReturnValueOnce(restartedFirstTable.promise)
    rendered = renderElement(
      <DatabaseSearchPanel
        open
        tables={[table('first_table'), table('second_table')]}
        driver={driverWith(query)}
        onClose={() => undefined}
        onOpenTable={() => undefined}
        onError={() => undefined}
      />,
    )
    await settle()
    const keyword = document.body.querySelector<HTMLInputElement>(`input[placeholder="${t('development.database.search.placeholder')}"]`)!
    const limit = document.body.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!
    typeInto(keyword, 'needle')
    await click(t('development.database.search.run'))
    expect(keyword.disabled).toBe(true)
    expect(limit.disabled).toBe(true)

    await act(async () => firstTable.resolve({ columns: ['value'], rows: [['first hit']], durationMs: 0 }))
    await settle()
    await click(t('development.database.search.stop'))
    const statuses = [...document.querySelectorAll('[role="status"]')].map((entry) => entry.textContent).join(' ')
    expect(statuses).toContain(t('tasks.edit_cancelled'))
    expect(statuses).toContain(t('settings.partially_completed_value0_value1', { value0: 1, value1: 2 }))
    expect(keyword.disabled).toBe(false)
    expect(limit.disabled).toBe(false)

    await click(t('development.database.search.run'))
    await act(async () => stoppedSecondTable.resolve({ columns: ['value'], rows: [['stale hit']], durationMs: 0 }))
    await settle()
    expect(button(t('development.database.search.stop'))).toBeTruthy()
    expect(document.body.textContent).not.toContain('stale hit')

    await act(async () => restartedFirstTable.resolve({ columns: ['value'], rows: [['fresh hit']], durationMs: 0 }))
    await settle()
    expect(document.body.textContent).toContain('fresh hit')
    expect(document.body.textContent).not.toContain('stale hit')
  })
})

describe('AiSqlPanel stream identity', () => {
  it('allows an immediate restart after stop and ignores the old stream callbacks and finally', async () => {
    const streams: Array<{
      signal: AbortSignal
      onEvent: (event: AiStreamEvent) => void
      pending: ReturnType<typeof deferred<void>>
    }> = []
    mocks.streamAiChat.mockImplementation((_input: unknown, onEvent: (event: AiStreamEvent) => void, signal: AbortSignal) => {
      const pending = deferred<void>()
      streams.push({ signal, onEvent, pending })
      return pending.promise
    })
    rendered = renderElement(
      <AiSqlPanel
        tables={[]}
        currentSql="SELECT 1"
        onInsert={() => undefined}
        onError={() => undefined}
      />,
    )
    await settle()
    const prompt = rendered.container.querySelector<HTMLTextAreaElement>('textarea')!
    typeInto(prompt, 'write a query')
    await click(t('development.database.ai.start'))
    expect(streams).toHaveLength(1)

    await click(t('development.database.ai.stop'))
    expect(streams[0]!.signal.aborted).toBe(true)
    await click(t('development.database.ai.start'))
    expect(streams).toHaveLength(2)
    expect(streams[1]!.signal.aborted).toBe(false)

    act(() => streams[0]!.onEvent({ type: 'delta', content: 'STALE OUTPUT' }))
    await act(async () => streams[0]!.pending.resolve())
    await settle()
    expect(document.body.textContent).not.toContain('STALE OUTPUT')
    expect(button(t('development.database.ai.stop'))).toBeTruthy()

    act(() => streams[1]!.onEvent({ type: 'delta', content: 'FRESH OUTPUT' }))
    await act(async () => streams[1]!.pending.resolve())
    await settle()
    expect(document.body.textContent).toContain('FRESH OUTPUT')
    expect(button(t('development.database.ai.start'))).toBeTruthy()
  })
})
