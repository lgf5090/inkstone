import type { Env } from '../../env'
import { decryptCerthubOrderKey } from '../../lib/crypto'
import { ApiError } from '../../lib/errors'
import { newId } from '../../lib/id'
import { sha256Hex } from '../../lib/encoding'
import { CERTHUB_LIMITS } from '@shared/development/certhub/limits'
import { certificateName, normalizeDomain, type ValidatedDomain } from '@shared/development/certhub/validation'
import type { CerthubAction, CerthubActor, CerthubOrderStatus, CerthubSubject } from '@shared/development/certhub/types'
import {
  createAcmeOrder,
  downloadCertificate,
  fetchAcmeOrder,
  fetchAuthorizations,
  finalizeAcmeOrder,
  respondToChallenge,
  revokeAcmeCertificate,
  type AcmeBundle,
} from './acme/client'
import { AcmeFailure, parseAcmeFailure } from './acme/errors'
import { ensureAccount, accountBundle } from './accounts'
import { parseCertificate, validateIssuedCertificate } from './crypto/keys'
import { splitCertificateChain } from './crypto/pem'
import { queryDns } from './dns/doh'
import { notifyFromOrder } from './notify'
import {
  cancelJobsForOrder,
  enqueueJob,
  findAccount,
  findDomain,
  findOrder,
  insertOrder,
  listDomains,
  readConfig,
  readSettings,
  updateDomain,
  updateOrder,
  type AccountRow,
  type DomainRow,
  type OrderRow,
} from './store'
import { certhubObjectKey, deleteCerthubObjects, putCerthubText, readCerthubText } from './storage'
import { autoBindMissingProviders, cleanupOrderDnsRecords, domainsWithoutProvider, now, record, recordOrderFailed, recordProviderMissing, touchWaitingOrder } from './state-machine-providers'
import { ensureKeyAndCsr, prepareChallenges } from './state-machine-challenges'
export { autoBindMissingProviders, bindOrderDomainProvider, domainsWithoutProvider } from './state-machine-providers'

export interface AdvanceResult {
  order: OrderRow
  retryAfterMs: number
  /**
   * Why the order did not move. A blocked result is a finished answer, not an error: the queue treats
   * it as "ask again later" while the interactive action surfaces it as a refusal the reader can act on.
   */
  blocked?: 'dns_provider_missing'
}

const TERMINAL = new Set<CerthubOrderStatus>(['issued', 'revoking', 'revoked', 'expired', 'canceled', 'deleting'])
const ACTIVE_STATUSES = new Set<CerthubOrderStatus>(['queued', 'creating_order', 'awaiting_dns', 'awaiting_http', 'validating', 'ready', 'finalizing'])
const WAITING_ACTIONS = new Set<CerthubOrderStatus>([...ACTIVE_STATUSES, 'failed'])

export const ACTION_TRANSITIONS: Record<CerthubAction, ReadonlySet<CerthubOrderStatus>> = {
  advance: WAITING_ACTIONS,
  verify: WAITING_ACTIONS,
  verify_domain: WAITING_ACTIONS,
  regenerate: new Set(['queued', 'creating_order', 'awaiting_dns', 'awaiting_http', 'validating', 'ready']),
  renew: new Set(['issued', 'expired']),
  revoke: new Set(['issued', 'expired', 'revoking']),
  purge_key: new Set(['issued', 'expired', 'revoked', 'failed', 'canceled']),
  cancel: new Set(ACTIVE_STATUSES),
  delete: new Set(['failed', 'canceled', 'revoked', 'expired']),
}

export function canRunAction(action: CerthubAction, status: CerthubOrderStatus): boolean {
  return ACTION_TRANSITIONS[action].has(status)
}

/** Slows challenge polling as an order ages instead of hammering the CA every few minutes forever. */
function pollingDelay(order: OrderRow, baseMs: number): number {
  const steps = Math.floor(Math.max(0, now() - order.created_at) / (30 * 60_000))
  return Math.min(baseMs * 2 ** Math.min(steps, 4), 30 * 60_000)
}

/** A waiting order may be re-checked often; its `updated_at` moves at most this slowly. */

/** The missing-provider event repeats at most this slowly, so a stuck order cannot flood the log. */

/** A retryable failure is reported at most this slowly; retries themselves are unaffected. */

export function isTerminal(status: string): boolean {
  return TERMINAL.has(status as CerthubOrderStatus)
}

function parseOrderSubject(raw: string): CerthubSubject | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as CerthubSubject
  } catch (error) {
    console.warn('[certhub] order subject parse failed:', error instanceof Error ? error.name : 'unknown')
    return null
  }
}

function identifierFor(domain: ValidatedDomain): { type: 'dns' | 'ip'; value: string } {
  return { type: domain.isIp ? 'ip' : 'dns', value: certificateName(domain) }
}

