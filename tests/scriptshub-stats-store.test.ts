// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SCRIPTSHUB_SCHEMA_STATEMENTS } from '../src/worker/scriptshub/schema'
import { ScriptsHubStore } from '../src/worker/scriptshub/store'
import { makeD1 } from './doubles/d1-sqlite'

const NOW = Date.parse('2026-11-29T12:00:00Z')
const ME = 'user-a'

let sqlite: DatabaseSync
let store: ScriptsHubStore

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(SCRIPTSHUB_SCHEMA_STATEMENTS.join(';'))
  store = new ScriptsHubStore(makeD1(sqlite), ME)
})

afterEach(() => {
  vi.restoreAllMocks()
})

function copyEvent(id: string, at: number) {
  sqlite.prepare(`INSERT INTO scriptshub_copy_events (user_id, id, snippet_id, file_id, surface, at) VALUES (?, ?, ?, NULL, 'app', ?)`)
    .run(ME, id, 'snippet', at)
}

function downloadEvent(id: string, at: number, visitor: string) {
  sqlite.prepare(`INSERT INTO scriptshub_events (user_id, id, snippet_id, kind, status, at, visitor_fp) VALUES (?, ?, 'snippet', 'download', 200, ?, ?)`)
    .run(ME, id, Math.floor(at / 1000), visitor)
}

describe('ScriptsHub statistics', () => {
  it('applies the selected range to copy events stored in milliseconds', async () => {
    sqlite.prepare(`INSERT INTO scriptshub_snippets (user_id, id, title, created_at, updated_at) VALUES (?, 'snippet', 'Snippet', ?, ?)`)
      .run(ME, NOW, NOW)
    copyEvent('recent', NOW - 24 * 60 * 60 * 1000)
    copyEvent('old', NOW - 10 * 24 * 60 * 60 * 1000)

    const stats = await store.stats('7d')
    expect(stats.snippets.hotCopies).toEqual([{ id: 'snippet', title: 'Snippet', copies: 1 }])
  })

  it('buckets days in the requested timezone and counts a visitor once across the range', async () => {
    downloadEvent('before-midnight', Date.parse('2026-11-28T00:30:00Z'), 'same-visitor')
    downloadEvent('after-midnight', Date.parse('2026-11-28T16:30:00Z'), 'same-visitor')

    const stats = await store.stats('7d', 'Asia/Shanghai')
    expect(stats.timeZone).toBe('Asia/Shanghai')
    expect(stats.distribution.uniqueVisitors).toBe(1)
    expect(stats.distribution.daily).toEqual([
      { day: '2026-11-28', downloads: 1, visitors: 1, failures: 0 },
      { day: '2026-11-29', downloads: 1, visitors: 1, failures: 0 },
    ])
  })
})
