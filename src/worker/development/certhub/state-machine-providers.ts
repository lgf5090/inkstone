/** Provider binding and throttled event helpers for the Certhub order state machine. */
import type { Env } from '../../env'
import { decryptCerthubDnsCredential } from '../../lib/crypto'
import { ApiError } from '../../lib/errors'
import { matchProviderForDomain } from '@shared/development/certhub/provider-match'
import { AcmeFailure } from './acme/errors'
import type { CerthubActor } from '@shared/development/certhub/types'
import { dcvAvailable, deleteDelegatedTxt } from './dns/dcv'
import { deleteDnsRecord } from './dns/cloudflare'
import { appendEvent, enqueueJob, findDomain, findOrder, findProvider, listDomains, listProviders, updateDomain, updateOrder, type DomainRow, type OrderRow } from './store'

export const PENDING_HEARTBEAT_MS = 10 * 60_000

export const PROVIDER_MISSING_EVENT_MS = 60 * 60_000

export const ORDER_FAILED_EVENT_MS = 30 * 60_000

export function now(): number {
  return Date.now()
}

export async function  record(
  db: D1Database,
  userId: string,
  orderId: string,
  actor: CerthubActor,
  kind: string,
  messageCode: string,
  level: 'info' | 'warn' | 'error' = 'info',
  domainId?: string,
  detail?: Record<string, unknown>,
): Promise<void> {
  await appendEvent(db, { userId, orderId, domainId, actor, kind, level, messageCode, detail })
}

export function domainsWithoutProvider<T extends { challenge_mode: string; dns_provider_id: string; status: string }>(domains: T[]): T[] {
  return domains.filter((domain) => domain.challenge_mode === 'dns-01' && !domain.dns_provider_id && domain.status !== 'valid')
}

export async function  touchWaitingOrder(db: D1Database, userId: string, order: OrderRow, at: number): Promise<OrderRow> {
  if (at - order.updated_at < PENDING_HEARTBEAT_MS) return order
  await updateOrder(db, userId, order.id, { updated_at: at })
  return (await findOrder(db, userId, order.id)) ?? order
}

export async function  recordProviderMissing(
  db: D1Database,
  userId: string,
  order: OrderRow,
  domains: DomainRow[],
): Promise<void> {
  const since = Date.now() - PROVIDER_MISSING_EVENT_MS
  const seen = await db.prepare(`SELECT 1 AS seen FROM development_certhub_events
    WHERE user_id = ?1 AND order_id = ?2 AND kind = 'order.dns_provider_missing' AND created_at >= ?3
    LIMIT 1`).bind(userId, order.id, since).first<{ seen: number }>()
  if (seen) return
  await record(db, userId, order.id, 'system', 'order.dns_provider_missing', 'order.dns_provider_missing', 'warn', domains[0]?.id, {
    domains: domains.filter((domain) => domain.challenge_mode === 'dns-01' && !domain.dns_provider_id).map((domain) => domain.name),
  })
}

export async function autoBindMissingProviders(
  db: D1Database,
  userId: string,
  order: OrderRow,
  domains: DomainRow[],
  actor: CerthubActor,
): Promise<boolean> {
  const missing = domainsWithoutProvider(domains)
  if (missing.length === 0) return false
  const providers = (await listProviders(db, userId)).filter((provider) => provider.status !== 'disabled')
  let bound = false
  for (const domain of missing) {
    const providerId = matchProviderForDomain(domain.name, providers)
    if (!providerId) continue
    const provider = providers.find((entry) => entry.id === providerId)
    if (!provider) continue
    await updateDomain(db, userId, order.id, domain.id, {
      dns_provider_id: provider.id,
      dns_record_id: '',
      dns_record_name: '',
      dns_record_type: '',
      dns_record_value: '',
      status: 'pending',
      error_code: null,
      error_message: null,
      updated_at: now(),
    })
    await record(db, userId, order.id, actor, 'order.provider_bound', 'order.provider_bound', 'info', domain.id, {
      domain: domain.name,
      provider: provider.label,
      auto: true,
    })
    bound = true
  }
  if (!bound) return false
  // No version bump: this is a repair of a row the queue owns, and the next step's CAS guard reads
  // the version it finds here. A second concurrent repair would simply find the providers already set.
  await updateOrder(db, userId, order.id, { status: 'queued', updated_at: now() })
  return true
}

export async function  recordOrderFailed(
  db: D1Database,
  userId: string,
  order: OrderRow,
  actor: CerthubActor,
  failure: AcmeFailure,
): Promise<void> {
  if (failure.retryable) {
    const seen = await db.prepare(`SELECT 1 AS seen FROM development_certhub_events
      WHERE user_id = ?1 AND order_id = ?2 AND kind = 'order.failed' AND created_at >= ?3
      LIMIT 1`).bind(userId, order.id, Date.now() - ORDER_FAILED_EVENT_MS).first<{ seen: number }>()
    if (seen) return
  }
  await record(db, userId, order.id, actor, 'order.failed', 'order.failed', failure.retryable ? 'warn' : 'error', undefined, {
    kind: failure.kind,
    detail: failure.detail,
  })
}

