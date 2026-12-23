/**
 * Network panel API (`/api/tools/network-panel/*`).
 *
 * The speed test's payload is generated here rather than fetched from a CDN: the browser stays inside
 * the page's `connect-src`, the measurement is the reader's own link to this deployment, and no
 * request carries a URL the server would have to trust. The only network metadata this file reads is
 * the one Cloudflare already attached to the request, so there is no SSRF surface at all.
 */
import { Hono, type Context } from 'hono'
import type { z } from 'zod'
import {
  NodeInputSchema,
  RunInputSchema,
  RunsQuerySchema,
  SettingsPatchSchema,
} from '@shared/tools/network-panel/schemas'
import {
  NETWORK_PANEL_LIMITS,
  type NetworkPanelInfo,
} from '@shared/tools/network-panel/types'
import { clampDownloadBytes } from '@shared/tools/network-panel/engine'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { consumeD1MinuteBudget } from '../lib/rate-limit'
import { newId } from '../lib/id'
import { requireAuth } from '../middleware/auth'
import { NetworkPanelStore } from '../tools/network-panel/store'

export const toolsNetworkPanelRoutes = new Hono<AppBindings>()

toolsNetworkPanelRoutes.use('*', requireAuth)

// D1-backed per-user minute budgets. The download and upload ceilings are deliberately high: a
// multi-gigabit test with many threads legitimately opens hundreds of requests a minute, while the
// old unbounded endpoint let a single page keep pulling forever.
const SETTINGS_BUDGET_PER_MINUTE = 120
const NODE_BUDGET_PER_MINUTE = 30
const RUN_BUDGET_PER_MINUTE = 60
const DOWNLOAD_BUDGET_PER_MINUTE = 3_000
const UPLOAD_BUDGET_PER_MINUTE = 6_000

function getUserId(c: Context<AppBindings>): string {
  const user = c.get('user')
  const userId = user?.id || c.get('userId')
  if (!userId) throw ApiError.unauthenticated()
  return userId
}

function getStore(c: Context<AppBindings>): NetworkPanelStore {
  return new NetworkPanelStore(c.env.DB, getUserId(c))
}

async function consumeBudget(
  c: Context<AppBindings>,
  scope: string,
  limit: number,
  message: string,
): Promise<void> {
  await consumeD1MinuteBudget(c.env.DB, `network-panel:${scope}`, getUserId(c), limit, message)
}

async function parseBody<T>(c: Context<AppBindings>, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown
  try {
    raw = await c.req.json()
  } catch {
    throw ApiError.badRequest('Invalid JSON body')
  }
  const result = schema.safeParse(raw)
  if (!result.success) {
    const issue = result.error.issues[0]
    throw ApiError.badRequest(issue ? `${issue.path.join('.')}: ${issue.message}` : 'Validation failed')
  }
  return result.data
}

function parseQuery<T>(c: Context<AppBindings>, schema: z.ZodType<T>): T {
  const raw: Record<string, string> = {}
  for (const [key, value] of new URL(c.req.url).searchParams) raw[key] = value
  const result = schema.safeParse(raw)
  if (!result.success) {
    const issue = result.error.issues[0]
    throw ApiError.badRequest(issue ? `${issue.path.join('.')}: ${issue.message}` : 'Invalid query')
  }
  return result.data
}

toolsNetworkPanelRoutes.get('/settings', async (c) => {
  const settings = await getStore(c).getSettings()
  return c.json({ data: settings })
})

toolsNetworkPanelRoutes.put('/settings', async (c) => {
  await consumeBudget(c, 'settings', SETTINGS_BUDGET_PER_MINUTE, 'Too many settings changes in one minute, try again shortly')
  const patch = await parseBody(c, SettingsPatchSchema)
  try {
    const settings = await getStore(c).saveSettings(patch)
    return c.json({ data: settings })
  } catch (error) {
    if (error instanceof Error && error.message === 'unknown_node') {
      throw ApiError.badRequest('That address is not saved')
    }
    throw error
  }
})

toolsNetworkPanelRoutes.get('/nodes', async (c) => {
  const nodes = await getStore(c).listNodes()
  return c.json({ data: nodes })
})

toolsNetworkPanelRoutes.post('/nodes', async (c) => {
  await consumeBudget(c, 'nodes', NODE_BUDGET_PER_MINUTE, 'Too many node changes in one minute, try again shortly')
  const input = await parseBody(c, NodeInputSchema)
  try {
    const node = await getStore(c).createNode({ id: newId(), label: input.label, url: input.url })
    return c.json({ data: node }, 201)
  } catch (error) {
    if (error instanceof Error && error.message === 'node_limit') {
      throw ApiError.badRequest(`At most ${NETWORK_PANEL_LIMITS.maxNodes} custom addresses can be saved`)
    }
    throw error
  }
})

toolsNetworkPanelRoutes.delete('/nodes/:id', async (c) => {
  await consumeBudget(c, 'nodes', NODE_BUDGET_PER_MINUTE, 'Too many node changes in one minute, try again shortly')
  const removed = await getStore(c).deleteNode(c.req.param('id'))
  if (!removed) throw ApiError.notFound('That address is not saved')
  return c.json({ data: { removed: true } })
})

toolsNetworkPanelRoutes.get('/runs', async (c) => {
  const query = parseQuery(c, RunsQuerySchema)
  const history = await getStore(c).listRuns(
    query.limit ?? NETWORK_PANEL_LIMITS.runPageDefault,
    query.offset ?? 0,
    { cursor: query.cursor, direction: query.direction, node: query.node },
  )
  c.header('Cache-Control', 'no-store')
  return c.json({ data: history })
})

