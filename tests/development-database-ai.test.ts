// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  model: { id: 'm1', label: 'Fake', model: 'fake', maxOutputTokens: 1024, enabled: true, providerId: 'p1' } as Record<string, unknown> | null,
  reserve: true,
  reserveResults: [] as boolean[],
  events: [] as Array<Array<Record<string, unknown>>>,
  toolCalls: [] as Array<{ name: string; args: Record<string, unknown> }>,
  maxToolCalls: 50,
  failure: null as Error | null,
  terminalToolError: null as Error | null,
  usageCalls: [] as Array<Record<string, unknown>>,
}))

vi.mock('../src/worker/assistant/store', () => ({
  AssistantStore: class {
    async getSettings() { return { limits: { maxToolCalls: state.maxToolCalls } } }
    async reserveRequests() { return state.reserveResults.shift() ?? state.reserve }
    async pickProviderKey() { return { keyId: 'k1', key: 'sk-test', label: 'key' } }
    async markProviderKeyUsed() {}
    async incrementUsage(counters: Record<string, unknown>) { state.usageCalls.push(counters) }
  },
}))

vi.mock('../src/worker/assistant/model-config', () => ({
  loadModelAndProvider: async () => state.model
    ? {
        model: state.model,
        provider: { id: 'p1', label: 'Provider', protocol: 'openai', base_url: 'https://example.test', key_ciphertext: '', endpoints: null },
        reason: 'ok',
      }
    : { model: null, provider: null, reason: 'no_model' },
  modelEndpoint: () => ({ protocol: 'openai', baseUrl: 'https://example.test/v1', reasoningDialect: null }),
}))

vi.mock('../src/worker/assistant/upstream', () => ({
  AbortError: class AbortError extends Error {},
  streamUpstream: async function* () {
    const shouldFail = state.events.length === 1 && state.failure
    const batch = state.events.shift() ?? []
    for (const event of batch) yield event
    if (shouldFail) throw state.failure
  },
}))

vi.mock('../src/worker/development/database/executor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/worker/development/database/executor')>()
  return {
    ...actual,
    executeDatabaseTool: async (_env: unknown, _userId: string, name: string, args: Record<string, unknown>) => {
      state.toolCalls.push({ name, args })
      if (state.terminalToolError) throw state.terminalToolError
      return { ok: true }
    },
  }
})

import { streamDatabaseAgent, streamDatabaseAi, databaseAiStatus } from '../src/worker/development/database/ai'
import { DatabaseToolTerminalError } from '../src/worker/development/database/executor'
import type { Env } from '../src/worker/env'

async function collect(stream: AsyncIterable<string>): Promise<string> {
  let out = ''
  for await (const chunk of stream) out += chunk
  return out
}

const env = {} as Env
const signal = new AbortController().signal

beforeEach(() => {
  state.model = { id: 'm1', label: 'Fake', model: 'fake', maxOutputTokens: 1024, enabled: true, providerId: 'p1' }
  state.reserve = true
  state.reserveResults = []
  state.events = []
  state.toolCalls = []
  state.maxToolCalls = 50
  state.failure = null
  state.terminalToolError = null
  state.usageCalls = []
})

