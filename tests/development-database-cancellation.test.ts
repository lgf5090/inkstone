// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import type { QueryResult } from '../src/shared/development/database/types'
import {
  createDriver,
  RemoteDriver,
  SqliteWorkerDriver,
} from '../src/client/features/development/database/drivers'

const mocks = vi.hoisted(() => ({
  runQuery: vi.fn(),
  runBatch: vi.fn(),
  runTransaction: vi.fn(),
  memoryQuery: vi.fn(),
  memoryTransaction: vi.fn(),
  memoryExport: vi.fn(),
  memoryClose: vi.fn(),
}))

vi.mock('../src/client/features/development/database/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/development/database/api')>(),
  runQuery: mocks.runQuery,
  runBatch: mocks.runBatch,
  runTransaction: mocks.runTransaction,
}))

vi.mock('../src/client/features/development/database/sqlite-memory', () => ({
  readLocalSqliteSourceBytes: async () => null,
  MemorySqliteDriver: class {
    readonly type = 'sqlite' as const
    constructor(_file: File | undefined, readonly label: string) {}
    query(...args: unknown[]) { return mocks.memoryQuery(...args) }
    transaction(...args: unknown[]) { return mocks.memoryTransaction(...args) }
    exportFile(...args: unknown[]) { return mocks.memoryExport(...args) }
    isDirty() { return false }
    markSaved() {}
    close() { mocks.memoryClose() }
  },
}))

interface WorkerReply {
  id: number
  ok: boolean
  result?: unknown
  error?: string
}

