import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS } from '../src/worker/development/certhub/schema'
import { advanceOrder } from '../src/worker/development/certhub/state-machine'
import { cleanupOrderDnsRecords } from '../src/worker/development/certhub/state-machine-providers'
import { providerReferenced } from '../src/worker/development/certhub/store'
import { newId } from '../src/worker/lib/id'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync
let db: D1Database
const USER = 'user-order-expiry'
const now = Date.now()

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
})

afterEach(() => sqlite.close())

async function settings(notifyOnFailed = 0) {
  await db.prepare(`INSERT INTO development_certhub_settings (
    user_id, default_ca, default_key_algorithm, default_challenge_mode, default_auto_renew,
    renew_days_before, notify_on_issued, notify_on_failed, notify_on_expiring, notify_on_expired,
    max_active_certs, require_reauth_for_keys, created_at, updated_at
  ) VALUES (?1,'lets-encrypt','eccp256','dns-01',1,30,1,?2,1,1,50,1,?3,?3)`).bind(USER, notifyOnFailed, now).run()
}

async function insertOrder(status: string, overrides: { expiresAt?: number | null; acmeUrl?: string } = {}) {
  const id = newId()
  await db.prepare(`INSERT INTO development_certhub_orders (
    user_id, id, account_id, ca, environment, key_algorithm, status, subject_json, auto_renew,
    order_expires_at, acme_order_url, version, created_at, updated_at
  ) VALUES (?1,?2,'account-1','lets-encrypt','production','eccp256',?3,'{}',1,?4,?5,1,?6,?6)`)
    .bind(USER, id, status, overrides.expiresAt ?? null, overrides.acmeUrl ?? '', now).run()
  return id
}

async function insertDomain(orderId: string, overrides: { providerId?: string; recordId?: string } = {}) {
  const id = newId()
  await db.prepare(`INSERT INTO development_certhub_order_domains (
    user_id, id, order_id, name, wildcard, is_primary, challenge_mode, status,
    dns_record_name, dns_record_type, dns_record_value, dns_provider_id, dns_record_id, created_at, updated_at
  ) VALUES (?1,?2,?3,'example.com',0,1,'dns-01','prepared','_acme-challenge.example.com','TXT','value',?4,?5,?6,?6)`)
    .bind(USER, id, orderId, overrides.providerId ?? '', overrides.recordId ?? '', now).run()
  return id
}

describe('order expiry and DNS cleanup', () => {
  it('fails an active order whose ACME order has expired and clears its DNS pointers', async () => {
    await settings()
    const id = await insertOrder('awaiting_dns', { expiresAt: now - 1000, acmeUrl: 'https://ca.example/order/1' })
    const domainId = await insertDomain(id)
    const result = await advanceOrder({} as never, db, USER, id)
    expect(result.order.status).toBe('failed')
    expect(result.order.failure_code).toBe('acme_order_expired')
    const domain = sqlite.prepare(`SELECT dns_record_name, dns_record_id FROM development_certhub_order_domains WHERE id = ?`)
      .get(domainId) as { dns_record_name: string; dns_record_id: string }
    expect(domain.dns_record_name).toBe('')
    expect(domain.dns_record_id).toBe('')
  })

  it('clears DNS pointers after a cleanup attempt', async () => {
    const orderId = await insertOrder('awaiting_dns')
    const providerId = newId()
    await db.prepare(`INSERT INTO development_certhub_dns_providers (
      user_id, id, kind, label, zone_id, zone_name, account_email, credential_ciphertext, status, last_checked_at, created_at, updated_at
    ) VALUES (?1,?2,'cloudflare','CF','zone-1','example.com','','cipher','active',NULL,?3,?3)`)
      .bind(USER, providerId, now).run()
    const domainId = await insertDomain(orderId, { providerId, recordId: 'rec-1' })
    await cleanupOrderDnsRecords({} as never, db, USER, orderId)
    const row = sqlite.prepare(`SELECT dns_record_name, dns_record_id, dns_record_value FROM development_certhub_order_domains WHERE id = ?`)
      .get(domainId) as { dns_record_name: string; dns_record_id: string; dns_record_value: string }
    expect(row).toEqual({ dns_record_name: '', dns_record_id: '', dns_record_value: '' })
  })

  it('keeps providers referenced by issued certificates until the order is deleted', async () => {
    const orderId = await insertOrder('issued')
    const providerId = newId()
    await db.prepare(`INSERT INTO development_certhub_dns_providers (
      user_id, id, kind, label, zone_id, zone_name, account_email, credential_ciphertext, status, last_checked_at, created_at, updated_at
    ) VALUES (?1,?2,'cloudflare','CF','zone-1','example.com','','','active',NULL,?3,?3)`)
      .bind(USER, providerId, now).run()
    await insertDomain(orderId, { providerId })
    expect(await providerReferenced(db, USER, providerId)).toBe(true)
    await db.prepare(`UPDATE development_certhub_orders SET deleted_at = ?1 WHERE id = ?2`).bind(now, orderId).run()
    expect(await providerReferenced(db, USER, providerId)).toBe(false)
  })
})