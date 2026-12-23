import { createPrivateKey } from 'node:crypto'
import type { Env } from '../../env'
import { encryptCerthubOrderKey } from '../../lib/crypto'
import { ApiError } from '../../lib/errors'
import { newId } from '../../lib/id'
import { sha256Hex } from '../../lib/encoding'
import { CERTHUB_LIMITS } from '@shared/development/certhub/limits'
import { normalizeOrderTags } from '@shared/development/certhub/validation'
import type { CerthubCa, CerthubKeyAlgorithm, CerthubOrderView } from '@shared/development/certhub/types'
import { keyFingerprint } from './accounts'
import { parseCertificate, validateIssuedCertificate } from './crypto/keys'
import { splitCertificateChain } from './crypto/pem'
import { assertCanCreateOrder } from './quota'
import { appendEvent, insertOrder, listDomains, orderWithDomains } from './store'
import { certhubObjectKey, deleteCerthubObjects, putCerthubText } from './storage'

export interface ImportCertificateInput {
  certPem: string
  keyPem?: string
  tags?: string[]
  note?: string
}

export interface ImportedOrder {
  order: CerthubOrderView
}

function inferCa(issuer: string): CerthubCa {
  const value = issuer.toLowerCase()
  if (value.includes('google trust')) return 'google-trust'
  if (value.includes('zerossl')) return 'zerossl'
  if (value.includes('ssl.com')) return 'sslcom'
  if (value.includes('buypass')) return 'buypass'
  return 'lets-encrypt'
}

function inferKeyAlgorithm(keyPem: string | undefined): CerthubKeyAlgorithm {
  if (!keyPem) return 'eccp256'
  try {
    const key = createPrivateKey(keyPem)
    if (key.asymmetricKeyType === 'rsa') return 'rsa2048'
    const details = key.asymmetricKeyDetails
    return details?.namedCurve === 'secp384r1' ? 'eccp384' : 'eccp256'
  } catch (reason) {
    throw ApiError.badRequest('invalid_private_key', reason instanceof Error ? reason.name : 'unknown')
  }
}

