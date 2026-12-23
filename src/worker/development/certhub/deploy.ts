import { createHmac } from 'node:crypto'
import type { Env } from '../../env'
import { decryptCerthubDeploySecret, decryptCerthubOrderKey } from '../../lib/crypto'
import { appendEvent, findOrder, listDomains } from './store'
import { readCerthubText } from './storage'
import { splitCertificateChain } from './crypto/pem'

export interface DeployResult {
  ok: boolean
  skipped?: boolean
  errorCode?: string
}

export async function deployOrderCertificate(
  env: Env,
  db: D1Database,
  userId: string,
  orderId: string,
): Promise<DeployResult> {
  const settings = await db.prepare(`SELECT deploy_webhook_url, deploy_webhook_ciphertext
    FROM development_certhub_settings WHERE user_id = ?1`).bind(userId).first<{
      deploy_webhook_url: string
      deploy_webhook_ciphertext: string
    }>()
  const url = settings?.deploy_webhook_url?.trim() ?? ''
  if (!url) return { ok: true, skipped: true }
  const order = await findOrder(db, userId, orderId)
  if (!order) return { ok: false, errorCode: 'order_not_found' }
  const fullchain = order.cert_object_key ? await readCerthubText(env, order.cert_object_key) : null
  if (!fullchain) return failDeploy(db, userId, orderId, 'certificate_missing')
  const { chain } = splitCertificateChain(fullchain)
  const keyCiphertext = order.key_object_key && order.key_purged_at === null
    ? await readCerthubText(env, order.key_object_key)
    : null
  const privateKey = keyCiphertext ? await decryptCerthubOrderKey(env, order.id, keyCiphertext) : null
  const domains = await listDomains(db, userId, orderId)
  const body = JSON.stringify({
    event: 'certificate.issued',
    orderId: order.id,
    domains: domains.map((domain) => (domain.wildcard === 1 ? `*.${domain.name}` : domain.name)),
    certNotAfter: order.cert_not_after,
    fullchain,
    chain,
    ...(privateKey ? { privateKey } : {}),
  })
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'CertHub-Deploy/1',
    'X-Certhub-Event': 'certificate.issued',
  }
  if (settings?.deploy_webhook_ciphertext) {
    const secret = await decryptCerthubDeploySecret(env, userId, settings.deploy_webhook_ciphertext)
    if (!secret) return failDeploy(db, userId, orderId, 'webhook_secret_unavailable')
    headers['X-Certhub-Signature'] = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`
  }
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
    })
    if (response.body) {
      await response.body.cancel().catch((reason) => {
        console.warn('[certhub] deploy response cancel failed:', reason instanceof Error ? reason.name : 'unknown')
      })
    }
    if (!response.ok) return failDeploy(db, userId, orderId, `http_${response.status}`)
    await appendEvent(db, {
      userId,
      orderId,
      actor: 'system',
      kind: 'deploy.sent',
      messageCode: 'deploy.sent',
      detail: { status: response.status },
    })
    return { ok: true }
  } catch (reason) {
    const errorCode = reason instanceof Error ? reason.name : 'network_error'
    return failDeploy(db, userId, orderId, errorCode)
  }
}

async function failDeploy(db: D1Database, userId: string, orderId: string, errorCode: string): Promise<DeployResult> {
  await appendEvent(db, {
    userId,
    orderId,
    actor: 'system',
    kind: 'deploy.failed',
    level: 'warn',
    messageCode: 'deploy.failed',
    detail: { errorCode },
  })
  return { ok: false, errorCode }
}