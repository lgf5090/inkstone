// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import type { Env } from '../src/worker/env'
import { deleteMemoObjects } from '../src/worker/memos/cleanup'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

function setup(): DatabaseSync {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(`
    CREATE TABLE attachment_cleanup (
      object_key TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `)
  return sqlite
}

describe('memo attachment object cleanup', () => {
  it('queues failed object deletes for the shared cleanup worker', async () => {
    const sqlite = setup()
    const r2 = testR2Bucket()
    r2.delete = async () => {
      throw new Error('r2 unavailable')
    }
    const env = testBindings(makeD1(sqlite), { FILES: r2 }) as unknown as Env
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await deleteMemoObjects(env, [
      { storage: 'r2', key: 'memos/user-1/a.png' },
      { storage: 'r2', key: 'memos/user-1/b.png' },
    ], 'user-1')

    const rows = sqlite
      .prepare('SELECT object_key, user_id FROM attachment_cleanup ORDER BY object_key')
      .all()
    expect(rows).toEqual([
      { object_key: 'r2:memos/user-1/a.png', user_id: 'user-1' },
      { object_key: 'r2:memos/user-1/b.png', user_id: 'user-1' },
    ])
    warn.mockRestore()
  })
})