/** The DNS-01 domains that still have no provider to write their TXT record. */

/**
 * Moves `updated_at` so a waiting order does not look frozen in the list, without touching `version`.
 *
 * The heartbeat is throttled: the poller wakes every few minutes, and rewriting the row on every wake
 * would turn an idle order into constant D1 writes. No event is written here — the pending-DNS event
 * already explains the wait, and one such row per tick would bury the rest of the history.
 */

/**
 * Records that this order cannot be written automatically, at most once an hour.
 *
 * The queue touches the same condition every five minutes; an event per wake would fill the ten-row
 * detail view with the same line and force older events out of the retention window.
 */

/**
 * Binds every waiting DNS-01 domain that a stored provider's zone covers.
 *
 * The request form applies this rule to new orders; an order created before that rule existed still
 * carries an empty provider, and the queue is the only place that revisits it. Binding here also
 * forces the order back to `queued` so the next step re-reads the authorizations and writes the TXT
 * record through the provider it just chose. A domain no provider covers is left untouched, which
 * keeps the explicit "missing provider" block for the cases it describes.
 */

/**
 * Reports a retryable failure at most twice an hour.
 *
 * The queue wakes every minute; writing one row per wake buried the real history under copies of
 * the same line, which is how "a transient DNS error" came to look like "this has failed forever".
 */

async function dnsReady(env: Env, domain: DomainRow): Promise<boolean> {
  const override = env.CERTHUB_ALLOW_INSECURE_ACME === '1' ? env.CERTHUB_DOH_ENDPOINT : undefined
  if (domain.status === 'valid') return true
  if (domain.challenge_mode === 'http-01') return true
  if (domain.dns_record_type === 'CNAME') {
    const cname = await queryDns(domain.dns_record_name, 'CNAME', override)
    if (!cname.some((value) => value.replace(/\.$/, '') === domain.dns_record_value.replace(/\.$/, ''))) return false
    const txt = await queryDns(domain.dns_record_value, 'TXT', override)
    return txt.some((value) => value === domain.key_authorization)
  }
  const txt = await queryDns(domain.dns_record_name, 'TXT', override)
  return txt.some((value) => value === domain.key_authorization)
}

async function verifyChallenges(
  env: Env,
  db: D1Database,
  userId: string,
  order: OrderRow,
  domains: DomainRow[],
  bundle: AcmeBundle,
): Promise<'awaiting_dns' | 'validating' | 'ready'> {
  let allValid = true
  let waitingForDns = false
  for (const domain of domains) {
    if (domain.status === 'valid') continue
    const ready = await dnsReady(env, domain)
    if (!ready) {
      waitingForDns = true
      allValid = false
      if (domain.status !== 'prepared') {
        await record(db, userId, order.id, 'system', 'challenge.pending_dns', 'challenge.pending_dns', 'warn', domain.id, {
          name: domain.dns_record_name,
          type: domain.dns_record_type,
        })
      } else {
        const seen = await db.prepare(`SELECT 1 AS seen FROM development_certhub_events
          WHERE user_id = ?1 AND order_id = ?2 AND domain_id = ?3 AND kind = 'challenge.pending_dns' LIMIT 1`)
          .bind(userId, order.id, domain.id).first<{ seen: number }>()
        if (!seen) {
          await record(db, userId, order.id, 'system', 'challenge.pending_dns', 'challenge.pending_dns', 'warn', domain.id, {
            name: domain.dns_record_name,
            type: domain.dns_record_type,
          })
        }
      }
      await updateDomain(db, userId, order.id, domain.id, {
        status: 'prepared',
        updated_at: now(),
      })
      continue
    }
    allValid = false
    const authorizations = await fetchAuthorizations(bundle, order.acme_order_url)
    const authz = authorizations.find((entry) => entry.url === domain.authz_url)
    if (!authz) throw new ApiError(422, 'acme_error', 'The authorization is no longer available')
    if (authz.status === 'valid') {
      await updateDomain(db, userId, order.id, domain.id, {
        status: 'valid',
        validated_at: now(),
        updated_at: now(),
      })
      allValid = true
      continue
    }
    if (authz.status === 'invalid') {
      await updateDomain(db, userId, order.id, domain.id, {
        status: 'invalid',
        error_code: 'challenge_invalid',
        error_message: 'The certificate authority marked this challenge invalid',
        updated_at: now(),
      })
      throw new AcmeFailure('invalid', false, 0, `The certificate authority rejected ${domain.name}`, 0)
    }
    const challenge = authz.challenges.find((entry) => entry.url === domain.challenge_url)
    if (!challenge) throw new ApiError(422, 'acme_error', 'The challenge is no longer available')
    await respondToChallenge(bundle, authz, challenge)
    const refreshed = await fetchAuthorizations(bundle, order.acme_order_url)
    const latest = refreshed.find((entry) => entry.url === domain.authz_url)
    if (latest?.status === 'valid') {
      await updateDomain(db, userId, order.id, domain.id, {
        status: 'valid',
        validated_at: now(),
        updated_at: now(),
      })
      allValid = true
    } else {
      await updateDomain(db, userId, order.id, domain.id, {
        status: 'validating',
        updated_at: now(),
      })
    }
  }
  if (waitingForDns) return 'awaiting_dns'
  if (allValid) return 'ready'
  const pending = domains.some((domain) => domain.status !== 'valid')
  return pending ? 'validating' : 'ready'
}

