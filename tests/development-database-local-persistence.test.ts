// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDriver, type LocalSqliteRecent } from '../src/client/features/development/database/drivers'
import { initI18n } from '../src/client/lib/i18n'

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
  assertLocalSqliteBytes,
  cleanupLocalSqliteStorage,
  createLocalSqliteFile,
  getLocalSqliteStorageInfo,
  listRecentLocalSqliteFiles,
  openLocalSqliteFile,
  openRecentLocalSqliteFile,
  removeRecentLocalSqliteFile,
} from '../src/client/features/development/database/sqlite-memory'

class MockWritable {
  readonly writes: Uint8Array[] = []

  async write(bytes: Uint8Array): Promise<void> {
    this.writes.push(new Uint8Array(bytes))
  }

  async close(): Promise<void> {}
}

class MockOpfsFile {
  readonly kind = 'file'
  bytes = new Uint8Array()
  readonly writables: MockWritable[] = []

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
    this.writables.push(writable)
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
    if (!file) throw new DOMException(`Missing file: ${name}`, 'NotFoundError')
    return file
  }

  async removeEntry(name: string): Promise<void> {
    if (!this.files.delete(name)) {
      throw new DOMException(`Missing file: ${name}`, 'NotFoundError')
    }
  }

  async *entries(): AsyncGenerator<[string, MockOpfsFile]> {
    for (const entry of this.files) yield entry
  }
}

function mockHandle(name: string, bytes = new Uint8Array()) {
  const file = new MockOpfsFile(name)
  file.bytes = new Uint8Array(bytes)
  return {
    kind: 'file',
    name,
    getFile: () => file.getFile(),
    createWritable: vi.fn(async () => {
      const writable = new MockWritable()
      const originalWrite = writable.write.bind(writable)
      writable.write = async (value: Uint8Array) => {
        await originalWrite(value)
        file.bytes = new Uint8Array(value)
      }
      return writable
    }),
  } as unknown as FileSystemFileHandle
}

function recent(id: string, name: string, updatedAt: number, storage: 'opfs' | 'handle' = 'opfs'): LocalSqliteRecent {
  return { id, name, size: 4096, updatedAt, storage }
}

let root: MockOpfsDirectory

beforeEach(async () => {
  await initI18n()
  localStorage.clear()
  idb.values.clear()
  root = new MockOpfsDirectory()
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: { getDirectory: vi.fn(async () => root) },
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'storage')
})

async function opfsBytes(id: string): Promise<Uint8Array> {
  const directory = await root.getDirectoryHandle('database-studio')
  const file = await directory.getFileHandle(`${id}.sqlite`)
  return new Uint8Array(await (await file.getFile()).arrayBuffer())
}

async function createPersisted(name = 'notes.sqlite') {
  const opened = await createLocalSqliteFile(name)
  expect(opened.recent).toBeTruthy()
  const driver = new MemorySqliteDriver(undefined, opened.name, {
    opfsId: opened.opfsId,
    onDirtyChange: vi.fn(),
  })
  return { opened, driver }
}

