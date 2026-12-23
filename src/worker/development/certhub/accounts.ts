import { createHash, createPublicKey } from 'node:crypto'
import type { Env } from '../../env'
import { decryptCerthubAccountKey, encryptCerthubAccountKey } from '../../lib/crypto'
import { ApiError } from '../../lib/errors'
import { newId } from '../../lib/id'
import type { CerthubCa, CerthubKeyAlgorithm } from '@shared/development/certhub/types'
import { directoryFor, eabFor } from './acme/directories'
import { buildAcmeClient, registerAccount, type AcmeBundle } from './acme/client'
import { parseAcmeFailure } from './acme/errors'
import { findAccount, findAccountForCa, insertAccount, updateAccount, type AccountRow } from './store'
import { generateKey } from './crypto/keys'
import { redactError } from './redact'

const EAB_REQUIRED: ReadonlySet<CerthubCa> = new Set(['google-trust', 'zerossl', 'sslcom'])
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const LAST_USED_TOUCH_INTERVAL_MS = 5 * 60_000

function assertSupportedEnvironment(ca: CerthubCa, environment: 'production' | 'staging'): void {
  if (ca === 'sslcom' && environment === 'staging') {
    throw ApiError.badRequest('SSL.com does not support the staging environment')
  }
}

export function acmeContactEmail(login: string): string {
  const value = login.trim()
  return EMAIL.test(value) ? value : ''
}

export function accountRegistrationApiError(error: unknown): ApiError {
  const failure = parseAcmeFailure(error)
  console.error('[certhub] account registration failed:', redactError(error))
  return new ApiError(502, 'acme_error', failure.detail || 'The certificate authority rejected the account registration')
}

export function keyFingerprint(privateKeyPem: string): string {
  const publicKey = createPublicKey(privateKeyPem)
  const der = publicKey.export({ type: 'spki', format: 'der' }) as Buffer
  return createHash('sha256').update(der).digest('hex')
}

export async function accountBundle(
  env: Env,
  account: AccountRow,
  keyAlgorithm: CerthubKeyAlgorithm,
  timeoutMs?: number,
): Promise<AcmeBundle> {
  const privateKey = await decryptCerthubAccountKey(env, account.id, account.key_ciphertext)
  if (!privateKey) throw new ApiError(503, 'vault_unavailable', 'The ACME account key could not be decrypted')
  return buildAcmeClient(env, account.ca, keyAlgorithm, privateKey, account.environment, account.account_url, timeoutMs)
}

export async function ensureAccount(
  env: Env,
  db: D1Database,
  userId: string,
  ca: CerthubCa,
  environment: 'production' | 'staging',
  keyAlgorithm: CerthubKeyAlgorithm,
  contactEmail: string,
  timeoutMs?: number,
): Promise<{ account: AccountRow; bundle: AcmeBundle }> {
  assertSupportedEnvironment(ca, environment)
  if (EAB_REQUIRED.has(ca) && !eabFor(env, ca)) {
    throw new ApiError(503, 'config_unavailable', `The deployment is missing the ${ca} external account binding`)
  }
  const contact = acmeContactEmail(contactEmail)
  const existing = await findAccountForCa(db, userId, ca, environment)
  if (existing) {
    const bundle = await accountBundle(env, existing, keyAlgorithm, timeoutMs)
    const at = Date.now()
    if (!existing.account_url) {
      const accountUrl = await registerAccount(bundle, contact)
      await updateAccount(db, userId, existing.id, { account_url: accountUrl, updated_at: at, last_used_at: at })
      existing.account_url = accountUrl
      existing.last_used_at = at
    } else if (!existing.last_used_at || at - existing.last_used_at >= LAST_USED_TOUCH_INTERVAL_MS) {
      await updateAccount(db, userId, existing.id, { last_used_at: at })
      existing.last_used_at = at
    }
    return { account: existing, bundle }
  }
  const privateKey = await generateKey('eccp256')
  const accountId = newId()
  const now = Date.now()
  const row: AccountRow = {
    user_id: userId,
    id: accountId,
    ca,
    environment,
    directory_url: directoryFor(ca, environment, keyAlgorithm, env.CERTHUB_ACME_DIRECTORY),
    account_url: '',
    key_ciphertext: await encryptCerthubAccountKey(env, accountId, privateKey),
    key_fingerprint: keyFingerprint(privateKey),
    contact_email: contact,
    status: 'active',
    last_error_code: null,
    last_error_message: null,
    last_used_at: now,
    created_at: now,
    updated_at: now,
  }
  await insertAccount(db, row)
  const bundle = buildAcmeClient(env, ca, keyAlgorithm, privateKey, environment, '', timeoutMs)
  try {
    const accountUrl = await registerAccount(bundle, contact)
    await updateAccount(db, userId, accountId, { account_url: accountUrl, updated_at: Date.now() })
    row.account_url = accountUrl
    return { account: row, bundle }
  } catch (error) {
    await updateAccount(db, userId, accountId, {
      status: 'error',
      last_error_code: 'account_registration_failed',
      last_error_message: error instanceof Error ? error.message.slice(0, 160) : 'account registration failed',
      updated_at: Date.now(),
    })
    throw error
  }
}

