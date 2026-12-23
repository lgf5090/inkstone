import type { Env } from '../../env'
import { ApiError } from '../../lib/errors'
import { newId } from '../../lib/id'
import { CERTHUB_LIMITS } from '@shared/development/certhub/limits'
import { normalizeOrderTags, subjectFromInput, validateDomainRows, type ValidatedDomain } from '@shared/development/certhub/validation'
import type { CerthubActor, CerthubOrderView } from '@shared/development/certhub/types'
import { ensureAccount } from './accounts'
import { assertCanCreateOrder } from './quota'
import { certhubValidationApiError } from './validation-error'
import {
  appendEvent,
  countActiveOrders,
  countLiveCertificates,
  deleteOrderRows,
  enqueueJob,
  findOrderByIdempotency,
  findProvider,
  insertOrder,
  listDomains,
  orderWithDomains,
  readSettings,
  releaseUsage,
  tryReserveUsage,
  usageDay,
  usageMonth,
} from './store'
import { sha256Hex } from '../../lib/encoding'
import type { CerthubKeyAlgorithm, CerthubCa, CerthubSubject } from '@shared/development/certhub/types'

export interface CreateOrderInput {
  domains: Array<{ name: string; wildcard?: boolean; primary?: boolean; challengeMode?: 'dns-01' | 'http-01'; dnsProviderId?: string }>
  ca?: CerthubCa
  keyAlgorithm?: CerthubKeyAlgorithm
  autoRenew?: boolean
  subject?: CerthubSubject
  tags?: string[]
  note?: string
}

export interface CreatedOrder {
  order: CerthubOrderView
  jobId: string
  reused: boolean
}

export async function createOrderForUser(
  env: Env,
  db: D1Database,
  userId: string,
  login: string,
  body: CreateOrderInput,
  actor: CerthubActor,
  idempotencyKey: string,
  environment: 'production' | 'staging',
): Promise<CreatedOrder> {
  const domains = parseDomains(body.domains)
  const settings = await readSettings(db, userId)
  const ca = body.ca ?? settings.defaultCa
  const keyAlgorithm = body.keyAlgorithm ?? settings.defaultKeyAlgorithm
  const subjectInput = subjectFromInput(body.subject)
  const autoRenew = body.autoRenew !== false
  const tags = normalizeOrderTags(body.tags ?? [])
  const note = (body.note ?? '').trim()
  const source = actor === 'api' ? 'api' as const : 'web' as const
  const requestHash = await sha256Hex(JSON.stringify({
    domains: domains.map((domain) => ({
      name: domain.name,
      wildcard: domain.wildcard,
      primary: domain.primary,
      challengeMode: domain.challengeMode,
      dnsProviderId: domain.dnsProviderId,
    })),
    ca,
    keyAlgorithm,
    autoRenew,
    subject: subjectInput,
    tags,
    note,
    environment,
  }))
  if (idempotencyKey) {
    const existing = await findOrderByIdempotency(db, userId, idempotencyKey)
    if (existing) {
      if (existing.request_hash && existing.request_hash !== requestHash) {
        throw new ApiError(409, 'conflict', 'The idempotency key was already used for a different request')
      }
      return { order: orderWithDomains(existing, await listDomains(db, userId, existing.id)), jobId: '', reused: true }
    }
  }
  const context = await assertCanCreateOrder(db, userId, ca, domains.length)
  for (const domain of domains) {
    if (domain.dnsProviderId && !(await findProvider(db, userId, domain.dnsProviderId))) {
      throw ApiError.badRequest('The selected DNS provider was not found')
    }
  }
  const { account } = await ensureAccount(env, db, userId, ca, environment, keyAlgorithm, login, context.config.acmeTimeoutMs)
  const dayPeriod = usageDay()
  const monthPeriod = usageMonth()
  const dayReserved = await tryReserveUsage(db, userId, 'orders_created', dayPeriod, context.config.maxOrdersPerDay)
  const monthReserved = dayReserved
    && await tryReserveUsage(db, userId, 'orders_created', monthPeriod, context.config.maxOrdersPerMonth)
  if (!dayReserved || !monthReserved) {
    if (dayReserved) await releaseUsage(db, userId, 'orders_created', dayPeriod)
    throw new ApiError(429, 'quota_exceeded', 'The certificate order quota has been reached')
  }
  const releaseReservation = async () => {
    await releaseUsage(db, userId, 'orders_created', monthPeriod)
    await releaseUsage(db, userId, 'orders_created', dayPeriod)
  }
  const now = Date.now()
  const orderId = newId()
  const order = {
    user_id: userId,
    id: orderId,
    account_id: account.id,
    ca,
    environment,
    key_algorithm: keyAlgorithm,
    status: 'queued' as const,
    subject_json: JSON.stringify(subjectInput),
    auto_renew: autoRenew ? 1 : 0,
    tags_json: JSON.stringify(tags),
    note,
    source,
    renew_at: null,
    renew_attempts: 0,
    order_expires_at: null,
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
    attempts: 0,
    last_attempt_at: null,
    lock_owner: null,
    locked_until: null,
    renew_from_order_id: null,
    idempotency_key: idempotencyKey,
    request_hash: requestHash,
    deleted_at: null,
    version: 1,
    created_at: now,
    updated_at: now,
  }
  const domainRows = domains.map((domain) => ({
    user_id: userId,
    id: newId(),
    order_id: orderId,
    name: domain.name,
    wildcard: domain.wildcard ? 1 : 0,
    is_primary: domain.primary ? 1 : 0,
    challenge_mode: domain.challengeMode,
    status: 'pending' as const,
    authz_url: '',
    challenge_url: '',
    challenge_token: '',
    key_authorization: '',
    dns_record_name: '',
    dns_record_type: '',
    dns_record_value: '',
    dns_provider_id: domain.dnsProviderId,
    dns_record_id: '',
    validated_at: null,
    error_code: null,
    error_message: null,
    created_at: now,
    updated_at: now,
  }))
  try {
    await insertOrder(db, { order, domains: domainRows })
  } catch (error) {
    await releaseReservation()
    if (idempotencyKey) {
      const existing = await findOrderByIdempotency(db, userId, idempotencyKey)
      if (existing) {
        return { order: orderWithDomains(existing, await listDomains(db, userId, existing.id)), jobId: '', reused: true }
      }
    }
    throw error
  }
  const activeOrders = await countActiveOrders(db, userId)
  const liveCerts = await countLiveCertificates(db, userId)
  const pendingExceeded = activeOrders > context.config.maxPendingOrders
  const activeExceeded = context.settings.maxActiveCerts > 0 && liveCerts > context.settings.maxActiveCerts
  if (pendingExceeded || activeExceeded) {
    await deleteOrderRows(db, userId, orderId)
    await releaseReservation()
    throw new ApiError(429, 'quota_exceeded', 'The certificate quota has been reached')
  }
  const job = await enqueueJob(db, { userId, orderId, kind: 'advance' })
  await appendEvent(db, {
    userId,
    orderId,
    actor,
    kind: 'order.queued',
    messageCode: 'order.queued',
    detail: { ca, domains: domains.length },
  })
  return { order: orderWithDomains(order, domainRows), jobId: job.id, reused: false }
}

export function orderLimit(): number {
  return CERTHUB_LIMITS.maxDomainsPerOrder
}

function parseDomains(rows: CreateOrderInput['domains']): ValidatedDomain[] {
  try {
    return validateDomainRows(rows, CERTHUB_LIMITS.maxDomainsPerOrderCeiling)
  } catch (error) {
    throw certhubValidationApiError(error) ?? error
  }
}
