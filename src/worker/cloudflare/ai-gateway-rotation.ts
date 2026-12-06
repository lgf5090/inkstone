/**
 * Whether the relay may spread one reader's requests across every AI account.
 *
 * Off is the default and a missing value means off. In that mode the relay keeps using a single
 * account — the one the reader designates, or else the oldest eligible account — and a request that
 * account cannot serve fails instead of silently moving to another. Rotation is a deliberate opt-in
 * because spreading requests across several accounts to stay inside a free allowance is the reader's
 * compliance decision, not a default the app makes for them.
 */
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { readSettings, setSetting } from './settings'

export const AI_GATEWAY_ROTATION_KEY = 'ai_gateway_rotation_enabled'
export const AI_GATEWAY_ROTATION_ACCOUNT_KEY = 'ai_gateway_rotation_account_id'

export interface GatewayRotation {
  enabled: boolean
  /** The single account used while rotation is off; empty means the oldest eligible account. */
  accountId: string
}

export const DEFAULT_GATEWAY_ROTATION: GatewayRotation = { enabled: false, accountId: '' }

export async function readGatewayRotation(env: Env, userId: string): Promise<GatewayRotation> {
  const settings = await readSettings(env, userId)
  return {
    enabled: settings[AI_GATEWAY_ROTATION_KEY] === '1',
    accountId: settings[AI_GATEWAY_ROTATION_ACCOUNT_KEY] ?? '',
  }
}

export async function saveGatewayRotation(
  env: Env,
  userId: string,
  input: { enabled: boolean; accountId?: string | null; acknowledgeRisk?: boolean },
): Promise<GatewayRotation> {
  const current = await readGatewayRotation(env, userId)
  const accountId = (input.accountId ?? '').trim()
  if (accountId && !/^[A-Za-z0-9_-]{1,64}$/.test(accountId)) {
    throw ApiError.badRequest('Invalid Cloudflare account id')
  }
  if (input.enabled && !current.enabled && input.acknowledgeRisk !== true) {
    throw ApiError.badRequest('Enabling cross-account AI rotation requires explicit acknowledgement of the terms risk')
  }
  await setSetting(env, userId, AI_GATEWAY_ROTATION_KEY, input.enabled ? '1' : '0')
  await setSetting(env, userId, AI_GATEWAY_ROTATION_ACCOUNT_KEY, accountId)
  return { enabled: input.enabled, accountId }
}
