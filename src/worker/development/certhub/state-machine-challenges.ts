/** Key/CSR creation and ACME challenge preparation for the Certhub state machine. */
import type { Env } from '../../env'
import { encryptCerthubOrderKey } from '../../lib/crypto'
import { ApiError } from '../../lib/errors'
import { newId } from '../../lib/id'
import { certificateName, type ValidatedDomain } from '@shared/development/certhub/validation'
import type { CerthubSubject } from '@shared/development/certhub/types'
import { challengeKeyAuthorization, fetchAuthorizations, type AcmeBundle } from './acme/client'
import { keyFingerprint } from './accounts'
import { createCsr, generateKey } from './crypto/keys'
import { createDelegatedTxt } from './dns/dcv'
import { ensureTxtRecord, resolveZoneId } from './dns/cloudflare'
import { http01Instruction } from './dns/http01'
import { findProvider, updateDomain, updateProvider, type DomainRow, type OrderRow } from './store'
import { certhubObjectKey, putCerthubText } from './storage'
import { now, providerToken } from './state-machine-providers'

export async function ensureKeyAndCsr(
  env: Env,
  order: OrderRow,
  domains: ValidatedDomain[],
  subject: CerthubSubject,
): Promise<Partial<OrderRow>> {
  if (order.key_object_key && order.csr_object_key) return {}
  const algorithm = order.key_algorithm
  const privateKey = await generateKey(algorithm)
  const names = domains.map(certificateName)
  const csr = await createCsr(privateKey, names, subject)
  const keyId = newId()
  const keyKey = certhubObjectKey('keys', order.user_id, order.id, `key-${keyId}.pem.enc`)
  const ciphertext = await encryptCerthubOrderKey(env, order.id, privateKey)
  await putCerthubText(env, keyKey, ciphertext, 'application/octet-stream', {
    orderId: order.id,
    kind: 'private-key',
  })
  const csrKey = certhubObjectKey('csr', order.user_id, order.id, `csr-${keyId}.pem`)
  await putCerthubText(env, csrKey, csr, 'application/x-pem-file', {
    orderId: order.id,
    kind: 'csr',
  })
  return {
    key_object_key: keyKey,
    csr_object_key: csrKey,
    key_fingerprint: keyFingerprint(privateKey),
  }
}

export async function prepareChallenges(
  env: Env,
  db: D1Database,
  userId: string,
  order: OrderRow,
  domains: DomainRow[],
  bundle: AcmeBundle,
): Promise<'awaiting_dns' | 'awaiting_http' | 'validating'> {
  const authorizations = await fetchAuthorizations(bundle, order.acme_order_url)
  let hasDns = false
  for (const domain of domains) {
    if (domain.status === 'valid') continue
    const authz = authorizations.find((entry) => {
      const identifier = entry.identifier
      return identifier.value === domain.name && Boolean(entry.wildcard) === (domain.wildcard === 1)
    })
    if (!authz) throw new ApiError(422, 'acme_error', `The authority did not return an authorization for ${domain.name}`)
    const challenge = authz.challenges.find((entry) => entry.type === domain.challenge_mode)
    if (!challenge) throw new ApiError(422, 'acme_error', `The authority does not offer ${domain.challenge_mode} for ${domain.name}`)
    const keyAuthorization = await challengeKeyAuthorization(bundle, challenge)
    const patch: Record<string, unknown> = {
      status: 'prepared',
      authz_url: authz.url,
      challenge_url: challenge.url,
      challenge_token: challenge.token,
      key_authorization: keyAuthorization,
      updated_at: now(),
      error_code: null,
      error_message: null,
    }
    if (domain.challenge_mode === 'dns-01') {
      hasDns = true
      const fqdn = `_acme-challenge.${domain.name}`
      if (domain.dns_provider_id) {
        const provider = await findProvider(db, userId, domain.dns_provider_id)
        if (!provider) throw ApiError.notFound('The DNS provider was not found')
        if (provider.kind === 'dcv-delegate') {
          const delegated = await createDelegatedTxt(env, fqdn, keyAuthorization)
          patch.dns_record_name = fqdn
          patch.dns_record_type = 'CNAME'
          patch.dns_record_value = delegated.cnameTarget
          patch.dns_record_id = delegated.recordId
        } else {
          const token = await providerToken(env, provider)
          // The stored id is a value the reader typed; the zone's own name is the fact. Ask Cloudflare
          // which id that token can reach, and persist the answer when it differs, so a copied id
          // stops producing "Authentication error" on every record call.
          let zoneId = provider.zone_id
          if (provider.zone_name) {
            try {
              const resolved = await resolveZoneId(token, provider.zone_name)
              if (resolved) {
                zoneId = resolved
                if (resolved !== provider.zone_id) {
                  await updateProvider(db, userId, provider.id, { zone_id: resolved, updated_at: now() })
                }
              }
            } catch (error) {
              // A zone the token cannot see is the answer we need; other failures fall through to the
              // record call, whose message is the one the reader can act on.
              if (error instanceof ApiError && error.status === 422) throw error
            }
          }
          if (!zoneId) throw new ApiError(422, 'dns_error', 'The DNS provider has neither a zone id nor a zone name')
          const recordId = await ensureTxtRecord(
            token,
            zoneId,
            fqdn,
            keyAuthorization,
            `certhub:${order.id}`,
          )
          patch.dns_record_name = fqdn
          patch.dns_record_type = 'TXT'
          patch.dns_record_value = keyAuthorization
          patch.dns_record_id = recordId
        }
      } else {
        patch.dns_record_name = fqdn
        patch.dns_record_type = 'TXT'
        patch.dns_record_value = keyAuthorization
      }
    } else {
      const instruction = http01Instruction(challenge.token, keyAuthorization)
      patch.dns_record_name = instruction.recordName
      patch.dns_record_type = 'HTTP'
      patch.dns_record_value = instruction.recordValue
    }
    await updateDomain(db, userId, order.id, domain.id, patch)
  }
  return hasDns ? 'awaiting_dns' : 'awaiting_http'
}
