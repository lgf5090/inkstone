import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS } from '../src/worker/development/certhub/schema'
import { createOrderForUser } from '../src/worker/development/certhub/orders'
import { newId } from '../src/worker/lib/id'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync
let db: D1Database
const USER = 'user-idempotency'
const now = Date.now()

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
})

afterEach(() => sqlite.close())

async function insertExisting(key: string, requestHash: string) {
  const id = newId()
  await db.prepare(`INSERT INTO development_certhub_orders (
    user_id, id, account_id, ca, environment, key_algorithm, status, subject_json, auto_renew,
    idempotency_key, request_hash, version, created_at, updated_at
  ) VALUES (?1,?2,'account-1','lets-encrypt','production','eccp256','queued','{}',1,?3,?4,1,?5,?5)`)
    .bind(USER, id, key, requestHash, now).run()
  return id
}

describe('order idempotency', () => {
  it('rejects reusing a key with a different payload', async () => {
    await insertExisting('key-1', 'hash-of-another-request')
    await expect(createOrderForUser(
      {} as never,
      db,
      USER,
      'user@example.com',
      { domains: [{ name: 'example.com', challengeMode: 'dns-01' }] },
      'user',
      'key-1',
      'production',
    )).rejects.toMatchObject({ status: 409 })
  })

  it('replays a legacy order without a stored request hash', async () => {
    const id = await insertExisting('key-legacy', '')
    const result = await createOrderForUser(
      {} as never,
      db,
      USER,
      'user@example.com',
      { domains: [{ name: 'example.com', challengeMode: 'dns-01' }] },
      'user',
      'key-legacy',
      'production',
    )
    expect(result.reused).toBe(true)
    expect(result.order.id).toBe(id)
  })
})