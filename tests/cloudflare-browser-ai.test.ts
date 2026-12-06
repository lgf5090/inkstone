// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cfJson,
  makeCloudflareBed,
  readJson,
  seedAccount,
  stubCloudflare,
  TEST_USER,
  type CloudflareTestBed,
} from './cloudflare-fixtures'

vi.mock('../src/worker/middleware/auth', () => ({
  requireClientHeader: async (_c: unknown, next: () => Promise<void>) => { await next() },
  loadSession: async (_c: unknown, next: () => Promise<void>) => { await next() },
  requireAuth: async (c: { set: (key: string, value: string) => void }, next: () => Promise<void>) => {
    c.set('userId', 'u'.repeat(26))
    await next()
  },
}))

const ACCOUNT = 'a'.repeat(26)

let bed: CloudflareTestBed
let calls: Array<{ method: string; path: string; body: unknown }>

function stubApi(handler?: (call: { method: string; path: string; body: unknown }) => Response | null): void {
  calls = []
  stubCloudflare((url, init) => {
    const raw = init?.body
    let body: unknown = raw
    if (typeof raw === 'string') {
      try {
        body = JSON.parse(raw) as unknown
      } catch {
        body = raw
      }
    }
    const call = { method: init?.method ?? 'GET', path: url.pathname.replace('/client/v4', ''), body }
    calls.push(call)
    return handler?.(call) ?? cfJson({})
  })
}

async function send(path: string, body: unknown): Promise<Response> {
  return bed.app.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, bed.env)
}

async function auditActions(): Promise<string[]> {
  const rows = await bed.env.DB.prepare(
    'SELECT action FROM cloudflare_log WHERE user_id = ? ORDER BY rowid ASC',
  ).bind(TEST_USER).all<{ action: string }>()
  return (rows.results ?? []).map((row) => row.action)
}

beforeEach(async () => {
  bed = await makeCloudflareBed()
  await seedAccount(bed, TEST_USER, { id: ACCOUNT, accountId: 'cf-a' })
})

afterEach(() => vi.unstubAllGlobals())

describe('browser rendering modes', () => {
  it('extracts JSON with a prompt and schema', async () => {
    stubApi((call) => (
      call.path === '/accounts/cf-a/browser-rendering/json'
        ? cfJson({ title: 'Example' })
        : null
    ))
    const response = await send('/api/cloudflare/browser-render', {
      url: 'https://example.com',
      mode: 'json',
      browser: 'chrome',
      accountId: ACCOUNT,
      prompt: 'title',
      schema: { type: 'object', properties: { title: { type: 'string' } } },
    })
    expect(response.status).toBe(200)
    expect(await readJson<{ json: { title: string } }>(response)).toMatchObject({ json: { title: 'Example' } })
    expect(calls.find((call) => call.path.endsWith('/json'))?.body).toMatchObject({
      url: 'https://example.com',
      prompt: 'title',
      response_format: { type: 'json_schema', json_schema: { type: 'object' } },
    })
  })

  it('scrapes selectors and starts/reads a crawl job', async () => {
    const second = 'c'.repeat(26)
    await seedAccount(bed, TEST_USER, { id: second, accountId: 'cf-b' })
    stubApi((call) => {
      if (call.path === '/accounts/cf-a/browser-rendering/scrape') {
        return cfJson([{ selector: 'h1', text: 'Example' }])
      }
      if (call.method === 'POST' && call.path === '/accounts/cf-b/browser-rendering/crawl') {
        return cfJson('job-1')
      }
      if (call.method === 'GET' && call.path === '/accounts/cf-b/browser-rendering/crawl/job-1') {
        return cfJson({ id: 'job-1', status: 'completed', records: [] })
      }
      return null
    })
    const scrape = await send('/api/cloudflare/browser-render', {
      url: 'https://example.com',
      mode: 'scrape',
      browser: 'chrome',
      accountId: ACCOUNT,
      selectors: ['h1', 'p'],
    })
    expect(scrape.status).toBe(200)
    expect(calls.find((call) => call.path.endsWith('/scrape'))?.body).toEqual({
      url: 'https://example.com',
      elements: [{ selector: 'h1' }, { selector: 'p' }],
    })

    const crawl = await send('/api/cloudflare/browser-render', {
      url: 'https://example.com',
      mode: 'crawl',
      browser: 'chrome',
      accountId: second,
      limit: 5,
      depth: 1,
    })
    expect(crawl.status).toBe(200)
    expect(await readJson<{ jobId: string }>(crawl)).toMatchObject({ jobId: 'job-1' })

    const status = await bed.app.request(
      `/api/cloudflare/browser-render/crawl/job-1?accountId=${second}`,
      {},
      bed.env,
    )
    expect(status.status).toBe(200)
    expect(await readJson<{ result: { status: string } }>(status)).toMatchObject({ result: { status: 'completed' } })
  })

  it('rejects a JSON request without prompt or schema', async () => {
    stubApi()
    const response = await send('/api/cloudflare/browser-render', {
      url: 'https://example.com',
      mode: 'json',
      browser: 'chrome',
    })
    expect(response.status).toBe(400)
    expect(calls).toHaveLength(0)
  })
})