async function issueCertificate(
  env: Env,
  db: D1Database,
  order: OrderRow,
  bundle: AcmeBundle,
): Promise<OrderRow> {
  const fullchain = await downloadCertificate(bundle, order.acme_order_url)
  if (fullchain.length > CERTHUB_LIMITS.maxCertBytes) throw new ApiError(502, 'acme_error', 'The certificate chain is too large')
  const keyCiphertext = await readCerthubText(env, order.key_object_key)
  const privateKey = keyCiphertext ? await decryptCerthubOrderKey(env, order.id, keyCiphertext) : null
  const domainRows = await listDomains(db, order.user_id, order.id)
  try {
    if (!privateKey) throw new Error('certificate_key_missing')
    await validateIssuedCertificate(fullchain, {
      domains: domainRows.map(certificateName),
      privateKeyPem: privateKey,
    })
  } catch (error) {
    // The CA response is not trusted until the certificate covers the requested identifiers, is
    // currently valid and matches the private key generated for this order. Nothing is written to R2.
    const reason = error instanceof Error ? error.message : 'certificate_invalid'
    await failOrder(env, db, order.user_id, order, 'cert_validation_failed', `Issued certificate failed validation: ${reason}`)
    return (await findOrder(db, order.user_id, order.id))!
  }
  const sha = await sha256Hex(fullchain)
  const certKey = certhubObjectKey('certs', order.user_id, order.id, `fullchain-${sha}.pem`)
  await putCerthubText(env, certKey, fullchain, 'application/x-pem-file', { orderId: order.id, kind: 'fullchain' })
  const { chain } = splitCertificateChain(fullchain)
  const chainKey = chain
    ? certhubObjectKey('chains', order.user_id, order.id, `chain-${sha}.pem`)
    : ''
  if (chainKey) await putCerthubText(env, chainKey, chain, 'application/x-pem-file', { orderId: order.id, kind: 'chain' })
  const facts = await parseCertificate(fullchain)
  const settings = await readSettings(db, order.user_id)
  const lifetime = facts.notAfter - facts.notBefore
  const renewAt = Math.max(facts.notBefore + Math.floor(lifetime / 2), facts.notAfter - settings.renewDaysBefore * 86_400_000)
  const changed = await updateOrder(db, order.user_id, order.id, {
    status: 'issued',
    cert_object_key: certKey,
    chain_object_key: chainKey,
    cert_not_before: facts.notBefore,
    cert_not_after: facts.notAfter,
    serial_number: facts.serialNumber,
    issuer: facts.issuer,
    issued_at: now(),
    renew_at: renewAt,
    failure_code: null,
    failure_message: null,
    updated_at: now(),
    version: order.version + 1,
  }, order.version)
  if (!changed) throw ApiError.conflict('The order changed while the certificate was being saved')
  await record(db, order.user_id, order.id, 'system', 'cert.issued', 'cert.issued', 'info', undefined, {
    ca: order.ca,
    days: Math.round((facts.notAfter - facts.notBefore) / 86_400_000),
  })
  const latest = await findOrder(db, order.user_id, order.id)
  if (!latest) throw ApiError.notFound('The order disappeared after issuance')
  const domains = await listDomains(db, order.user_id, order.id)
  await notifyFromOrder(env, db, latest, domains.map((domain) => (domain.wildcard === 1 ? `*.${domain.name}` : domain.name)))
  return latest
}

async function finalize(
  env: Env,
  db: D1Database,
  order: OrderRow,
  bundle: AcmeBundle,
): Promise<OrderRow> {
  const csr = await readCerthubText(env, order.csr_object_key)
  if (!csr) throw ApiError.badRequest('The stored certificate request is missing')
  const result = await finalizeAcmeOrder(bundle, order.acme_order_url, csr)
  if (result.status === 'valid') return issueCertificate(env, db, order, bundle)
  await updateOrder(db, order.user_id, order.id, {
    status: 'finalizing',
    updated_at: now(),
    version: order.version + 1,
  }, order.version)
  await record(db, order.user_id, order.id, 'system', 'order.finalized', 'order.finalized')
  return { ...order, status: 'finalizing', version: order.version + 1, updated_at: now() }
}