export async function importAccountKey(
  env: Env,
  db: D1Database,
  userId: string,
  ca: CerthubCa,
  environment: 'production' | 'staging',
  keyAlgorithm: CerthubKeyAlgorithm,
  keyPem: string,
  contactEmail: string,
): Promise<AccountRow> {
  try {
    createPublicKey(keyPem)
  } catch {
    throw ApiError.badRequest('The private key is not a valid PEM key')
  }
  assertSupportedEnvironment(ca, environment)
  if (EAB_REQUIRED.has(ca) && !eabFor(env, ca)) {
    throw new ApiError(503, 'config_unavailable', `The deployment is missing the ${ca} external account binding`)
  }
  const contact = acmeContactEmail(contactEmail)
  const accountId = newId()
  const now = Date.now()
  const row: AccountRow = {
    user_id: userId,
    id: accountId,
    ca,
    environment,
    directory_url: directoryFor(ca, environment, keyAlgorithm, env.CERTHUB_ACME_DIRECTORY),
    account_url: '',
    key_ciphertext: await encryptCerthubAccountKey(env, accountId, keyPem),
    key_fingerprint: keyFingerprint(keyPem),
    contact_email: contact,
    status: 'active',
    last_error_code: null,
    last_error_message: null,
    last_used_at: now,
    created_at: now,
    updated_at: now,
  }
  await insertAccount(db, row)
  const bundle = buildAcmeClient(env, ca, keyAlgorithm, keyPem, environment, '')
  try {
    const accountUrl = await registerAccount(bundle, contact)
    await updateAccount(db, userId, accountId, { account_url: accountUrl, updated_at: Date.now() })
    row.account_url = accountUrl
    return row
  } catch (error) {
    await updateAccount(db, userId, accountId, {
      status: 'error',
      last_error_code: 'account_registration_failed',
      last_error_message: error instanceof Error ? error.message.slice(0, 160) : 'account registration failed',
      updated_at: Date.now(),
    })
    throw error
  }
}

export async function rotateAccountKey(
  env: Env,
  db: D1Database,
  userId: string,
  accountId: string,
): Promise<AccountRow> {
  const account = await findAccount(db, userId, accountId)
  if (!account) throw ApiError.notFound('The ACME account was not found')
  const active = await db.prepare(`SELECT COUNT(*) AS c FROM development_certhub_orders
    WHERE user_id = ?1 AND account_id = ?2 AND deleted_at IS NULL
      AND status IN ('queued','creating_order','awaiting_dns','awaiting_http','validating','ready','finalizing','issued','revoking','expired')`)
    .bind(userId, accountId).first<{ c: number }>()
  if (Number(active?.c ?? 0) > 0) {
    throw new ApiError(409, 'conflict', 'Rotate the account only after its orders and certificates are finished')
  }
  const privateKey = await generateKey('eccp256')
  const bundle = buildAcmeClient(env, account.ca, 'eccp256', privateKey, account.environment, account.account_url)
  const accountUrl = await registerAccount(bundle, acmeContactEmail(account.contact_email))
  const keyCiphertext = await encryptCerthubAccountKey(env, accountId, privateKey)
  const fingerprint = keyFingerprint(privateKey)
  await updateAccount(db, userId, accountId, {
    account_url: accountUrl,
    key_ciphertext: keyCiphertext,
    key_fingerprint: fingerprint,
    status: 'active',
    last_error_code: null,
    last_error_message: null,
    updated_at: Date.now(),
  })
  return { ...account, account_url: accountUrl, key_ciphertext: keyCiphertext, key_fingerprint: fingerprint }
}
