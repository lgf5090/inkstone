// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { SCRIPTSHUB_SCHEMA_STATEMENTS } from '../src/worker/scriptshub/schema'
import { validateAssetContent } from '../src/worker/scriptshub/assets'
import { ScriptsHubStore } from '../src/worker/scriptshub/store'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync
let store: ScriptsHubStore

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(SCRIPTSHUB_SCHEMA_STATEMENTS.join(';'))
  store = new ScriptsHubStore(makeD1(sqlite), 'user-a')
})

describe('ScriptsHub asset validation', () => {
  it('rejects mismatched magic bytes and invalid JSON', () => {
    expect(() => validateAssetContent('fake.png', 'image/png', new TextEncoder().encode('not a png'))).toThrow(/does not match/i)
    expect(() => validateAssetContent('fake.json', 'application/json', new TextEncoder().encode('{'))).toThrow(/JSON/i)
    expect(() => validateAssetContent('ok.json', 'application/json', new TextEncoder().encode('{"ok":true}'))).not.toThrow()
  })

  it('enforces the account byte quota in the same statement that inserts the asset', async () => {
    sqlite.prepare(`INSERT INTO scriptshub_assets (user_id, id, snippet_id, file_name, content_type, byte_size, r2_key, created_at)
      VALUES ('user-a', 'asset', 'snippet', 'big.bin', 'application/octet-stream', 99 * 1024 * 1024, 'key', 1)`).run()
    await expect(store.createAsset({
      snippetId: 'snippet', id: 'incoming', fileName: 'incoming.bin', contentType: 'application/octet-stream',
      byteSize: 2 * 1024 * 1024, r2Key: 'incoming-key',
    })).rejects.toThrow(/quota/i)
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_assets').get()).toEqual({ n: 1 })
  })

  it('does not let concurrent uploads both take the final count slot', async () => {
    const insert = sqlite.prepare(`INSERT INTO scriptshub_assets (user_id, id, snippet_id, file_name, content_type, byte_size, r2_key, created_at)
      VALUES ('user-a', ?, 'snippet', 'asset.txt', 'text/plain', 1, ?, 1)`)
    for (let index = 0; index < 99; index += 1) insert.run(`asset-${index}`, `key-${index}`)
    const input = (id: string) => ({
      snippetId: 'snippet', id, fileName: `${id}.txt`, contentType: 'text/plain', byteSize: 1, r2Key: `key-${id}`,
    })
    const results = await Promise.allSettled([store.createAsset(input('last-a')), store.createAsset(input('last-b'))])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_assets').get()).toEqual({ n: 100 })
  })

  it('lists assets with camelCase fields for the client', async () => {
    const insert = sqlite.prepare(`INSERT INTO scriptshub_assets (user_id, id, snippet_id, file_name, content_type, byte_size, r2_key, created_at)
      VALUES (?, ?, 'snippet-a', ?, 'text/plain', 2, ?, ?)`)
    insert.run('user-a', 'old', 'old.txt', 'key-old', 1)
    insert.run('user-a', 'new', 'new.txt', 'key-new', 2)
    insert.run('user-b', 'other', 'other.txt', 'key-other', 3)
    expect(await store.listAssets('snippet-a')).toEqual([
      { id: 'new', snippetId: 'snippet-a', fileName: 'new.txt', contentType: 'text/plain', byteSize: 2, createdAt: 2 },
      { id: 'old', snippetId: 'snippet-a', fileName: 'old.txt', contentType: 'text/plain', byteSize: 2, createdAt: 1 },
    ])
  })
})
