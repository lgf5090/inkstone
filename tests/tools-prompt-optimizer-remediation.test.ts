// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  TOOLS_PROMPT_OPTIMIZER_SCHEMA_STATEMENTS,
} from '../src/worker/tools/prompt-optimizer/schema'
import { PromptOptimizerStore } from '../src/worker/tools/prompt-optimizer/store'
import { errorResponse } from '../src/worker/lib/errors'
import type { AppBindings, Env } from '../src/worker/env'
import { toolsPromptOptimizerRoutes } from '../src/worker/routes/tools-prompt-optimizer'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'
import { evaluateDeterministicMetric, parseRubricScore, summarizeMetrics } from '../src/shared/tools/prompt-optimizer/evaluation-metrics'
import { diffLines, diffWords, diffStats } from '../src/shared/tools/prompt-optimizer/prompt-diff'
import { decodePromptShare, encodePromptShare } from '../src/shared/tools/prompt-optimizer/prompt-share-code'
import { ImportDocumentSchema } from '../src/shared/tools/prompt-optimizer/schemas'

const USER_A = 'user-alice'
const USER_B = 'user-bob'

function testApp(): Hono<AppBindings> {
  const app = new Hono<AppBindings>()
  app.onError((err, c) => errorResponse(c, err))
  app.use('/api/tools/prompt-optimizer/*', async (c, next) => {
    const userId = c.req.header('x-test-user')
    if (userId) {
      c.set('userId', userId)
      c.set('user', { id: userId, username: userId, login: userId, name: userId, avatarUrl: '', role: 'member', createdAt: 0, settingsRaw: '{}' })
    }
    await next()
  })
  app.route('/api/tools/prompt-optimizer', toolsPromptOptimizerRoutes)
  return app
}

const app = testApp()
let sqlite: DatabaseSync
let env: Env

async function call(method: string, path: string, options: { user?: string | null; body?: unknown } = {}): Promise<Response> {
  const userId = options.user === undefined ? USER_A : options.user
  const headers: Record<string, string> = { 'X-Inkstone-Client': '1' }
  if (userId) headers['x-test-user'] = userId
  let body: string | undefined
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  return app.fetch(new Request('http://localhost' + path, { method, headers, body }), env)
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of TOOLS_PROMPT_OPTIMIZER_SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = testBindings(makeD1(sqlite), { FILES: testR2Bucket() })
})

afterEach(() => {
  sqlite.close()
})

describe('shared evaluation helpers', () => {
  it('evaluates deterministic assertions', () => {
    const output = '{"answer":"hello world"}'
    expect(evaluateDeterministicMetric({ id: '1', type: 'contains', name: 'has', value: 'hello', weight: 1 }, output).passed).toBe(true)
    expect(evaluateDeterministicMetric({ id: '2', type: 'contains', name: 'has', value: 'nope', weight: 1 }, output).passed).toBe(false)
    expect(evaluateDeterministicMetric({ id: '3', type: 'not_contains', name: 'no', value: 'nope', weight: 1 }, output).passed).toBe(true)
    expect(evaluateDeterministicMetric({ id: '4', type: 'regex', name: 're', value: '^\\{', weight: 1 }, output).passed).toBe(true)
    expect(evaluateDeterministicMetric({ id: '5', type: 'regex', name: 're', value: '[', weight: 1 }, output).passed).toBe(false)
    expect(evaluateDeterministicMetric({ id: '6', type: 'is_json', name: 'json', weight: 1 }, output).passed).toBe(true)
    expect(evaluateDeterministicMetric({ id: '7', type: 'is_json', name: 'json', weight: 1 }, 'not json').passed).toBe(false)
    expect(evaluateDeterministicMetric({ id: '8', type: 'max_length', name: 'len', maxLength: 5, weight: 1 }, output).passed).toBe(false)
  })

  it('weights metric scores and parses rubric scores', () => {
    const results = [
      evaluateDeterministicMetric({ id: '1', type: 'contains', name: 'a', value: 'x', weight: 2 }, 'x'),
      evaluateDeterministicMetric({ id: '2', type: 'contains', name: 'b', value: 'y', weight: 1 }, 'x'),
    ]
    expect(summarizeMetrics(results)).toEqual({ passed: false, weightedScore: 0.667 })
    expect(parseRubricScore('Score: 4 because clear')).toEqual({ score: 4, reason: 'Score: 4 because clear' })
    expect(parseRubricScore('no number').score).toBe(0)
  })

  it('builds line and word diffs', () => {
    const lines = diffLines('a\nb\nc', 'a\nx\nc')
    expect(lines.some((part) => part.type === 'remove' && part.value === 'b')).toBe(true)
    expect(lines.some((part) => part.type === 'add' && part.value === 'x')).toBe(true)
    expect(diffStats(lines)).toEqual({ added: 1, removed: 1 })
    const words = diffWords('hello brave world', 'hello new world')
    expect(words.filter((part) => part.type === 'same').map((part) => part.value).join('')).toContain('hello')
    expect(words.some((part) => part.type === 'remove' && part.value === 'brave')).toBe(true)
    expect(words.some((part) => part.type === 'add' && part.value === 'new')).toBe(true)
  })

  it('round-trips share codes with explicit errors', () => {
    const code = encodePromptShare({ kind: 'template', title: 'Demo', content: 'Write a poem', tags: ['a'], templateType: 'optimize' })
    expect(code.startsWith('po1.')).toBe(true)
    const decoded = decodePromptShare(code)
    expect(decoded).toMatchObject({ kind: 'template', title: 'Demo', content: 'Write a poem', templateType: 'optimize' })
    expect(() => decodePromptShare('bad')).toThrow('share_code_invalid')
    expect(() => decodePromptShare('po1.@@@')).toThrow('share_code_invalid')
    expect(() => encodePromptShare({ kind: 'prompt', title: 'big', content: 'x'.repeat(64000 * 4) })).toThrow('share_code_too_large')
  })

  it('strips unknown import fields and rejects invalid rows', () => {
    const parsed = ImportDocumentSchema.parse({ format: 'prompt-optimizer', records: [], extra: 'ignored' })
    expect('extra' in parsed).toBe(false)
    expect(ImportDocumentSchema.safeParse({ records: [{ workspace: 'not-a-workspace' }] }).success).toBe(false)
  })
})

