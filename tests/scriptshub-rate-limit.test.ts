// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { consumeScriptsHubRateLimit } from '../src/worker/scriptshub/rate-limit'
import { pruneScriptsHubAnalytics } from '../src/worker/scriptshub/maintenance'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(`
    CREATE TABLE scriptshub_rate_limits (
      user_id TEXT NOT NULL,
      scope TEXT NOT NULL,
      window_start INTEGER NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, scope, window_start)
    );
    CREATE TABLE scriptshub_events (
      user_id TEXT NOT NULL,
      id TEXT NOT NULL,
      at INTEGER NOT NULL,
      PRIMARY KEY (user_id, id)
    );
  `)
})

describe('ScriptsHub public rate limiting', () => {
  it('allows exactly the configured budget under concurrent calls', async () => {
    const db = makeD1(sqlite)
    const results = await Promise.all(Array.from({ length: 130 }, () => consumeScriptsHubRateLimit(db, 'user-a', 'visitor', 1_800_000_000_000)))
    expect(results.filter((result) => result.allowed)).toHaveLength(120)
    expect(results.filter((result) => !result.allowed)).toHaveLength(10)
    expect(results.at(-1)?.retryAfter).toBeGreaterThan(0)
  })

  it('prunes expired events and old rate-limit windows', async () => {
    const now = 1_800_000_000_000
    sqlite.prepare('INSERT INTO scriptshub_events (user_id, id, at) VALUES (?, ?, ?)').run('user-a', 'old', Math.floor(now / 1000) - 400 * 86400)
    sqlite.prepare('INSERT INTO scriptshub_events (user_id, id, at) VALUES (?, ?, ?)').run('user-a', 'new', Math.floor(now / 1000))
    sqlite.prepare('INSERT INTO scriptshub_rate_limits (user_id, scope, window_start, count) VALUES (?, ?, ?, ?)').run('user-a', 'visitor', Math.floor(now / 1000) - 7200, 5)
    const removed = await pruneScriptsHubAnalytics(makeD1(sqlite), now)
    expect(removed).toBe(2)
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_events').get()).toEqual({ n: 1 })
  })
})
