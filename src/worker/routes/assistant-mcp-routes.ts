/** MCP server management and OAuth routes for the assistant API. */
import { Hono, type Context } from 'hono'
import { ASSISTANT_MCP_TOOL_MODES, ASSISTANT_MCP_TRANSPORTS, MAX_MCP_DESCRIPTION_CHARS, MAX_MCP_TOOL_OVERRIDES, mcpToolModeFor, MAX_MCP_HEADERS, MAX_MCP_HEADER_VALUE_CHARS, MAX_MCP_LABEL_CHARS, MAX_MCP_TIMEOUT_SECONDS, MIN_MCP_TIMEOUT_SECONDS, isMcpHeaderName, mcpToolOrigin, MAX_MCP_SERVERS, MAX_MCP_TOOL_NAME_CHARS, MAX_MCP_URL_CHARS, type AssistantMcpToolMode, type AssistantMcpTransport } from '@shared/assistant'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { McpError, mcpCallTool, mcpInitialize, mcpListTools, mcpProbe, mcpUrlProblem } from '../assistant/mcp-client'
import { isExternalToolName, listMcpCatalog } from '../assistant/mcp-tools'
import { deleteMcpOAuthClient, finishMcpAuthorization, startMcpAuthorization, withMcpOAuthHeaders } from '../assistant/mcp-oauth'
import { pickValue } from './assistant-model-routes'
import { optionalTextAllowEmpty, requiredId, store, text } from './assistant-route-support'
export const mcpRoutes = new Hono<AppBindings>()
// ------------------------------------------------------------------ external MCP servers

/**
 * The reader's own third-party MCP servers.
 *
 * Two rules hold here. The stored token is never read back — the listing only says whether one is stored —
 * and the address is checked before anything is fetched, because this is the one place the worker is asked
 * to reach a URL a person typed.
 */
mcpRoutes.get('/mcp', async (c) => c.json({ servers: await store(c).listMcpServers() }))

/**
 * The fields a server's own form sets, validated once for the three routes that accept them.
 *
 * The header values are the one secret here, so they arrive as an object rather than as text the client
 * parsed: a name the wire cannot carry is refused by name, and the count is bounded because every header
 * travels on every request this server is asked for.
 */
export function mcpServerFields(body: Record<string, unknown>): {
  description?: string
  transport?: AssistantMcpTransport
  timeoutSeconds?: number
  headers?: Record<string, string> | null
} {
  const out: ReturnType<typeof mcpServerFields> = {}
  if (body.description !== undefined) out.description = optionalTextAllowEmpty(body.description, MAX_MCP_DESCRIPTION_CHARS)
  const transport = pickValue(body.transport, ASSISTANT_MCP_TRANSPORTS)
  if (transport !== undefined) out.transport = transport
  if (body.timeoutSeconds !== undefined) {
    const seconds = Number(body.timeoutSeconds)
    if (!Number.isFinite(seconds)) throw ApiError.badRequest('The timeout has to be a number of seconds.')
    out.timeoutSeconds = Math.min(Math.max(Math.round(seconds), MIN_MCP_TIMEOUT_SECONDS), MAX_MCP_TIMEOUT_SECONDS)
  }
  if (body.headers !== undefined) {
    if (body.headers === null) out.headers = null
    else if (typeof body.headers === 'object' && !Array.isArray(body.headers)) {
      const entries = Object.entries(body.headers as Record<string, unknown>)
      if (entries.length > MAX_MCP_HEADERS) throw ApiError.badRequest(`At most ${MAX_MCP_HEADERS} headers can be stored.`)
      const headers: Record<string, string> = {}
      for (const [name, value] of entries) {
        if (!isMcpHeaderName(name)) throw ApiError.badRequest(`"${name}" cannot be sent as a header name.`)
        if (typeof value !== 'string') throw ApiError.badRequest(`The value of "${name}" has to be text.`)
        headers[name] = value.slice(0, MAX_MCP_HEADER_VALUE_CHARS)
      }
      out.headers = headers
    } else {
      throw ApiError.badRequest('headers has to be an object of name and value pairs.')
    }
  }
  return out
}

mcpRoutes.post('/mcp', async (c) => {
  const s = store(c)
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.small)
  const label = text(body.label, MAX_MCP_LABEL_CHARS)
  const url = text(body.url, MAX_MCP_URL_CHARS).replace(/\s+/g, '')
  const problem = mcpUrlProblem(url)
  if (problem) throw ApiError.badRequest(problem)
  if ((await s.listMcpServers()).length >= MAX_MCP_SERVERS) {
    throw ApiError.conflict(`At most ${MAX_MCP_SERVERS} servers can be configured.`)
  }
  const server = await s.createMcpServer({
    label,
    url,
    ...mcpServerFields(body),
    toolMode: pickValue(body.toolMode, ASSISTANT_MCP_TOOL_MODES) ?? 'ask',
  })
  return c.json({ server }, 201)
})

