// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import initSqlJs, { type Database as SqlJsDatabase, type SqlJsStatic } from 'sql.js'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDriver, isAbortError, SqliteWorkerDriver } from '../src/client/features/development/database/drivers'
import { runSqliteQuery, runSqliteTransaction } from '../src/client/features/development/database/sqlite-query'

const idb = vi.hoisted(() => ({ values: new Map<string, unknown>() }))

vi.mock('idb-keyval', () => ({
  createStore: () => ({}),
  get: async (key: string) => idb.values.get(key),
  set: async (key: string, value: unknown) => { idb.values.set(key, value) },
  del: async (key: string) => { idb.values.delete(key) },
}))

vi.mock('sql.js/dist/sql-wasm.wasm?url', () => ({ default: 'sql-wasm.wasm' }))

vi.mock('sql.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('sql.js')>()
  const require = createRequire(import.meta.url)
  const wasmBinary = readFileSync(require.resolve('sql.js/dist/sql-wasm.wasm'))
  return {
    ...original,
    default: async () => original.default({ wasmBinary: new Uint8Array(wasmBinary).buffer }),
  }
})

import {
  MemorySqliteDriver,
  createLocalSqliteFile,
} from '../src/client/features/development/database/sqlite-memory'

interface WorkerMessage {
  id: number
  type: string
  mode?: 'empty' | 'restore'
  bytes?: ArrayBuffer
  sql?: string
  params?: unknown[]
  statements?: Array<{ sql: string; params?: unknown[]; expectedRowsAffected?: number }>
  foreignKeysOff?: boolean
}

let SQL: SqlJsStatic

class FakeWorker {
  static instances: FakeWorker[] = []

  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  readonly messages: WorkerMessage[] = []
  readonly held: WorkerMessage[] = []
  hold = false
  terminated = false
  private db: SqlJsDatabase | null = null

  constructor() {
    FakeWorker.instances.push(this)
  }

  postMessage(message: WorkerMessage): void {
    this.messages.push(message)
    if (this.terminated) return
    if (message.type === 'cancel' || message.type === 'close') return
    if (this.hold) {
      this.held.push(message)
      return
    }
    void this.execute(message)
  }

  respondNow(message: WorkerMessage): void {
    if (this.terminated) throw new Error('terminated worker cannot reply')
    if (message.type !== 'query') throw new Error('only queries can be replied to synchronously')
    try {
      const result = runSqliteQuery(this.db!, message.sql!, message.params ?? [])
      this.reply(message.id, true, result)
    } catch (error) {
      this.reply(message.id, false, undefined, error)
    }
  }

  terminate(): void {
    this.terminated = true
  }

  private reply(id: number, ok: boolean, result?: unknown, error?: unknown): void {
    if (this.terminated) return
    this.onmessage?.({
      data: { id, ok, ...(ok ? { result } : { error: error instanceof Error ? error.message : String(error) }) },
    } as MessageEvent)
  }

  private async execute(message: WorkerMessage): Promise<void> {
    try {
      if (message.type === 'open') {
        this.db?.close()
        this.db = message.mode === 'restore'
          ? new SQL.Database(new Uint8Array(message.bytes!))
          : new SQL.Database()
        this.reply(message.id, true)
        return
      }
      if (message.type === 'query') {
        this.respondNow(message)
        return
      }
      if (message.type === 'batch') {
        await runSqliteTransaction(this.db!, message.statements ?? [], { foreignKeysOff: message.foreignKeysOff === true })
        this.reply(message.id, true)
        return
      }
      if (message.type === 'export') {
        this.reply(message.id, true, this.db!.export())
      }
    } catch (error) {
      this.reply(message.id, false, undefined, error)
    }
  }
}

class MockWritable {
  readonly writes: Uint8Array[] = []

  async write(bytes: Uint8Array): Promise<void> {
    this.writes.push(new Uint8Array(bytes))
  }

  async close(): Promise<void> {}
}

class MockOpfsFile {
  bytes = new Uint8Array()

  constructor(readonly name: string) {}

  async getFile(): Promise<File> {
    return new File([new Uint8Array(this.bytes)], this.name, { type: 'application/x-sqlite3' })
  }

  async createWritable(): Promise<MockWritable> {
    const writable = new MockWritable()
    const originalWrite = writable.write.bind(writable)
    writable.write = async (value: Uint8Array) => {
      await originalWrite(value)
      this.bytes = new Uint8Array(value)
    }
    return writable
  }
}

class MockOpfsDirectory {
  readonly directories = new Map<string, MockOpfsDirectory>()
  readonly files = new Map<string, MockOpfsFile>()

  async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<MockOpfsDirectory> {
    let directory = this.directories.get(name)
    if (!directory && options?.create) {
      directory = new MockOpfsDirectory()
      this.directories.set(name, directory)
    }
    if (!directory) throw new Error(`Missing directory: ${name}`)
    return directory
  }