/**
 * Uses the ACME account the order was created with. Older orders may carry an empty or stale
 * account id; those are rebound to the newest matching account and persisted with a CAS write.
 */
async function resolveOrderAccount(
  env: Env,
  db: D1Database,
  userId: string,
  order: OrderRow,
): Promise<{ order: OrderRow; account: AccountRow; timeoutMs: number }> {
  const timeoutMs = (await readConfig(db)).acmeTimeoutMs
  const bound = order.account_id ? await findAccount(db, userId, order.account_id) : null
  if (bound && bound.ca === order.ca && bound.environment === order.environment) {
    return { order, account: bound, timeoutMs }
  }
  const { account } = await ensureAccount(env, db, userId, order.ca, order.environment, order.key_algorithm, '', timeoutMs)
  if (order.account_id === account.id) return { order, account, timeoutMs }
  const at = now()
  const changed = await updateOrder(db, userId, order.id, {
    account_id: account.id,
    updated_at: at,
    version: order.version + 1,
  }, order.version)
  if (!changed) throw ApiError.conflict('The order changed while its account was being bound')
  return { order: { ...order, account_id: account.id, version: order.version + 1, updated_at: at }, account, timeoutMs }
}

export async function advanceOrder(
  env: Env,
  db: D1Database,
  userId: string,
  orderId: string,
  actor: CerthubActor = 'system',
): Promise<AdvanceResult> {
  let order = await findOrder(db, userId, orderId)
  if (!order) throw ApiError.notFound('The certificate order was not found')
  if (isTerminal(order.status)) return { order, retryAfterMs: 0 }
  // A DNS failure is recoverable once the token or zone is fixed: the reader's retry puts the order
  // back in the queue instead of forcing a brand-new application. Other failures stay terminal.
  if (order.status === 'failed' && (order.failure_code === 'dns_auth' || order.failure_code === 'dns')) {
    const resumed = await updateOrder(db, userId, order.id, {
      status: 'queued',
      failure_code: null,
      failure_message: null,
      updated_at: now(),
      version: order.version + 1,
    }, order.version)
    if (resumed) order = (await findOrder(db, userId, orderId))!
  }
  if (
    ACTIVE_STATUSES.has(order.status)
    && order.acme_order_url
    && order.order_expires_at !== null
    && now() >= order.order_expires_at - 30_000
  ) {
    await failOrder(env, db, userId, order, 'acme_order_expired', 'The ACME order expired before completion')
    return { order: (await findOrder(db, userId, orderId))!, retryAfterMs: 0 }
  }
  let domains = await listDomains(db, userId, order.id)
  // A stored order can predate the form's default provider, and no surface revisits it. The queue is
  // the one path every waiting order takes, so the matching provider is bound here before the step
  // that would otherwise report the provider as missing.
  if (domainsWithoutProvider(domains).length > 0 && await autoBindMissingProviders(db, userId, order, domains, actor)) {
    order = (await findOrder(db, userId, orderId))!
    domains = await listDomains(db, userId, order.id)
  }
  const validated: ValidatedDomain[] = domains.map((domain) => {
    const isIp = normalizeDomain(domain.name).isIp
    return {
      name: domain.name,
      wildcard: domain.wildcard === 1,
      primary: domain.is_primary === 1,
      challengeMode: isIp ? 'http-01' : domain.challenge_mode,
      dnsProviderId: domain.dns_provider_id,
      isIp,
    }
  })
  const subject = parseOrderSubject(order.subject_json)
  if (!subject) {
    console.warn('[certhub] order subject_json is invalid:', order.id)
    await failOrder(env, db, userId, order, 'invalid_order_data', 'The stored order metadata is invalid')
    return { order: (await findOrder(db, userId, order.id))!, retryAfterMs: 0 }
  }
  const resolved = await resolveOrderAccount(env, db, userId, order)
  order = resolved.order
  const bundle = await accountBundle(env, resolved.account, order.key_algorithm, resolved.timeoutMs)
  try {
    if (order.status === 'queued' || order.status === 'creating_order') {
      const generated = await ensureKeyAndCsr(env, order, validated, subject)
      if (Object.keys(generated).length > 0) {
        const changed = await updateOrder(db, userId, order.id, {
          ...generated,
          status: 'creating_order',
          updated_at: now(),
          version: order.version + 1,
        }, order.version)
        if (!changed) throw ApiError.conflict('The order changed while its key was being generated')
        order = (await findOrder(db, userId, order.id))!
      }
      if (!order.acme_order_url) {
        const acmeOrder = await createAcmeOrder(bundle, validated.map(identifierFor))
        const changed = await updateOrder(db, userId, order.id, {
          acme_order_url: acmeOrder.url,
          order_expires_at: acmeOrder.expires ? new Date(acmeOrder.expires).getTime() : null,
          updated_at: now(),
          version: order.version + 1,
        }, order.version)
        if (!changed) throw ApiError.conflict('The order changed while the ACME order was created')
        order = (await findOrder(db, userId, order.id))!
        await record(db, userId, order.id, actor, 'order.created', 'order.created', 'info', undefined, {
          ca: order.ca,
          domains: validated.length,
        })
      }
      const freshDomains = await listDomains(db, userId, order.id)
      const next = await prepareChallenges(env, db, userId, order, freshDomains, bundle)
      const changed = await updateOrder(db, userId, order.id, {
        status: next,
        updated_at: now(),
        version: order.version + 1,
      }, order.version)
      if (!changed) throw ApiError.conflict('The order changed while its challenges were prepared')
      await record(db, userId, order.id, actor, 'challenge.prepared', 'challenge.prepared', 'info', undefined, {
        mode: next,
      })
      return { order: (await findOrder(db, userId, order.id))!, retryAfterMs: 0 }
    }

    if (order.status === 'awaiting_dns' || order.status === 'awaiting_http' || order.status === 'validating') {
      const freshDomains = await listDomains(db, userId, order.id)
      const next = await verifyChallenges(env, db, userId, order, freshDomains, bundle)
      if (next === 'awaiting_dns') {
        const at = now()
        if (domainsWithoutProvider(freshDomains).length > 0) {
          // The names are resolved but nothing can write the TXT record: the reader has to bind a
          // provider, or add the record by hand before this order can move. The queue still retries,
          // because the manual path becomes valid the moment the record appears in DNS.
          const touched = await touchWaitingOrder(db, userId, order, at)
          await recordProviderMissing(db, userId, order, freshDomains)
          return { order: touched, retryAfterMs: pollingDelay(order, 5 * 60_000), blocked: 'dns_provider_missing' }
        }
        if (order.status === 'awaiting_dns') {
          return { order: await touchWaitingOrder(db, userId, order, at), retryAfterMs: pollingDelay(order, 5 * 60_000) }
        }
        const changed = await updateOrder(db, userId, order.id, {
          status: 'awaiting_dns',
          updated_at: now(),
          version: order.version + 1,
        }, order.version)
        if (!changed) throw ApiError.conflict('The order changed while it was waiting for DNS')
        return { order: (await findOrder(db, userId, order.id))!, retryAfterMs: pollingDelay(order, 5 * 60_000) }
      }
      if (next === 'ready') {
        const changed = await updateOrder(db, userId, order.id, {
          status: 'ready',
          updated_at: now(),
          version: order.version + 1,
        }, order.version)
        if (!changed) throw ApiError.conflict('The order changed while its challenges were being verified')
        order = (await findOrder(db, userId, order.id))!
      } else {
        const changed = await updateOrder(db, userId, order.id, {
          status: 'validating',
          updated_at: now(),
          version: order.version + 1,
        }, order.version)
        if (!changed) throw ApiError.conflict('The order changed while its challenges were being verified')
        return { order: (await findOrder(db, userId, order.id))!, retryAfterMs: pollingDelay(order, 3 * 60_000) }
      }
    }

    if (order.status === 'ready') {
      return { order: await finalize(env, db, order, bundle), retryAfterMs: 2 * 60_000 }
    }

    if (order.status === 'finalizing') {
      const acmeOrder = await fetchAcmeOrder(bundle, order.acme_order_url)
      if (acmeOrder.status === 'valid') {
        return { order: await issueCertificate(env, db, order, bundle), retryAfterMs: 0 }
      }
      if (acmeOrder.status === 'invalid') {
        await failOrder(env, db, userId, order, 'order_invalid', 'The certificate authority marked the order invalid')
        return { order: (await findOrder(db, userId, order.id))!, retryAfterMs: 0 }
      }
      return { order, retryAfterMs: 3 * 60_000 }
    }

    return { order, retryAfterMs: 0 }
  } catch (error) {
    const failure = parseAcmeFailure(error)
    await recordOrderFailed(db, userId, order, actor, failure)
    if (!failure.retryable) {
      // A permanent failure is a state, not a retry: the domains carry the reason too, so the detail
      // page and the order row cannot disagree about why this stopped.
      for (const domain of domains) {
        if (domain.challenge_mode !== 'dns-01' || domain.status === 'valid') continue
        await updateDomain(db, userId, order.id, domain.id, {
          status: 'invalid',
          error_code: failure.kind,
          error_message: failure.detail.slice(0, 160),
          updated_at: now(),
        })
      }
      await failOrder(env, db, userId, order, failure.kind, failure.detail)
      return { order: (await findOrder(db, userId, order.id))!, retryAfterMs: 0 }
    }
    return { order, retryAfterMs: failure.retryAfterMs || 60_000 }
  }
}

