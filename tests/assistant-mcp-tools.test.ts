// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mcpToolName, type AssistantMcpServer } from '../src/shared/assistant'
import type { AssistantStore } from '../src/worker/assistant/store'
import { loadExternalTools } from '../src/worker/assistant/mcp-tools'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('MCP discovery', () => {
  it('uses bounded concurrency and keeps server order in the returned tools', async () => {
    const servers = Array.from({ length: 8 }, (_, index) => ({
      id: `server-${index}`,
      label: `Server ${index}`,
      url: `https://mcp-${index}.example.test/mcp`,
      transport: 'streamableHttp',
      timeoutSeconds: 30,
      toolModes: {},
      enabled: true,
    })) as AssistantMcpServer[]
    let active = 0
    let maxActive = 0
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 10))
      active--
      const body = JSON.parse(String(init?.body ?? '{}')) as { id?: number, method: string }
      if (body.method === 'notifications/initialized') return new Response(null, { status: 202 })
      const result = body.method === 'initialize'
        ? {}
        : { tools: [{ name: `tool-${String(input).match(/mcp-(\d)/)?.[1] ?? 'x'}`, inputSchema: { type: 'object' } }] }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), {
        headers: { 'content-type': 'application/json' },
      })
    }))
    const store = {
      enabledMcpServers: vi.fn(async () => servers),
      mcpServerRecord: vi.fn(async (id: string) => ({ row: servers.find((server) => server.id === id)!, headers: {}, ciphertext: '' })),
      mcpAuthorization: vi.fn(async () => null),
    } as unknown as AssistantStore

    const result = await loadExternalTools(store)
    expect(result.definitions).toHaveLength(8)
    expect(result.definitions.map((definition) => definition.name)).toEqual(
      servers.map((server, index) => mcpToolName(server.id, `tool-${index}`)),
    )
    expect(maxActive).toBeGreaterThan(1)
    expect(maxActive).toBeLessThanOrEqual(4)
  })
})
