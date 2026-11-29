// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NAV_SCHEMA_STATEMENTS } from '../src/worker/nav/schema'
import { navIconRoutes } from '../src/worker/nav/icons'
import { navBackupRoutes } from '../src/worker/nav/backup'
import { errorResponse } from '../src/worker/lib/errors'
import type { AppBindings, Env } from '../src/worker/env'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'
import type { NavBackup } from '../src/shared/nav/model'
import type { NavIconsResponse } from '../src/shared/nav/api'

const A = 'user-a'
const B = 'user-b'
const app = new Hono<AppBindings>()
app.onError((error, context) => errorResponse(context, error))
app.use('*', async (c, next) => {
  const userId = c.req.header('x-test-user')
  if (userId) {
    c.set('userId', userId)
    c.set('user', { id: userId, username: userId, login: userId, name: userId, avatarUrl: '', role: 'member', createdAt: 0, settingsRaw: '{}' })
  }
  await next()
})
app.route('/api/nav', navIconRoutes)
app.route('/api/nav', navBackupRoutes)

let sqlite: DatabaseSync
let env: Env

async function call(user: string, method: string, path: string, body?: BodyInit, headers: Record<string, string> = {}): Promise<Response> {
  return app.fetch(new Request(`http://localhost${path}`, {
    method,
    headers: { 'x-test-user': user, ...(body instanceof FormData ? {} : { 'content-type': 'application/json' }), ...headers },
    body,
  }), env)
}

function pngBytes(): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(33)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  const view = new DataView(bytes.buffer)
  view.setUint32(8, 13)
  bytes.set([0x49, 0x48, 0x44, 0x52], 12)
  view.setUint32(16, 1)
  view.setUint32(20, 1)
  return bytes
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of NAV_SCHEMA_STATEMENTS) sqlite.exec(statement)
  sqlite.exec('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  sqlite.exec('CREATE TABLE IF NOT EXISTS login_attempts (key TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, last_fail_at INTEGER NOT NULL, locked_until INTEGER)')
  env = testBindings(makeD1(sqlite), { FILES: testR2Bucket() })
})

afterEach(() => sqlite.close())

describe('navigation backup icon payloads', () => {
  it('exports uploaded icon bytes in v2 and restores them for another account', async () => {
    const form = new FormData()
    form.set('file', new File([pngBytes()], 'icon.png', { type: 'image/png' }))
    const uploaded = await call(A, 'POST', '/api/nav/icons', form)
    expect(uploaded.status).toBe(200)
    const icon = (await uploaded.json() as NavIconsResponse).icon

    const backupResponse = await call(A, 'GET', '/api/nav/backup')
    expect(backupResponse.status).toBe(200)
    const backup = await backupResponse.json() as NavBackup
    expect(backup.version).toBe(2)
    expect(backup.icons).toEqual([{ id: icon.id, contentType: 'image/png', data: expect.any(String) }])

    const restored = await call(B, 'POST', '/api/nav/backup/restore', JSON.stringify(backup))
    expect(restored.status, await restored.clone().text()).toBe(200)
    const delivered = await call(B, 'GET', `/api/nav/icons/${icon.id}`)
    expect(delivered.status).toBe(200)
    expect(delivered.headers.get('content-type')).toBe('image/png')
    expect(new Uint8Array(await delivered.arrayBuffer())).toEqual(pngBytes())
  })
})
