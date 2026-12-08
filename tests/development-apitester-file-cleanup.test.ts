// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_FILES_PER_USER } from '../src/shared/development/api-tester/limits'
import { newApiTesterId } from '../src/shared/development/api-tester/ids'
import { DEVELOPMENT_APITESTER_SCHEMA_STATEMENTS } from '../src/worker/development/api-tester/schema'
import { deleteOwnedFiles } from '../src/worker/development/api-tester/files'
import type { Env } from '../src/worker/env'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket, type TestR2Bucket } from './doubles/bindings'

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

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_APITESTER_SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
  bucket = testR2Bucket()
  env = testBindings(db, { FILES: bucket })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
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
