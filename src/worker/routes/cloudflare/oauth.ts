/**
 * `/api/cloudflare/oauth` — Cloudflare OAuth sign-in, status, refresh and revocation.
 *
 * The callback is a top-level browser navigation back from dash.cloudflare.com, so it answers with a
 * redirect to the account screen rather than JSON. All other routes are ordinary session routes; the
 * scope list is editable because the OAuth client decides which scopes are actually allowed.
 */
import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { readJson } from '../../lib/request'
import { createMinuteBudget } from '../../lib/rate-limit'
import { loadSession } from '../../middleware/auth'
import { assertNotDemo, getAccountRow } from '../../cloudflare/accounts'
import { createAuditLog } from '../../cloudflare/audit'
import { deleteAccountCredentials, readAccountCredentials } from '../../cloudflare/credentials'
import {
  CLOUDFLARE_OAUTH_CALLBACK_PATH,
  CLOUDFLARE_OAUTH_DEFAULT_SCOPES,
  completeCloudflareOAuth,
  isCloudflareOAuthConfigured,
  readOAuthStatus,
  refreshOAuthAccount,
  revokeCloudflareOAuth,
  startCloudflareOAuth,
} from '../../cloudflare/oauth'

export const cloudflareOAuthRouter = new Hono<AppBindings>()

type AppContext = import('hono').Context<AppBindings>

const OAUTH_BODY_LIMIT = 8 * 1024
const OAUTH_START_BUDGET_PER_MINUTE = 10
const takeStartBudget = createMinuteBudget(
  OAUTH_START_BUDGET_PER_MINUTE,
  'Too many Cloudflare sign-in attempts. Try again in a minute',
)

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/

function pathId(value: string, label: string): string {
  if (!SAFE_ID.test(value)) throw ApiError.badRequest(`Invalid ${label}`)
  return value
}

function errorCode(error: unknown): string {
  if (!(error instanceof ApiError)) return 'failed'
  if (error.code === 'cloudflare_oauth_no_accounts') return 'no_accounts'
  if (error.status === 400) return 'invalid_state'
  return 'failed'
}

async function audit(
  c: AppContext,
  accountId: string,
  action: string,
  target: string,
  detail: string,
): Promise<void> {
  await createAuditLog(c.env, c.get('userId'), accountId, action, target, detail, 'success')
}

cloudflareOAuthRouter.get('/config', (c) => {
  return c.json({
    configured: isCloudflareOAuthConfigured(c.env),
    defaultScopes: [...CLOUDFLARE_OAUTH_DEFAULT_SCOPES],
    callbackPath: CLOUDFLARE_OAUTH_CALLBACK_PATH,
  })
})

cloudflareOAuthRouter.post('/start', async (c) => {
  takeStartBudget(c.get('userId'))
  const body = await readJson<Record<string, unknown>>(c, OAUTH_BODY_LIMIT)
  const started = await startCloudflareOAuth(c.env, c.get('userId'), {
    scopes: body.scopes,
    redirectTo: body.redirectTo,
    origin: new URL(c.req.url).origin,
  })
  return c.json(started)
})

/**
 * The provider sends the reader's browser here. The state row, not the route, binds the reply to
 * this session; tokens never appear in the redirect. The route is exempt from `requireAuth`: a
 * session that expired while the consent page was open still gets a redirect to the accounts page
 * carrying `oauth=unauthenticated`, so the session is read here when the upstream middleware did not
 * already populate it.
 */
cloudflareOAuthRouter.get('/callback', async (c) => {
  if (!c.get('userId')) await loadSession(c, async () => {})
  const userId = c.get('userId')
  if (!userId) return c.redirect('/cloudflare/accounts?oauth=unauthenticated', 302)
  if (c.req.query('error')) return c.redirect('/cloudflare/accounts?oauth=access_denied', 302)
  try {
    const completed = await completeCloudflareOAuth(c.env, userId, {
      code: c.req.query('code'),
      state: c.req.query('state'),
      origin: new URL(c.req.url).origin,
    })
    const separator = completed.redirectTo.includes('?') ? '&' : '?'
    return c.redirect(
      `${completed.redirectTo}${separator}oauth=connected&accounts=${completed.accountIds.length}`,
      302,
    )
  } catch (error) {
    if (error instanceof ApiError) {
      return c.redirect(`/cloudflare/accounts?oauth=${errorCode(error)}`, 302)
    }
    console.warn('[inkstone] Cloudflare OAuth callback failed:', error instanceof Error ? error.message : 'unknown')
    return c.redirect('/cloudflare/accounts?oauth=failed', 302)
  }
})

cloudflareOAuthRouter.get('/:accountId/status', async (c) => {
  const accountId = pathId(c.req.param('accountId'), 'account id')
  const userId = c.get('userId')
  const row = await getAccountRow(c.env, userId, accountId)
  if (!row) throw ApiError.notFound('That Cloudflare account does not exist')
  if (row.auth_type !== 'oauth') throw ApiError.badRequest('That account does not use OAuth')
  const credentials = (await readAccountCredentials(c.env, accountId)) ?? {}
  return c.json(readOAuthStatus(c.env, credentials))
})

cloudflareOAuthRouter.post('/:accountId/refresh', async (c) => {
  const accountId = pathId(c.req.param('accountId'), 'account id')
  const userId = c.get('userId')
  const row = await getAccountRow(c.env, userId, accountId)
  if (!row) throw ApiError.notFound('That Cloudflare account does not exist')
  if (row.auth_type !== 'oauth') throw ApiError.badRequest('That account does not use OAuth')
  await assertNotDemo(c.env, userId, accountId)
  const refreshed = await refreshOAuthAccount(c.env, accountId)
  await audit(c, accountId, 'oauth_refresh', row.name, 'access token refreshed')
  return c.json(readOAuthStatus(c.env, refreshed))
})

cloudflareOAuthRouter.post('/:accountId/revoke', async (c) => {
  const accountId = pathId(c.req.param('accountId'), 'account id')
  const userId = c.get('userId')
  const row = await getAccountRow(c.env, userId, accountId)
  if (!row) throw ApiError.notFound('That Cloudflare account does not exist')
  if (row.auth_type !== 'oauth') throw ApiError.badRequest('That account does not use OAuth')
  await assertNotDemo(c.env, userId, accountId)
  const credentials = (await readAccountCredentials(c.env, accountId)) ?? {}
  await revokeCloudflareOAuth(c.env, credentials)
  await deleteAccountCredentials(c.env, accountId)
  await c.env.DB.prepare(
    'UPDATE cloudflare_account SET has_credentials = 0, is_active = 0, updated_at = ? WHERE user_id = ? AND id = ?',
  ).bind(Date.now(), userId, accountId).run()
  await audit(c, accountId, 'oauth_revoke', row.name, 'authorization revoked')
  return c.json({ revoked: true })
})