mcpRoutes.patch('/mcp/:id', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.small)
  let url: string | undefined
  if (body.url !== undefined) {
    url = text(body.url, MAX_MCP_URL_CHARS).replace(/\s+/g, '')
    const problem = mcpUrlProblem(url)
    if (problem) throw ApiError.badRequest(problem)
  }
  // The exceptions are keyed by the server's own tool names, so the map is only ever bounded strings
  // against the three words: the model is never handed a name this route invented, and a name the server
  // does not offer simply stops matching anything.
  let toolModes: Record<string, AssistantMcpToolMode> | undefined
  if (body.toolModes !== undefined) {
    const raw = body.toolModes
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw ApiError.badRequest('toolModes must be an object')
    const entries = Object.entries(raw as Record<string, unknown>)
    if (entries.length > MAX_MCP_TOOL_OVERRIDES) {
      throw ApiError.badRequest(`At most ${MAX_MCP_TOOL_OVERRIDES} tools can be answered for`)
    }
    toolModes = {}
    for (const [name, mode] of entries) {
      const trimmed = name.trim()
      const chosen = pickValue(mode, ASSISTANT_MCP_TOOL_MODES)
      if (!trimmed || trimmed.length > MAX_MCP_TOOL_NAME_CHARS || chosen === undefined) continue
      toolModes[trimmed] = chosen
    }
  }
  const updated = await s.updateMcpServer(id, {
    ...(body.label !== undefined ? { label: text(body.label, MAX_MCP_LABEL_CHARS) } : {}),
    ...(url === undefined ? {} : { url }),
    ...mcpServerFields(body),
    ...(body.enabled !== undefined ? { enabled: Boolean(body.enabled) } : {}),
    ...(pickValue(body.toolMode, ASSISTANT_MCP_TOOL_MODES) !== undefined ? { toolMode: pickValue(body.toolMode, ASSISTANT_MCP_TOOL_MODES) } : {}),
    ...(toolModes === undefined ? {} : { toolModes }),
  })
  if (!updated) throw ApiError.notFound('Server not found')
  return c.json({ server: updated })
})

mcpRoutes.delete('/mcp/:id', async (c) => {
  const removed = await store(c).deleteMcpServer(requiredId(c.req.param('id')))
  if (!removed) throw ApiError.notFound('Server not found')
  return c.json({ ok: true })
})

/**
 * The settings screen's "test" button: connect, handshake, list.
 *
 * The token is taken from the stored row when the body does not carry a new one, so a reader can test what
 * they already saved without retyping it — and the response still never echoes it back.
 */
mcpRoutes.post('/mcp/:id/test', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const record = await s.mcpServerRecord(id)
  if (!record) throw ApiError.notFound('Server not found')
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.small).catch(() => ({}) as Record<string, unknown>)
  // A test can carry the values the form is holding, so a reader can check a key before saving it; the
  // response never echoes them back either way.
  const headers = 'headers' in body ? mcpServerFields(body).headers ?? {} : record.headers
  // Tested with the token the reader would have to have for the test to mean anything, so a server that
  // needs authorizing answers "needs authorizing" here rather than pretending to be broken.
  const authorized = await withMcpOAuthHeaders(s, id, record.row.url, headers)
  // Tested the way the turn will call it: a server saved as an SSE endpoint has to answer as one.
  const result = await mcpProbe(record.row.url, authorized, record.row.id, record.row.label, record.row.timeoutSeconds, record.row.transport)
  return c.json({
    ok: result.ok,
    error: result.error,
    tools: (result.tools ?? []).map((tool) => ({ name: tool.name, remoteName: tool.remoteName, description: tool.description })),
  })
})

/**
 * What the settings screen draws: every server's tools, with the ones switched off marked.
 *
 * This is the catalogue rather than the turn's toolbox — nothing here is callable — so a server that is
 * switched off is listed too: its per-tool switches live under the same card, and a reader about to switch
 * it back on has to be able to see what they had turned off inside it.
 */
mcpRoutes.get('/mcp/tools', async (c) => {
  const catalog = await listMcpCatalog(store(c))
  return c.json({ servers: catalog.servers, problems: catalog.problems })
})