describe('prompt optimizer datasets, experiments and usage routes', () => {
  it('keeps datasets isolated and validates updates and deletes', async () => {
    const created = await call('POST', '/api/tools/prompt-optimizer/datasets', {
      body: { name: 'Set A', description: '', items: [{ name: 'one', input: 'Hello', variables: { tone: 'calm' }, expected: '', images: [] }] },
    })
    expect(created.status).toBe(201)
    const dataset = (await json<{ data: { id: string; itemCount: number; items: { id: string }[] } }>(created)).data
    expect(dataset.itemCount).toBe(1)
    const other = await json<{ data: unknown[] }>(await call('GET', '/api/tools/prompt-optimizer/datasets', { user: USER_B }))
    expect(other.data).toHaveLength(0)
    const updated = await call('PUT', '/api/tools/prompt-optimizer/datasets/' + dataset.id, {
      body: { name: 'Set B', description: 'updated', items: [{ name: 'two', input: 'World', variables: {}, expected: '', images: [] }] },
    })
    expect(updated.status).toBe(200)
    const saved = (await json<{ data: { name: string; items: { input: string }[] } }>(await call('GET', '/api/tools/prompt-optimizer/datasets/' + dataset.id))).data
    expect(saved.name).toBe('Set B')
    expect(saved.items[0]?.input).toBe('World')
    expect((await call('DELETE', '/api/tools/prompt-optimizer/datasets/' + dataset.id, { user: USER_B })).status).toBe(404)
    expect((await call('DELETE', '/api/tools/prompt-optimizer/datasets/' + dataset.id)).status).toBe(200)
    expect((await call('DELETE', '/api/tools/prompt-optimizer/datasets/' + dataset.id)).status).toBe(404)
  })

  it('creates, compares and exports experiments through the store', async () => {
    const store = new PromptOptimizerStore(env.DB, USER_A)
    const dataset = await store.saveDataset({ name: 'Set', description: '', items: [{ name: 'a', input: 'hello', variables: {}, expected: '', images: [] }] })
    const base = await store.insertExperiment({ name: 'base', datasetId: dataset.id, workspace: 'basic_system', prompt: '{{input}}', systemPrompt: '', baselineExperimentId: '', metrics: [], runAll: true }, { metrics: [] })
    const candidate = await store.insertExperiment({ name: 'cand', datasetId: dataset.id, workspace: 'basic_system', prompt: '{{input}}', systemPrompt: '', baselineExperimentId: base.id, metrics: [], runAll: true }, { metrics: [] })
    const item = dataset.items![0]!
    const baseRun = { datasetItemId: item.id, itemIndex: 0, input: item.input, renderedPrompt: 'hello', output: '', status: 'failed' as const, error: 'boom', usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheMissTokens: 0 }, metrics: [], durationMs: 1 }
    const candRun = { datasetItemId: item.id, itemIndex: 0, input: item.input, renderedPrompt: 'hello', output: 'fixed', status: 'done' as const, error: '', usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheMissTokens: 0 }, metrics: [], durationMs: 1 }
    await store.saveExperimentRuns(base.id, [baseRun], { status: 'failed', total: 1, completed: 1, failed: 1, budgetCalls: 1 })
    await store.saveExperimentRuns(candidate.id, [candRun], { status: 'done', total: 1, completed: 1, failed: 0, budgetCalls: 1 })
    const compare = await store.compareExperiments(candidate.id, base.id)
    expect(compare?.improved).toBe(1)
    expect(compare?.rows[0]?.candidateOutput).toBe('fixed')
    const exported = await call('GET', '/api/tools/prompt-optimizer/experiments/' + candidate.id + '/export')
    expect(exported.status).toBe(200)
    const payload = (await json<{ data: { format: string; config: { prompt: string } } }>(exported)).data
    expect(payload.format).toBe('prompt-optimizer-experiment')
    expect(payload.config.prompt).toBe('{{input}}')
    const compared = await call('POST', '/api/tools/prompt-optimizer/experiments/' + candidate.id + '/compare', { body: { baselineExperimentId: base.id } })
    expect(compared.status).toBe(200)
    expect((await json<{ data: { improved: number } }>(compared)).data.improved).toBe(1)
    const other = await json<{ data: unknown[] }>(await call('GET', '/api/tools/prompt-optimizer/experiments', { user: USER_B }))
    expect(other.data).toHaveLength(0)
  })

  it('aggregates usage and paginates evaluation history', async () => {
    const store = new PromptOptimizerStore(env.DB, USER_A)
    await store.createRecord({ chainId: 'c1', recordType: 'optimize', workspace: 'basic_system', originalPrompt: 'a', optimizedPrompt: 'b', modelId: 'm1', modelLabel: 'Model 1', metadata: { usage: { inputTokens: 100, outputTokens: 50, cachedInputTokens: 10, cacheMissTokens: 90 } }, source: 'optimize', label: '' })
    const now = Date.now()
    await store.insertEvaluation({ workspace: 'basic_system', evaluationType: 'result', score: 0.8, verdict: 'good', payload: { timing: { modelLabel: 'Eval Model', inputTokens: 20, outputTokens: 5 } }, recordId: '' })
    const stats = await json<{ data: { totals: { calls: number; inputTokens: number; outputTokens: number }; byModel: { key: string }[]; byWorkspace: { key: string }[]; byDay: { key: string }[] } }>(await call('GET', '/api/tools/prompt-optimizer/usage/stats?from=' + (now - 86400000) + '&to=' + (now + 86400000)))
    expect(stats.data.totals.calls).toBe(2)
    expect(stats.data.totals.inputTokens).toBe(120)
    expect(stats.data.totals.outputTokens).toBe(55)
    expect(stats.data.byModel.length).toBe(2)
    expect(stats.data.byWorkspace[0]?.key).toBe('basic_system')
    expect(stats.data.byDay.length).toBe(1)
    const bad = await call('GET', '/api/tools/prompt-optimizer/usage/stats?from=10&to=1')
    expect(bad.status).toBe(400)
    const list = await json<{ data: { id: string }[] }>(await call('GET', '/api/tools/prompt-optimizer/evaluations?limit=1&offset=0'))
    expect(list.data).toHaveLength(1)
    const evalId = list.data[0]!.id
    expect((await call('DELETE', '/api/tools/prompt-optimizer/evaluations/' + evalId, { user: USER_B })).status).toBe(404)
    expect((await call('DELETE', '/api/tools/prompt-optimizer/evaluations/' + evalId)).status).toBe(200)
  })

  it('updates contexts and validates limits', async () => {
    const created = await call('POST', '/api/tools/prompt-optimizer/contexts', {
      body: { title: 'Ctx', mode: 'system', description: 'first', messages: [{ role: 'user', content: 'hello' }], variables: { tone: 'calm' } },
    })
    expect(created.status).toBe(201)
    const id = (await json<{ data: { id: string } }>(created)).data.id
    const updated = await call('PUT', '/api/tools/prompt-optimizer/contexts/' + id, {
      body: { title: 'Ctx 2', mode: 'user', description: 'second', messages: [{ role: 'system', content: 'rules' }], variables: { level: 'high' } },
    })
    expect(updated.status).toBe(200)
    const list = await json<{ data: { id: string; title: string; messages: { content: string }[]; variables: Record<string, string> }[] }>(await call('GET', '/api/tools/prompt-optimizer/contexts'))
    const detail = list.data.find((item) => item.id === id)
    expect(detail?.title).toBe('Ctx 2')
    expect(detail?.messages[0]?.content).toBe('rules')
    expect(detail?.variables.level).toBe('high')
    expect((await call('PUT', '/api/tools/prompt-optimizer/contexts/missing', { body: { title: 'x', description: '', messages: [], variables: {} } })).status).toBe(404)
  })
})
