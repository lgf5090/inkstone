// @vitest-environment node
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'
import { createToken } from '../src/worker/imgbed/tokens'
import { getSidebarData, getStats, insertFile, listFiles, setFileTags } from '../src/worker/imgbed/store'
import { imgbedManageRoutes } from '../src/worker/imgbed/manage'
import type { AppBindings } from '../src/worker/env'

function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const db = makeD1(sqlite)
  const env = testBindings(db)
  const app = new Hono<AppBindings>()
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/imgbed', imgbedManageRoutes)
  return { db, env, app }
}

async function seed(db: D1Database, id: string, fileType = 'image/png') {
  await insertFile(db, {
    id, objectKey: id, fileName: id.split('/').pop()!, fileType, sizeBytes: 1,
    width: null, height: null, uploadIp: null, uploadAddress: null,
    source: 'cfr2', channel: 'CloudflareR2', channelName: 'R2_env', channelId: 'env_cfr2_00000000000000000000',
    uploaderId: 'owner', createdAt: 1,
  })
}

describe('imgbed search and statistics', () => {
  it('does not treat underscore as a wildcard in recursive directory listings', async () => {
    const { db } = setup()
    await seed(db, 'my_photos/one.png')
    await seed(db, 'myXphotos/two.png')
    const result = await listFiles(db, { dir: 'my_photos/', recursive: true, count: 50 })
    expect(result.files.map((file) => file.id)).toEqual(['my_photos/one.png'])
  })

  it('returns the direct file count separately in recursive mode', async () => {
    const { db } = setup()
    await seed(db, 'root.png')
    await seed(db, 'a/b/child.png')
    const result = await listFiles(db, { dir: '', recursive: true, count: 50, skipDirectories: true })
    expect(result.files).toHaveLength(2)
    expect(result.directFileCount).toBe(1)
  })

  it('combines keywords with include and exclude tag syntax', async () => {
    const { db, env, app } = setup()
    await seed(db, 'report.png')
    await seed(db, 'other.png')
    await setFileTags(db, 'report.png', ['cat'])
    await setFileTags(db, 'other.png', ['dog'])
    const bearer = (await createToken(db, { name: 'list', scopes: ['list'], expiresAt: null, autoDelete: false, createdBy: 'owner' })).token
    const response = await app.request('/api/imgbed/manage/list?search=report%20%23cat%20-%23dog', { headers: { authorization: `Bearer ${bearer}` } }, env)
    const body = await response.json() as { files: { id: string }[] }
    expect(body.files.map((file) => file.id)).toEqual(['report.png'])
  })

  it('uses extension-aware categories in stats and sidebar counts', async () => {
    const { db } = setup()
    await seed(db, 'photo.png', 'application/pdf')
    const stats = await getStats(db)
    const sidebar = await getSidebarData(db)
    expect(stats.categoryStats.images).toBe(1)
    expect(sidebar.counts.images).toBe(1)
  })

  it('aggregates upload trends by local day, category and directory in SQL', async () => {
    const { db } = setup()
    const day = (date: string) => Date.parse(`${date}T00:00:00.000Z`)
    const add = (id: string, createdAt: number) => insertFile(db, {
      id, objectKey: id, fileName: id, fileType: 'image/png', sizeBytes: 10,
      width: null, height: null, uploadIp: null, uploadAddress: null,
      source: 'cfr2', channel: 'CloudflareR2', channelName: 'R2_env', channelId: 'env_cfr2_00000000000000000000',
      uploaderId: 'owner', createdAt,
    })
    await add('a.png', day('2026-01-01') + 1000)
    await add('b.png', day('2026-01-01') + 2000)
    await add('dir/c.png', day('2026-01-02') + 1000)
    await add('dir/d.png', day('2026-01-02') + 2000)
    const stats = await getStats(db, { startDate: '2026-01-01', endDate: '2026-01-02', timezoneOffset: 0 })
    expect(stats.uploadTrend.labels).toEqual(['2026-01-01', '2026-01-02'])
    expect(stats.uploadTrend.total).toEqual([2, 2])
    expect(stats.uploadTrend.groupBy.category.series.find((item) => item.name === 'images')?.data).toEqual([2, 2])
    expect(stats.uploadTrend.groupBy.directory.series.find((item) => item.name === 'dir/')?.data).toEqual([0, 2])
  })
})