toolsNetworkPanelRoutes.post('/runs', async (c) => {
  await consumeBudget(c, 'runs', RUN_BUDGET_PER_MINUTE, 'Too many recorded tests in one minute, try again shortly')
  const input = await parseBody(c, RunInputSchema)
  const run = await getStore(c).recordRun(input)
  return c.json({ data: run }, 201)
})

toolsNetworkPanelRoutes.delete('/runs', async (c) => {
  await consumeBudget(c, 'runs', RUN_BUDGET_PER_MINUTE, 'Too many recorded tests in one minute, try again shortly')
  const removed = await getStore(c).clearRuns()
  return c.json({ data: { removed } })
})

toolsNetworkPanelRoutes.delete('/runs/:id', async (c) => {
  await consumeBudget(c, 'runs', RUN_BUDGET_PER_MINUTE, 'Too many recorded tests in one minute, try again shortly')
  const id = c.req.param('id')
  if (!id) throw ApiError.badRequest('Unknown history row')
  const store = getStore(c)
  const removed = await store.deleteRun(id)
  if (!removed) throw ApiError.notFound('That history row is gone')
  return c.json({ data: { removed: true, summary: await store.getRunSummary() } })
})

/** Cloudflare's own reading of the request. A local run has none, which the screen says out loud. */
toolsNetworkPanelRoutes.get('/info', async (c) => {
  const request = c.req.raw as Request & { cf?: Record<string, unknown> }
  const cf = request.cf
  const info: NetworkPanelInfo = {
    // Only the edge-injected header is trusted; x-forwarded-for is client-writable off the edge.
    ip: c.req.header('cf-connecting-ip') ?? null,
    country: typeof cf?.country === 'string' ? cf.country : null,
    region: typeof cf?.region === 'string' ? cf.region : null,
    city: typeof cf?.city === 'string' ? cf.city : null,
    isp: typeof cf?.asOrganization === 'string' ? cf.asOrganization : null,
    asn: typeof cf?.asn === 'number' ? cf.asn : null,
    colo: typeof cf?.colo === 'string' ? cf.colo : null,
    edge_geo: Boolean(cf && typeof cf.country === 'string'),
    observed_at: Date.now(),
  }
  c.header('Cache-Control', 'no-store')
  return c.json({ data: info })
})

/** A clock the browser measures round-trip against; the body carries no data of its own. */
toolsNetworkPanelRoutes.get('/ping', (c) => {
  c.header('Cache-Control', 'no-store')
  return c.json({ t: Date.now() })
})

/**
 * The measured payload.
 *
 * One block is generated once per isolate and streamed until the requested byte count is reached, so
 * a request costs no randomness per chunk and no allocation per read. The block is incompressible
 * (random bytes) and the response forbids caching and compression, or a CDN would answer the second
 * thread from its cache and the test would measure the network that is not there.
 */
toolsNetworkPanelRoutes.get('/download', async (c) => {
  await consumeBudget(c, 'download', DOWNLOAD_BUDGET_PER_MINUTE, 'Too many download requests in one minute, try again shortly')
  const requested = Number.parseInt(c.req.query('bytes') ?? '', 10)
  const bytes = clampDownloadBytes(Number.isFinite(requested) ? requested : null)
  let sent = 0
  let block: Uint8Array | null = null
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      block ??= measurementBlock()
      const remaining = bytes - sent
      if (remaining <= 0) {
        controller.close()
        return
      }
      const size = Math.min(block.length, remaining)
      controller.enqueue(size === block.length ? block : block.subarray(0, size))
      sent += size
    },
  })
  c.header('Content-Type', 'application/octet-stream')
  c.header('Content-Length', String(bytes))
  c.header('Content-Encoding', 'identity')
  c.header('Cache-Control', 'no-store, no-cache, must-revalidate')
  c.header('X-Content-Type-Options', 'nosniff')
  return c.body(body)
})

/**
 * The upload endpoint counts the bytes the browser actually sends and discards them without keeping
 * a copy. The body is bounded per request so a hand-written client cannot stream forever; the panel
 * sends {@link NETWORK_PANEL_LIMITS.uploadChunkBytes} chunks from a reusable random block.
 */
toolsNetworkPanelRoutes.post('/upload', async (c) => {
  await consumeBudget(c, 'upload', UPLOAD_BUDGET_PER_MINUTE, 'Too many upload requests in one minute, try again shortly')
  const declared = Number.parseInt(c.req.header('content-length') ?? '', 10)
  if (Number.isFinite(declared) && declared > NETWORK_PANEL_LIMITS.uploadBodyMax) {
    throw ApiError.tooLarge(`Upload chunks are limited to ${NETWORK_PANEL_LIMITS.uploadBodyMax} bytes`)
  }
  const body = c.req.raw.body
  if (!body) throw ApiError.badRequest('Missing upload body')
  const reader = body.getReader()
  let received = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (!value || value.length === 0) continue
      received += value.length
      if (received > NETWORK_PANEL_LIMITS.uploadBodyMax) {
        try {
          await reader.cancel()
        } catch {
          // The oversized request is already being refused; a failed cancel changes no outcome.
        }
        throw ApiError.tooLarge(`Upload chunks are limited to ${NETWORK_PANEL_LIMITS.uploadBodyMax} bytes`)
      }
    }
  } finally {
    reader.releaseLock()
  }
  if (received === 0) throw ApiError.badRequest('Empty upload body')
  c.header('Cache-Control', 'no-store')
  return c.json({ data: { received } })
})

/** One incompressible block per isolate, reused by every chunk and every reader of this isolate. */
let cachedBlock: Uint8Array | null = null

function measurementBlock(): Uint8Array {
  if (!cachedBlock) {
    cachedBlock = new Uint8Array(64 * 1024)
    crypto.getRandomValues(cachedBlock)
  }
  return cachedBlock
}