import { Hono } from 'hono'
import { initializeDatabase } from './db/schema'
import { ApiError, errorResponse } from './lib/errors'
import { securityHeaders } from './lib/security-headers'
import { loadSession, requireClientHeader } from './middleware/auth'
import { authRoutes } from './routes/auth'
import { totpRoutes } from './routes/totp'
import { notesRoutes } from './routes/notes'
import { noteClipRoutes } from './routes/note-clip'
import { blogAdminRoutes } from './blog/admin-routes'
import { blogPublicRoutes } from './blog/public-routes'
import { blogRuntimeRoutes } from './blog/runtime-routes'
import { inknoteRoutes } from './routes/inknote'
import { inknotePublicRoutes } from './routes/inknote-public'
import { inknoteAssetsRoutes } from './routes/inknote-assets'
import { inknoteSettingsRoutes } from './routes/inknote-settings'
import { inknoteSnapshotsRoutes } from './routes/inknote-snapshots'
import { inknoteRecordingsRoutes } from './routes/inknote-recordings'
import { memoListRoutes } from './routes/memos'
import { memoTagRoutes } from './routes/memos/tags'
import { memoReviewRoutes } from './routes/memos/review'
import { memoCaptureRoutes } from './routes/memos/capture'
import { memoBatchRoutes } from './routes/memos/batch'
import { memoSpaceRoutes } from './routes/memos/spaces'
import { memoViewRoutes } from './routes/memos/views'
import { memoTokenRoutes } from './routes/memos/tokens'
import { memoPreferenceRoutes } from './routes/memos/preferences'
import { memoReactionRoutes } from './routes/memos/reactions'
import { memoShareRoutes } from './routes/memos/shares'
import { memoWebhookRoutes } from './routes/memos/webhooks'
import { memoTransferRoutes } from './routes/memos/transfer'
import { memoPublicDataRoutes } from './routes/memos/public'
import { memoStatsRoutes } from './routes/memos/stats'
import { memoAiRoutes } from './routes/memos/ai'
import { memoLinkMetaRoutes } from './routes/memos/link-meta'
import { memoAttachmentRoutes } from './routes/memos/attachments'
import { memoFileRoutes } from './routes/memos/files'
import { memoD1Budget } from './memos/d1-budget'
import { foldersRoutes } from './routes/folders'
import { tagsRoutes } from './routes/tags'
import { communityTemplatesRoutes } from './routes/community-templates'
import { templateLibraryRoutes } from './routes/template-library'
import { templaterRoutes } from './routes/templater'
import { quickAddRoutes } from './routes/quickadd'
import { searchRoutes } from './routes/search'
import { syncRoutes } from './routes/sync'
import { filesRoutes } from './routes/files'
import { attachmentHubRoutes } from './routes/attachments'
import { avatarRoutes } from './routes/avatars'
import { backupRoutes } from './routes/backup'
import { settingsRoutes } from './routes/settings'
import { conversationSharePageRoutes, shareManageRoutes, sharePageRoutes, shareRoutes } from './routes/share'
import { shareAnalyticsRoutes } from './routes/share-analytics'
import { shareOrganizerRoutes } from './routes/share-organizer'
import { publicCollectionPageRoutes, publicCollectionRoutes, shareCollectionRoutes } from './routes/share-collections'
import { memosPublicPageRoutes } from './routes/memos-public'
import { transferRoutes } from './routes/transfer'
import { updateRoutes } from './routes/update'
import { mcpAuthorizeRoutes } from './routes/mcp-authorize'
import { mcpSettingsRoutes } from './routes/mcp-settings'
import { aiProxyRoutes } from './routes/ai-proxy'
import { gatewayRoutes } from './routes/gateway'
import { assistantRoutes } from './routes/assistant'
import { activityRoutes } from './routes/activity'
import { excalidrawLibraryRoutes } from './routes/excalidraw-library'
import { readingRoutes } from './routes/reading'
import { readerLibraryRoutes } from './routes/reader-library'
import { readerDiscoveryRoutes } from './routes/reader-discovery'
import { rssRoutes } from './routes/rss'
import { subscriptionRoutes } from './routes/subscriptions'
import { todoRoutes } from './routes/todos'
import { todoMailRoutes } from './routes/todo-mail'
import { todoAttachmentRoutes } from './routes/todo-attachments'
import { todoImportRoutes } from './routes/todo-import'
import { todoImportJsonRoutes } from './routes/todo-import-json'
import { todoFeedRoutes } from './routes/todo-feeds'
import { emailRoutes } from './routes/email'
import { musicRoutes } from './routes/music'
import { cloudflareRoutes } from './routes/cloudflare'
import { toolsPasswordRoutes } from './routes/tools-password'
import { toolsQrcodeRoutes } from './routes/tools-qrcode'
import { toolsColorRoutes } from './routes/tools-color'
import { toolsIdPhotoRoutes } from './routes/tools-id-photo'
import { toolsShortlinksRoutes } from './routes/tools-shortlinks'
import { toolsShortlinksRedirectRoutes } from './routes/tools-shortlinks-redirect'
import { toolsCalculatorRoutes } from './routes/tools-calculator'
import { toolsCompareRoutes } from './routes/tools-compare'
import { comparePublicPageRoutes, comparePublicRoutes } from './routes/tools-compare-public'
import { toolsNetworkPanelRoutes } from './routes/tools-network-panel'
import { toolsPromptOptimizerRoutes } from './routes/tools-prompt-optimizer'
import { toolsAddressRoutes } from './routes/tools-address'
import { toolsAddressExportRoutes } from './routes/tools-address-exports'
import { toolsAddressPublicPageRoutes } from './routes/tools-address-public'
import { developmentDatabaseRoutes } from './routes/development-database'
import { developmentXgetRoutes, handleXgetRootDockerRequest } from './routes/development-xget'
import { isXgetProxyPath, isXgetRootDockerPath } from './development/xget/paths'
import { developmentApiTesterRoutes } from './routes/development-api-tester'
import { mockPublicRoutes } from './development/api-tester/mock'
import { developmentGithubRoutes } from './routes/development-github'
import { developmentCerthubRoutes } from './routes/development-certhub'
import { developmentCerthubOpenRoutes } from './routes/development-certhub-open'
import { developmentIconsRoutes } from './routes/development-icons'
import { websshRoutes } from './webssh/routes'
import { websshPublicShareRoutes } from './webssh/routes-share'
import { imgbedCorsPreflight, imgbedUploadRoutes } from './imgbed/upload-routes'
import { youtubeRoutes } from './youtube/routes'
import {
  clouddrivePublicRoutes,
  clouddriveRoutes,
  clouddriveSharePageRoutes,
  clouddrivePublicRequestRoutes,
  clouddriveRequestPageRoutes,
} from './clouddrive/routes'
import { clouddriveRawRoutes } from './clouddrive/routes-shares'
import { clouddriveDavRoutes as clouddriveDavServerRoutes } from './clouddrive/routes-dav'
import { scriptshubRoutes } from './scriptshub/routes'
import { scriptshubPublicRoutes } from './scriptshub/public'
import { imgbedManageRoutes } from './imgbed/manage'
import { imgbedShareRoutes } from './imgbed/share-routes'
import { imgbedAlbumRoutes } from './imgbed/album-routes'
import { imgbedSettingsRoutes } from './imgbed/settings-routes'
import { imgbedPublicRoutes } from './imgbed/public-routes'
import { imgbedAiRoutes } from './imgbed/ai'
import { imgbedServeRoutes } from './imgbed/serve'
import { imgbedRandomRoutes } from './imgbed/public-routes'
import { imgbedDavRoutes } from './imgbed/dav'
import { navDataRoutes, navSettingsRoutes } from './nav/routes'
import { navBackupRoutes } from './nav/backup'
import { navIconRoutes } from './nav/icons'
import { navAiRoutes } from './nav/ai'
import { navMetadataRoutes } from './nav/metadata'
import { navPublicApiRoutes, navTokenRoutes } from './nav/api-tokens'
import { navCollectionRoutes, navPublicCollectionRoutes } from './nav/collections'
import { navArchiveRoutes } from './nav/archive-routes'
import { navCheckRoutes } from './nav/check'
import { calendarRoutes } from './routes/calendar'
import { projectRoutes, projectPublicRoutes } from './project/routes'
import { projectSharePageRoutes } from './project/public-page'
import { calendarContactRoutes } from './routes/calendar-contacts'
import { calendarTemplateRoutes } from './routes/calendar-templates'
import { calendarCsvRoutes } from './routes/calendar-csv'
import { calendarMemberRoutes } from './routes/calendar-members'
import { calendarResourceRoutes } from './routes/calendar-resources'
import { calendarBookingPageRoutes, calendarBookingRoutes, calendarSchedulingRoutes } from './routes/calendar-scheduling'
import { calendarIcsRoutes } from './routes/calendar-ics'
import { calendarSubscriptionRoutes } from './routes/calendar-subscriptions'
import { calendarSyncRoutes } from './routes/calendar-sync'
import { calendarShareRoutes } from './routes/calendar-shares'
import { shareTargetRoutes } from './routes/share-target'
import { calendarAttachmentRoutes } from './routes/calendar-attachments'
import { calendarPublicRoutes, calendarSharePageRoutes } from './routes/calendar-public'
import { musicSharePageRoutes, musicSharePublicRoutes } from './routes/music-share'
import { subsonicRoutes } from './routes/subsonic'
import { emailSearchesRoutes } from './routes/email-searches'
import { emailTemplatesRoutes } from './routes/email-templates'
import { emailRulesRoutes } from './routes/email-rules'
import { emailContactsRoutes } from './routes/email-contacts'
import { emailSendRoutes } from './routes/email-send'
import { emailScheduleRoutes } from './routes/email-schedule'
import { subscriptionInboundRoutes } from './routes/subscriptions-inbound'
import { INBOUND_HOOK_PATH } from '@shared/subscriptions/channels'
import type { AppBindings } from './env'
import { selectAttachmentStorage } from './attachments/backend'