describe('local SQLite OPFS persistence', () => {
  it('keeps the save-capable main-thread driver when no Worker exists', async () => {
    vi.stubGlobal('Worker', undefined)
    const opened = await createLocalSqliteFile('managed.sqlite')
    const driver = createDriver({
      kind: 'local',
      label: opened.name,
      opfsId: opened.opfsId,
    })
    expect(driver.canCancelQuery).toBe(false)
    expect(driver.save).toBeTypeOf('function')
    await driver.query('CREATE TABLE t (id INTEGER)')
    await driver.query('INSERT INTO t VALUES (1)')
    await driver.save!()
    expect(driver.isDirty()).toBe(false)
    driver.close()
  })

  it('prefers the Worker driver for local files and keeps save available', async () => {
    vi.stubGlobal('Worker', class {})
    const opened = await createLocalSqliteFile('worker.sqlite')
    const driver = createDriver({ kind: 'local', label: opened.name, opfsId: opened.opfsId })
    expect(driver.canCancelQuery).toBe(true)
    expect(driver.save).toBeTypeOf('function')
    driver.close()
  })

  it('keeps saved mutations after the driver is closed and reopened', async () => {
    const { opened, driver } = await createPersisted()
    await driver.query('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)')
    await driver.query('INSERT INTO notes (body) VALUES (?)', ['before close'])
    expect(driver.isDirty()).toBe(true)

    const saved = await driver.save()
    expect(saved).toMatchObject({ name: 'notes.sqlite', storage: 'opfs' })
    expect(driver.isDirty()).toBe(false)
    driver.close()

    const reopened = await openRecentLocalSqliteFile(opened.recent!.id)
    const next = new MemorySqliteDriver(reopened.file, reopened.name, { opfsId: reopened.opfsId })
    const result = await next.query('SELECT body FROM notes')
    expect(result.rows).toEqual([['before close']])
    expect(next.isDirty()).toBe(false)
    next.close()
  })

  it('stores recent metadata without database bytes and orders deduplicated entries', async () => {
    const { opened, driver } = await createPersisted('private.sqlite')
    await driver.query('CREATE TABLE secrets (value TEXT)')
    await driver.query("INSERT INTO secrets VALUES ('never-in-metadata')")
    await driver.save()
    driver.close()

    const raw = localStorage.getItem('inkstone.development.database.local-files.v1')!
    expect(raw).not.toContain('never-in-metadata')
    expect(raw).not.toContain('SQLite format 3')
    expect(listRecentLocalSqliteFiles()).toEqual([
      expect.objectContaining({ id: opened.recent!.id, name: 'private.sqlite', storage: 'opfs' }),
    ])
  })

  it('removes a recent entry together with its OPFS snapshot', async () => {
    const { opened, driver } = await createPersisted('remove-me.sqlite')
    await driver.query('CREATE TABLE t (id INTEGER)')
    await driver.save()
    driver.close()
    const directory = await root.getDirectoryHandle('database-studio')
    expect(directory.files.has(`${opened.recent!.id}.sqlite`)).toBe(true)

    await removeRecentLocalSqliteFile(opened.recent!.id)

    expect(listRecentLocalSqliteFiles()).toEqual([])
    expect(directory.files.has(`${opened.recent!.id}.sqlite`)).toBe(false)
    await expect(openRecentLocalSqliteFile(opened.recent!.id)).rejects.toThrow(/not found/i)
  })

  it('retains the 100 MB limit and rejects an invalid SQLite header', async () => {
    await expect(openLocalSqliteFile(new File(['not sqlite'], 'bad.sqlite'))).rejects.toThrow(/header/i)
    await expect(openLocalSqliteFile(new File(['text'], 'bad.txt'))).rejects.toThrow(/\.db/)

    const oversized = {
      name: 'large.sqlite',
      size: 100 * 1024 * 1024 + 1,
      arrayBuffer: async () => new ArrayBuffer(16),
    } as File
    await expect(openLocalSqliteFile(oversized)).rejects.toThrow(/100 MB/i)
    expect(() => assertLocalSqliteBytes(new Uint8Array(4096), 'empty.sqlite')).toThrow(/header/i)
  })

  it('falls back to OPFS with an explicit warning when a direct handle write fails', async () => {
    const opened = await createLocalSqliteFile('direct.sqlite')
    const onDirtyChange = vi.fn()
    const onWarning = vi.fn()
    const driver = new MemorySqliteDriver(undefined, opened.name, {
      opfsId: opened.opfsId,
      onDirtyChange,
      onWarning,
    })
    await driver.query('CREATE TABLE t (value TEXT)')
    await driver.query("INSERT INTO t VALUES ('saved')")

    const broken = mockHandle('chosen.sqlite')
    vi.mocked(broken.createWritable).mockRejectedValue(new Error('permission denied'))
    const saved = await driver.save({ handle: broken, saveAs: true })

    expect(saved.storage).toBe('opfs')
    expect(onWarning).toHaveBeenCalledWith(expect.stringMatching(/direct.*failed.*browser storage/i))
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    driver.close()

    const reopened = await openRecentLocalSqliteFile(saved.id)
    const next = new MemorySqliteDriver(reopened.file, reopened.name, { opfsId: reopened.opfsId })
    expect((await next.query('SELECT value FROM t')).rows).toEqual([['saved']])
    next.close()
  })

  it('keeps the direct file readable when the OPFS snapshot fails during Save As', async () => {
    const opened = await createLocalSqliteFile('quota.sqlite')
    const onWarning = vi.fn()
    const driver = new MemorySqliteDriver(undefined, opened.name, { opfsId: opened.opfsId, onWarning })
    await driver.query('CREATE TABLE t (value TEXT)')
    await driver.query("INSERT INTO t VALUES ('direct')")

    const handle = mockHandle('quota-copy.sqlite')
    vi.spyOn(navigator.storage, 'getDirectory').mockRejectedValue(new Error('quota exceeded'))
    const saved = await driver.save({ handle, saveAs: true })

    // The failed OPFS write must not become the storage source: reopening reads the direct file.
    expect(saved).toMatchObject({ storage: 'handle', name: 'quota-copy.sqlite' })
    expect(saved.opfsId).toBeUndefined()
    expect(onWarning).toHaveBeenCalledWith(expect.stringMatching(/OPFS.*failed/i))
    driver.close()

    const reopened = await openRecentLocalSqliteFile(saved.id)
    expect(reopened.opfsId).toBeUndefined()
    expect(reopened.handle).toBe(handle)
    const next = new MemorySqliteDriver(reopened.file, reopened.name, { handle: reopened.handle })
    expect((await next.query('SELECT value FROM t')).rows).toEqual([['direct']])
    next.close()
  })

  it('writes a Save As handle directly and keeps dirty state when every target fails', async () => {
    const opened = await createLocalSqliteFile('source.sqlite')
    const onDirtyChange = vi.fn()
    const driver = new MemorySqliteDriver(undefined, opened.name, { opfsId: opened.opfsId, onDirtyChange })
    await driver.query('CREATE TABLE t (value TEXT)')
    await driver.query("INSERT INTO t VALUES ('copy')")

    const handle = mockHandle('copy.sqlite')
    const saved = await driver.save({ handle, saveAs: true })
    expect(saved).toMatchObject({ name: 'copy.sqlite', storage: 'handle' })
    expect(idb.values.size).toBe(1)
    expect((await (await handle.getFile()).arrayBuffer()).byteLength).toBeGreaterThan(16)
    expect(driver.isDirty()).toBe(false)

    const reopened = await openRecentLocalSqliteFile(saved.id)
    expect(reopened.handle).toBe(handle)
    const reopenedDriver = new MemorySqliteDriver(reopened.file, reopened.name, { handle: reopened.handle })
    expect((await reopenedDriver.query('SELECT value FROM t')).rows).toEqual([['copy']])
    reopenedDriver.close()

    await driver.query("INSERT INTO t VALUES ('unsaved')")
    const broken = mockHandle('broken.sqlite')
    vi.mocked(broken.createWritable).mockRejectedValue(new Error('disk denied'))
    vi.spyOn(navigator.storage, 'getDirectory').mockRejectedValue(new Error('OPFS denied'))
    await expect(driver.save({ handle: broken, saveAs: true })).rejects.toThrow(/could not be saved/i)
    expect(driver.isDirty()).toBe(true)
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    driver.close()
  })

  it('keeps dirty state when a mutation lands while a save snapshot is being written', async () => {
    const opened = await createLocalSqliteFile('concurrent.sqlite')
    const driver = new MemorySqliteDriver(undefined, opened.name, { opfsId: opened.opfsId })
    await driver.query('CREATE TABLE t (value TEXT)')
    await driver.query("INSERT INTO t VALUES ('snapshot')")

    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const handle = mockHandle('concurrent-copy.sqlite')
    const createWritable = vi.mocked(handle.createWritable)
    const originalCreateWritable = createWritable.getMockImplementation()!
    createWritable.mockImplementation(async () => {
      await gate
      return originalCreateWritable()
    })
    const saving = driver.save({ handle, saveAs: true })
    await vi.waitFor(() => expect(handle.createWritable).toHaveBeenCalled())
    await driver.query("INSERT INTO t VALUES ('after snapshot')")
    release()
    const result = await saving

    expect(result.dirty).toBe(true)
    expect(driver.isDirty()).toBe(true)
    driver.close()
  })

  it('announces an in-memory fallback when OPFS is unavailable', async () => {
    Reflect.deleteProperty(navigator, 'storage')
    const opened = await createLocalSqliteFile('offline.sqlite')
    expect(opened.file).toBeInstanceOf(File)
    expect(opened.recent).toBeUndefined()
    expect(opened.notice).toMatch(/OPFS.*unavailable.*download/i)

    const driver = new MemorySqliteDriver(opened.file, opened.name)
    await expect(driver.save()).rejects.toThrow(/OPFS.*unavailable/i)
    await driver.query('CREATE TABLE t (id INTEGER)')
    expect((await driver.exportFile()).byteLength).toBeGreaterThan(16)
    driver.close()
  })

  it('reuses one OPFS snapshot when the same file is opened twice', async () => {
    const opened = await createLocalSqliteFile('template.sqlite')
    const source = new MemorySqliteDriver(undefined, opened.name, { opfsId: opened.opfsId })
    await source.query('CREATE TABLE t (id INTEGER)')
    const bytes = await source.exportFile()
    source.close()

    const file = new File([new Uint8Array(bytes)], 'same.sqlite', { lastModified: 123456 })
    const first = await openLocalSqliteFile(file)
    const second = await openLocalSqliteFile(file)
    expect(second.opfsId).toBe(first.opfsId)
    expect(first.recent?.fingerprint).toBe(`same.sqlite:${bytes.byteLength}:123456`)
    const directory = await root.getDirectoryHandle('database-studio')
    expect(directory.files.has(`${first.opfsId}.sqlite`)).toBe(true)
    expect(listRecentLocalSqliteFiles().filter((entry) => entry.name === 'same.sqlite')).toHaveLength(1)
  })

  it('removes the previous OPFS snapshot after Save As', async () => {
    const opened = await createLocalSqliteFile('origin.sqlite')
    const driver = new MemorySqliteDriver(undefined, opened.name, { opfsId: opened.opfsId })
    await driver.query('CREATE TABLE t (v INTEGER)')
    const handle = mockHandle('copy.sqlite')
    const saved = await driver.save({ handle, saveAs: true })
    expect(saved.id).not.toBe(opened.opfsId)

    const directory = await root.getDirectoryHandle('database-studio')
    expect(directory.files.has(`${opened.opfsId}.sqlite`)).toBe(false)
    expect(directory.files.has(`${saved.id}.sqlite`)).toBe(true)
    expect(listRecentLocalSqliteFiles().map((entry) => entry.id)).toEqual([saved.id])
    driver.close()
  })

  it('reports browser storage usage and cleans unreferenced snapshots', async () => {
    const { opened, driver } = await createPersisted('kept.sqlite')
    await driver.query('CREATE TABLE t (id INTEGER)')
    await driver.save()
    driver.close()
    const directory = await root.getDirectoryHandle('database-studio')
    const orphan = await directory.getFileHandle('orphan-id.sqlite', { create: true })
    const writable = await orphan.createWritable()
    await writable.write(new Uint8Array([1, 2, 3, 4]))
    await writable.close()
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: {
        getDirectory: vi.fn(async () => root),
        estimate: vi.fn(async () => ({ usage: 5000, quota: 100000 })),
      },
    })

    const info = await getLocalSqliteStorageInfo()
    expect(info).toMatchObject({ usage: 5000, quota: 100000, snapshots: 2, orphanSnapshots: 1, orphanBytes: 4 })
    const cleaned = await cleanupLocalSqliteStorage()
    expect(cleaned).toEqual({ removed: 1, freedBytes: 4 })
    expect(directory.files.has('orphan-id.sqlite')).toBe(false)
    expect(directory.files.has(`${opened.recent!.id}.sqlite`)).toBe(true)
    expect((await getLocalSqliteStorageInfo()).orphanSnapshots).toBe(0)
  })

  it('fails a save with a clear error when browser storage quota is insufficient', async () => {
    const opened = await createLocalSqliteFile('quota-check.sqlite')
    const driver = new MemorySqliteDriver(undefined, opened.name, { opfsId: opened.opfsId })
    await driver.query('CREATE TABLE t (id INTEGER)')
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: {
        getDirectory: vi.fn(async () => root),
        estimate: vi.fn(async () => ({ usage: 95, quota: 100 })),
      },
    })
    await expect(driver.save()).rejects.toThrow(/could not be saved/i)
    expect(driver.isDirty()).toBe(true)
    driver.close()
  })
})
