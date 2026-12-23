import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS } from '../src/worker/development/certhub/schema'
import { findOrder, listOrders, updateOrder } from '../src/worker/development/certhub/store'
import { newId } from '../src/worker/lib/id'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync
let db: D1Database
const USER = 'user-order-meta'
const now = Date.now()

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
})

afterEach(() => sqlite.close())

async function insertOrder(id: string, tagsJson: string, source: string, note = '') {
  await db.prepare(`INSERT INTO development_certhub_orders (
    user_id, id, account_id, ca, environment, key_algorithm, status, subject_json, auto_renew,
    tags_json, note, source, version, created_at, updated_at
  ) VALUES (?1,?2,'account-1','lets-encrypt','production','eccp256','queued','{}',1,?3,?4,?5,1,?6,?6)`)
    .bind(USER, id, tagsJson, note, source, now).run()
}

describe('order metadata', () => {
  it('filters orders by case-insensitive tag and source', async () => {
    const webId = newId()
    const apiId = newId()
    await insertOrder(webId, '["Prod","edge"]', 'web')
    await insertOrder(apiId, '["dev"]', 'api')
    const byTag = await listOrders(db, USER, { tag: 'pRoD', limit: 30 })
    expect(byTag.items.map((item) => item.id)).toEqual([webId])
    expect(byTag.items[0]?.tags).toEqual(['Prod', 'edge'])
    const bySource = await listOrders(db, USER, { source: 'api', limit: 30 })
    expect(bySource.items.map((item) => item.id)).toEqual([apiId])
    expect(bySource.items[0]?.source).toBe('api')
  })

  it('updates tags and note and tolerates corrupt stored tags', async () => {
    const id = newId()
    await insertOrder(id, 'not-json', 'web')
    const before = await findOrder(db, USER, id)
    expect(before?.tags_json).toBe('not-json')
    await updateOrder(db, USER, id, { tags_json: JSON.stringify(['renewal']), note: 'owner: ops', updated_at: now + 1 })
    const after = await findOrder(db, USER, id)
    expect(after?.tags_json).toBe('["renewal"]')
    expect(after?.note).toBe('owner: ops')
    const listed = await listOrders(db, USER, { tag: 'RENEWAL', limit: 30 })
    expect(listed.items[0]?.note).toBe('owner: ops')
  })
})