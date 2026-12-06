/**
 * `/api/cloudflare/platform` — Queues, Durable Object namespaces and Hyperdrive configs.
 *
 * All three are account-scoped. Reads fan out to Cloudflare and writes are audited. Durable Object
 * namespaces are created by deploying a Worker that declares the class, so this router exposes the
 * list and the namespace's objects but no namespace create/delete call that Cloudflare does not offer.
 */
import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { readJson } from '../../lib/request'
import { assertNotDemo, loadAccount, type LoadedAccount } from '../../cloudflare/accounts'
import { createAuditLog } from '../../cloudflare/audit'
import {
  createDurableObjectNamespace,
  createHyperdriveConfig,
  createQueue,
  createQueueConsumer,
  deleteDurableObjectNamespace,
  deleteHyperdriveConfig,
  deleteQueue,
  deleteQueueConsumer,
  getHyperdriveConfig,
  getQueue,
  listDurableObjectInstances,
  listDurableObjectNamespaces,
  listHyperdriveConfigs,
  listQueueConsumers,
  listQueues,
  purgeQueue,
  pushQueueMessage,
  type HyperdriveOriginInput,
  type QueueConsumerInput,
  type QueueMessageInput,
} from '../../cloudflare/platform'
import {
  createTurnstileWidget,
  deleteTurnstileWidget,
  listTurnstileWidgets,
  parseTurnstileInput,
  rotateTurnstileSecret,
  updateTurnstileWidget,
} from '../../cloudflare/turnstile'

export const platformRouter = new Hono<AppBindings>()

type AppContext = import('hono').Context<AppBindings>

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,63}$/

function pathId(value: string, label: string): string {
  if (!SAFE_ID.test(value)) throw ApiError.badRequest(`Invalid ${label}`)
  return value
}

function requiredText(value: unknown, label: string, max = 128): string {
  if (typeof value !== 'string') throw ApiError.badRequest(`${label} is required`)
  const text = value.trim()
  if (!text) throw ApiError.badRequest(`${label} is required`)
  if (text.length > max) throw ApiError.badRequest(`${label} is too long`)
  return text
}

function nameText(value: unknown, label: string): string {
  const text = requiredText(value, label)
  if (!SAFE_NAME.test(text)) throw ApiError.badRequest(`${label} contains characters Cloudflare does not allow`)
  return text
}

function portNumber(value: unknown): number {
  const port = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw ApiError.badRequest('Port must be between 1 and 65535')
  return port
}

function optionalWholeNumber(value: unknown, label: string, min: number, max: number): number {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(number) || number < min || number > max) {
    throw ApiError.badRequest(`${label} must be a whole number between ${min} and ${max}`)
  }
  return number
}

async function loadPlatformAccount(c: AppContext): Promise<LoadedAccount> {
  const account = await loadAccount(c.env, c.get('userId'), c.req.param('accountId') ?? '')
  if (!account.row.cf_account_id) throw ApiError.badRequest('That account has no Cloudflare account id yet')
  return account
}

async function auditWrite(c: AppContext, accountId: string, action: string, target: string, detail: string): Promise<void> {
  await createAuditLog(c.env, c.get('userId'), accountId, action, target, detail, 'success')
}

// ---------------------------------------------------------------------------------------------
// Queues.
// ---------------------------------------------------------------------------------------------

platformRouter.get('/:accountId/queues', async (c) => {
  const account = await loadPlatformAccount(c)
  return c.json({ queues: await listQueues(account.auth, account.row.cf_account_id ?? '') })
})

platformRouter.get('/:accountId/queues/:queueId', async (c) => {
  const account = await loadPlatformAccount(c)
  const queueId = pathId(c.req.param('queueId'), 'queue id')
  const queue = await getQueue(account.auth, account.row.cf_account_id ?? '', queueId)
  if (!queue) throw new ApiError(404, 'not_found', 'That queue does not exist')
  return c.json({ queue })
})

platformRouter.post('/:accountId/queues', async (c) => {
  const account = await loadPlatformAccount(c)
  const body = await readJson<Record<string, unknown>>(c)
  const name = nameText(body.name, 'Queue name')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const queue = await createQueue(account.auth, account.row.cf_account_id ?? '', name)
  await auditWrite(c, account.row.id, 'create_queue', queue.id, queue.name)
  return c.json(queue, 201)
})

platformRouter.delete('/:accountId/queues/:queueId', async (c) => {
  const account = await loadPlatformAccount(c)
  const queueId = pathId(c.req.param('queueId'), 'queue id')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const queue = await getQueue(account.auth, account.row.cf_account_id ?? '', queueId).catch(() => null)
  await deleteQueue(account.auth, account.row.cf_account_id ?? '', queueId)
  await auditWrite(c, account.row.id, 'delete_queue', queueId, queue?.name ?? 'queue deleted')
  return c.json({ deleted: true })
})

platformRouter.get('/:accountId/queues/:queueId/consumers', async (c) => {
  const account = await loadPlatformAccount(c)
  const queueId = pathId(c.req.param('queueId'), 'queue id')
  return c.json({ consumers: await listQueueConsumers(account.auth, account.row.cf_account_id ?? '', queueId) })
})