  async getFileHandle(name: string, options?: { create?: boolean }): Promise<MockOpfsFile> {
    let file = this.files.get(name)
    if (!file && options?.create) {
      file = new MockOpfsFile(name)
      this.files.set(name, file)
    }
    if (!file) throw new Error(`Missing file: ${name}`)
    return file
  }

  async removeEntry(name: string): Promise<void> {
    if (!this.files.delete(name)) throw new DOMException(`Missing file: ${name}`, 'NotFoundError')
  }
}

let root: MockOpfsDirectory

beforeAll(async () => {
  SQL = await initSqlJs()
})

beforeEach(() => {
  localStorage.clear()
  idb.values.clear()
  FakeWorker.instances = []
  root = new MockOpfsDirectory()
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: { getDirectory: vi.fn(async () => root) },
  })
  vi.stubGlobal('Worker', FakeWorker)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'storage')
})

async function createSavedDatabase(name: string, rows: string[]): Promise<{ opened: Awaited<ReturnType<typeof createLocalSqliteFile>>; id: string }> {
  const opened = await createLocalSqliteFile(name)
  const id = opened.opfsId!
  const seed = new MemorySqliteDriver(undefined, opened.name, { opfsId: id })
  await seed.query('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)')
  for (const row of rows) await seed.query('INSERT INTO notes (body) VALUES (?)', [row])
  await seed.save()
  seed.close()
  return { opened, id }
}

describe('local SQLite Worker driver recovery', () => {
  it('opens the persisted OPFS snapshot when the source has no File instance', async () => {
    const { opened, id } = await createSavedDatabase('snapshot.sqlite', ['persisted'])
    const driver = createDriver({ kind: 'local', label: opened.name, opfsId: id })
    expect(driver).toBeInstanceOf(SqliteWorkerDriver)

    const result = await driver.query('SELECT body FROM notes')
    expect(result.rows).toEqual([['persisted']])
    expect(FakeWorker.instances[0]!.messages[0]).toMatchObject({ type: 'open', mode: 'restore' })
    driver.close()
  })

  it('restores the last saved snapshot after a cancelled query and clears the dirty state', async () => {
    const { opened, id } = await createSavedDatabase('cancel.sqlite', ['saved'])
    const onDirtyChange = vi.fn()
    const onWarning = vi.fn()
    const driver = createDriver({
      kind: 'local',
      label: opened.name,
      opfsId: id,
      onDirtyChange,
      onWarning,
    })
    await driver.query("INSERT INTO notes (body) VALUES ('unsaved')")
    expect(driver.isDirty()).toBe(true)
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)

    const busyWorker = FakeWorker.instances[0]!
    busyWorker.hold = true
    const controller = new AbortController()
    const running = driver.query('SELECT slow_operation()', [], { signal: controller.signal })
    await vi.waitFor(() => expect(busyWorker.held).toHaveLength(1))
    controller.abort()
    const failure = await running.catch((error: unknown) => error)
    expect(isAbortError(failure)).toBe(true)
    expect(busyWorker.terminated).toBe(true)
    expect(driver.isDirty()).toBe(false)
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    expect(onWarning).toHaveBeenCalledWith(expect.stringMatching(/unsaved|development\.database\.local\.unsaved_discarded/i))

    const result = await driver.query('SELECT body FROM notes')
    expect(result.rows).toEqual([['saved']])
    expect(FakeWorker.instances).toHaveLength(2)
    expect(FakeWorker.instances[1]!.messages[0]).toMatchObject({ type: 'open', mode: 'restore' })
    driver.close()
  })

  it('returns the executed result when the signal aborts after the Worker already replied', async () => {
    const { opened, id } = await createSavedDatabase('late-abort.sqlite', ['done'])
    const driver = createDriver({ kind: 'local', label: opened.name, opfsId: id })
    await driver.query('SELECT 1')
    const worker = FakeWorker.instances[0]!
    worker.hold = true
    const controller = new AbortController()
    const pending = driver.query("INSERT INTO notes (body) VALUES ('actual')", [], { signal: controller.signal })
    await vi.waitFor(() => expect(worker.held).toHaveLength(1))
    worker.respondNow(worker.held[0]!)
    controller.abort()

    const result = await pending
    expect(result.rowsAffected).toBe(1)
    expect(driver.isDirty()).toBe(true)
    expect(worker.terminated).toBe(false)
    driver.close()
  })

  it('creates an empty database only when the source has no backing storage', async () => {
    const driver = createDriver({ kind: 'local', label: 'new.sqlite' })
    const result = await driver.query('SELECT 1 AS value')
    expect(result.rows).toEqual([[1]])
    expect(FakeWorker.instances[0]!.messages[0]).toMatchObject({ type: 'open', mode: 'empty' })
    driver.close()
  })
})