class FakeWorker {
  static instances: FakeWorker[] = []
  onmessage: ((event: MessageEvent<WorkerReply>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  postMessage = vi.fn()
  terminate = vi.fn()

  constructor() {
    FakeWorker.instances.push(this)
  }

  reply(reply: WorkerReply): void {
    this.onmessage?.({ data: reply } as MessageEvent<WorkerReply>)
  }
}

const emptyResult: QueryResult = { columns: [], rows: [], durationMs: 0 }

async function settle(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve()
}

beforeEach(async () => {
  await initI18n()
  FakeWorker.instances = []
  vi.stubGlobal('Worker', FakeWorker)
  mocks.runQuery.mockReset().mockResolvedValue(emptyResult)
  mocks.runBatch.mockReset().mockResolvedValue([])
  mocks.runTransaction.mockReset().mockResolvedValue(undefined)
  mocks.memoryQuery.mockReset().mockResolvedValue(emptyResult)
  mocks.memoryTransaction.mockReset().mockResolvedValue(undefined)
  mocks.memoryExport.mockReset().mockResolvedValue(new Uint8Array())
  mocks.memoryClose.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('database driver cancellation', () => {
  it('forwards the signal through remote query, batch, and transaction calls', async () => {
    const driver = new RemoteDriver('connection', 'd1', 'Remote')
    const controller = new AbortController()
    const options = { signal: controller.signal }

    await driver.query('SELECT ?', [1], options)
    await driver.batch(['SELECT 1'], options)
    await driver.transaction([{ sql: 'SELECT 1' }], options)

    expect(mocks.runQuery).toHaveBeenCalledWith('connection', 'SELECT ?', [1], false, false, controller.signal)
    expect(mocks.runBatch).toHaveBeenCalledWith('connection', [{ sql: 'SELECT 1' }], false, false, controller.signal)
    expect(mocks.runTransaction).toHaveBeenCalledWith('connection', [{ sql: 'SELECT 1' }], false, controller.signal)
  })

  it('terminates the active SQLite worker, rejects pending work, and reopens on the next query', async () => {
    const driver = new SqliteWorkerDriver({ kind: 'local', label: 'Local' })
    const controller = new AbortController()
    const pending = driver.query('SELECT 1', [], { signal: controller.signal })
    const rejection = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    await settle()

    const worker = FakeWorker.instances[0]!
    worker.reply({ id: 1, ok: true })
    await settle()
    expect(worker.postMessage).toHaveBeenCalledWith({ id: 2, type: 'query', sql: 'SELECT 1', params: [] }, [])

    controller.abort()
    await rejection
    expect(worker.postMessage).toHaveBeenCalledWith({ id: 0, type: 'cancel' })
    expect(worker.terminate).toHaveBeenCalledTimes(1)

    const next = driver.query('SELECT 2', [], { signal: new AbortController().signal })
    await settle()
    expect(FakeWorker.instances).toHaveLength(2)
    const reopened = FakeWorker.instances[1]!
    reopened.reply({ id: 3, ok: true })
    await settle()
    reopened.reply({ id: 4, ok: true, result: emptyResult })
    await expect(next).resolves.toEqual(emptyResult)
    driver.close()
  })

  it('rejects every pending SQLite worker request when one signal aborts', async () => {
    const driver = new SqliteWorkerDriver({ kind: 'local', label: 'Local' })
    const initial = driver.query('SELECT 0')
    await settle()
    const worker = FakeWorker.instances[0]!
    worker.reply({ id: 1, ok: true })
    await settle()
    worker.reply({ id: 2, ok: true, result: emptyResult })
    await initial

    const controller = new AbortController()
    const query = driver.query('SELECT 1', [], { signal: controller.signal })
    const transaction = driver.transaction([{ sql: 'SELECT 2' }], { signal: controller.signal })
    await settle()
    controller.abort()

    const outcomes = await Promise.allSettled([query, transaction])
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['rejected', 'rejected'])
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') expect(outcome.reason).toMatchObject({ name: 'AbortError' })
    }
    expect(FakeWorker.instances[0]!.terminate).toHaveBeenCalledTimes(1)
    driver.close()
  })

  it('rejects a pre-aborted SQLite query without creating a worker', async () => {
    const driver = new SqliteWorkerDriver({ kind: 'local', label: 'Local' })
    const controller = new AbortController()
    controller.abort()

    await expect(driver.query('SELECT 1', [], { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(FakeWorker.instances).toHaveLength(0)
  })

  it('does not reopen the main-thread fallback after close', async () => {
    vi.stubGlobal('Worker', undefined)
    const driver = createDriver({ kind: 'local', label: 'Memory' })
    await driver.query('SELECT 1')
    driver.close()
    await settle()

    await expect(driver.query('SELECT 2')).rejects.toThrow('The local database is closed.')
    expect(mocks.memoryQuery).toHaveBeenCalledTimes(1)
    expect(mocks.memoryClose).toHaveBeenCalledTimes(1)
  })

  it('does not load the main-thread fallback when closed before first use', async () => {
    vi.stubGlobal('Worker', undefined)
    const driver = createDriver({ kind: 'local', label: 'Memory' })
    driver.close()

    await expect(driver.query('SELECT 1')).rejects.toThrow('The local database is closed.')
    expect(mocks.memoryQuery).not.toHaveBeenCalled()
    expect(mocks.memoryClose).not.toHaveBeenCalled()
  })

  it('keeps the executed main-thread result after abort and refuses new work', async () => {
    vi.stubGlobal('Worker', undefined)
    const driver = createDriver({ kind: 'local', label: 'Memory' })
    const controller = new AbortController()
    let finish!: (result: QueryResult) => void
    mocks.memoryQuery.mockReturnValueOnce(new Promise<QueryResult>((resolve) => { finish = resolve }))

    const pending = driver.query('SELECT 1', [], { signal: controller.signal })
    await vi.waitFor(() => expect(mocks.memoryQuery).toHaveBeenCalledTimes(1))
    controller.abort()
    finish(emptyResult)

    await expect(pending).resolves.toEqual(emptyResult)
    await expect(driver.transaction([{ sql: 'SELECT 1' }], { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(mocks.memoryTransaction).not.toHaveBeenCalled()
    driver.close()
  })
})

describe('database API cancellation', () => {
  it('passes AbortSignal to query, batch, and transaction requests', async () => {
    const actual = await vi.importActual<typeof import('../src/client/features/development/database/api')>('../src/client/features/development/database/api')
    const controller = new AbortController()
    const fetchMock = vi.fn(async (path: string, _options?: RequestInit) => ({
      ok: true,
      status: 200,
      headers: { get: (name: string) => name.toLowerCase() === 'content-type' ? 'application/json' : null },
      text: async () => JSON.stringify({
        ok: true,
        data: path.endsWith('/batch') ? { results: [] } : { columns: [], rows: [], durationMs: 0 },
      }),
    }))
    vi.stubGlobal('fetch', fetchMock)

    await actual.runQuery('connection', 'SELECT 1', [], false, false, controller.signal)
    await actual.runBatch('connection', [{ sql: 'SELECT 1' }], false, false, controller.signal)
    await actual.runTransaction('connection', [{ sql: 'SELECT 1' }], false, controller.signal)

    expect(fetchMock).toHaveBeenCalledTimes(3)
    for (const [, options] of fetchMock.mock.calls) {
      expect((options as RequestInit).signal).toBe(controller.signal)
    }
  })

  it('preserves AbortError instead of converting cancellation to an offline error', async () => {
    const actual = await vi.importActual<typeof import('../src/client/features/development/database/api')>('../src/client/features/development/database/api')
    const controller = new AbortController()
    const abortError = new DOMException('The operation was aborted.', 'AbortError')
    vi.stubGlobal('fetch', vi.fn((_path: string, options: RequestInit) => {
      if (!options.signal) return Promise.reject(new TypeError('missing signal'))
      return new Promise<Response>((_resolve, reject) => {
        options.signal!.addEventListener('abort', () => reject(abortError), { once: true })
      })
    }))

    const pending = actual.runQuery('connection', 'SELECT 1', [], false, false, controller.signal)
    controller.abort()
    await expect(pending).rejects.toBe(abortError)
  })
})
