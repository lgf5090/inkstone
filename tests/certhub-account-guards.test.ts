import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS } from '../src/worker/development/certhub/schema'
import { directoryFor } from '../src/worker/development/certhub/acme/directories'
import { ensureAccount, rotateAccountKey } from '../src/worker/development/certhub/accounts'
import { newId } from '../src/worker/lib/id'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync
let db: D1Database
const USER = 'user-account-guards'
const now = Date.now()

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
})

afterEach(() => sqlite.close())

async function insertAccount(ca = 'lets-encrypt', environment = 'production') {
  const id = newId()
  await db.prepare(`INSERT INTO development_certhub_accounts (
    user_id, id, ca, environment, directory_url, account_url, key_ciphertext, key_fingerprint,
    contact_email, status, last_used_at, created_at, updated_at
  ) VALUES (?1,?2,?3,?4,'https://example.invalid/directory','https://example.invalid/acct','cipher','fp',
    'a@example.com','active',?5,?5,?5)`)
    .bind(USER, id, ca, environment, now).run()
  return id
}

async function insertOrder(accountId: string, status: string) {
  await db.prepare(`INSERT INTO development_certhub_orders (
    user_id, id, account_id, ca, environment, key_algorithm, status, subject_json, auto_renew,
    version, created_at, updated_at
  ) VALUES (?1,?2,?3,'lets-encrypt','production','eccp256',?4,'{}',1,1,?5,?5)`)
    .bind(USER, newId(), accountId, status, now).run()
}

describe('ACME account guards', () => {
  it('rejects SSL.com staging instead of silently using production', () => {
    expect(() => directoryFor('sslcom', 'staging', 'eccp256')).toThrow(/ca_staging_unsupported:sslcom/)
    expect(directoryFor('sslcom', 'production', 'eccp256')).toBe('https://acme.ssl.com/sslcom-dv-ecc')
    expect(directoryFor('lets-encrypt', 'staging', 'eccp256')).toContain('staging')
  })

  it('refuses to create or import SSL.com staging accounts', async () => {
    await expect(ensureAccount({} as never, db, USER, 'sslcom', 'staging', 'eccp256', '')).rejects.toMatchObject({
      status: 400,
    })
  })

  it('blocks account key rotation while an order is in flight', async () => {
    const accountId = await insertAccount()
    await insertOrder(accountId, 'validating')
    await expect(rotateAccountKey({} as never, db, USER, accountId)).rejects.toMatchObject({ status: 409 })
  })
})