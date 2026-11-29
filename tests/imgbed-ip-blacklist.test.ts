// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { hashPassword } from '../src/worker/lib/password'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'
import { blockIp, createToken, isIpBlocked, normalizeBlockedIp, unblockIp } from '../src/worker/imgbed/tokens'
import { imgbedUploadRoutes } from '../src/worker/imgbed/upload-routes'
import { imgbedDavRoutes } from '../src/worker/imgbed/dav'
import { imgbedManageRoutes } from '../src/worker/imgbed/manage'
import { insertFile, saveSettingsGroup } from '../src/worker/imgbed/store'
import type { AppBindings } from '../src/worker/env'

function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const db = makeD1(sqlite)
  const env = testBindings(db, { TRUSTED_PROXY_CIDRS: '127.0.0.1' })
  const app = new Hono<AppBindings>()
  app.use('*', async (c, next) => {
    if (c.req.header('x-test-user') === 'owner') c.set('user', { id: 'owner', username: 'owner', name: 'owner', avatarUrl: '', login: 'owner', role: 'owner', createdAt: 1, settingsRaw: '' })
    await next()
  })
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/imgbed', imgbedUploadRoutes)
  app.route('/imgbed/dav', imgbedDavRoutes)
  app.route('/api/imgbed', imgbedManageRoutes)
  return { db, env, app }
}

async function uploadToken(db: D1Database): Promise<string> {
  return (await createToken(db, { name: 'upload', scopes: ['upload'], expiresAt: null, autoDelete: false, createdBy: 'owner' })).token
}

describe('imgbed IP blacklist parsing', () => {
  it('normalises exact IPv4/IPv6 addresses and CIDR network addresses', () => {
    expect(normalizeBlockedIp('203.000.113.005')).toBe('203.0.113.5')
    expect(normalizeBlockedIp('203.0.113.99/24')).toBe('203.0.113.0/24')
    expect(normalizeBlockedIp('2001:0DB8:0:0:0:0:0:1')).toBe('2001:db8::1')
    expect(normalizeBlockedIp('2001:db8:abcd:1234::1/64')).toBe('2001:db8:abcd:1234::/64')
    expect(normalizeBlockedIp('::/0')).toBe('::/0')
    expect(normalizeBlockedIp('0.0.0.0/0')).toBe('0.0.0.0/0')
  })

  it('rejects malformed addresses, prefixes and mixed families', () => {
    for (const value of ['', 'local', '999.1.1.1', '203.0.113.1/33', '2001:db8::1/129', '2001:db8::1/-1', '203.0.113.1/24/1']) {
      expect(() => normalizeBlockedIp(value)).toThrow()
    }
  })

  it('matches exact addresses and IPv4/IPv6 CIDRs without crossing families', async () => {
    const { db } = setup()
    await blockIp(db, '198.51.100.7')
    await blockIp(db, '203.0.113.99/24')
    await blockIp(db, '2001:db8:1::9/48')
    expect(await isIpBlocked(db, '198.51.100.7')).toBe(true)
    expect(await isIpBlocked(db, '198.51.100.8')).toBe(false)
    expect(await isIpBlocked(db, '203.0.113.255')).toBe(true)
    expect(await isIpBlocked(db, '203.0.114.0')).toBe(false)
    expect(await isIpBlocked(db, '2001:db8:1:ffff::1')).toBe(true)
    expect(await isIpBlocked(db, '2001:db8:2::1')).toBe(false)
    expect(await isIpBlocked(db, '::ffff:203.0.113.7')).toBe(false)
    expect(await isIpBlocked(db, null)).toBe(false)
    await unblockIp(db, '203.0.113.0/24')
    expect(await isIpBlocked(db, '203.0.113.7')).toBe(false)
  })
})

describe('imgbed IP blacklist enforcement', () => {
  it('blocks single, multipart and fetch-url requests from a CIDR', async () => {
    const { db, env, app } = setup()
    await blockIp(db, '203.0.113.0/24')
    const bearer = await uploadToken(db)
    const headers = { authorization: `Bearer ${bearer}`, 'x-forwarded-for': '203.0.113.42' }
    const form = new FormData()
    form.append('file', new File([new TextEncoder().encode('hello')], 'hello.png', { type: 'image/png' }))
    const requests: [string, string, RequestInit][] = [
      ['/api/imgbed/upload', 'POST', { headers, body: form }],
      ['/api/imgbed/uploads/init', 'POST', { headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ fileName: 'large.png', fileType: 'image/png', size: 1024, channel: 'cfr2' }) }],
      ['/api/imgbed/uploads/missing/parts/0', 'PUT', { headers, body: new TextEncoder().encode('part') }],
      ['/api/imgbed/uploads/missing/complete', 'POST', { headers }],
      ['/api/imgbed/uploads/missing', 'DELETE', { headers }],
      ['/api/imgbed/fetch-url', 'POST', { headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ url: 'https://example.com/image.png' }) }],
    ]
    for (const [path, method, init] of requests) {
      expect((await app.request(path, { method, ...init }, env)).status, path).toBe(403)
    }
  })

  it('blocks WebDAV reads and writes for an exact IPv6 address', async () => {
    const { db, env, app } = setup()
    await blockIp(db, '2001:db8::7')
    await saveSettingsGroup(db, 'others', {
      webDAV: { enabled: true, username: 'dav', passwordHash: await hashPassword('secret'), uploadChannel: '', channelName: '' },
    })
    const headers = { authorization: `Basic ${btoa('dav:secret')}`, 'x-forwarded-for': '2001:db8::7' }
    expect((await app.request('/imgbed/dav/', { headers }, env)).status).toBe(403)
    expect((await app.request('/imgbed/dav/file.txt', { method: 'PUT', headers, body: 'blocked' }, env)).status).toBe(403)
  })

  it('accepts CIDR entries through management and marks covered customers blocked', async () => {
    const { db, env, app } = setup()
    const headers = { 'x-test-user': 'owner' }
    const invalid = await app.request('/api/imgbed/manage/customers/blocked-ips', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ ip: 'not-an-ip' }),
    }, env)
    expect(invalid.status).toBe(400)
    const added = await app.request('/api/imgbed/manage/customers/blocked-ips', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ ip: '203.0.113.99/24' }),
    }, env)
    expect(added.status).toBe(200)
    await insertFile(db, {
      id: 'photo.png', objectKey: 'photo.png', fileName: 'photo.png', fileType: 'image/png', sizeBytes: 1,
      width: null, height: null, uploadIp: '203.0.113.42', uploadAddress: null,
      source: 'cfr2', channel: 'CloudflareR2', channelName: 'R2', channelId: 'r2', uploaderId: null, createdAt: 1,
    })
    const response = await app.request('/api/imgbed/manage/customers', { headers }, env)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      blocked: ['203.0.113.0/24'],
      customers: [{ ip: '203.0.113.42', blocked: true }],
    })
  })
})