async function failOrder(env: Env, db: D1Database, userId: string, order: OrderRow, code: string, message: string): Promise<void> {
  await updateOrder(db, userId, order.id, {
    status: 'failed',
    failure_code: code,
    failure_message: message.slice(0, 160),
    updated_at: now(),
    version: order.version + 1,
  }, order.version)
  const domains = await listDomains(db, userId, order.id)
  await cleanupOrderDnsRecords(env, db, userId, order.id)
  await notifyFromOrder(
    env,
    db,
    order,
    domains.map((domain) => (domain.wildcard === 1 ? `*.${domain.name}` : domain.name)),
    order.renew_from_order_id ? 'renew_failed' : 'failed',
  )
  if (order.renew_from_order_id) {
    await recordRenewalFailure(env, db, userId, order.renew_from_order_id, message, false)
  }
}

/**
 * Pushes a failed renewal back with exponential cooldown on the source certificate.
 *
 * Without this, a failed or canceled renewal child stops blocking `listDueRenewals` and the next
 * one-minute cron tick creates another order, burning CA limits and the user's quota.
 */
export async function recordRenewalFailure(
  env: Env,
  db: D1Database,
  userId: string,
  sourceOrderId: string,
  message: string,
  notify = true,
): Promise<void> {
  const source = await findOrder(db, userId, sourceOrderId)
  if (!source) return
  const attempts = (source.renew_attempts ?? 0) + 1
  const exhausted = attempts >= CERTHUB_LIMITS.renewMaxAttempts
  const backoff = CERTHUB_LIMITS.renewBackoffMs[Math.min(attempts - 1, CERTHUB_LIMITS.renewBackoffMs.length - 1)]!
  const at = now()
  const changed = await updateOrder(db, userId, source.id, {
    renew_attempts: attempts,
    renew_at: exhausted ? null : at + backoff,
    auto_renew: exhausted ? 0 : source.auto_renew,
    failure_code: exhausted ? 'renew_exhausted' : 'renew_failed',
    failure_message: message.slice(0, 160),
    updated_at: at,
    version: source.version + 1,
  }, source.version)
  if (!changed) return
  await record(db, userId, source.id, 'system', 'renew.failed', 'renew.failed', 'error', undefined, {
    attempts,
    exhausted,
  })
  if (!notify) return
  const domains = await listDomains(db, userId, source.id)
  await notifyFromOrder(
    env,
    db,
    source,
    domains.map((domain) => (domain.wildcard === 1 ? `*.${domain.name}` : domain.name)),
    'renew_failed',
  )
}

