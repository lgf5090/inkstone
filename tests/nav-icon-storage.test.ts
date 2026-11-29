// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NAV_ICON_QUOTA, assertNavIconQuota, pruneOrphanIcons, retryNavIconDeletions } from '../src/worker/nav/icon-store'
import { NAV_SCHEMA_STATEMENTS } from '../src/worker/nav/schema'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'

const USER = 'user-a'
let sqlite: DatabaseSync
let env: ReturnType<typeof testBindings>
let r2: ReturnType<typeof testR2Bucket>

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of NAV_SCHEMA_STATEMENTS) sqlite.exec(statement)
  sqlite.exec('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  r2 = testR2Bucket()
  env = testBindings(makeD1(sqlite), { FILES: r2 })
})

afterEach(() => {
  vi.restoreAllMocks()
  sqlite.close()
})

describe('navigation icon quota and deletion outbox', () => {
  it('rejects an upload when the account already holds the icon count quota', async () => {
    const insert = sqlite.prepare(`INSERT INTO nav_icons
      (id, user_id, object_key, content_type, byte_size, width, height, source, source_url, created_at)
      VALUES (?, ?, ?, ?, ?, NULL, NULL, 'upload', NULL, ?)`)
    for (let index = 0; index < NAV_ICON_QUOTA.maxIcons; index += 1) {
      insert.run(String(index).padStart(26, '0'), USER, `nav/icons/${index}`, 'image/png', 1, 1)
    }
    await expect(assertNavIconQuota(env, USER, 1)).rejects.toMatchObject({ status: 413 })
  })

  it('removes metadata before queuing a failed object deletion and retries it later', async () => {
    await r2.put('nav/icons/old', new Uint8Array([1]))
    sqlite.prepare(`INSERT INTO nav_icons
      (id, user_id, object_key, content_type, byte_size, width, height, source, source_url, created_at)
      VALUES (?, ?, ?, ?, ?, NULL, NULL, 'upload', NULL, ?)`)
      .run('a'.repeat(26), USER, 'nav/icons/old', 'image/png', 1, 1)
    vi.spyOn(r2, 'delete').mockRejectedValueOnce(new Error('storage failed'))

    expect(await pruneOrphanIcons(env)).toBe(1)
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM nav_icons').get()).toEqual({ n: 0 })
    expect(sqlite.prepare('SELECT attempts FROM nav_icon_deletions').get()).toEqual({ attempts: 0 })
    expect(await r2.get('nav/icons/old')).not.toBeNull()

    expect(await retryNavIconDeletions(env)).toBe(1)
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM nav_icon_deletions').get()).toEqual({ n: 0 })
    expect(await r2.get('nav/icons/old')).toBeNull()
  })

  it('keeps a failed deletion in the outbox with an incremented attempt count', async () => {
    sqlite.prepare('INSERT INTO nav_icon_deletions (user_id, object_key, created_at, attempts) VALUES (?, ?, ?, ?)')
      .run(USER, 'nav/icons/missing', 1, 0)
    vi.spyOn(r2, 'delete').mockRejectedValueOnce(new Error('storage failed'))
    expect(await retryNavIconDeletions(env)).toBe(0)
    expect(sqlite.prepare('SELECT attempts FROM nav_icon_deletions').get()).toEqual({ attempts: 1 })
  })
})
