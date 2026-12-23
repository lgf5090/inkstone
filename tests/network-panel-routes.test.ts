// @vitest-environment node
/**
 * The panel's routes, against a real Hono app and a real D1 double.
 *
 * The download endpoint is the one that matters most: it is the only route that answers with bytes, and
 * its bounds are the difference between a measurement and a server asked to stream a terabyte.
 */
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  TOOLS_NETWORK_PANEL_REQUIRED_COLUMNS,
  TOOLS_NETWORK_PANEL_REQUIRED_INDEXES,
  TOOLS_NETWORK_PANEL_REQUIRED_TABLES,
  TOOLS_NETWORK_PANEL_SCHEMA_STATEMENTS,
} from '../src/worker/tools/network-panel/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { NETWORK_PANEL_LIMITS } from '../src/shared/tools/network-panel/types'
import type { AppBindings, Env } from '../src/worker/env'
import { toolsNetworkPanelRoutes } from '../src/worker/routes/tools-network-panel'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const USER = 'user-panel'

function testApp(): Hono<AppBindings> {
  const app = new Hono<AppBindings>()
  app.onError((err, c) => errorResponse(c, err))
  app.use('/api/tools/network-panel/*', async (c, next) => {
    const userId = c.req.header('x-test-user')
    if (userId) {
      c.set('userId', userId)
      c.set('user', {
        id: userId,
        username: userId,
        login: userId,
        name: userId,
        avatarUrl: '',
        role: 'member',
        createdAt: 0,
        settingsRaw: '{}',
      })
    }
    await next()
  })
  app.route('/api/tools/network-panel', toolsNetworkPanelRoutes)
  return app
}

const app = testApp()
let sqlite: DatabaseSync
let env: Env

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of TOOLS_NETWORK_PANEL_SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = { ...testBindings, DB: makeD1(sqlite) } as unknown as Env
})