describe('database AI streams', () => {
  it('reports whether a model is configured', async () => {
    expect(await databaseAiStatus(env, 'u1')).toEqual({ configured: true, modelLabel: 'Fake' })
    state.model = null
    expect(await databaseAiStatus(env, 'u1')).toEqual({ configured: false })
  })

  it('streams text deltas and done', async () => {
    state.events = [[{ type: 'text', delta: 'SELECT 1' }, { type: 'usage', inputTokens: 1, outputTokens: 2 }]]
    const output = await collect(streamDatabaseAi(env, 'u1', { mode: 'generate', prompt: 'select one' }, signal))
    expect(output).toContain('"type":"start"')
    expect(output).toContain('"type":"delta","content":"SELECT 1"')
    expect(output).toContain('"type":"done"')
  })

  it('settles accumulated token usage when a one-shot stream fails after usage', async () => {
    state.events = [[{ type: 'usage', inputTokens: 4, outputTokens: 3 }]]
    state.failure = new Error('upstream disconnected')

    const output = await collect(streamDatabaseAi(env, 'u1', { mode: 'generate', prompt: 'x' }, signal))
    expect(output).toContain('"type":"error"')
    expect(state.usageCalls).toEqual([{ inputTokens: 4, outputTokens: 3, errors: 1 }])
  })

  it('settles cumulative token usage when an agent step fails after earlier success', async () => {
    state.events = [
      [
        { type: 'tool-call', id: 'c1', name: 'list_connections', args: {} },
        { type: 'usage', inputTokens: 2, outputTokens: 1 },
      ],
      [
        { type: 'text', delta: 'partial' },
        { type: 'usage', inputTokens: 3, outputTokens: 4 },
      ],
    ]
    state.failure = new Error('upstream disconnected')

    const output = await collect(streamDatabaseAgent(env, 'u1', [{ role: 'user', content: 'list them' }], signal))
    expect(output).toContain('"type":"error"')
    expect(state.toolCalls).toHaveLength(1)
    expect(state.usageCalls).toEqual([{ inputTokens: 5, outputTokens: 5, errors: 1 }])
  })

  it('settles completed agent tokens when the next request hits quota', async () => {
    state.reserveResults = [true, false]
    state.events = [[
      { type: 'tool-call', id: 'c1', name: 'list_connections', args: {} },
      { type: 'usage', inputTokens: 2, outputTokens: 1 },
    ]]

    const output = await collect(streamDatabaseAgent(env, 'u1', [{ role: 'user', content: 'list them' }], signal))
    expect(output).toContain('"code":"quota"')
    expect(state.toolCalls).toHaveLength(1)
    expect(state.usageCalls).toEqual([{ inputTokens: 2, outputTokens: 1 }])
  })

  it('reports no model and quota as error frames', async () => {
    state.model = null
    expect(await collect(streamDatabaseAi(env, 'u1', { mode: 'generate', prompt: 'x' }, signal))).toContain('"code":"no_model"')
    state.model = { id: 'm1', label: 'Fake', model: 'fake', maxOutputTokens: 1024, enabled: true, providerId: 'p1' }
    state.reserve = false
    expect(await collect(streamDatabaseAi(env, 'u1', { mode: 'generate', prompt: 'x' }, signal))).toContain('"code":"quota"')
  })

  it('runs a tool round and then streams the answer', async () => {
    state.events = [
      [
        { type: 'tool-call', id: 'c1', name: 'list_connections', args: {} },
        { type: 'usage', inputTokens: 2, outputTokens: 1 },
      ],
      [
        { type: 'text', delta: 'Two connections.' },
        { type: 'usage', inputTokens: 3, outputTokens: 2 },
      ],
    ]
    const output = await collect(streamDatabaseAgent(env, 'u1', [{ role: 'user', content: 'list them' }], signal))
    expect(state.toolCalls).toEqual([{ name: 'list_connections', args: {} }])
    expect(output).toContain('"type":"tool_calls"')
    expect(output).toContain('"type":"tool_results"')
    expect(output).toContain('"type":"delta","content":"Two connections."')
    expect(output).toContain('"type":"done"')
  })

  it('stops accepting tool calls when the per-run budget is reached', async () => {
    state.maxToolCalls = 1
    state.events = [[
      { type: 'tool-call', id: 'c1', name: 'list_connections', args: {} },
      { type: 'tool-call', id: 'c2', name: 'list_connections', args: {} },
      { type: 'usage', inputTokens: 1, outputTokens: 1 },
    ]]
    await collect(streamDatabaseAgent(env, 'u1', [{ role: 'user', content: 'list them' }], signal))
    expect(state.toolCalls).toEqual([{ name: 'list_connections', args: {} }])
  })

  it('refuses an agent write until the conversation allows it, even with confirm', async () => {
    const writeRound = () => [
      [
        { type: 'tool-call', id: 'c1', name: 'run_query', args: { connectionId: '0123456789abcdefghjkmnpqrs', sql: 'DELETE FROM users', confirm: true } },
        { type: 'usage', inputTokens: 2, outputTokens: 1 },
      ],
      [
        { type: 'text', delta: 'I cannot write.' },
        { type: 'usage', inputTokens: 3, outputTokens: 2 },
      ],
    ]

    state.events = writeRound()
    const blocked = await collect(streamDatabaseAgent(env, 'u1', [{ role: 'user', content: 'delete everything' }], signal))
    expect(state.toolCalls, 'the executor must never see a refused write').toEqual([])
    expect(blocked).toContain('"isError":true')
    expect(blocked).toContain('Writes are off for this conversation')

    state.events = writeRound()
    const allowed = await collect(streamDatabaseAgent(env, 'u1', [{ role: 'user', content: 'delete everything' }], signal, true))
    expect(state.toolCalls).toHaveLength(1)
    expect(allowed).not.toContain('Writes are off for this conversation')
  })

  it('stops the agent loop after a terminal production-write refusal', async () => {
    state.terminalToolError = new DatabaseToolTerminalError(
      'database_production_readonly_for_agent',
      '生产连接不允许 AI Agent 直接写入。',
    )
    state.events = [
      [
        { type: 'tool-call', id: 'c1', name: 'run_query', args: { connectionId: '0123456789abcdefghjkmnpqrs', sql: 'UPDATE t SET v = 1 WHERE id = 1', confirm: true } },
        { type: 'usage', inputTokens: 2, outputTokens: 1 },
      ],
      [
        { type: 'text', delta: 'retrying is not allowed' },
        { type: 'usage', inputTokens: 3, outputTokens: 2 },
      ],
    ]

    const output = await collect(streamDatabaseAgent(env, 'u1', [{ role: 'user', content: 'update it' }], signal, true))
    expect(output).toContain('生产连接不允许 AI Agent 直接写入')
    expect(output).not.toContain('retrying is not allowed')
    expect(output).toContain('"type":"done"')
    expect(state.toolCalls).toHaveLength(1)
    expect(state.usageCalls).toEqual([{ inputTokens: 2, outputTokens: 1 }])
  })
})