describe('AI retrieval and transcription', () => {
  it('returns OpenAI-shaped embeddings', async () => {
    stubApi((call) => (
      call.path === '/accounts/cf-a/ai/run/@cf/baai/bge-small-en-v1.5'
        ? cfJson({ data: [[0.1, 0.2], [0.3, 0.4]] })
        : null
    ))
    const response = await send('/api/cloudflare/v1/embeddings', {
      input: ['one', 'two'],
      model: '@cf/baai/bge-small-en-v1.5',
    })
    expect(response.status).toBe(200)
    expect(await readJson<{ data: Array<{ embedding: number[] }> }>(response)).toMatchObject({
      data: [{ embedding: [0.1, 0.2] }, { embedding: [0.3, 0.4] }],
    })
    expect(calls[0]?.body).toEqual({ text: ['one', 'two'] })
    expect(await auditActions()).toEqual(['ai_embeddings'])
  })

  it('reranks documents in descending score order', async () => {
    stubApi((call) => (
      call.path === '/accounts/cf-a/ai/run/@cf/baai/bge-reranker-base'
        ? cfJson({ response: [{ id: 0, score: 0.2 }, { id: 1, score: 0.9 }] })
        : null
    ))
    const response = await send('/api/cloudflare/v1/rerank', {
      query: 'cloudflare',
      documents: ['a', 'b'],
      top_n: 1,
    })
    expect(response.status).toBe(200)
    expect(await readJson<{ results: Array<{ index: number }> }>(response)).toMatchObject({
      results: [{ index: 1, relevance_score: 0.9 }],
    })
    expect(calls[0]?.body).toEqual({ query: 'cloudflare', contexts: [{ text: 'a' }, { text: 'b' }] })
  })

  it('transcribes base64 audio', async () => {
    stubApi((call) => (
      call.path === '/accounts/cf-a/ai/run/@cf/openai/whisper-large-v3-turbo'
        ? cfJson({ text: 'hello world', words: [] })
        : null
    ))
    const response = await send('/api/cloudflare/v1/audio/transcriptions', {
      audio: 'UklGRg==',
      language: 'en',
    })
    expect(response.status).toBe(200)
    expect(await readJson<{ text: string }>(response)).toMatchObject({ text: 'hello world' })
    expect(calls[0]?.body).toMatchObject({ audio: 'UklGRg==', language: 'en' })
    expect(await auditActions()).toEqual(['ai_transcription'])
  })

  it('rejects an unsupported embedding model', async () => {
    stubApi()
    const response = await send('/api/cloudflare/v1/embeddings', { input: 'x', model: '@cf/meta/llama' })
    expect(response.status).toBe(400)
    expect(calls).toHaveLength(0)
  })
})
