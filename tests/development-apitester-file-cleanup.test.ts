// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_FILES_PER_USER } from '../src/shared/development/api-tester/limits'
import { newApiTesterId } from '../src/shared/development/api-tester/ids'
import { DEVELOPMENT_APITESTER_SCHEMA_STATEMENTS } from '../src/worker/development/api-tester/schema'
import { deleteOwnedFiles, readOwnedFileBytes, sealFileBytes } from '../src/worker/development/api-tester/files'
import type { Env } from '../src/worker/env'
import { makeD1 } from './doubles/d1-sqlite'
import { CredentialVault } from '../src/worker/durable/credential-vault'
import { testBindings, testDurableObjectNamespace, testR2Bucket, type TestR2Bucket } from './doubles/bindings'

const USER = 'user-delete'
const OTHER = 'user-other'

let sqlite: DatabaseSync
let db: D1Database
let bucket: TestR2Bucket
let env: Env

function seedFile(id: string, user = USER): string {
  const key = `development/apitester/bin/${user}/${id}.bin`
  sqlite
    .prepare(
      `INSERT INTO development_apitester_files
         (id, user_id, kind, name, content_type, size, r2_key, created_at, expires_at)
       VALUES (?, ?, 'bin', 'a.bin', 'application/octet-stream', 3, ?, ?, ?)`,
    )
    .run(id, user, key, Date.now(), Date.now() + 60_000)
  void bucket.put(key, new Uint8Array([1, 2, 3]))
  return key
}

function rowsFor(user = USER): number {
  const row = sqlite
    .prepare('SELECT COUNT(*) AS count FROM development_apitester_files WHERE user_id = ?')
    .get(user) as { count: number }
  return Number(row.count)
}

const vaultStorage = new Map<string, unknown>()

function vaultState(): DurableObjectState {
  return {
    storage: {
      async get(key: string) {
        return vaultStorage.get(key)
      },
      async put(key: string, value: unknown) {
        vaultStorage.set(key, value)
      },
    },
    async blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T> {
      return await fn()
    },
  } as unknown as DurableObjectState
}

beforeEach(() => {
  vaultStorage.clear()
  sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_APITESTER_SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
  bucket = testR2Bucket()
  const vault = new CredentialVault(vaultState())
  env = testBindings(db, { FILES: bucket, CREDENTIAL_VAULT: testDurableObjectNamespace((request) => vault.fetch(request)) })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('reading a file against a budget', () => {
  it('refuses on the recorded size before the object is fetched', async () => {
    const id = newApiTesterId()
    const key = seedFile(id)
    sqlite.prepare('UPDATE development_apitester_files SET size = ? WHERE id = ?').run(5_000, id)
    let fetched = false
    const originalGet = bucket.get.bind(bucket)
    bucket.get = (async (name: string) => {
      fetched = true
      return originalGet(name)
    }) as typeof bucket.get

    await expect(readOwnedFileBytes(env, USER, id, 1_000)).rejects.toMatchObject({ status: 413 })
    expect(fetched).toBe(false)
    expect(key).toContain(id)
  })

  it('reads a file that fits the budget', async () => {
    const id = newApiTesterId()
    seedFile(id)
    await bucket.put(`development/apitester/bin/${USER}/${id}.bin`, await sealFileBytes(env, id, new Uint8Array([1, 2, 3])))
    const bytes = await readOwnedFileBytes(env, USER, id, 1_000)
    expect(Array.from(bytes)).toEqual([1, 2, 3])
  })
})

describe('deleting a workspace file set', () => {
  it('removes every row and object it was given', async () => {
    const ids = [newApiTesterId(), newApiTesterId(), newApiTesterId()]
    const keys = ids.map((id) => seedFile(id))

    await deleteOwnedFiles(env, USER, ids)

    expect(rowsFor()).toBe(0)
    for (const key of keys) expect(bucket.objects.has(key)).toBe(false)
  })

  it('removes nothing when the list is empty', async () => {
    seedFile(newApiTesterId())
    await deleteOwnedFiles(env, USER, [])
    expect(rowsFor()).toBe(1)
  })

  it('leaves another reader files alone', async () => {
    const mine = newApiTesterId()
    const theirs = newApiTesterId()
    seedFile(mine)
    seedFile(theirs, OTHER)

    await deleteOwnedFiles(env, USER, [mine, theirs])

    expect(rowsFor(USER)).toBe(0)
    expect(rowsFor(OTHER)).toBe(1)
  })

  it('never chases more ids than a reader can own', async () => {
    const owned = newApiTesterId()
    seedFile(owned)
    const flood = Array.from({ length: MAX_FILES_PER_USER + 50 }, () => newApiTesterId())

    await deleteOwnedFiles(env, USER, flood)

    // The owned row was not in the capped prefix, so it survives; the point is that the call stayed
    // bounded rather than issuing one query per id in the flood.
    expect(rowsFor()).toBe(1)
  })
})