platformRouter.post('/:accountId/queues/:queueId/consumers', async (c) => {
  const account = await loadPlatformAccount(c)
  const queueId = pathId(c.req.param('queueId'), 'queue id')
  const body = await readJson<Record<string, unknown>>(c)
  const input: QueueConsumerInput = {
    scriptName: requiredText(body.scriptName, 'Consumer Worker name', 63),
    ...(typeof body.deadLetterQueue === 'string' && body.deadLetterQueue.trim()
      ? { deadLetterQueue: body.deadLetterQueue.trim() }
      : {}),
    ...(body.batchSize !== undefined ? { batchSize: optionalWholeNumber(body.batchSize, 'Batch size', 1, 100) } : {}),
    ...(body.maxRetries !== undefined ? { maxRetries: optionalWholeNumber(body.maxRetries, 'Max retries', 0, 100) } : {}),
    ...(body.maxWaitTimeMs !== undefined ? { maxWaitTimeMs: optionalWholeNumber(body.maxWaitTimeMs, 'Max wait time', 0, 60_000) } : {}),
    ...(body.maxConcurrency !== undefined ? { maxConcurrency: optionalWholeNumber(body.maxConcurrency, 'Max concurrency', 1, 250) } : {}),
    ...(body.retryDelay !== undefined ? { retryDelay: optionalWholeNumber(body.retryDelay, 'Retry delay', 0, 86_400) } : {}),
  }
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const consumer = await createQueueConsumer(account.auth, account.row.cf_account_id ?? '', queueId, input)
  await auditWrite(c, account.row.id, 'create_queue_consumer', consumer.id, `${queueId} -> ${consumer.scriptName}`)
  return c.json(consumer, 201)
})

platformRouter.delete('/:accountId/queues/:queueId/consumers/:consumerId', async (c) => {
  const account = await loadPlatformAccount(c)
  const queueId = pathId(c.req.param('queueId'), 'queue id')
  const consumerId = pathId(c.req.param('consumerId'), 'consumer id')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  await deleteQueueConsumer(account.auth, account.row.cf_account_id ?? '', queueId, consumerId)
  await auditWrite(c, account.row.id, 'delete_queue_consumer', consumerId, queueId)
  return c.json({ deleted: true })
})

platformRouter.post('/:accountId/queues/:queueId/purge', async (c) => {
  const account = await loadPlatformAccount(c)
  const queueId = pathId(c.req.param('queueId'), 'queue id')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const status = await purgeQueue(account.auth, account.row.cf_account_id ?? '', queueId)
  await auditWrite(c, account.row.id, 'purge_queue', queueId, 'all messages permanently deleted')
  return c.json(status)
})

platformRouter.post('/:accountId/queues/:queueId/messages', async (c) => {
  const account = await loadPlatformAccount(c)
  const queueId = pathId(c.req.param('queueId'), 'queue id')
  const body = await readJson<Record<string, unknown>>(c)
  const input: QueueMessageInput = {
    body: requiredText(body.body, 'Message body', 128 * 1024),
    contentType: body.contentType === 'json' ? 'json' : 'text',
    ...(body.delaySeconds !== undefined
      ? { delaySeconds: optionalWholeNumber(body.delaySeconds, 'Delay', 0, 86_400) }
      : {}),
  }
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const result = await pushQueueMessage(account.auth, account.row.cf_account_id ?? '', queueId, input)
  await auditWrite(c, account.row.id, 'push_queue_message', queueId, `${input.contentType} message`)
  return c.json(result)
})

// ---------------------------------------------------------------------------------------------
// Turnstile widgets. The widget secret is returned only by the rotation call and is never stored
// by this app.
// ---------------------------------------------------------------------------------------------

platformRouter.get('/:accountId/turnstile/widgets', async (c) => {
  const account = await loadPlatformAccount(c)
  return c.json({ widgets: await listTurnstileWidgets(account.auth, account.row.cf_account_id ?? '') })
})

platformRouter.post('/:accountId/turnstile/widgets', async (c) => {
  const account = await loadPlatformAccount(c)
  const input = parseTurnstileInput(await readJson<Record<string, unknown>>(c))
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const widget = await createTurnstileWidget(account.auth, account.row.cf_account_id ?? '', input)
  await auditWrite(c, account.row.id, 'create_turnstile_widget', widget.sitekey, widget.name)
  return c.json(widget, 201)
})

platformRouter.put('/:accountId/turnstile/widgets/:sitekey', async (c) => {
  const account = await loadPlatformAccount(c)
  const sitekey = pathId(c.req.param('sitekey'), 'sitekey')
  const input = parseTurnstileInput(await readJson<Record<string, unknown>>(c))
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const widget = await updateTurnstileWidget(account.auth, account.row.cf_account_id ?? '', sitekey, input)
  await auditWrite(c, account.row.id, 'update_turnstile_widget', sitekey, widget.name)
  return c.json(widget)
})