/**
 * Run one stored third-party call again, with the arguments it was given.
 *
 * A reader looking at a call that came back wrong has one question the transcript cannot answer: is it
 * still wrong? They can press this and see. Three rules keep it from being a way around the approval
 * gate the turn itself respects:
 *  - only a call whose host is set to run directly is repeatable — a server in Ask mode refuses here, so
 *    a second write can only ever happen where the first one would have run unprompted anyway;
 *  - the arguments are the ones on the row, not anything a client sends, so this replays the call that
 *    happened rather than a new one wearing its name;
 *  - the answer is returned, never written back. What the model was handed stays what the model was
 *    handed, and the fresh answer is the reader's to read.
 */
mcpRoutes.post('/mcp/replay', async (c) => {
  const s = store(c)
  const body = await readJson<{ conversationId?: unknown, messageId?: unknown, toolId?: unknown }>(c, JSON_BODY_LIMITS.small)
  const conversationId = requiredId(body.conversationId)
  const messageId = requiredId(body.messageId)
  // A call's own id is the provider's — `call-1` on the wire — and not an id this app mints, so it is
  // bounded text matched against the row rather than validated as one.
  const toolId = typeof body.toolId === 'string' ? body.toolId.trim().slice(0, 128) : ''
  if (!toolId) throw ApiError.badRequest('Which call?')
  const message = await s.getMessage(messageId)
  if (!message || message.conversationId !== conversationId || message.role !== 'assistant') {
    throw ApiError.notFound('Message not found')
  }
  const activity = message.tools.find((tool) => tool.id === toolId)
  if (!activity) throw ApiError.notFound('That call is not on this message.')
  if (!isExternalToolName(activity.name)) throw ApiError.badRequest('Only a call to a third party can be run again.')
  if (!activity.args) throw ApiError.badRequest('That call did not store what it was handed.')

  const servers = await s.listMcpServers()
  const origin = mcpToolOrigin(activity.name, servers)
  const server = origin ? servers.find((entry) => entry.id === origin.serverId) : undefined
  if (!server) throw ApiError.notFound('The server this call went to is no longer configured.')
  if (!server.enabled) throw ApiError.conflict('That server is switched off.')
  if (server.toolMode !== 'auto') throw ApiError.conflict('That server asks before every call, so this one is not run again from here.')
  const record = await s.mcpServerRecord(server.id)
  if (!record) throw ApiError.notFound('The server this call went to is no longer configured.')

  let args: Record<string, unknown>
  try {
    const parsed = JSON.parse(activity.args) as unknown
    args = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    throw ApiError.badRequest('What that call was handed is not readable.')
  }

  try {
    const session = await mcpInitialize(server.url, await withMcpOAuthHeaders(s, server.id, server.url, record.headers), server.timeoutSeconds, server.transport)
    // The stored name is the namespaced one, and the namespacing is lossy: the server is asked what it
    // offers so the call carries the same remote name the first one did.
    const listing = await mcpListTools(session, server.id, server.label)
    const tool = listing.tools.find((entry) => entry.name === activity.name)
    if (!tool) throw ApiError.notFound('That server no longer offers this function.')
    if (mcpToolModeFor(server, tool.remoteName) === 'off') throw ApiError.conflict('That function is switched off on its card.')
    return c.json({ ok: true, error: '', result: await mcpCallTool(session, tool.remoteName, args) })
  } catch (error) {
    if (error instanceof ApiError) throw error
    return c.json({ ok: false, error: error instanceof McpError ? error.message : 'The server could not be reached.', result: '' })
  }
})

/**
 * One server as its editor opens it: the row, plus the names of the headers it stores.
 *
 * Registered after `/mcp/tools`, which would otherwise be read as an id. The names are read here rather
 * than listed with every row because reading them means decrypting that row, and the values are never in
 * the answer at all: a token that comes back to the browser can be read by any extension or screenshot.
 */
mcpRoutes.get('/mcp/:id', async (c) => {
  const record = await store(c).mcpServerRecord(requiredId(c.req.param('id')))
  if (!record) throw ApiError.notFound('Server not found')
  return c.json({ server: record.row, headerNames: Object.keys(record.headers) })
})

// ------------------------------------------------ outbound MCP OAuth (client)

/**
 * Where the identity provider sends the reader back to.
 *
 * One fixed path, and the only address ever registered with a third party — a redirect that could be pointed
 * elsewhere would be a way to have somebody else's provider hand a code to somebody else's site.
 */
export function mcpOAuthRedirect(c: Context<AppBindings>): string {
  return `${new URL(c.req.url).origin}/api/assistant/mcp/oauth/callback`
}

