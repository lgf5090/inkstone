import type { Context } from 'hono'
import type { AppBindings } from '../../env'
import { dispatchMemoWebhookEvents, type MemoWebhookEvent } from '../../memos/webhooks'

/** Hand memo webhook activities to the execution context without failing the write when none exists. */
export function scheduleMemoWebhookEvents(
  c: Context<AppBindings>,
  userId: string,
  events: readonly MemoWebhookEvent[],
  origin: string,
): void {
  if (!events.length) return
  const delivery = dispatchMemoWebhookEvents(c.env, userId, events, origin)
  try {
    c.executionCtx.waitUntil(delivery)
  } catch (error) {
    console.warn('[inkstone] Memo webhook has no execution context', error)
    void delivery
  }
}