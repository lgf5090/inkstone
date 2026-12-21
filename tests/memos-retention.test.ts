// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import {
  MEMO_CHANGE_RETENTION_SECONDS,
  MEMO_LINK_METADATA_RETENTION_SECONDS,
  pruneExpiredMemoOperationalData,
} from '../src/worker/memos/retention'
import { makeD1 } from './doubles/d1-sqlite'

function setup(): DatabaseSync {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(`
    CREATE TABLE memos_changes (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      memo_id TEXT,
      at INTEGER NOT NULL
    );
    CREATE TABLE memos_link_metadata (
      url_hash TEXT PRIMARY KEY,
      url TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      image TEXT NOT NULL DEFAULT '',
      fetched_at INTEGER NOT NULL
    );
  `)
  return sqlite
}

describe('memo operational retention', () => {
  it('prunes old changes and link previews while keeping fresh rows', async () => {
    const sqlite = setup()
    const now = 2_000_000_000
    sqlite.prepare('INSERT INTO memos_changes (user_id, kind, memo_id, at) VALUES (?, ?, ?, ?)')
      .run('user-1', 'create', 'old', now - MEMO_CHANGE_RETENTION_SECONDS - 1)
    sqlite.prepare('INSERT INTO memos_changes (user_id, kind, memo_id, at) VALUES (?, ?, ?, ?)')
      .run('user-1', 'create', 'fresh', now - MEMO_CHANGE_RETENTION_SECONDS)
    sqlite.prepare('INSERT INTO memos_link_metadata (url_hash, url, fetched_at) VALUES (?, ?, ?)')
      .run('old', 'https://old.example', now - MEMO_LINK_METADATA_RETENTION_SECONDS - 1)
    sqlite.prepare('INSERT INTO memos_link_metadata (url_hash, url, fetched_at) VALUES (?, ?, ?)')
      .run('fresh', 'https://fresh.example', now - MEMO_LINK_METADATA_RETENTION_SECONDS)

    const result = await pruneExpiredMemoOperationalData(makeD1(sqlite), now)
    expect(result).toEqual({ changes: 1, linkMetadata: 1 })
    const changes = sqlite.prepare('SELECT memo_id FROM memos_changes').all() as Array<{ memo_id: string }>
    expect(changes.map((row) => row.memo_id)).toEqual(['fresh'])
    const links = sqlite.prepare('SELECT url_hash FROM memos_link_metadata').all() as Array<{ url_hash: string }>
    expect(links.map((row) => row.url_hash)).toEqual(['fresh'])
  })
})