// Where the bundler emits its files. A miss under these prefixes is a missing build artifact, never
// a client-side route that should receive the app shell.
const STATIC_ASSET_PREFIXES = ['/assets/', '/vendor/']
// A last segment with a short extension (`.js`, `.css`, `.woff2`) names a file, not a page.
const FILE_EXTENSION_PATTERN = /\/[^/]*\.[A-Za-z0-9]{1,10}$/

/**
 * Whether a path belongs to the single-page app's client-side routes rather than to a missing file.
 *
 * `[assets]` uses `not_found_handling = "none"` so a file this deployment no longer has is a real
 * 404. Document routes (`/webssh`, `/notes/...`) have no file behind them, so the Worker hands them
 * the app shell; a chunk or font path must not get that shell, because the browser refuses an HTML
 * body where a module script or stylesheet was expected and the page can never recover.
 */
function isAppDocumentPath(pathname: string): boolean {
  if (STATIC_ASSET_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return false
  return !FILE_EXTENSION_PATTERN.test(pathname)
}

/**
 * Returns the response with `Cache-Control: no-store`.
 *
 * The app shell is the one file every deployment replaces. If a browser or edge stores yesterday's
 * copy, that document requests content-hashed files today's asset manifest no longer contains,
 * which is the start of the stale-shell failure. Some HTML pages (public collections) deliberately
 * stay cacheable, so this is applied only to the shell the catch-all serves, not globally.
 */
function withoutStore(response: Response): Response {
  const headers = new Headers(response.headers)
  headers.set('Cache-Control', 'no-store')
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

export function createApp() {
  const app = new Hono<AppBindings>()

  app.onError((err, c) => errorResponse(c, err))
  app.use('*', async (c, next) => {
    await next()
    // A 1xx handshake response carries the socket, and Hono rebuilds the Response to
    // mutate its headers — which the Response constructor rejects below 200.
    if (c.res.status < 200) return
    // The proxy answers with upstream bytes and its own CORS/cache/security headers. Rewriting
    // them here would replace the engine's policy (and wrap every large download a second time).
    if (isXgetProxyPath(c.req.path) || isXgetRootDockerPath(c.req.path)) return
    const contentType = c.res.headers.get('content-type') ?? ''
    const devDocument = import.meta.env?.DEV === true && contentType.includes('text/html')
    const headers = securityHeaders(c.req.url, {
      allowDevInlineScripts: devDocument,
      aiConnectHosts: c.env.AI_CONNECT_HOSTS,
    })
    for (const [name, value] of Object.entries(headers)) {
      if (name === 'Content-Security-Policy' && c.res.headers.has(name)) continue
      c.header(name, value)
    }
    // A response that can vary by cookie (the app shell, an unlock form, a share page) must not be
    // stored by the CDN. Existing HTML routes already say so explicitly; this is the default for the
    // ones that do not, and the API has always been no-store for the same reason.
    if (!c.res.headers.has('Cache-Control')
      && (c.req.path.startsWith('/api/') || contentType.includes('text/html'))) {
      c.header('Cache-Control', 'no-store')
    }
  })


  app.use('/api/*', requireClientHeader)
  app.use('/api/*', async (c, next) => {
    c.set('database', await initializeDatabase(c.env))
    await next()
  })
  app.use('/s/*', async (c, next) => {
    c.set('database', await initializeDatabase(c.env))
    await next()
  })
  app.use('/sc/*', async (c, next) => {
    c.set('database', await initializeDatabase(c.env))
    await next()
  })
  app.use('/sc-view/*', async (c, next) => {
    c.set('database', await initializeDatabase(c.env))
    await next()
  })
  app.use('/feeds/*', async (c, next) => {
    c.set('database', await initializeDatabase(c.env))
    await next()
  })
  app.use('/authorize', async (c, next) => {
    c.set('database', await initializeDatabase(c.env))
    await next()
  })
  app.use('/m/*', async (c, next) => {
    c.set('database', await initializeDatabase(c.env))
    await next()
  })
  app.use('/l/*', async (c, next) => {
    c.set('database', await initializeDatabase(c.env))
    await next()
  })
  app.use('/share-target', async (c, next) => {
    c.set('database', await initializeDatabase(c.env))
    await next()
  })

  app.use('/api/*', loadSession)
  app.use('/v2', async (c, next) => {
    c.set('database', await initializeDatabase(c.env))
    await next()
  })
  app.use('/v2/*', async (c, next) => {
    c.set('database', await initializeDatabase(c.env))
    await next()
  })
  app.use('/v2', loadSession)
  app.use('/v2/*', loadSession)
  app.use('/authorize', loadSession)
  app.use('/share-target', loadSession)

  app.options('/api/imgbed/*', imgbedCorsPreflight)

  app.get('/api/health', async (c) => {
    const database = c.get('database')
    if (!c.get('userId')) return c.json({ ok: true })
    const behindCloudflare = Boolean((c.req.raw as Request & { cf?: unknown }).cf)
    const trustedProxy = Boolean(c.env.TRUSTED_PROXY_CIDRS)
    return c.json({
      ok: true,
      database: 'ready',
      fts: database.ftsEnabled,
      r2: Boolean(c.env.FILES),
      kv: Boolean(c.env.FILES_KV),
      attachmentStorage: selectAttachmentStorage(c.env),
      realtime: Boolean(c.env.SYNC_HUB),
      credentialVault: Boolean(c.env.CREDENTIAL_VAULT),
      mcp: Boolean(c.env.OAUTH_KV),
      clientIpWarning: behindCloudflare || trustedProxy
        ? null
        : 'TRUSTED_PROXY_CIDRS is not configured; self-hosted visitors share the local rate-limit key',
      time: Date.now(),
    })
  })

  app.route('/api/auth/totp', totpRoutes)
  app.route('/api/auth', authRoutes)
  app.route('/api/notes', noteClipRoutes)
  app.route('/api/notes', notesRoutes)
  app.route('/api/blog/admin', blogAdminRoutes)
  app.route('/api/blog', blogPublicRoutes)
  app.route('/api/inknote/public', inknotePublicRoutes)
  app.route('/api/inknote', inknoteRoutes)
  app.route('/api/inknote', inknoteAssetsRoutes)
  app.route('/api/inknote', inknoteSettingsRoutes)
  app.route('/api/inknote', inknoteSnapshotsRoutes)
  app.route('/api/inknote', inknoteRecordingsRoutes)
  // Public reads and share-authorized files must be registered before the authenticated
  // `/api/memos` mounts: a mounted app's `use('*')` would otherwise turn an anonymous
  // share page into a 401 before these routes ever see it.
  app.route('/api/public/calendar', calendarBookingRoutes)
  app.use('/api/memos/*', memoD1Budget)
  app.route('/api/memos/public', memoPublicDataRoutes)
  app.route('/api/memos/files', memoFileRoutes)
  app.route('/api/memos/spaces', memoSpaceRoutes)
  app.route('/api/memos/views', memoViewRoutes)
  app.route('/api/memos/tokens', memoTokenRoutes)
  app.route('/api/memos/preferences', memoPreferenceRoutes)
  app.route('/api/memos/webhooks', memoWebhookRoutes)
  app.route('/api/memos', memoTransferRoutes)
  app.route('/api/memos/stats', memoStatsRoutes)
  app.route('/api/memos/ai', memoAiRoutes)
  app.route('/api/memos/link-metadata', memoLinkMetaRoutes)
  app.route('/api/memos/attachments', memoAttachmentRoutes)
  app.route('/api/memos/tags', memoTagRoutes)
  app.route('/api/memos/review', memoReviewRoutes)
  app.route('/api/memos/capture', memoCaptureRoutes)
  app.route('/api/memos/batch', memoBatchRoutes)
  app.route('/api/memos', memoShareRoutes)
  app.route('/api/memos', memoReactionRoutes)
  app.route('/api/memos', memoListRoutes)
  app.route('/api/folders', foldersRoutes)
  app.route('/api/tags', tagsRoutes)
  app.route('/api/templates/community', communityTemplatesRoutes)
  app.route('/api/templates', templateLibraryRoutes)
  app.route('/api/templater', templaterRoutes)
  app.route('/api/quickadd', quickAddRoutes)
  app.route('/api/rss', rssRoutes)
  app.route('/api/calendar/ics', calendarIcsRoutes)
  app.route('/api/calendar/subscriptions', calendarSubscriptionRoutes)
  app.route('/api/calendar', calendarSyncRoutes)
  app.route('/api/calendar', calendarShareRoutes)
  app.route('/api/calendar', calendarAttachmentRoutes)
  app.route('/feeds', calendarPublicRoutes)
  app.route('/api/calendar', calendarContactRoutes)
  app.route('/api/calendar', calendarTemplateRoutes)
  app.route('/api/calendar', calendarCsvRoutes)
  app.route('/api/calendar', calendarMemberRoutes)
  app.route('/api/calendar', calendarResourceRoutes)
  app.route('/api/calendar', calendarSchedulingRoutes)
  app.route('/api/calendar', calendarRoutes)
  app.route('/api/nav/settings', navSettingsRoutes)
  app.route('/api/nav', navDataRoutes)
  app.route('/api/nav', navBackupRoutes)
  app.route('/api/nav', navIconRoutes)
  app.route('/api/nav', navAiRoutes)
  app.route('/api/nav', navMetadataRoutes)
  app.route('/api/nav', navTokenRoutes)
  app.route('/api/nav', navCollectionRoutes)
  app.route('/api/nav', navArchiveRoutes)
  app.route('/api/public/nav', navPublicApiRoutes)
  app.route('/nav-collections', navPublicCollectionRoutes)
  app.route('/api/nav/check', navCheckRoutes)
  app.route('/api/subscriptions', subscriptionRoutes)
  app.route('/api', searchRoutes)
  app.route('/api/sync', syncRoutes)
  app.route('/api/files', filesRoutes)
  app.route('/api/attachments', attachmentHubRoutes)
  app.route('/api/avatars', avatarRoutes)
  app.route('/api/backup', backupRoutes)
  app.route('/api/settings', settingsRoutes)
  app.route('/api/update', updateRoutes)
  app.route('/api/mcp', mcpSettingsRoutes)
  // Public gateway first: it authenticates with its own `gw_` bearer key, so the session middleware
  // on `/api/cloudflare` must never see it.
  app.route('/api/gateway', gatewayRoutes)
  app.route('/api/ai', aiProxyRoutes)
  // Before `/api/todos`: Hono matches in registration order and that router owns `/:id`, so the
  // import path has to be claimed first or it would read as the id of a task called "import".
  app.route('/api/todos/import', todoImportRoutes)
  // The JSON restore is another named path under the task namespace and must be claimed before `/:id`.
  app.route('/api/todos/import-json', todoImportJsonRoutes)
  // The mail address is the same shape of collision: "mail-token" must be a route, not a task id.
  app.route('/api/todos/mail-token', todoMailRoutes)
  // The attachment surface names a task too, so it is claimed before the task router as well; its
  // paths carry the extra `/attachments` segment, which the task router would never match.
  app.route('/api/todos', todoAttachmentRoutes)
  app.route('/api/todos', todoRoutes)
  app.route('/api/project/public', projectPublicRoutes)
  app.route('/api/project', projectRoutes)
  app.route('/api/email', emailSearchesRoutes)
  app.route('/api/email', emailTemplatesRoutes)
  app.route('/api/email', emailRulesRoutes)
  app.route('/api/email', emailScheduleRoutes)
  app.route('/api/email', emailContactsRoutes)
  app.route('/api/email', emailSendRoutes)
  app.route('/api/email', emailRoutes)
  app.route('/api/music', musicRoutes)
  // The Cloudflare app's own API; the prefix keeps every one of its ~150 endpoints out of the
  // notebook's namespace.
  app.route('/api/cloudflare', cloudflareRoutes)
  app.route('/api/tools/password', toolsPasswordRoutes)
  app.route('/api/tools/qrcode', toolsQrcodeRoutes)
  app.route('/api/tools/color', toolsColorRoutes)
  app.route('/api/tools/id-photo', toolsIdPhotoRoutes)
  app.route('/api/tools/shortlinks', toolsShortlinksRoutes)
  app.route('/api/tools/calculator', toolsCalculatorRoutes)
  app.route('/api/tools/compare', comparePublicRoutes)
  app.route('/api/tools/compare', toolsCompareRoutes)
  app.route('/api/tools/network-panel', toolsNetworkPanelRoutes)
  app.route('/api/tools/prompt-optimizer', toolsPromptOptimizerRoutes)
  app.route('/api/tools/address', toolsAddressRoutes)
  app.route('/api/tools/address', toolsAddressExportRoutes)
  app.route('/api/development/database', developmentDatabaseRoutes)
  app.route('/api/development/xget', developmentXgetRoutes)
  app.route('/api/development/api-tester', mockPublicRoutes)
  app.route('/api/development/api-tester', developmentApiTesterRoutes)
  app.route('/api/development/github', developmentGithubRoutes)
  app.route('/api/development/certhub', developmentCerthubOpenRoutes)
  app.route('/api/development/certhub', developmentCerthubRoutes)
  app.route('/api/development/icons', developmentIconsRoutes)
  app.route('/api/webssh', websshRoutes)
  app.route('/api/imgbed', imgbedUploadRoutes)
  app.route('/api/youtube', youtubeRoutes)
  app.route('/api/clouddrive', clouddriveRoutes)
  app.route('/api/public/clouddrive', clouddrivePublicRoutes)
  app.route('/api/public/clouddrive', clouddrivePublicRequestRoutes)
  app.route('/api/imgbed', imgbedManageRoutes)
  app.route('/api/imgbed', imgbedShareRoutes)
  app.route('/api/imgbed', imgbedAlbumRoutes)
  app.route('/api/imgbed', imgbedSettingsRoutes)
  app.route('/api/imgbed', imgbedPublicRoutes)
  app.route('/api/imgbed', imgbedAiRoutes)
  app.route('/imgbed', imgbedServeRoutes)
  app.route('/imgbed', imgbedRandomRoutes)
  app.route('/imgbed/dav', imgbedDavRoutes)
  app.route('/api/scriptshub', scriptshubRoutes)
  app.route('/api/assistant', assistantRoutes)
  app.route('/api/activity', activityRoutes)
  app.route('/api/excalidraw/ai', aiProxyRoutes)
  app.route('/api/excalidraw/library', excalidrawLibraryRoutes)
  app.route('/api/reading', readingRoutes)
  app.route('/api/reader/discovery', readerDiscoveryRoutes)
  app.route('/api/reader', readerLibraryRoutes)
  // The hub's own routers are claimed before `shareManageRoutes`, which reads any one-segment path
  // under `/api/share` as a note id: mounted the other way round, `GET /api/share/folders` would be
  // answered as "the share of a note called folders" rather than as the folder list.
  app.route('/api/share', shareAnalyticsRoutes)
  app.route('/api/share', shareOrganizerRoutes)
  app.route('/api/share', shareCollectionRoutes)
  app.route('/api/share', shareManageRoutes)
  app.route('/api/public', publicCollectionRoutes)
  app.route('/api/public/music', musicSharePublicRoutes)
  app.route('/api/public/webssh', websshPublicShareRoutes)
  app.route('/api/public', shareRoutes)
  app.route('/api/subsonic', subsonicRoutes)
  app.route('/api', transferRoutes)

  // Outside the API prefix on purpose, and the path is shared with the settings screen that prints it.
  app.route(INBOUND_HOOK_PATH, subscriptionInboundRoutes)

  app.all('/api/*', () => {
    throw ApiError.notFound('API endpoint not found')
  })


  app.route('/share-target', shareTargetRoutes)
  app.route('/s', sharePageRoutes)
  app.route('/p', projectSharePageRoutes)
  app.route('/m', musicSharePageRoutes)
  app.route('/c', conversationSharePageRoutes)
  app.route('/collections', publicCollectionPageRoutes)
  app.route('/feeds', todoFeedRoutes)
  app.route('/memos', memosPublicPageRoutes)
  app.route('/schedule', calendarBookingPageRoutes)
  app.route('/calendar-share', calendarSharePageRoutes)
  app.route('/d', clouddriveRawRoutes)
  app.route('/d', clouddriveSharePageRoutes)
  app.route('/r', clouddriveRequestPageRoutes)
  app.route('/clouddrive/dav', clouddriveDavServerRoutes)
  app.route('/', scriptshubPublicRoutes)
  app.route('/tc', comparePublicPageRoutes)
  app.route('/tools/address/s', toolsAddressPublicPageRoutes)
  app.route('/', toolsShortlinksRedirectRoutes)
  app.route('/', mcpAuthorizeRoutes)


  app.route('/blog-runtime', blogRuntimeRoutes)

  app.all('/v2', handleXgetRootDockerRequest)
  app.all('/v2/*', handleXgetRootDockerRequest)

  app.all('*', async (c) => {
    const request = c.req.raw
    const asset = await c.env.ASSETS.fetch(request)
    if (asset.status !== 404) {
      const contentType = (asset.headers.get('content-type') ?? '').toLowerCase()
      return contentType.includes('text/html') ? withoutStore(asset) : asset
    }
    const url = new URL(request.url)
    if ((request.method === 'GET' || request.method === 'HEAD') && isAppDocumentPath(url.pathname)) {
      const shellUrl = new URL('/index.html', url)
      const shell = await c.env.ASSETS.fetch(
        request.method === 'HEAD' ? new Request(shellUrl, { method: 'HEAD' }) : shellUrl,
      )
      if (shell.status !== 404) return withoutStore(shell)
    }
    // A miss is never worth storing: the next deploy may have the file.
    return withoutStore(asset)
  })

  return app
}
