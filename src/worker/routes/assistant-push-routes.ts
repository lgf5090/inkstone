/** Web push configuration and subscription routes for the assistant API. */
import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { AssistantStore } from '../assistant/store'
import { describeSubscription, pushConfigStatus, pushEndpointProblem, pushKeyProblem, vapidProblem, type PushSubscriptionView } from '../assistant/push'
import { requiredId, store } from './assistant-route-support'
export const pushRoutes = new Hono<AppBindings>()
// ---------------------------------------------------------------------- push

/**
 * The devices a reader has asked this account to notify.
 *
 * Two rules and they are both about credentials. Nothing here reads another account's rows: every call goes
 * through `store(c)`, whose statements carry the signed-in `user_id`, and the delete is looked up by
 * (account, row id) so an id lifted off another account's list removes nothing. And no response ever carries
 * the triple back: `describeSubscription` renders each endpoint as the push service's origin plus a short
 * digest, because any real piece of the path is a piece of the token — and on a short-path service the whole
 * token is the first piece. The row's own id is what a reader hands back to undo a subscription: a handle for
 * their own row, not a credential, which is why the list is readable and revocable from one screen without
 * ever showing the endpoint or a prefix of it.
 */

/** The account's devices in the one redacted view every push route answers with. */
export async function describeDevices(s: AssistantStore): Promise<PushSubscriptionView[]> {
  return await Promise.all((await s.listPushSubscriptions()).map(describeSubscription))
}

/** The trimmed endpoint a validated body carries, or the problem with it. */
export function pushEndpoint(value: unknown): string {
  const problem = pushEndpointProblem(value)
  if (problem) throw ApiError.badRequest(problem)
  return (value as string).trim()
}

pushRoutes.get('/push/config', async (c) => c.json(pushConfigStatus(c.env)))

/**
 * The account's devices, read without writing anything first.
 *
 * Deliberately unpaginated, and that is a claim about this table rather than a shortcut: a row is one browser
 * subscription, so the list is bounded by how many devices one reader actually owns — a laptop, a phone,
 * maybe a tablet. Every paginated list in this file walks a table that grows without bound (messages,
 * conversations, files, usage days). A page boundary here would only let the settings screen open with two
 * thirds of the reader's devices on it and no way to tell that the rest exists.
 *
 * The answer is the same redacted view a write already returns — `describeSubscription`, one row per device,
 * endpoint digest and row id and the failure ledger — and it is scoped the same way: `store(c)` carries the
 * signed-in `user_id` into the statement, so this route cannot name another account's row.
 */
pushRoutes.get('/push/subscriptions', async (c) => {
  const s = store(c)
  return c.json({ subscriptions: await describeDevices(s) })
})

pushRoutes.post('/push/subscriptions', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.small)
  const endpoint = pushEndpoint(body.endpoint)
  const keys = body.keys
  if (!keys || typeof keys !== 'object' || Array.isArray(keys)) {
    throw ApiError.badRequest('keys must be the { p256dh, auth } pair the browser produced.')
  }
  const pair = keys as Record<string, unknown>
  const keyProblem = pushKeyProblem(pair.p256dh, 'p256dh') ?? pushKeyProblem(pair.auth, 'auth')
  if (keyProblem) throw ApiError.badRequest(keyProblem)
  const configuration = vapidProblem(c.env)
  if (configuration) {
    // A deployment with no keys can store this row and deliver nothing with it, which is a subscription that
    // quietly never works. Say so with the same sentence `/push/config` gives the interface.
    throw new ApiError(500, 'server_misconfigured', configuration)
  }
  const s = store(c)
  const saved = await s.upsertPushSubscription({ endpoint, p256dh: (pair.p256dh as string).trim(), auth: (pair.auth as string).trim() })
  // `deviceId` names the row this browser's endpoint resolves to, so the screen can mark its own device
  // without ever being given back the address it just sent. It is the row's id and not a credential: an id
  // of this account does nothing on its own beyond naming one row of this account's own list.
  return c.json({ deviceId: saved.id, subscriptions: await describeDevices(s) }, 201)
})

pushRoutes.delete('/push/subscriptions/:id', async (c) => {
  // Removal is allowed even with no VAPID keys configured: dropping a credential is never the operation that
  // needs the deployment to be able to send.
  //
  // The row's own id is the handle, and `requiredId` is the shape check this file already uses for every id
  // in a path: a string that is not an id is refused as "not found" rather than as a field error, because
  // explaining the difference would be telling the caller which ids the table holds. The delete binds the
  // signed-in account into the statement, so an id copied out of another account's answer removes nothing
  // and is answered as the failure it is rather than as a success.
  const s = store(c)
  if (!await s.deletePushSubscriptionById(requiredId(c.req.param('id')))) {
    throw ApiError.notFound('No device subscribed for this account carries that id.')
  }
  return c.json({ removed: true, subscriptions: await describeDevices(s) })
})