export async function importCertificateForUser(
  env: Env,
  db: D1Database,
  userId: string,
  input: ImportCertificateInput,
): Promise<ImportedOrder> {
  const certPem = input.certPem.trim()
  const keyPem = input.keyPem?.trim() ?? ''
  const domainsInput = await parseImportedCertificate(certPem, keyPem)
  const ca = inferCa(domainsInput.issuer)
  const tags = normalizeOrderTags(input.tags ?? [])
  const note = (input.note ?? '').trim()
  await assertCanCreateOrder(db, userId, ca, domainsInput.domains.length)
  const now = Date.now()
  const orderId = newId()
  const sha = await sha256Hex(certPem)
  const fullchain = certPem
  const { chain } = splitCertificateChain(fullchain)
  const certKey = certhubObjectKey('certs', userId, orderId, `fullchain-${sha}.pem`)
  const chainKey = chain ? certhubObjectKey('chains', userId, orderId, `chain-${sha}.pem`) : ''
  const keyKey = keyPem ? certhubObjectKey('keys', userId, orderId, `key-${orderId}.pem.enc`) : ''
  const storedKeys: string[] = []
  try {
    await putCerthubText(env, certKey, fullchain, 'application/x-pem-file', { orderId, kind: 'fullchain' })
    storedKeys.push(certKey)
    if (chainKey) {
      await putCerthubText(env, chainKey, chain, 'application/x-pem-file', { orderId, kind: 'chain' })
      storedKeys.push(chainKey)
    }
    if (keyPem) {
      const ciphertext = await encryptCerthubOrderKey(env, orderId, keyPem)
      await putCerthubText(env, keyKey, ciphertext, 'application/octet-stream', { orderId, kind: 'private-key' })
      storedKeys.push(keyKey)
    }
    const order = {
      user_id: userId,
      id: orderId,
      account_id: 'imported',
      ca,
      environment: 'production' as const,
      key_algorithm: inferKeyAlgorithm(keyPem || undefined),
      status: 'issued' as const,
      subject_json: '{}',
      auto_renew: 0,
      tags_json: JSON.stringify(tags),
      note,
      source: 'import' as const,
      renew_at: null,
      renew_attempts: 0,
      order_expires_at: null,
      acme_order_url: '',
      finalize_url: '',
      csr_object_key: '',
      cert_object_key: certKey,
      chain_object_key: chainKey,
      key_object_key: keyKey,
      key_fingerprint: keyPem ? keyFingerprint(keyPem) : '',
      serial_number: domainsInput.serialNumber,
      issuer: domainsInput.issuer,
      cert_not_before: domainsInput.notBefore,
      cert_not_after: domainsInput.notAfter,
      issued_at: now,
      revoked_at: null,
      revoke_reason: null,
      key_purged_at: null,
      failure_code: null,
      failure_message: null,
      attempts: 0,
      last_attempt_at: null,
      lock_owner: null,
      locked_until: null,
      renew_from_order_id: null,
      idempotency_key: '',
      request_hash: '',
      deleted_at: null,
      version: 1,
      created_at: now,
      updated_at: now,
    }
    const domainRows = domainsInput.domains.map((domain, index) => ({
      user_id: userId,
      id: newId(),
      order_id: orderId,
      name: domain.name,
      wildcard: domain.wildcard ? 1 : 0,
      is_primary: index === 0 ? 1 : 0,
      challenge_mode: 'http-01' as const,
      status: 'valid' as const,
      authz_url: '',
      challenge_url: '',
      challenge_token: '',
      key_authorization: '',
      dns_record_name: '',
      dns_record_type: '',
      dns_record_value: '',
      dns_provider_id: '',
      dns_record_id: '',
      validated_at: now,
      error_code: null,
      error_message: null,
      created_at: now,
      updated_at: now,
    }))
    await insertOrder(db, { order, domains: domainRows })
    await appendEvent(db, {
      userId,
      orderId,
      actor: 'user',
      kind: 'order.imported',
      messageCode: 'order.imported',
      detail: { domains: domainRows.length, hasPrivateKey: Boolean(keyPem) },
    })
    return { order: orderWithDomains(order, await listDomains(db, userId, orderId)) }
  } catch (reason) {
    await deleteCerthubObjects(env, storedKeys).catch((cleanupReason) => {
      console.warn('[certhub] imported object cleanup failed:', cleanupReason instanceof Error ? cleanupReason.name : 'unknown')
    })
    throw reason
  }
}

async function parseImportedCertificate(certPem: string, keyPem: string) {
  if (!certPem.includes('BEGIN CERTIFICATE')) throw ApiError.badRequest('certificate_pem_invalid')
  let facts
  try {
    facts = await parseCertificate(certPem)
  } catch (reason) {
    throw ApiError.badRequest('certificate_pem_invalid', reason instanceof Error ? reason.name : 'unknown')
  }
  if (facts.notAfter <= Date.now()) throw ApiError.badRequest('certificate_expired')
  if (keyPem) {
    try {
      await validateIssuedCertificate(certPem, { domains: facts.domains, privateKeyPem: keyPem })
    } catch (reason) {
      throw ApiError.badRequest('certificate_key_mismatch', reason instanceof Error ? reason.message : 'unknown')
    }
  }
  const seen = new Map<string, { name: string; wildcard: boolean }>()
  for (const raw of facts.domains) {
    const trimmed = String(raw).trim().toLowerCase().replace(/\.$/, '')
    if (!trimmed) continue
    const wildcard = trimmed.startsWith('*.')
    const name = wildcard ? trimmed.slice(2) : trimmed
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(name)) continue
    const existing = seen.get(name)
    if (existing && (!existing.wildcard || wildcard)) continue
    seen.set(name, { name, wildcard })
  }
  const domains = [...seen.values()]
  if (domains.length === 0) throw ApiError.badRequest('certificate_domains_missing')
  if (domains.length > CERTHUB_LIMITS.maxDomainsPerOrderCeiling) throw ApiError.badRequest('too_many_domains')
  const primaryIndex = domains.findIndex((domain) => !domain.wildcard)
  if (primaryIndex > 0) {
    const [primary] = domains.splice(primaryIndex, 1)
    domains.unshift(primary!)
  }
  return {
    domains,
    issuer: facts.issuer,
    serialNumber: facts.serialNumber,
    notBefore: facts.notBefore,
    notAfter: facts.notAfter,
  }
}