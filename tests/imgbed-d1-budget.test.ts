// @vitest-environment node
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'
import { createToken } from '../src/worker/imgbed/tokens'
import { imgbedManageRoutes } from '../src/worker/imgbed/manage'
import { listFiles, listFilesForBackup } from '../src/worker/imgbed/store'
import type { AppBindings } from '../src/worker/env'

function setup(count: number) {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const insert = sqlite.prepare(`INSERT INTO imgbed_files
    (id, object_key, file_name, file_type, file_size_bytes, source, external_link, channel, channel_name, channel_id, uploader_id, created_at, updated_at)
    VALUES (?, '', ?, 'image/png', 0, 'external', 'https://example.com/x.png', 'External', 'External', 'external', 'owner', ?, ?)`)
  sqlite.exec('BEGIN')
  for (let index = 0; index < count; index++) insert.run(`file-${String(index).padStart(4, '0')}.png`, `file-${index}.png`, index, index)
  sqlite.exec('COMMIT')
  const db = makeD1(sqlite)
  const env = testBindings(db)
  const app = new Hono<AppBindings>()
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/imgbed', imgbedManageRoutes)
  return { sqlite, db, env, app }
}

describe('imgbed D1 query budget', () => {
  it('soft deletes 1000 files within the Free plan query budget', async () => {
    const { db, env, app } = setup(1000)
    const bearer = (await createToken(db, { name: 'delete', scopes: ['delete'], expiresAt: null, autoDelete: false, createdBy: 'owner' })).token
    let queries = 0
    const prepare = db.prepare.bind(db)
    db.prepare = ((query: string) => { queries += 1; return prepare(query) }) as typeof db.prepare
    const ids = Array.from({ length: 1000 }, (_, index) => `file-${String(index).padStart(4, '0')}.png`)
    const response = await app.request('/api/imgbed/manage/files/delete', {
      method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ids }),
    }, env)
    expect(response.status).toBe(200)
    expect(queries).toBeLessThanOrEqual(50)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM imgbed_files WHERE deleted_at IS NULL').first<{ n: number }>()).toEqual({ n: 0 })
    expect(await db.prepare('SELECT COUNT(*) AS n FROM imgbed_files WHERE deleted_at IS NOT NULL').first<{ n: number }>()).toEqual({ n: 1000 })
  })

  it('paginates the default library order by keyset without duplicates', async () => {
    const { db } = setup(5)
    const first = await listFiles(db, { dir: '', count: 2, recursive: true, skipDirectories: true, sort: 'time', sortOrder: 'desc' })
    const last = first.files.at(-1)!
    const second = await listFiles(db, {
      dir: '', count: 2, recursive: true, skipDirectories: true, sort: 'time', sortOrder: 'desc',
      afterCreatedAt: last.createdAt, afterId: last.id, afterPinned: last.pinned,
    })
    expect(first.files.map((file) => file.id)).toEqual(['file-0004.png', 'file-0003.png'])
    expect(second.files.map((file) => file.id)).toEqual(['file-0002.png', 'file-0001.png'])
  })

  it('walks backup pages by keyset without gaps or duplicates', async () => {
    const { db } = setup(1200)
    const ids: string[] = []
    let after: { createdAt: number; id: string } | null = null
    while (true) {
      const page = await listFilesForBackup(db, after, 500)
      ids.push(...page.map((file) => file.id))
      if (page.length < 500) break
      const last = page[page.length - 1]!
      after = { createdAt: last.createdAt, id: last.id }
    }
    expect(ids).toHaveLength(1200)
    expect(new Set(ids).size).toBe(1200)
    expect(ids[0]).toBe('file-1199.png')
    expect(ids.at(-1)).toBe('file-0000.png')
  })
})