/**
 * Start a reader's login at a third party's own identity provider.
 *
 * The answer is an address the browser opens, not a redirect: this route is a `fetch` from the settings
 * screen, and a worker that answered a `fetch` with a 302 to an external site would have the reader's
 * session cookie follow it. The client puts the URL in a new tab and lets the provider do the rest.
 */
mcpRoutes.post('/mcp/:id/authorize', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const record = await s.mcpServerRecord(id)
  if (!record) throw ApiError.notFound('Server not found')
  const body = await readJson<{ clientId?: unknown }>(c, JSON_BODY_LIMITS.small).catch(() => ({}) as { clientId?: unknown })
  const url = await startMcpAuthorization({
    store: s,
    serverId: id,
    mcpUrl: record.row.url,
    clientName: `${record.row.label} · ${c.env.APP_NAME || 'Inkstone'}`,
    redirectUri: mcpOAuthRedirect(c),
    // A server with no dynamic registration can still be used by a reader who registered this app by hand
    // with its provider, so the id they type is the one that gets sent.
    suppliedClientId: typeof body.clientId === 'string' ? body.clientId.slice(0, 512) : '',
  })
  await s.recordActivity('mcp.authorized', `${record.row.label}: authorization started at ${new URL(url).host}`)
  return c.json({ url })
})

/** The page a reader lands on when their provider sends them back. No script, no styling, one link home. */
export function mcpOAuthResultPage(title: string, detail: string, home: string): string {
  const say = (value: string) => value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!)
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">`
    + `<meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<meta name="robots" content="noindex">`
    + `<title>${say(title)} · Inkstone</title></head>`
    + `<body><h1>${say(title)}</h1><p>${say(detail)}</p><p><a href="${say(home)}">Back to the assistant</a></p></body></html>`
}

/**
 * The half of the dance the third party drives.
 *
 * Reached by the reader's browser, from the provider, so it is a page rather than an API call — and it is
 * still behind `requireAuth`, which is what makes the state below a confirmation rather than the only
 * defence: the row that gets the token is found inside *this* session's own servers, so another reader's
 * correctly-signed reply for the same server id simply has no row to land on.
 */
mcpRoutes.get('/mcp/oauth/callback', async (c) => {
  const s = store(c)
  const state = c.req.query('state') ?? ''
  const code = c.req.query('code') ?? ''
  const providerError = c.req.query('error') ?? ''
  const home = `${new URL(c.req.url).origin}/chat`
  try {
    if (!code && !providerError) throw ApiError.badRequest('Neither a code nor a reason came back.')
    const done = await finishMcpAuthorization({
      store: s,
      state,
      code,
      providerError: providerError || undefined,
      redirectUri: mcpOAuthRedirect(c),
    })
    return c.html(mcpOAuthResultPage('Authorized', `${done.label} can now be used by the assistant. This tab can be closed.`, home))
  } catch (error) {
    const detail = error instanceof ApiError ? error.message : 'The authorization could not be completed.'
    return c.html(mcpOAuthResultPage('Not authorized', detail, home), 400)
  }
})

/**
 * Log the reader out: take the token away and leave the registration alone.
 *
 * Not the same press as the one below. A reader clearing a token means "stop using my account for now";
 * the client this app registered at the issuer is still theirs, and re-authorizing reuses it.
 */
mcpRoutes['delete']('/mcp/:id/authorize', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const record = await s.mcpServerRecord(id)
  if (!record) throw ApiError.notFound('Server not found')
  await s.revokeMcpTokens(id)
  await s.recordActivity('mcp.revoked', `${record.row.label}: authorization revoked`)
  return c.json({ ok: true })
})

/**
 * Withdraw the client registration itself, at the issuer and here.
 *
 * A different act from the one above, and deliberately a different route: this tells the third party to
 * forget that this app ever registered, using the address and token its registration endpoint handed back.
 * A client the reader registered by hand cannot be withdrawn remotely — nothing was ever given that could
 * — so the answer says plainly whether the issuer was told, rather than reporting a success it did not have.
 */
mcpRoutes['delete']('/mcp/:id/client', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const record = await s.mcpServerRecord(id)
  if (!record) throw ApiError.notFound('Server not found')
  const found = await s.mcpAuthorization(id)
  const registration = found?.secrets.registration ?? null
  const revokedAtIssuer = registration ? await deleteMcpOAuthClient((input, init) => fetch(input, init), registration) : false
  await s.forgetMcpClient(id)
  await s.recordActivity('mcp.client_revoked', `${record.row.label}: client registration withdrawn`)
  return c.json({ ok: true, revokedAtIssuer })
})
