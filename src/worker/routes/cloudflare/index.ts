/**
 * The `/api/cloudflare/*` surface.
 *
 * Everything under it needs a session: these routes act with a reader's own Cloudflare credentials,
 * and an unauthenticated caller has none. The one exception is the OAuth callback: the provider
 * returns the browser there as a top-level navigation, so it answers with a redirect to the accounts
 * page even when the session expired during consent, never with a JSON 401. The routers are mounted
 * with their static prefixes first — `/ai/chat/sessions` before `/ai`, `/workers/summary` inside that
 * router before its `/:accountId` arm — because Hono answers in registration order.
 */
import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { requireAuth } from '../../middleware/auth'
import { accountsRouter } from './accounts'
import { accountInfoRouter } from './account-info'
import { aiRouter } from './ai'
import { aiV1Router } from './ai-v1'
import { alertingRouter } from './alerting'
import { aiGatewayRouter } from './ai-gateway'
import { aiGatewayPlatformRouter } from './ai-gateway-platform'
import { auditLogRouter } from './audit-log'
import { auditLogsV2Router } from './audit-logs-v2'
import { browserRenderRouter } from './browser-render'
import { buildsRouter } from './builds'
import { chatSessionsRouter } from './chat-sessions'
import { dashboardRouter } from './dashboard'
import { dnsRouter } from './dns'
import { dnsSecurityRouter } from './dns-security'
import { networkRouter } from './network'
import { cloudflareOAuthRouter } from './oauth'
import { platformRouter } from './platform'
import { quotaRouter } from './quota'
import { cloudflareRateLimit } from './rate-limit'
import { securityToolsRouter } from './security'
import { settingsRouter } from './settings'
import { storageRouter } from './storage'
import { storeRouter } from './store'
import { tasksRouter } from './tasks'
import { toolboxRouter } from './toolbox'
import { tunnelsRouter } from './tunnels'
import { workersRouter } from './workers'
import { zeroTrustRouter } from './zero-trust'

export const cloudflareRoutes = new Hono<AppBindings>()

const OAUTH_CALLBACK_PATH = '/api/cloudflare/oauth/callback'

cloudflareRoutes.use('*', async (c, next) => {
  // The callback reads the session itself (see the OAuth router) so an expired session still lands
  // on the accounts page instead of a JSON 401; every other route requires one here.
  if (c.req.path === OAUTH_CALLBACK_PATH) {
    await next()
    return
  }
  await requireAuth(c, next)
})

// Expensive or amplifying endpoint groups, each with its own per-reader minute budget (CF-08).
cloudflareRoutes.use('/browser-render/*', cloudflareRateLimit('browser-render', 20))
cloudflareRoutes.use('/v1/*', cloudflareRateLimit('ai-v1', 60))
cloudflareRoutes.use('/store/refresh', cloudflareRateLimit('store-refresh', 6))
cloudflareRoutes.use('/store/image', cloudflareRateLimit('store-image', 120))
cloudflareRoutes.use('/security/*', cloudflareRateLimit('security-toolbox', 30))
cloudflareRoutes.use('/toolbox/*', cloudflareRateLimit('security-toolbox', 30))
cloudflareRoutes.use('/accounts/test-batch', cloudflareRateLimit('accounts-batch', 10))

/** What the module needs from the deployment. Answers, it does not guess. */
cloudflareRoutes.get('/health', (c) => c.json({
  ok: true,
  r2: Boolean(c.env.FILES),
  vault: Boolean(c.env.CREDENTIAL_VAULT),
}))

cloudflareRoutes.route('/accounts', accountsRouter)
cloudflareRoutes.route('/oauth', cloudflareOAuthRouter)
cloudflareRoutes.route('/dashboard', dashboardRouter)
cloudflareRoutes.route('/dashboard', accountInfoRouter)
cloudflareRoutes.route('/audit-log', auditLogRouter)
cloudflareRoutes.route('/audit-logs', auditLogsV2Router)
cloudflareRoutes.route('/dns', dnsRouter)
// Page Rules / URL normalization / SSL packs / IP Access Rules. Registered under the same prefix
// because they are all zone-addressed; none of their paths overlap `dnsRouter`'s.
cloudflareRoutes.route('/dns', dnsSecurityRouter)
cloudflareRoutes.route('/network', networkRouter)
cloudflareRoutes.route('/platform', platformRouter)
cloudflareRoutes.route('/security', securityToolsRouter)
cloudflareRoutes.route('/alerting', alertingRouter)
cloudflareRoutes.route('/toolbox', toolboxRouter)
cloudflareRoutes.route('/zero-trust', zeroTrustRouter)
cloudflareRoutes.route('/workers', workersRouter)
cloudflareRoutes.route('/builds', buildsRouter)
cloudflareRoutes.route('/storage', storageRouter)
cloudflareRoutes.route('/tunnels', tunnelsRouter)
cloudflareRoutes.route('/browser-render', browserRenderRouter)
cloudflareRoutes.route('/store', storeRouter)
cloudflareRoutes.route('/settings', settingsRouter)
cloudflareRoutes.route('/tasks', tasksRouter)
cloudflareRoutes.route('/quota', quotaRouter)
// Before `/ai`: the chat history is an `/ai/chat/sessions` address, and an `/ai` router mounted first
// would answer it with its own not-found before this one saw the request.
cloudflareRoutes.route('/ai/chat/sessions', chatSessionsRouter)
cloudflareRoutes.route('/ai', aiRouter)
cloudflareRoutes.route('/v1', aiV1Router)
cloudflareRoutes.route('/ai-gateway', aiGatewayRouter)
// The Cloudflare-hosted AI Gateway management panel, distinct from the self-hosted relay above.
cloudflareRoutes.route('/ai-gateway-platform', aiGatewayPlatformRouter)