async function call(
  method: string,
  path: string,
  options: { user?: string | null; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Response> {
  const userId = options.user === undefined ? USER : options.user
  const headers: Record<string, string> = { ...options.headers }
  if (userId) headers['x-test-user'] = userId
  if (method !== 'GET' && method !== 'HEAD') {
    headers['X-Inkstone-Client'] = '1'
    headers['content-type'] = 'application/json'
  }
  return app.fetch(
    new Request(`http://localhost${path}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    env,
  )
}

describe('network panel schema contract', () => {
  it('declares the three tables and their indexes', () => {
    expect(TOOLS_NETWORK_PANEL_REQUIRED_TABLES).toEqual([
      'tools_NetworkPanel_settings',
      'tools_NetworkPanel_nodes',
      'tools_NetworkPanel_runs',
    ])
    expect(TOOLS_NETWORK_PANEL_REQUIRED_INDEXES).toHaveLength(2)
    expect(Object.keys(TOOLS_NETWORK_PANEL_REQUIRED_COLUMNS)).toEqual([...TOOLS_NETWORK_PANEL_REQUIRED_TABLES])
  })
})

describe('network panel routes', () => {
  it('refuses an unauthenticated caller', async () => {
    const response = await call('GET', '/api/tools/network-panel/settings', { user: null })
    expect(response.status).toBe(401)
  })

  it('reads and writes one settings row', async () => {
    const first = await call('GET', '/api/tools/network-panel/settings')
    expect(first.status).toBe(200)
    const body = await first.json() as { data: { threads: number; nodeId: string; durationSec: number; direction: string } }
    expect(body.data.threads).toBe(8)
    expect(body.data.nodeId).toBe('builtin')
    expect(body.data.durationSec).toBe(15)
    expect(body.data.direction).toBe('download')

    const saved = await call('PUT', '/api/tools/network-panel/settings', {
      body: { threads: 24, maxSpeedBps: 1024 * 1024 },
    })
    expect(saved.status).toBe(200)
    const savedBody = await saved.json() as { data: { threads: number; maxSpeedBps: number; showChart: boolean } }
    expect(savedBody.data.threads).toBe(24)
    expect(savedBody.data.maxSpeedBps).toBe(1024 * 1024)
    expect(savedBody.data.showChart).toBe(false)

    const directed = await call('PUT', '/api/tools/network-panel/settings', {
      body: { direction: 'upload', durationSec: 30 },
    })
    expect(directed.status).toBe(200)
    const directedBody = await directed.json() as { data: { direction: string; durationSec: number; threads: number } }
    expect(directedBody.data.direction).toBe('upload')
    expect(directedBody.data.durationSec).toBe(30)
    expect(directedBody.data.threads).toBe(24)
  })

  it('refuses a settings patch that points at a node that was never saved', async () => {
    const response = await call('PUT', '/api/tools/network-panel/settings', { body: { nodeId: 'missing' } })
    expect(response.status).toBe(400)
  })

  it('validates a settings patch instead of storing nonsense', async () => {
    const bad = await call('PUT', '/api/tools/network-panel/settings', { body: { threads: 500 } })
    expect(bad.status).toBe(400)
    const badSpeed = await call('PUT', '/api/tools/network-panel/settings', { body: { maxSpeedBps: -1 } })
    expect(badSpeed.status).toBe(400)
  })

  it('adds an address, refuses a non-http one, and deletes it', async () => {
    const created = await call('POST', '/api/tools/network-panel/nodes', {
      body: { label: 'Custom', url: '/api/tools/network-panel/download' },
    })
    expect(created.status).toBe(201)
    const body = await created.json() as { data: { id: string; label: string } }
    expect(body.data.label).toBe('Custom')

    const refused = await call('POST', '/api/tools/network-panel/nodes', {
      body: { label: 'Bad', url: 'javascript:alert(1)' },
    })
    expect(refused.status).toBe(400)

    const removed = await call('DELETE', `/api/tools/network-panel/nodes/${body.data.id}`)
    expect(removed.status).toBe(200)
    const again = await call('DELETE', `/api/tools/network-panel/nodes/${body.data.id}`)
    expect(again.status).toBe(404)
  })

  it('records a finished test with its new metrics and counts it in the history', async () => {
    const recorded = await call('POST', '/api/tools/network-panel/runs', {
      body: {
        node_label: 'This deployment',
        node_url: '/api/tools/network-panel/download',
        bytes_used: 4096,
        avg_speed_bps: 2048,
        duration_ms: 2000,
        threads: 8,
        stop_reason: 'manual',
        direction: 'download',
        latency_ms: 12,
        jitter_ms: 1.5,
        loaded_latency_ms: 20,
        quality_score: 88,
      },
    })
    expect(recorded.status).toBe(201)
    const recordedBody = await recorded.json() as { data: { direction: string; quality_score: number; latency_ms: number } }
    expect(recordedBody.data.direction).toBe('download')
    expect(recordedBody.data.quality_score).toBe(88)
    expect(recordedBody.data.latency_ms).toBe(12)

    const legacy = await call('POST', '/api/tools/network-panel/runs', {
      body: {
        node_label: 'Old client',
        node_url: '/api/tools/network-panel/download',
        bytes_used: 1024,
        avg_speed_bps: 1024,
        duration_ms: 1000,
        threads: 4,
        stop_reason: 'manual',
      },
    })
    expect(legacy.status).toBe(201)
    const legacyBody = await legacy.json() as { data: { direction: string; latency_ms: number; quality_score: number } }
    expect(legacyBody.data.direction).toBe('download')
    expect(legacyBody.data.latency_ms).toBe(0)
    expect(legacyBody.data.quality_score).toBe(0)

    const history = await call('GET', '/api/tools/network-panel/runs?limit=10&offset=0')
    const body = await history.json() as {
      data: { total: number; items: Array<{ id: string }>; summary: { bytes: number; best_speed_bps: number }; next_cursor: string | null }
    }
    expect(body.data.total).toBe(2)
    expect(body.data.items).toHaveLength(2)
    expect(body.data.summary.bytes).toBe(5120)
    expect(body.data.summary.best_speed_bps).toBe(2048)
    expect(body.data.next_cursor).toBeNull()

    const removed = await call('DELETE', `/api/tools/network-panel/runs/${body.data.items[0]!.id}`)
    expect(removed.status).toBe(200)
    const removedBody = await removed.json() as { data: { removed: boolean; summary: { count: number } } }
    expect(removedBody.data.removed).toBe(true)
    expect(removedBody.data.summary.count).toBe(1)

    const cleared = await call('DELETE', '/api/tools/network-panel/runs')
    expect(cleared.status).toBe(200)
    const after = await call('GET', '/api/tools/network-panel/runs')
    const afterBody = await after.json() as { data: { total: number } }
    expect(afterBody.data.total).toBe(0)
  })

  it('filters and cursor-pages the history', async () => {
    for (let index = 0; index < 3; index += 1) {
      await call('POST', '/api/tools/network-panel/runs', {
        body: {
          node_label: 'Node A',
          node_url: '/x',
          bytes_used: 100 + index,
          avg_speed_bps: 100,
          duration_ms: 1000,
          threads: 2,
          stop_reason: 'manual',
          direction: 'download',
        },
      })
    }
    await call('POST', '/api/tools/network-panel/runs', {
      body: {
        node_label: 'Node B',
        node_url: '/y',
        bytes_used: 500,
        avg_speed_bps: 200,
        duration_ms: 1000,
        threads: 2,
        stop_reason: 'duration',
        direction: 'upload',
      },
    })
    const first = await call('GET', '/api/tools/network-panel/runs?limit=2&direction=download&node=Node%20A')
    const firstBody = await first.json() as {
      data: { total: number; items: unknown[]; next_cursor: string | null; summary: { count: number } }
    }
    expect(firstBody.data.total).toBe(3)
    expect(firstBody.data.items).toHaveLength(2)
    expect(firstBody.data.summary.count).toBe(3)
    expect(firstBody.data.next_cursor).toMatch(/^\d{1,15}:[^\s:]{1,80}$/)
    const second = await call('GET', `/api/tools/network-panel/runs?limit=2&direction=download&node=Node%20A&cursor=${encodeURIComponent(firstBody.data.next_cursor!)}`)
    const secondBody = await second.json() as { data: { items: unknown[]; next_cursor: string | null } }
    expect(secondBody.data.items).toHaveLength(1)
    expect(secondBody.data.next_cursor).toBeNull()

    const upload = await call('GET', '/api/tools/network-panel/runs?direction=upload')
    const uploadBody = await upload.json() as { data: { total: number; items: Array<{ node_label: string }> } }
    expect(uploadBody.data.total).toBe(1)
    expect(uploadBody.data.items[0]!.node_label).toBe('Node B')

    const badDirection = await call('GET', '/api/tools/network-panel/runs?direction=sideways')
    expect(badDirection.status).toBe(400)
    const badCursor = await call('GET', '/api/tools/network-panel/runs?cursor=not-a-cursor')
    expect(badCursor.status).toBe(400)
  })

  it('refuses a run that did not happen', async () => {
    const response = await call('POST', '/api/tools/network-panel/runs', {
      body: {
        node_label: '',
        node_url: '/x',
        bytes_used: -1,
        avg_speed_bps: 1,
        duration_ms: 1,
        threads: 1,
        stop_reason: 'manual',
      },
    })
    expect(response.status).toBe(400)
  })

  it('answers the measured payload with the requested length and no cache', async () => {
    const response = await call('GET', '/api/tools/network-panel/download?bytes=100000')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-length')).toBe('100000')
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(response.headers.get('content-encoding')).toBe('identity')
    const bytes = new Uint8Array(await response.arrayBuffer())
    expect(bytes.byteLength).toBe(100000)
    expect(bytes.some((value) => value !== 0)).toBe(true)
  })

  it('clamps a hand-edited length instead of streaming it', async () => {
    const tooBig = await call('GET', '/api/tools/network-panel/download?bytes=999999999999')
    expect(tooBig.headers.get('content-length')).toBe('67108864')
    await tooBig.body?.cancel()

    const zero = await call('GET', '/api/tools/network-panel/download?bytes=0')
    expect(zero.headers.get('content-length')).toBe(String(NETWORK_PANEL_LIMITS.downloadBytesMin))
    await zero.body?.cancel()
  })

  it('counts an uploaded body and refuses an empty or oversized one', async () => {
    const payload = new Uint8Array(4096).fill(7)
    const uploaded = await app.fetch(new Request('http://localhost/api/tools/network-panel/upload', {
      method: 'POST',
      headers: {
        'x-test-user': USER,
        'X-Inkstone-Client': '1',
        'content-type': 'application/octet-stream',
      },
      body: payload,
    }), env)
    expect(uploaded.status).toBe(200)
    expect(uploaded.headers.get('cache-control')).toBe('no-store')
    const uploadedBody = await uploaded.json() as { data: { received: number } }
    expect(uploadedBody.data.received).toBe(4096)

    const empty = await app.fetch(new Request('http://localhost/api/tools/network-panel/upload', {
      method: 'POST',
      headers: { 'x-test-user': USER, 'X-Inkstone-Client': '1' },
    }), env)
    expect(empty.status).toBe(400)

    const oversized = await app.fetch(new Request('http://localhost/api/tools/network-panel/upload', {
      method: 'POST',
      headers: {
        'x-test-user': USER,
        'X-Inkstone-Client': '1',
        'content-type': 'application/octet-stream',
      },
      body: new Uint8Array(NETWORK_PANEL_LIMITS.uploadBodyMax + 1),
    }), env)
    expect(oversized.status).toBe(413)
  })

  it('reports the request identity it actually has and ignores client-writable forwarding headers', async () => {
    const spoofed = await call('GET', '/api/tools/network-panel/info', {
      headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' },
    })
    const spoofedBody = await spoofed.json() as {
      data: { ip: string | null; country: string | null; edge_geo: boolean }
    }
    expect(spoofedBody.data.ip).toBeNull()
    expect(spoofedBody.data.country).toBeNull()
    expect(spoofedBody.data.edge_geo).toBe(false)

    const edge = await call('GET', '/api/tools/network-panel/info', {
      headers: { 'cf-connecting-ip': '198.51.100.7', 'x-forwarded-for': '203.0.113.9' },
    })
    const edgeBody = await edge.json() as { data: { ip: string | null } }
    expect(edgeBody.data.ip).toBe('198.51.100.7')
  })

  it('answers 429 once a per-minute budget is spent', async () => {
    let lastStatus = 200
    for (let index = 0; index <= 120; index += 1) {
      const response = await call('PUT', '/api/tools/network-panel/settings', { body: { threads: 8 } })
      lastStatus = response.status
      if (lastStatus === 429) break
    }
    expect(lastStatus).toBe(429)
  })

  it('answers the latency clock with a timestamp and no cache', async () => {
    const response = await call('GET', '/api/tools/network-panel/ping')
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = await response.json() as { t: number }
    expect(typeof body.t).toBe('number')
  })
})