export async function renewOrder(
  env: Env,
  db: D1Database,
  userId: string,
  orderId: string,
): Promise<OrderRow> {
  const source = await findOrder(db, userId, orderId)
  if (!source) throw ApiError.notFound('The certificate order was not found')
  if (source.status !== 'issued' && source.status !== 'expired') {
    throw new ApiError(409, 'order_state_conflict', 'Only an issued or expired certificate can be renewed')
  }
  await cleanupOrderDnsRecords(env, db, userId, orderId)
  const domains = await listDomains(db, userId, orderId)
  const nextId = newId()
  const nowMs = now()
  const newOrder: OrderRow = {
    ...source,
    id: nextId,
    status: 'queued',
    acme_order_url: '',
    finalize_url: '',
    csr_object_key: '',
    cert_object_key: '',
    chain_object_key: '',
    key_object_key: '',
    key_fingerprint: '',
    serial_number: '',
    issuer: '',
    cert_not_before: null,
    cert_not_after: null,
    issued_at: null,
    revoked_at: null,
    revoke_reason: null,
    key_purged_at: null,
    failure_code: null,
    failure_message: null,
    renew_attempts: 0,
    attempts: 0,
    last_attempt_at: null,
    lock_owner: null,
    locked_until: null,
    renew_from_order_id: source.id,
    idempotency_key: '',
    request_hash: '',
    deleted_at: null,
    version: 1,
    created_at: nowMs,
    updated_at: nowMs,
  }
  const domainRows = domains.map((domain) => ({
    ...domain,
    id: newId(),
    order_id: nextId,
    status: 'pending' as const,
    authz_url: '',
    challenge_url: '',
    challenge_token: '',
    key_authorization: '',
    dns_record_name: '',
    dns_record_type: '',
    dns_record_value: '',
    dns_record_id: '',
    validated_at: null,
    error_code: null,
    error_message: null,
    created_at: nowMs,
    updated_at: nowMs,
  }))
  await insertOrder(db, { order: newOrder, domains: domainRows })
  await enqueueJob(db, { userId, orderId: nextId, kind: 'advance' })
  await record(db, userId, orderId, 'user', 'order.renewed', 'order.renewed', 'info', undefined, { nextId })
  await record(db, userId, nextId, 'user', 'order.queued', 'order.queued')
  return newOrder
}

