// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { DEVELOPMENT_GITHUB_EXTRA_MIGRATIONS, DEVELOPMENT_GITHUB_SCHEMA_STATEMENTS } from '../src/worker/development/github/schema'
import { listGistSummaries, searchGistIds } from '../src/worker/development/github/store'
import { makeD1 } from './doubles/d1-sqlite'

function insertGist(db: DatabaseSync, id: string, data: string, searchText: string): void {
  db.prepare(`INSERT INTO development_github_gists
    (user_id, id, description, url, data_json, search_text, tag_ids, pinned, favorited, notes, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run('user', id, '', '', data, searchText, '[]', 0, 0, '', 1, 1)
}

describe('GitHub gist scale probe', () => {
  it('keeps summaries small for 100 one-megabyte snapshots and searches 5000 rows through FTS', async () => {
    const sqlite = new DatabaseSync(':memory:')
    for (const statement of DEVELOPMENT_GITHUB_SCHEMA_STATEMENTS) sqlite.exec(statement)
    for (const statement of DEVELOPMENT_GITHUB_EXTRA_MIGRATIONS) sqlite.exec(statement)
    const db = makeD1(sqlite)
    const content = 'x'.repeat(1024 * 1024 - 100)
    const data = JSON.stringify({ files: [{ filename: 'big.txt', language: 'Text', content, size: content.length }] })
    for (let index = 0; index < 100; index += 1) insertGist(sqlite, `big-${index}`, data, content)
    const summaries = await listGistSummaries(db, 'user', 200)
    expect(summaries).toHaveLength(100)
    expect(summaries.every((gist) => gist.data.files[0]?.content === '' && gist.data.files[0]?.preview?.length === 200)).toBe(true)
    expect(JSON.stringify(summaries).length).toBeLessThan(2 * 1024 * 1024)
    sqlite.exec('DELETE FROM development_github_gists')
    for (let index = 0; index < 5000; index += 1) {
      const data = JSON.stringify({ files: [{ filename: 'small.txt', language: 'Text', content: 'common', size: 6 }] })
      insertGist(sqlite, `small-${index}`, data, index === 4999 ? 'common uniqueneedle' : 'common')
    }
    const started = Date.now()
    const ids = await searchGistIds(db, 'user', 'uniqueneedle')
    expect(ids).toEqual(['small-4999'])
    console.log(`gist-scale-probe: 100x1MiB summary=${JSON.stringify(summaries).length} bytes, 5000-row FTS=${Date.now() - started}ms`)
    sqlite.close()
  })
})
