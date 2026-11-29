// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearCategoryUnlocks, createCategoryUnlock, resolveUnlockedCategoryIds } from '../src/worker/nav/access'
import { NAV_SCHEMA_STATEMENTS } from '../src/worker/nav/schema'
import { SCHEMA_MIGRATIONS } from '../src/worker/db/schema'
import { sha256Hex } from '../src/worker/lib/encoding'
import { makeD1 } from './doubles/d1-sqlite'

const USER = 'user-a'
const CATEGORY = 'category-a'

let sqlite: DatabaseSync
let db: D1Database

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of NAV_SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite, { maxBoundParameters: 100, maxBatchStatements: 80 })
})

afterEach(() => {
  vi.restoreAllMocks()
  sqlite.close()
})

describe('per-category navigation unlock tokens', () => {
  it('keeps two tokens for one category valid', async () => {
    const first = await createCategoryUnlock(db, USER, CATEGORY)
    const second = await createCategoryUnlock(db, USER, CATEGORY)

    expect(first.token).not.toBe(second.token)
    expect(await resolveUnlockedCategoryIds(db, USER, [first.token])).toEqual(new Set([CATEGORY]))
    expect(await resolveUnlockedCategoryIds(db, USER, [second.token])).toEqual(new Set([CATEGORY]))
    expect(await resolveUnlockedCategoryIds(db, USER, [first.token, second.token])).toEqual(new Set([CATEGORY]))
  })

  it('evicts the oldest token when a category reaches twenty-one', async () => {
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const tokens: string[] = []
    for (let index = 0; index < 21; index += 1) {
      tokens.push((await createCategoryUnlock(db, USER, CATEGORY)).token)
      now += 1
    }

    const rows = sqlite.prepare(`SELECT token_hash FROM nav_category_unlocks
      WHERE user_id = ? AND category_id = ? ORDER BY created_at ASC, rowid ASC`).all(USER, CATEGORY) as Array<{ token_hash: string }>
    expect(rows.map((row) => row.token_hash)).toEqual(await Promise.all(tokens.slice(1).map(sha256Hex)))
    expect(await resolveUnlockedCategoryIds(db, USER, [tokens[0]!])).toEqual(new Set())
    expect(await resolveUnlockedCategoryIds(db, USER, [tokens[1]!, tokens[20]!])).toEqual(new Set([CATEGORY]))
  })

  it('does not resolve an expired token', async () => {
    const { token } = await createCategoryUnlock(db, USER, CATEGORY)
    sqlite.prepare('UPDATE nav_category_unlocks SET expires_at = ? WHERE user_id = ? AND category_id = ?')
      .run(Date.now() - 1, USER, CATEGORY)

    expect(await resolveUnlockedCategoryIds(db, USER, [token])).toEqual(new Set())
  })

  it('revokes every token for a cleared category without touching another category', async () => {
    const first = await createCategoryUnlock(db, USER, CATEGORY)
    const second = await createCategoryUnlock(db, USER, CATEGORY)
    const other = await createCategoryUnlock(db, USER, 'category-b')

    await clearCategoryUnlocks(db, USER, CATEGORY)

    expect(await resolveUnlockedCategoryIds(db, USER, [first.token, second.token])).toEqual(new Set())
    expect(await resolveUnlockedCategoryIds(db, USER, [other.token])).toEqual(new Set(['category-b']))
    expect((sqlite.prepare('SELECT COUNT(*) AS n FROM nav_category_unlocks WHERE user_id = ? AND category_id = ?')
      .get(USER, CATEGORY) as { n: number }).n).toBe(0)
  })
})

describe('navigation unlock schema migration 511', () => {
  it('rebuilds the primary key and indexes without losing rows, including on replay', () => {
    sqlite.exec('DROP TABLE nav_category_unlocks')
    sqlite.exec(`CREATE TABLE nav_category_unlocks (
      user_id TEXT NOT NULL,
      category_id TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, category_id)
    )`)
    const insert = sqlite.prepare(`INSERT INTO nav_category_unlocks (user_id, category_id, token_hash, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?)`)
    insert.run(USER, CATEGORY, 'hash-a', 2_000, 1_000)
    insert.run('user-b', CATEGORY, 'hash-b', 3_000, 1_500)
    const migration = SCHEMA_MIGRATIONS.find((candidate) => candidate.version === 511)
    expect(migration).toBeDefined()

    for (const statement of migration!.statements) sqlite.exec(statement)

    const primaryKey = sqlite.prepare(`SELECT name FROM pragma_table_info('nav_category_unlocks') WHERE pk > 0 ORDER BY pk`)
      .all() as Array<{ name: string }>
    expect(primaryKey.map((row) => row.name)).toEqual(['user_id', 'token_hash'])
    const expiryIndex = sqlite.prepare(`SELECT name FROM pragma_index_info('idx_nav_unlocks_expiry') ORDER BY seqno`)
      .all() as Array<{ name: string }>
    const categoryIndex = sqlite.prepare(`SELECT name FROM pragma_index_info('idx_nav_unlocks_category') ORDER BY seqno`)
      .all() as Array<{ name: string }>
    expect(expiryIndex.map((row) => row.name)).toEqual(['expires_at'])
    expect(categoryIndex.map((row) => row.name)).toEqual(['user_id', 'category_id', 'expires_at'])
    expect(sqlite.prepare(`SELECT user_id, category_id, token_hash, expires_at, created_at FROM nav_category_unlocks
      ORDER BY user_id, token_hash`).all()).toEqual([
      { user_id: USER, category_id: CATEGORY, token_hash: 'hash-a', expires_at: 2_000, created_at: 1_000 },
      { user_id: 'user-b', category_id: CATEGORY, token_hash: 'hash-b', expires_at: 3_000, created_at: 1_500 },
    ])

    insert.run(USER, CATEGORY, 'hash-c', 4_000, 2_000)
    const beforeReplay = sqlite.prepare('SELECT * FROM nav_category_unlocks ORDER BY user_id, token_hash').all()
    for (const statement of migration!.statements) sqlite.exec(statement)
    expect(sqlite.prepare('SELECT * FROM nav_category_unlocks ORDER BY user_id, token_hash').all()).toEqual(beforeReplay)
  })
})