export async function revokeOrder(
  env: Env,
  db: D1Database,
  userId: string,
  orderId: string,
  reason: number,
  actor: CerthubActor,
): Promise<OrderRow> {
  let order = await findOrder(db, userId, orderId)
  if (!order) throw ApiError.notFound('The certificate order was not found')
  if (!canRunAction('revoke', order.status)) {
    throw new ApiError(409, 'order_state_conflict', 'Only an issued, expired, or revoking certificate can be revoked')
  }
  const pem = await readCerthubText(env, order.cert_object_key)
  if (!pem) throw ApiError.notFound('The certificate content is missing')
  const reasonCode = order.revoke_reason ?? reason
  if (order.status !== 'revoking') {
    const claimed = await updateOrder(db, userId, order.id, {
      status: 'revoking',
      revoke_reason: reasonCode,
      failure_code: null,
      failure_message: null,
      updated_at: now(),
      version: order.version + 1,
    }, order.version)
    if (!claimed) throw ApiError.conflict('The order changed while it was being revoked')
    order = (await findOrder(db, userId, orderId))!
  }
  const resolved = await resolveOrderAccount(env, db, userId, order)
  order = resolved.order
  const bundle = await accountBundle(env, resolved.account, order.key_algorithm, resolved.timeoutMs)
  try {
    await revokeAcmeCertificate(bundle, pem, reasonCode)
  } catch (error) {
    const failure = parseAcmeFailure(error)
    if (failure.kind !== 'already_revoked') {
      await updateOrder(db, userId, order.id, {
        failure_code: 'revoke_failed',
        failure_message: failure.detail.slice(0, 160),
        updated_at: now(),
        version: order.version + 1,
      }, order.version)
      throw new ApiError(502, 'ca_unavailable', 'The certificate authority could not revoke the certificate')
    }
  }
  if (order.key_object_key) await deleteCerthubObjects(env, [order.key_object_key])
  const changed = await updateOrder(db, userId, order.id, {
    status: 'revoked',
    revoked_at: now(),
    revoke_reason: reasonCode,
    key_object_key: '',
    key_purged_at: now(),
    failure_code: null,
    failure_message: null,
    updated_at: now(),
    version: order.version + 1,
  }, order.version)
  if (!changed) throw ApiError.conflict('The order changed while it was being revoked')
  await cleanupOrderDnsRecords(env, db, userId, order.id)
  await record(db, userId, order.id, actor, 'cert.revoked', 'cert.revoked', 'warn', undefined, { reason: reasonCode })
  const domains = await listDomains(db, userId, order.id)
  await notifyFromOrder(
    env,
    db,
    order,
    domains.map((domain) => (domain.wildcard === 1 ? `*.${domain.name}` : domain.name)),
    'revoked',
  )
  return (await findOrder(db, userId, order.id))!
}

export async function purgeOrderKey(
  env: Env,
  db: D1Database,
  userId: string,
  orderId: string,
  actor: CerthubActor,
): Promise<OrderRow> {
  const order = await findOrder(db, userId, orderId)
  if (!order) throw ApiError.notFound('The certificate order was not found')
  if (order.key_object_key) await deleteCerthubObjects(env, [order.key_object_key])
  const changed = await updateOrder(db, userId, order.id, {
    key_object_key: '',
    key_purged_at: now(),
    updated_at: now(),
    version: order.version + 1,
  }, order.version)
  if (!changed) throw ApiError.conflict('The order changed while its key was being purged')
  await record(db, userId, order.id, actor, 'key.purged', 'key.purged', 'warn')
  return (await findOrder(db, userId, order.id))!
}

export async function cancelOrder(
  env: Env,
  db: D1Database,
  userId: string,
  orderId: string,
  actor: CerthubActor,
): Promise<OrderRow> {
  const order = await findOrder(db, userId, orderId)
  if (!order) throw ApiError.notFound('The certificate order was not found')
  if (!ACTION_TRANSITIONS.cancel.has(order.status)) {
    throw new ApiError(409, 'order_state_conflict', 'Only an active order can be canceled')
  }
  await cancelJobsForOrder(db, userId, orderId)
  const changed = await updateOrder(db, userId, orderId, {
    status: 'canceled',
    updated_at: now(),
    version: order.version + 1,
  }, order.version)
  if (!changed) throw ApiError.conflict('The order changed while it was being canceled')
  await cleanupOrderDnsRecords(env, db, userId, orderId)
  if (order.renew_from_order_id) {
    // Canceling a renewal child must not hand the source straight back to the next cron tick.
    const source = await findOrder(db, userId, order.renew_from_order_id)
    if (source) {
      await updateOrder(db, userId, source.id, {
        renew_at: now() + CERTHUB_LIMITS.renewBackoffMs[0]!,
        updated_at: now(),
      })
    }
  }
  await record(db, userId, order.id, actor, 'order.canceled', 'order.canceled', 'warn')
  return (await findOrder(db, userId, orderId))!
}

