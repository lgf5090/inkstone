import type { Env } from '../../env'
import type { CerthubAction, CerthubActor } from '@shared/development/certhub/types'
import { enqueueJob } from './store'
import { handleOrderAction, type AdvanceResult } from './state-machine'

export async function runOrderAction(
  env: Env,
  db: D1Database,
  userId: string,
  orderId: string,
  action: CerthubAction,
  actor: CerthubActor,
  options: { domainId?: string; revokeReason?: number } = {},
): Promise<AdvanceResult> {
  const result = await handleOrderAction(env, db, userId, orderId, action, actor, options)
  if (result.retryAfterMs > 0) {
    await enqueueJob(db, { userId, orderId, kind: 'advance', runAfter: Date.now() + result.retryAfterMs })
  }
  return result
}