async function deleteDomainDnsRecord(env: Env, db: D1Database, userId: string, domain: DomainRow): Promise<void> {
  if (!domain.dns_record_id || !domain.dns_provider_id) return
  const provider = await findProvider(db, userId, domain.dns_provider_id)
  if (!provider) return
  try {
    if (provider.kind === 'cloudflare') {
      await deleteDnsRecord(await providerToken(env, provider), provider.zone_id, domain.dns_record_id)
    } else if (provider.kind === 'dcv-delegate') {
      await deleteDelegatedTxt(env, domain.dns_record_id)
    }
  } catch (error) {
    console.warn('[certhub] dns record cleanup failed:', error instanceof Error ? error.name : 'unknown')
  }
}

/** Removes the TXT/CNAME records this order created and clears the stale pointers on its domains. */
export async function cleanupOrderDnsRecords(env: Env, db: D1Database, userId: string, orderId: string): Promise<void> {
  const domains = await listDomains(db, userId, orderId)
  for (const domain of domains) {
    await deleteDomainDnsRecord(env, db, userId, domain)
    if (domain.dns_record_id || domain.dns_record_name || domain.dns_record_type || domain.dns_record_value) {
      await updateDomain(db, userId, orderId, domain.id, {
        dns_record_id: '',
        dns_record_name: '',
        dns_record_type: '',
        dns_record_value: '',
        updated_at: now(),
      })
    }
  }
}

export async function  providerToken(env: Env, provider: { id: string; credential_ciphertext: string }): Promise<string> {
  const credential = await decryptCerthubDnsCredential(env, provider.id, provider.credential_ciphertext)
  if (!credential) throw new ApiError(503, 'vault_unavailable', 'The DNS provider credential could not be decrypted')
  return credential.token
}

/** The order states in which a domain may still change its provider: everything before the CA decides. */
const PROVIDER_BINDABLE = new Set(['queued', 'creating_order', 'awaiting_dns', 'awaiting_http', 'validating'])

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
export async function bindOrderDomainProvider(
  env: Env,
  db: D1Database,
  userId: string,
  orderId: string,
  domainId: string,
  providerId: string,
  actor: CerthubActor,
): Promise<OrderRow> {
  const order = await findOrder(db, userId, orderId)
  if (!order) throw ApiError.notFound('The certificate order was not found')
  if (!PROVIDER_BINDABLE.has(order.status)) {
    throw new ApiError(409, 'order_state_conflict', 'This order has reached a state where its DNS provider cannot change')
  }
  const domain = await findDomain(db, userId, orderId, domainId)
  if (!domain) throw ApiError.notFound('The domain was not found')
  if (domain.challenge_mode !== 'dns-01') {
    throw new ApiError(409, 'order_state_conflict', 'Only a DNS-01 domain uses a DNS provider')
  }
  const next = providerId ? await findProvider(db, userId, providerId) : null
  if (providerId && !next) throw ApiError.notFound('The DNS provider was not found')
  if (next) {
    if (next.status === 'disabled') throw new ApiError(409, 'order_state_conflict', 'The DNS provider is disabled')
    if (next.kind === 'dcv-delegate' && !dcvAvailable(env)) {
      throw new ApiError(503, 'config_unavailable', 'The deployment has no DCV delegation credentials')
    }
    if (next.kind === 'cloudflare' && !next.credential_ciphertext) {
      throw ApiError.badRequest('The DNS provider has no API token')
    }
  }
  if (domain.dns_provider_id === (next?.id ?? '')) return order

  if (domain.dns_record_id && domain.dns_provider_id) {
    const previous = await findProvider(db, userId, domain.dns_provider_id)
    if (previous?.kind === 'cloudflare') {
      await deleteDnsRecord(await providerToken(env, previous), previous.zone_id, domain.dns_record_id)
    } else if (previous?.kind === 'dcv-delegate') {
      await deleteDelegatedTxt(env, domain.dns_record_id)
    }
  }

  await updateDomain(db, userId, orderId, domainId, {
    dns_provider_id: next?.id ?? '',
    dns_record_id: '',
    dns_record_name: '',
    dns_record_type: '',
    dns_record_value: '',
    status: 'pending',
    error_code: null,
    error_message: null,
    updated_at: now(),
  })
  const at = now()
  const changed = await updateOrder(db, userId, orderId, {
    status: 'queued',
    updated_at: at,
    version: order.version + 1,
  }, order.version)
  if (!changed) throw ApiError.conflict('The order changed while its DNS provider was being bound')
  await record(db, userId, orderId, actor, 'order.provider_bound', 'order.provider_bound', 'info', domainId, {
    domain: domain.name,
    provider: next?.label ?? '',
  })
  await enqueueJob(db, { userId, orderId, kind: 'advance', runAfter: at })
  return (await findOrder(db, userId, orderId))!
}