export async function handleOrderAction(
  env: Env,
  db: D1Database,
  userId: string,
  orderId: string,
  action: CerthubAction,
  actor: CerthubActor,
  options: { domainId?: string; revokeReason?: number } = {},
): Promise<AdvanceResult> {
  if (action === 'advance' || action === 'verify' || action === 'verify_domain') {
    const existing = await findOrder(db, userId, orderId)
    if (!existing) throw ApiError.notFound('The certificate order was not found')
    if (!canRunAction(action, existing.status)) {
      throw new ApiError(409, 'order_state_conflict', `Action ${action} is not allowed while the order is ${existing.status}`)
    }
    if (action === 'verify_domain') {
      if (!options.domainId) throw ApiError.badRequest('A domain id is required')
      const domain = await findDomain(db, userId, orderId, options.domainId)
      if (!domain) throw ApiError.notFound('The domain was not found')
    }
    const result = await advanceOrder(env, db, userId, orderId, actor)
    if (result.blocked === 'dns_provider_missing') {
      // The retry job keeps the manual path alive: a record added by hand is noticed on the next tick
      // even when the reader never presses the button again.
      await enqueueJob(db, { userId, orderId, kind: 'advance', runAfter: Date.now() + result.retryAfterMs })
      throw new ApiError(
        409,
        'dns_provider_missing',
        'This DNS-01 order has no DNS provider bound, so its TXT record cannot be written automatically',
      )
    }
    return result
  }
  if (action === 'renew') {
    const order = await renewOrder(env, db, userId, orderId)
    return { order, retryAfterMs: 0 }
  }
  if (action === 'delete') {
    throw ApiError.badRequest('Deletion is handled by the delete endpoint')
  }
  if (!(action in ACTION_TRANSITIONS)) throw ApiError.badRequest('Unknown certificate action')
  if (action !== 'revoke' && action !== 'cancel') {
    const existing = await findOrder(db, userId, orderId)
    if (!existing) throw ApiError.notFound('The certificate order was not found')
    if (!canRunAction(action, existing.status)) {
      throw new ApiError(409, 'order_state_conflict', `Action ${action} is not allowed while the order is ${existing.status}`)
    }
  }
  if (action === 'revoke') {
    const order = await revokeOrder(env, db, userId, orderId, options.revokeReason ?? 0, actor)
    return { order, retryAfterMs: 0 }
  }
  if (action === 'cancel') {
    const order = await cancelOrder(env, db, userId, orderId, actor)
    return { order, retryAfterMs: 0 }
  }
  if (action === 'regenerate') {
    const order = await findOrder(db, userId, orderId)
    if (!order) throw ApiError.notFound('The certificate order was not found')
    const domains = await listDomains(db, userId, orderId)
    await cleanupOrderDnsRecords(env, db, userId, orderId)
    for (const domain of domains) {
      await updateDomain(db, userId, orderId, domain.id, {
        status: 'pending',
        authz_url: '',
        challenge_url: '',
        challenge_token: '',
        key_authorization: '',
        dns_record_name: '',
        dns_record_type: '',
        dns_record_value: '',
        dns_record_id: '',
        error_code: null,
        error_message: null,
        updated_at: now(),
      })
    }
    await record(db, userId, orderId, actor, 'challenge.regenerated', 'challenge.regenerated', 'info')
    return advanceOrder(env, db, userId, orderId, actor)
  }
  throw ApiError.badRequest('Unknown certificate action')
}

/** The order states in which a domain may still change its provider: everything before the CA decides. */

/**
 * Binds (or changes, or clears) the DNS provider of one domain, then re-queues the order.
 *
 * The order goes back to `queued` so the next advance re-reads the authorizations and writes the
 * record through the newly bound provider; the domain's own record fields are cleared because the
 * record that was attached to the previous provider no longer describes where the value lives.
 *
 * Only the stored `dns_record_id` is deleted on the way out. Two orders for `example.com` and
 * `*.example.com` share `_acme-challenge.example.com` but hold different values, and deleting by id
 * removes this domain's value while leaving the other order's TXT in place.
 */

export function orderRetryAfter(result: AdvanceResult): number {
  return result.retryAfterMs
}
