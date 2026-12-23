import { Hono, type Context } from 'hono'
import { MOCK_RATE_LIMIT } from '@shared/development/api-tester/limits'
import { matchMockPath, mockMethodMatches, renderMockTemplate } from '@shared/development/api-tester/mock-template'
import type { MockRoute } from '@shared/development/api-tester/types'
import type { AppBindings } from '../../env'
import { assertAttemptBudget, consumeAttemptBudget } from '../../lib/throttle'
import { findMockWorkspaceByToken, listMockRoutes } from './mock-store'

export const mockPublicRoutes = new Hono<AppBindings>()

const MOCK_RESPONSE_HEADER = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

function normalizePath(raw: string): string {
  const path = `/${raw.replace(/^\/+/, '')}`
  return path.length > 1 ? path.replace(/\/+$/, '') : path
}

function chooseRoute(routes: readonly MockRoute[], method: string, path: string): { route: MockRoute; params: Record<string, string> } | null {
  const matches: Array<{ route: MockRoute; params: Record<string, string> }> = []
  for (const route of routes) {
    if (!route.enabled || !mockMethodMatches(route.method, method)) continue
    const params = matchMockPath(route.path, path)
    if (params) matches.push({ route, params })
  }
  if (matches.length === 0) return null
  // Exact methods win over ANY; more literal segments win over patterns, preserving declaration order on ties.
  matches.sort((left, right) => {
    const methodRank = Number(left.route.method === 'ANY') - Number(right.route.method === 'ANY')
    if (methodRank !== 0) return methodRank
    const literal = (route: MockRoute) => route.path.split('/').filter((part) => part && !part.startsWith(':') && part !== '*').length
    return literal(right.route) - literal(left.route)
  })
  return matches[0]!
}

function buildHeaders(route: MockRoute, context: Parameters<typeof renderMockTemplate>[1]): Headers {
  const headers = new Headers()
  for (const entry of route.headers) {
    const key = entry.key.trim()
    if (!key || !MOCK_RESPONSE_HEADER.test(key)) continue
    const value = renderMockTemplate(entry.value, context).replace(/[\r\n]+/g, ' ')
    try {
      headers.set(key, value)
    } catch {
      // A header value the platform refuses is skipped rather than failing the whole mock response.
    }
  }
  if (!headers.has('access-control-allow-origin')) headers.set('access-control-allow-origin', '*')
  return headers
}

async function handleMock(c: Context<AppBindings>): Promise<Response> {
  const workspaceId = c.req.param('workspace') ?? ''
  const token = c.req.param('token') ?? ''
  const workspace = workspaceId && token ? await findMockWorkspaceByToken(c.env.DB, workspaceId, token) : null
  if (!workspace) {
    return new Response(JSON.stringify({ error: 'mock_not_found' }), {
      status: 404,
      headers: { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' },
    })
  }
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{ key: `apitester-mock:${workspaceId}`, ...MOCK_RATE_LIMIT }]),
    'Too many mock requests',
  )
  const method = c.req.method.toUpperCase()
  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,HEAD,OPTIONS',
        'access-control-allow-headers': '*',
      },
    })
  }
  const url = new URL(c.req.url)
  const prefix = `/mock/${encodeURIComponent(workspaceId)}/${encodeURIComponent(token)}`
  const rawPath = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : ''
  const requestPath = normalizePath(decodeURIComponent(rawPath).replace(/^\/+/, ''))
  const routes = await listMockRoutes(c.env.DB, workspaceId)
  const matched = chooseRoute(routes, method, requestPath)
  if (!matched) {
    // Browsers preflight a cross-origin call before the real method; answer it even when the route
    // only exists for GET or POST.
    if (method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,HEAD,OPTIONS',
          'access-control-allow-headers': '*',
        },
      })
    }
    return new Response(JSON.stringify({ error: 'mock_not_found', method, path: requestPath }), {
      status: 404,
      headers: { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' },
    })
  }
  const { route, params } = matched
  const now = Date.now()
  const query: Record<string, string> = {}
  for (const [key, value] of url.searchParams) query[key] = value
  const context = {
    params,
    request: { method, path: requestPath, query },
    now,
  }
  const body = renderMockTemplate(route.body, context)
  const headers = buildHeaders(route, context)
  if (!headers.has('content-type') && body.trim()) {
    const first = body.trim()[0]
    headers.set('content-type', first === '{' || first === '[' ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8')
  }
  const delay = Math.min(Math.max(0, Math.trunc(route.delayMs)), 10_000)
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
  return new Response(method === 'HEAD' ? null : body, {
    status: Math.min(599, Math.max(200, Math.trunc(route.status))),
    headers,
  })
}

mockPublicRoutes.all('/mock/:workspace/:token', handleMock)
mockPublicRoutes.all('/mock/:workspace/:token/*', handleMock)