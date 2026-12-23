// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it } from 'vitest'
import type { AppBindings, Env } from '../src/worker/env'
import { initializeDatabase } from '../src/worker/db/schema'
import { toolsAddressPublicPageRoutes } from '../src/worker/routes/tools-address-public'
import { AddressStore } from '../src/worker/tools/address/store'
import { AddressShareStore, createShareSnapshot } from '../src/worker/tools/address/shares'
import { generateAddress } from '../src/shared/tools/address/engine/generate'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync
let env: Env
let app: Hono<AppBindings>
let store: AddressStore
let shareStore: AddressShareStore

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  const db = makeD1(sqlite)
  await initializeDatabase(testBindings(db))
  env = testBindings(db)
  app = new Hono<AppBindings>()
  app.route('/tools/address/s', toolsAddressPublicPageRoutes)
  store = new AddressStore(db, 'user-public')
  shareStore = new AddressShareStore(db, 'user-public')
})

async function seedShare() {
  const data = generateAddress({ country: 'us', displayMode: 'ui', seed: 'public-share', locale: 'en-US' })
  const record = await store.createRecord({ label: 'Shared', displayMode: 'ui', data })
  const created = await shareStore.createShare(record, 7)
  return { record, token: created.share.token }
}

describe('address public share page', () => {
  it('returns 404 for malformed or missing tokens with security headers', async () => {
    const malformed = await app.request('/tools/address/s/not-a-token', {}, env)
    expect(malformed.status).toBe(404)
    expect(malformed.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(malformed.headers.get('x-robots-tag')).toContain('noindex')

    const missing = await app.request(`/tools/address/s/${'a'.repeat(32)}`, {}, env)
    expect(missing.status).toBe(404)
  })

  it('renders an escaped share page with synthetic data notice and noindex', async () => {
    const { record, token } = await seedShare()
    const data = { ...record.data, fullAddress: '<script>alert(1)</script>', idNumber: 'SENSITIVE-ID-123' }
    const injectedRecord = await store.createRecord({ label: 'Injected', displayMode: 'ui', data })
    await store.updateRecord(injectedRecord.id, { note: 'safe' })
    const injected = await shareStore.createShare({ ...injectedRecord, data }, 7)
    const response = await app.request(`/tools/address/s/${injected.share.token}`, {
      headers: { 'Accept-Language': 'en-US' },
    }, env)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-security-policy')).toContain("script-src 'none'")
    expect(response.headers.get('x-robots-tag')).toContain('noindex')
    expect(response.headers.get('cache-control')).toBe('no-store')
    const html = await response.text()
    expect(html).toContain('Synthetic test data')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).not.toContain('SENSITIVE-ID-123')
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">')

    const snapshot = createShareSnapshot(record)
    expect(Object.prototype.hasOwnProperty.call(snapshot, 'idNumber')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(snapshot, 'cardCvv')).toBe(false)
  })

  it('serves traditional Chinese labels for zh-TW accept-language', async () => {
    const { token } = await seedShare()
    const response = await app.request(`/tools/address/s/${token}`, {
      headers: { 'Accept-Language': 'fr-FR,zh-TW;q=0.9' },
    }, env)
    const html = await response.text()
    expect(response.status).toBe(200)
    expect(html).toContain('lang="zh-Hant"')
    expect(html).toContain('合成測試資料')
    expect(html).toContain('地址分享')
  })

  it('hides revoked and expired shares', async () => {
    const first = await seedShare()
    const active = await app.request(`/tools/address/s/${first.token}`, {}, env)
    expect(active.status).toBe(200)
    await shareStore.revokeShare(first.token)
    const revoked = await app.request(`/tools/address/s/${first.token}`, {}, env)
    expect(revoked.status).toBe(404)

    const second = await seedShare()
    sqlite.prepare('UPDATE tools_address_t_shares SET expires_at = ? WHERE token = ?').run(0, second.token)
    const expired = await app.request(`/tools/address/s/${second.token}`, {}, env)
    expect(expired.status).toBe(404)
  })
})