platformRouter.delete('/:accountId/turnstile/widgets/:sitekey', async (c) => {
  const account = await loadPlatformAccount(c)
  const sitekey = pathId(c.req.param('sitekey'), 'sitekey')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  await deleteTurnstileWidget(account.auth, account.row.cf_account_id ?? '', sitekey)
  await auditWrite(c, account.row.id, 'delete_turnstile_widget', sitekey, 'widget deleted')
  return c.json({ deleted: true })
})

platformRouter.post('/:accountId/turnstile/widgets/:sitekey/rotate', async (c) => {
  const account = await loadPlatformAccount(c)
  const sitekey = pathId(c.req.param('sitekey'), 'sitekey')
  const body = await readJson<Record<string, unknown>>(c)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const rotated = await rotateTurnstileSecret(
    account.auth,
    account.row.cf_account_id ?? '',
    sitekey,
    body.invalidateImmediately !== false,
  )
  await auditWrite(c, account.row.id, 'rotate_turnstile_secret', sitekey, 'secret rotated')
  return c.json(rotated)
})

// ---------------------------------------------------------------------------------------------
// Durable Object namespaces. Account-level creation only produces SQLite-backed namespaces; the
// namespace's class still arrives through a Worker deployment.
// ---------------------------------------------------------------------------------------------

platformRouter.get('/:accountId/durable-objects', async (c) => {
  const account = await loadPlatformAccount(c)
  return c.json({ namespaces: await listDurableObjectNamespaces(account.auth, account.row.cf_account_id ?? '') })
})

platformRouter.post('/:accountId/durable-objects', async (c) => {
  const account = await loadPlatformAccount(c)
  const body = await readJson<Record<string, unknown>>(c)
  const name = nameText(body.name, 'Namespace name')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const namespace = await createDurableObjectNamespace(account.auth, account.row.cf_account_id ?? '', name)
  await auditWrite(c, account.row.id, 'create_do_namespace', namespace.id, namespace.name)
  return c.json(namespace, 201)
})

platformRouter.delete('/:accountId/durable-objects/:namespaceId', async (c) => {
  const account = await loadPlatformAccount(c)
  const namespaceId = pathId(c.req.param('namespaceId'), 'namespace id')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  await deleteDurableObjectNamespace(account.auth, account.row.cf_account_id ?? '', namespaceId)
  await auditWrite(c, account.row.id, 'delete_do_namespace', namespaceId, 'namespace deleted')
  return c.json({ deleted: true })
})

platformRouter.get('/:accountId/durable-objects/:namespaceId/objects', async (c) => {
  const account = await loadPlatformAccount(c)
  const namespaceId = pathId(c.req.param('namespaceId'), 'namespace id')
  return c.json({ objects: await listDurableObjectInstances(account.auth, account.row.cf_account_id ?? '', namespaceId) })
})

// ---------------------------------------------------------------------------------------------
// Hyperdrive. The origin password is write-only and is never echoed by Cloudflare or by this API.
// ---------------------------------------------------------------------------------------------

platformRouter.get('/:accountId/hyperdrive', async (c) => {
  const account = await loadPlatformAccount(c)
  return c.json({ configs: await listHyperdriveConfigs(account.auth, account.row.cf_account_id ?? '') })
})

platformRouter.get('/:accountId/hyperdrive/:configId', async (c) => {
  const account = await loadPlatformAccount(c)
  const configId = pathId(c.req.param('configId'), 'config id')
  const config = await getHyperdriveConfig(account.auth, account.row.cf_account_id ?? '', configId)
  if (!config) throw new ApiError(404, 'not_found', 'That Hyperdrive config does not exist')
  return c.json({ config })
})

platformRouter.post('/:accountId/hyperdrive', async (c) => {
  const account = await loadPlatformAccount(c)
  const body = await readJson<Record<string, unknown>>(c)
  const name = nameText(body.name, 'Config name')
  const original = body.origin && typeof body.origin === 'object' ? body.origin as Record<string, unknown> : {}
  const scheme = original.scheme === 'mysql' ? 'mysql' : original.scheme === 'postgresql' ? 'postgresql' : 'postgres'
  const origin: HyperdriveOriginInput = {
    scheme,
    host: requiredText(original.host, 'Host', 200),
    port: portNumber(original.port),
    database: requiredText(original.database, 'Database', 128),
    user: requiredText(original.user, 'User', 128),
    password: requiredText(original.password, 'Password', 512),
  }
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const config = await createHyperdriveConfig(account.auth, account.row.cf_account_id ?? '', name, origin)
  await auditWrite(c, account.row.id, 'create_hyperdrive', config.id, config.name)
  return c.json(config, 201)
})

platformRouter.delete('/:accountId/hyperdrive/:configId', async (c) => {
  const account = await loadPlatformAccount(c)
  const configId = pathId(c.req.param('configId'), 'config id')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const config = await getHyperdriveConfig(account.auth, account.row.cf_account_id ?? '', configId).catch(() => null)
  await deleteHyperdriveConfig(account.auth, account.row.cf_account_id ?? '', configId)
  await auditWrite(c, account.row.id, 'delete_hyperdrive', configId, config?.name ?? 'config deleted')
  return c.json({ deleted: true })
})
