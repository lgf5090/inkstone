// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEVELOPMENT_GITHUB_SCHEMA_STATEMENTS, DEVELOPMENT_GITHUB_EXTRA_MIGRATIONS } from '../src/worker/development/github/schema'
import { CredentialVault } from '../src/worker/durable/credential-vault'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { developmentGithubRoutes } from '../src/worker/routes/development-github'
import { runScheduledGithubAppChecks } from '../src/worker/development/github/app-updates'
import type { GithubAccountView, GithubExportFile, GithubMirrorProbeResult } from '../src/shared/development/github/types'
import { EXPORT_TTL_MS, MAX_EXPORTS_PER_USER } from '../src/shared/development/github/limits'
import { makeD1 } from './doubles/d1-sqlite'
import {
  testBindings,
  testDurableObjectNamespace,
  testR2Bucket,
} from './doubles/bindings'
import type { TestR2Bucket } from './doubles/bindings'
import { testGithubLimiter } from './doubles/github-limiter'

const USER_A = '0123456789abcdefghjkmnpqrs'
const USER_B = '0123456789abcdefghjkmnpqrt'
const GIST_ID = 'abcdef12'
const TOKEN = 'ghp_route_token_1234567890'
const TOKEN_A = 'ghp_route_token_a_1234567890'
const TOKEN_B = 'ghp_route_token_b_1234567890'

interface Envelope<T> {
  ok?: boolean
  data?: T
  error?: { code: string; message: string; details?: Record<string, unknown> }
}

const vaultStorage = new Map<string, unknown>()
let sqlite: DatabaseSync
let db: D1Database
let bucket: TestR2Bucket
let env: Env
let app: Hono<AppBindings>

function vaultState(): DurableObjectState {
  return {
    storage: {
      async get(key: string) {
        return vaultStorage.get(key)
      },
      async put(key: string, value: unknown) {
        vaultStorage.set(key, value)
      },
    },
    async blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T> {
      return await fn()
    },
  } as unknown as DurableObjectState
}

function buildApp(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>()
  instance.onError((error, c) => errorResponse(c, error))
  instance.use('*', async (c, next) => {
    const user = c.req.header('x-test-user')
    if (user) c.set('userId', user)
    await next()
  })
  instance.route('/api/development/github', developmentGithubRoutes)
  return instance
}

interface CallOptions {
  user?: string | null
  body?: unknown
  env?: Env
  headers?: Record<string, string>
}

async function call(method: string, path: string, options: CallOptions = {}): Promise<Response> {
  const headers: Record<string, string> = {}
  if (options.user !== null) headers['x-test-user'] = options.user ?? USER_A
  if (options.headers) Object.assign(headers, options.headers)
  let body: string | undefined
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  const target = path.startsWith('/api/') ? path : `/api/development/github${path}`
  return await app.fetch(
    new Request(`http://localhost${target}`, { method, headers, body }),
    options.env ?? env,
  )
}

async function bodyOf<T>(response: Response): Promise<Envelope<T>> {
  return JSON.parse(await response.text()) as Envelope<T>
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

function stubGithub(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith('https://cloudflare-dns.com/dns-query')) {
        return Response.json({ Answer: [{ type: 1, data: '93.184.216.34' }] })
      }
      return await handler(url, init)
    }),
  )
}

function repoBody(id: number, tagIds: string[] = []): Record<string, unknown> {
  return {
    fullName: `owner/repo-${id}`,
    url: `https://github.com/owner/repo-${id}`,
    data: {
      id,
      name: `repo-${id}`,
      fullName: `owner/repo-${id}`,
      url: `https://github.com/owner/repo-${id}`,
      description: null,
      homepage: null,
      owner: { login: 'owner', avatarUrl: '' },
      language: 'TypeScript',
      stargazersCount: 1,
      forksCount: 0,
      openIssuesCount: 0,
      topics: [],
      license: null,
      isArchived: false,
      createdAt: '2024-01-01T00:00:00Z',
      updatedAt: '2024-01-02T00:00:00Z',
      defaultBranch: 'main',
      size: 10,
    },
    tagIds,
    pinned: false,
    favorited: false,
  }
}

function gistBody(id: string, tagIds: string[] = []): Record<string, unknown> {
  return {
    description: `gist ${id}`,
    url: `https://gist.github.com/${id}`,
    data: {
      id,
      description: `gist ${id}`,
      url: `https://gist.github.com/${id}`,
      isPublic: true,
      owner: { login: 'octocat', avatarUrl: '' },
      files: [{ filename: 'a.txt', language: null, content: 'hello', size: 5 }],
      fileCount: 1,
      createdAt: '2024-01-01T00:00:00Z',
      updatedAt: '2024-01-02T00:00:00Z',
    },
    tagIds,
    pinned: false,
    favorited: false,
    notes: '',
  }
}

async function createAccount(login = 'octocat', token = TOKEN): Promise<GithubAccountView> {
  stubGithub((url) => jsonResponse({ login, avatar_url: `https://avatar/${login}` }))
  const response = await call('POST', '/accounts', { body: { token } })
  expect(response.status).toBe(200)
  const envelope = await bodyOf<{ account: GithubAccountView }>(response)
  expect(envelope.ok).toBe(true)
  return envelope.data!.account
}

beforeEach(() => {
  vaultStorage.clear()
  sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_GITHUB_SCHEMA_STATEMENTS) sqlite.exec(statement)
  for (const statement of DEVELOPMENT_GITHUB_EXTRA_MIGRATIONS) sqlite.exec(statement)
  db = makeD1(sqlite)
  bucket = testR2Bucket()
  env = testBindings(db, {
    CREDENTIAL_VAULT: testDurableObjectNamespace((request) =>
      new CredentialVault(vaultState()).fetch(request),
    ),
    FILES: bucket,
    GITHUB_LIMITER: testGithubLimiter(),
  })
  app = buildApp()
})

afterEach(() => {
  sqlite.close()
  vi.unstubAllGlobals()
})

describe('development github routes authentication and bootstrap', () => {
  it('requires an authenticated user', async () => {
    const response = await call('GET', '/bootstrap', { user: null })
    expect(response.status).toBe(401)
    expect((await bodyOf(response)).error?.code).toBe('unauthenticated')
  })

  it('answers health and an empty bootstrap with the default mirror', async () => {
    const health = await call('GET', '/health')
    expect(health.status).toBe(200)
    expect((await bodyOf(health)).data).toEqual({ ready: true })

    const response = await call('GET', '/bootstrap')
    expect(response.status).toBe(200)
    const envelope = await bodyOf<Record<string, unknown>>(response)
    expect(envelope.ok).toBe(true)
    expect(envelope.data).toMatchObject({
      tags: [],
      repos: [],
      gistTags: [],
      gists: [],
      accounts: [],
      mirrors: [
        {
          id: 'github',
          name: 'GitHub',
          url: '',
          enabled: true,
        },
      ],
      capabilities: { exports: true },
    })
    const saved = await call('PUT', '/mirrors', {
      body: { mirrors: [{ id: 'github', name: 'GitHub', url: '', enabled: true }] },
    })
    expect(saved.status).toBe(200)
  })

  it('reports exports unavailable when file storage is absent', async () => {
    const response = await call('GET', '/bootstrap', { env: testBindings(db) })
    const envelope = await bodyOf<{ capabilities: { exports: boolean } }>(response)
    expect(envelope.data?.capabilities.exports).toBe(false)
  })

  it('batch upserts repositories and rejects duplicate ids or missing tags', async () => {
    const response = await call('POST', '/repos/batch-upsert', {
      body: { repos: [{ id: '1', repo: repoBody(1) }, { id: '2', repo: repoBody(2) }] },
    })
    expect(response.status).toBe(200)
    const envelope = await bodyOf<{ repos: Array<{ id: string }> }>(response)
    expect(envelope.data?.repos.map((repo) => repo.id)).toEqual(['1', '2'])
    expect((await bodyOf<{ total: number }>(await call('GET', '/repos'))).data?.total).toBe(2)

    const duplicate = await call('POST', '/repos/batch-upsert', {
      body: { repos: [{ id: '3', repo: repoBody(3) }, { id: '3', repo: repoBody(3) }] },
    })
    expect(duplicate.status).toBe(400)

    const missingTag = await call('POST', '/repos/batch-upsert', {
      body: { repos: [{ id: '4', repo: repoBody(4, ['missing-tag']) }] },
    })
    expect(missingTag.status).toBe(400)
  })

  it('walks saved repositories and gists with a keyset cursor', async () => {
    for (const id of ['1', '2', '3', '4', '5']) {
      expect((await call('PUT', `/repos/${id}`, { body: repoBody(Number(id)) })).status).toBe(200)
    }
    const seen = new Set<string>()
    let cursor: string | null = null
    for (let page = 0; page < 4; page += 1) {
      const suffix = cursor ? `&after=${encodeURIComponent(cursor)}` : ''
      const response = await call('GET', `/repos/page?limit=2${suffix}`)
      expect(response.status).toBe(200)
      const envelope = await bodyOf<{ repos: { id: string }[]; nextCursor: string | null }>(response)
      for (const item of envelope.data?.repos ?? []) seen.add(item.id)
      cursor = envelope.data?.nextCursor ?? null
      if (!cursor) break
    }
    expect([...seen].sort()).toEqual(['1', '2', '3', '4', '5'])

    const empty = await call('GET', '/gist/gists/page?limit=2')
    expect((await bodyOf<{ gists: unknown[]; nextCursor: string | null }>(empty)).data).toEqual({ gists: [], nextCursor: null })
    expect((await call('GET', '/repos/page?limit=0')).status).toBe(400)
  })

  it('caps the bootstrap collections and reports the real totals', async () => {
    expect((await call('PUT', '/repos/1', { body: repoBody(1) })).status).toBe(200)
    expect((await call('PUT', '/repos/2', { body: repoBody(2) })).status).toBe(200)
    const response = await call('GET', '/bootstrap?limit=1')
    const envelope = await bodyOf<{
      repos: unknown[]
      counts: { repos: number; gists: number }
      truncated: { repos: boolean; gists: boolean }
    }>(response)
    expect(envelope.data?.repos).toHaveLength(1)
    expect(envelope.data?.counts).toEqual({ repos: 2, gists: 0 })
    expect(envelope.data?.truncated).toEqual({ repos: true, gists: false })
  })
})

describe('development github tags and repositories', () => {
  it('creates a tag tree, validates parents and cascades a delete into repositories', async () => {
    const root = await call('PUT', '/tags/root', {
      body: { name: 'Root', color: '#112233', parentId: null, sortOrder: 0 },
    })
    expect(root.status).toBe(200)
    expect((await bodyOf<{ tag: { name: string } }>(root)).data?.tag.name).toBe('Root')

    const child = await call('PUT', '/tags/child', {
      body: { name: 'Child', parentId: 'root', sortOrder: 1 },
    })
    expect(child.status).toBe(200)

    expect((await call('PUT', '/tags/bad.id', { body: { name: 'Bad' } })).status).toBe(400)
    expect(
      (await call('PUT', '/tags/root', { body: { name: 'Root', parentId: 'root' } })).status,
    ).toBe(400)
    expect(
      (await call('PUT', '/tags/root', { body: { name: 'Root', parentId: 'child' } })).status,
    ).toBe(400)
    expect(
      (await call('PUT', '/tags/child', { body: { name: 'Child', parentId: 'missing' } })).status,
    ).toBe(400)
    expect((await call('PUT', '/tags/root', { body: { name: 'Root' } })).status).toBe(200)
    expect((await call('PUT', '/tags/root2', { body: { name: 'root' } })).status).toBe(400)
    expect(
      (await call('PUT', '/tags/child2', { body: { name: 'Root', parentId: 'root' } })).status,
    ).toBe(200)

    const repo = await call('PUT', '/repos/1', { body: repoBody(1, ['child']) })
    expect(repo.status).toBe(200)
    expect((await bodyOf<{ repo: { tagIds: string[] } }>(repo)).data?.repo.tagIds).toEqual(['child'])

    expect((await call('DELETE', '/tags/root', { user: USER_B })).status).toBe(404)

    const removed = await call('DELETE', '/tags/root')
    expect(removed.status).toBe(200)
    expect((await bodyOf(removed)).data).toEqual({
      removedTagIds: expect.arrayContaining(['root', 'child']),
      updatedRepoIds: ['1'],
    })
    const repoAfter = await bodyOf<{ repos: Array<{ tagIds: string[] }> }>(
      await call('GET', '/repos'),
    )
    expect(repoAfter.data?.repos[0]?.tagIds).toEqual([])
    expect((await bodyOf<{ tags: unknown[] }>(await call('GET', '/tags'))).data?.tags).toEqual([])
  })

  it('validates repository ids, tag ownership and body size', async () => {
    expect((await call('PUT', '/repos/not-a-number', { body: repoBody(1) })).status).toBe(400)

    const missingTag = await call('PUT', '/repos/1', { body: repoBody(1, ['missing']) })
    expect(missingTag.status).toBe(400)
    expect((await bodyOf(missingTag)).error?.details).toEqual({ missing: ['missing'] })

    const base = repoBody(1)
    const oversized = await call('PUT', '/repos/1', {
      body: {
        ...base,
        data: { ...(base.data as Record<string, unknown>), description: 'x'.repeat(400_000) },
      },
    })
    expect(oversized.status).toBe(413)

    expect((await call('DELETE', '/repos/1')).status).toBe(404)
    expect((await call('PUT', '/repos/1', { body: repoBody(1) })).status).toBe(200)
    expect((await call('DELETE', '/repos/1', { user: USER_B })).status).toBe(404)
    expect((await bodyOf<{ repos: unknown[] }>(await call('GET', '/repos', { user: USER_B }))).data?.repos).toEqual([])
  })

  it('batch updates and removes saved repositories', async () => {
    expect((await call('PUT', '/tags/root', { body: { name: 'Root' } })).status).toBe(200)
    expect((await call('PUT', '/repos/1', { body: repoBody(1) })).status).toBe(200)
    expect((await call('PUT', '/repos/2', { body: repoBody(2) })).status).toBe(200)

    expect(
      (await call('POST', '/repos/batch-update', { body: { ids: ['1', 'x'], patch: { pinned: true } } })).status,
    ).toBe(400)
    const missing = await call('POST', '/repos/batch-update', {
      body: { ids: ['1'], patch: { addTagIds: ['missing'] } },
    })
    expect(missing.status).toBe(400)
    expect((await bodyOf(missing)).error?.details).toEqual({ missing: ['missing'] })

    const updated = await call('POST', '/repos/batch-update', {
      body: { ids: ['1', '2'], patch: { pinned: true, favorited: true, addTagIds: ['root'] } },
    })
    expect(updated.status).toBe(200)
    expect((await bodyOf<{ count: number }>(updated)).data?.count).toBe(2)
    const repos = await bodyOf<{ repos: Array<{ pinned: boolean; favorited: boolean; tagIds: string[] }> }>(
      await call('GET', '/repos'),
    )
    expect(repos.data?.repos).toHaveLength(2)
    expect(repos.data?.repos.every((repo) => repo.pinned && repo.favorited)).toBe(true)
    expect(repos.data?.repos[0]?.tagIds).toEqual(['root'])

    const foreignDelete = await call('POST', '/repos/batch-delete', { body: { ids: ['1', '2'] }, user: USER_B })
    expect((await bodyOf<{ count: number }>(foreignDelete)).data?.count).toBe(0)
    const deleted = await call('POST', '/repos/batch-delete', { body: { ids: ['1', '2'] } })
    expect((await bodyOf<{ count: number }>(deleted)).data?.count).toBe(2)
    expect((await bodyOf<{ repos: unknown[] }>(await call('GET', '/repos'))).data?.repos).toEqual([])
  })

  it('manages collections, validates members and unbinds deleted repositories', async () => {
    expect((await call('PUT', '/repos/1', { body: repoBody(1) })).status).toBe(200)
    expect((await call('PUT', '/repos/2', { body: repoBody(2) })).status).toBe(200)

    const created = await call('PUT', '/collections/curated', {
      body: { name: 'Curated', description: 'Picked repos', repoIds: ['1', '2', '1'] },
    })
    expect(created.status).toBe(200)
    expect((await bodyOf<{ collection: { repoIds: string[] } }>(created)).data?.collection.repoIds).toEqual(['1', '2'])

    expect(
      (await call('PUT', '/collections/other', { body: { name: 'curated' } })).status,
    ).toBe(400)
    expect((await call('PUT', '/collections/other', { body: { name: 'Other', parentId: 'missing' } })).status).toBe(400)
    expect((await call('PUT', '/collections/curated', { body: { name: 'Curated', parentId: 'curated' } })).status).toBe(400)
    expect((await call('PUT', '/collections/child', { body: { name: 'Child', parentId: 'curated' } })).status).toBe(200)
    expect((await call('PUT', '/collections/curated', { body: { name: 'Curated', parentId: 'child' } })).status).toBe(400)
    expect((await call('DELETE', '/collections/child')).status).toBe(200)
    const missing = await call('PUT', '/collections/other', {
      body: { name: 'Other', repoIds: ['999'] },
    })
    expect(missing.status).toBe(400)
    expect((await bodyOf(missing)).error?.details).toEqual({ missing: ['999'] })

    await call('PUT', '/repos/9', { user: USER_B, body: repoBody(9) })
    const foreign = await call('PUT', '/collections/other', {
      body: { name: 'Other', repoIds: ['9'] },
    })
    expect(foreign.status).toBe(400)
    expect((await bodyOf(foreign)).error?.details).toEqual({ missing: ['9'] })

    const listed = await bodyOf<{ collections: Array<{ id: string }> }>(await call('GET', '/collections'))
    expect(listed.data?.collections.map((collection) => collection.id)).toEqual(['curated'])

    expect((await call('DELETE', '/repos/1')).status).toBe(200)
    const afterDelete = await bodyOf<{ collections: Array<{ repoIds: string[] }> }>(await call('GET', '/collections'))
    expect(afterDelete.data?.collections[0]?.repoIds).toEqual(['2'])
    expect((await call('POST', '/repos/batch-delete', { body: { ids: ['2'] } })).status).toBe(200)
    const afterBatch = await bodyOf<{ collections: Array<{ repoIds: string[] }> }>(await call('GET', '/collections'))
    expect(afterBatch.data?.collections[0]?.repoIds).toEqual([])

    expect((await call('DELETE', '/collections/curated', { user: USER_B })).status).toBe(404)
    expect((await call('DELETE', '/collections/curated')).status).toBe(200)
    expect((await bodyOf<{ collections: unknown[] }>(await call('GET', '/collections'))).data?.collections).toEqual([])
  })
})

describe('development github gist entities', () => {
  it('manages gist tags, gists and the batch endpoints', async () => {
    expect(
      (await call('PUT', '/gist/tags/root', { body: { name: 'Root' } })).status,
    ).toBe(200)
    expect(
      (await call('PUT', '/gist/tags/child', { body: { name: 'Child', parentId: 'root' } })).status,
    ).toBe(200)

    expect((await call('PUT', `/gist/gists/${GIST_ID}`, { body: gistBody(GIST_ID, ['child']) })).status).toBe(200)
    expect((await call('PUT', '/gist/gists/not-hex', { body: gistBody(GIST_ID) })).status).toBe(400)

    const badFile = gistBody(GIST_ID)
    const badFileData = badFile.data as Record<string, unknown>
    const badFileName = await call('PUT', `/gist/gists/${GIST_ID}`, {
      body: {
        ...badFile,
        data: {
          ...badFileData,
          files: [{ filename: 'nested/a.txt', language: null, content: 'x', size: 1 }],
        },
      },
    })
    expect(badFileName.status).toBe(400)

    const batch = await call('POST', '/gist/gists/batch-update', {
      body: {
        ids: [GIST_ID],
        patch: { pinned: true, favorited: true, addTagIds: ['root'], removeTagIds: ['child'] },
      },
    })
    expect(batch.status).toBe(200)
    expect((await bodyOf<{ count: number }>(batch)).data?.count).toBe(1)
    const gists = await bodyOf<{ gists: Array<{ pinned: boolean; tagIds: string[] }> }>(
      await call('GET', '/gist/gists'),
    )
    expect(gists.data?.gists[0]).toMatchObject({ pinned: true, favorited: true })
    expect(gists.data?.gists[0]?.tagIds.sort()).toEqual(['root'])

    const removed = await call('DELETE', '/gist/tags/root')
    expect((await bodyOf(removed)).data).toEqual({
      removedTagIds: expect.arrayContaining(['root', 'child']),
      updatedGistIds: [GIST_ID],
    })

    const deleted = await call('POST', '/gist/gists/batch-delete', { body: { ids: [GIST_ID] } })
    expect((await bodyOf<{ count: number }>(deleted)).data?.count).toBe(1)
    expect((await call('DELETE', `/gist/gists/${GIST_ID}`)).status).toBe(404)
  })

  it('rejects gist tags owned by another user', async () => {
    await call('PUT', '/gist/tags/root', { body: { name: 'Root' } })
    const response = await call('PUT', `/gist/gists/${GIST_ID}`, {
      user: USER_B,
      body: gistBody(GIST_ID, ['root']),
    })
    expect(response.status).toBe(400)
    expect((await bodyOf(response)).error?.details).toEqual({ missing: ['root'] })
  })
})

describe('development github mirrors and accounts', () => {
  it('validates mirror URLs and falls back to the default when empty', async () => {
    const invalid = await call('PUT', '/mirrors', {
      body: { mirrors: [{ id: 'bad', name: 'Bad', url: 'javascript:alert(1)', enabled: true }] },
    })
    expect(invalid.status).toBe(400)

    const credentials = await call('PUT', '/mirrors', {
      body: {
        mirrors: [
          { id: 'cred', name: 'Cred', url: 'https://user:pass@example.com', enabled: true },
        ],
      },
    })
    expect(credentials.status).toBe(400)

    const saved = await call('PUT', '/mirrors', {
      body: {
        mirrors: [
          { id: 'gh-proxy', name: 'gh-proxy', url: 'https://gh-proxy.com', enabled: true },
          { id: 'fast', name: 'Fast', url: 'http://mirror.example', enabled: false },
        ],
      },
    })
    expect(saved.status).toBe(200)
    expect((await bodyOf<{ mirrors: unknown[] }>(saved)).data?.mirrors).toHaveLength(2)

    const listed = await bodyOf<{ mirrors: unknown[] }>(await call('GET', '/mirrors'))
    expect(listed.data?.mirrors).toHaveLength(2)

    const empty = await call('PUT', '/mirrors', { body: { mirrors: [] } })
    expect((await bodyOf<{ mirrors: Array<{ id: string }> }>(empty)).data?.mirrors[0]?.id).toBe(
      'github',
    )
  })

  it('probes mirror latency, falls back to a ranged GET and refuses private targets', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = []
    stubGithub((url, init) => {
      requests.push({ url, init })
      if (url.includes('broken')) return new Response(null, { status: 503 })
      if (url.includes('headless') && init?.method === 'HEAD') return new Response(null, { status: 405 })
      if (url.includes('headless')) return new Response('x', { status: 206 })
      return new Response(null, { status: 200 })
    })

    const invalid = await call('POST', '/mirrors/probe', {
      body: { mirrors: [{ id: 'bad', url: 'ftp://mirror.example' }] },
    })
    expect(invalid.status).toBe(400)

    const response = await call('POST', '/mirrors/probe', {
      body: {
        mirrors: [
          { id: 'fast', url: 'https://fast.example.com' },
          { id: 'headless', url: 'https://headless.example.com' },
          { id: 'broken', url: 'https://broken.example.com' },
          { id: 'local', url: 'http://127.0.0.1' },
        ],
      },
    })
    expect(response.status).toBe(200)
    const results = (await bodyOf<{ results: GithubMirrorProbeResult[] }>(response)).data?.results ?? []
    expect(results.find((result) => result.id === 'fast')).toMatchObject({ ok: true, status: 200 })
    expect(results.find((result) => result.id === 'fast')?.latencyMs).toBeTypeOf('number')
    expect(results.find((result) => result.id === 'headless')).toMatchObject({ ok: true, status: 206 })
    expect(results.find((result) => result.id === 'broken')).toMatchObject({ ok: false, status: 503, error: 'http' })
    expect(results.find((result) => result.id === 'local')).toMatchObject({ ok: false, error: 'blocked' })
    expect(requests.some((request) => request.url.includes('127.0.0.1'))).toBe(false)
    expect(requests.find((request) => request.url.includes('headless'))?.init?.method).toBe('HEAD')

    const customPort = await call('POST', '/mirrors/probe', {
      body: { mirrors: [{ id: 'port', url: 'https://mirror.example:8443' }] },
    })
    expect(customPort.status).toBe(400)
  })

  it('adds, lists and deletes a sanitized account', async () => {
    const account = await createAccount()
    expect(JSON.stringify(account)).not.toContain(TOKEN)
    expect('tokenCiphertext' in account).toBe(false)

    const listed = await bodyOf<{ accounts: GithubAccountView[] }>(await call('GET', '/accounts'))
    expect(listed.data?.accounts).toEqual([account])

    expect((await call('DELETE', '/accounts/not-an-id')).status).toBe(400)
    expect(
      (await call('DELETE', '/accounts/0123456789abcdefghjkmnpqrs')).status,
    ).toBe(404)
    expect((await call('DELETE', `/accounts/${account.id}`)).status).toBe(200)
    expect((await bodyOf<{ accounts: unknown[] }>(await call('GET', '/accounts'))).data?.accounts).toEqual([])
  })

  it('requires a token for an account write', async () => {
    const response = await call('POST', '/accounts', { body: { token: '' } })
    expect(response.status).toBe(400)
    expect((await bodyOf(response)).error?.code).toBe('bad_request')
  })
})

describe('development github proxies', () => {
  it('searches with the composed query and no token when no account exists', async () => {
    let requested = ''
    stubGithub((url) => {
      requested = url
      return jsonResponse({
        total_count: 1,
        items: [
          {
            id: 1,
            name: 'react',
            full_name: 'facebook/react',
            html_url: 'https://github.com/facebook/react',
            owner: { login: 'facebook', avatar_url: '' },
            stargazers_count: 10,
            forks_count: 1,
            open_issues_count: 0,
            topics: [],
            archived: false,
            default_branch: 'main',
          },
        ],
      })
    })
    const response = await call(
      'GET',
      '/search?q=react&range=all&sort=best-match&order=asc&per_page=10&page=2',
    )
    expect(response.status).toBe(200)
    const envelope = await bodyOf<{ total: number; items: unknown[] }>(response)
    expect(envelope.data?.total).toBe(1)
    expect(envelope.data?.items).toHaveLength(1)
    const url = new URL(requested)
    expect(url.searchParams.get('q')).toBe('react fork:false')
    expect(url.searchParams.get('sort')).toBeNull()
    expect(url.searchParams.get('order')).toBe('asc')
  })

  it('limits runaway searches per user', async () => {
    stubGithub(() => jsonResponse({ total_count: 0, items: [] }))
    const user = 'limited-user'
    let last = 0
    for (let index = 0; index < 21; index += 1) {
      last = (await call('GET', '/search?q=x', { user })).status
    }
    expect(last).toBe(429)
  })

  it('isolates anonymous search budgets per client address', async () => {
    stubGithub(() => jsonResponse({ total_count: 0, items: [] }))
    const first = { 'cf-connecting-ip': '203.0.113.10' }
    const second = { 'cf-connecting-ip': '203.0.113.11' }
    expect((await call('GET', '/search?q=x', { user: USER_A, headers: first })).status).toBe(200)
    for (let index = 0; index < 19; index += 1) {
      expect((await call('GET', '/search?q=x', { user: USER_A, headers: first })).status).toBe(200)
    }
    expect((await call('GET', '/search?q=x', { user: USER_A, headers: first })).status).toBe(429)
    expect((await call('GET', '/search?q=x', { user: USER_B, headers: second })).status).toBe(200)
  })

  it('proxies README images and rejects non-images', async () => {
    stubGithub(() => new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { 'content-type': 'image/png' },
    }))
    const image = await call('GET', `/image?url=${encodeURIComponent('https://cdn.example.com/a.png')}`)
    expect(image.status).toBe(200)
    expect(image.headers.get('content-type')).toBe('image/png')
    expect((await image.arrayBuffer()).byteLength).toBe(3)

    stubGithub(() => jsonResponse({ not: 'an image' }))
    const rejected = await call('GET', `/image?url=${encodeURIComponent('https://cdn.example.com/a.txt')}`)
    expect(rejected.status).toBe(502)
    expect((await bodyOf(rejected)).error?.code).toBe('github_upstream')
    expect((await call('GET', '/image')).status).toBe(400)
  })

  it('canonicalizes GitHub blob and raw image URLs before fetching', async () => {
    const seen: string[] = []
    stubGithub((url) => {
      seen.push(url)
      return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      })
    })
    const blob = await call('GET', `/image?url=${encodeURIComponent('https://github.com/acme/repo/blob/main/docs/shot.png?raw=true')}`)
    expect(blob.status).toBe(200)
    expect(seen[0]).toBe('https://raw.githubusercontent.com/acme/repo/main/docs/shot.png')

    const raw = await call('GET', `/image?url=${encodeURIComponent('https://github.com/acme/repo/raw/main/docs/shot.png')}`)
    expect(raw.status).toBe(200)
    expect(seen[1]).toBe('https://raw.githubusercontent.com/acme/repo/main/docs/shot.png')
  })

  it('serves large images and long badge URLs', async () => {
    stubGithub(() => new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
      status: 200,
      headers: { 'content-type': 'image/png' },
    }))
    const longUrl = `https://img.shields.io/badge/${'x'.repeat(3000)}`
    const response = await call('GET', `/image?url=${encodeURIComponent(longUrl)}`)
    expect(response.status).toBe(200)
  })

  it('sniffs bitmap magic bytes and refuses script-bearing SVG', async () => {
    stubGithub(() => new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), {
      status: 200,
      headers: { 'content-type': 'application/octet-stream' },
    }))
    const bitmap = await call('GET', `/image?url=${encodeURIComponent('https://gateway.example/logo.png')}`)
    expect(bitmap.status).toBe(200)
    expect(bitmap.headers.get('content-type')).toBe('image/png')

    stubGithub(() => new Response('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', {
      status: 200,
      headers: { 'content-type': 'image/svg+xml' },
    }))
    const svg = await call('GET', `/image?url=${encodeURIComponent('https://img.example/badge.svg')}`)
    expect(svg.status).toBe(502)
  })

  it('reports upstream image failures as 502 with the upstream reason', async () => {
    stubGithub(() => new Response('x', {
      status: 200,
      headers: { 'content-length': String(9 * 1024 * 1024), 'content-type': 'image/png' },
    }))
    const oversized = await call('GET', `/image?url=${encodeURIComponent('https://cdn.example.com/large.png')}`)
    expect(oversized.status).toBe(502)
    expect((await bodyOf(oversized)).error?.message).toContain('larger than')

    stubGithub(() => new Response('<html>not a picture</html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    }))
    const html = await call('GET', `/image?url=${encodeURIComponent('https://github.com/acme/repo/blob/main/x.png')}`)
    expect(html.status).toBe(502)
    expect((await bodyOf(html)).error?.message).toContain('not a picture')
  })

  it('refuses private, credentialed, non-standard-port and non-HTTPS image hosts', async () => {
    const targets = [
      'http://cdn.example.com/a.png',
      'https://user:pass@cdn.example.com/a.png',
      'https://cdn.example.com:8080/a.png',
      'https://127.1/a.png',
      'https://[::ffff:127.0.0.1]/a.png',
      'https://[fc00::1]/a.png',
      'https://169.254.169.254/a.png',
      'https://metadata.google.internal/a.png',
      'https://example.nip.io/a.png',
    ]
    for (const target of targets) {
      const response = await call('GET', `/image?url=${encodeURIComponent(target)}`)
      expect(response.status, target).toBe(400)
    }
  })

  it('maps upstream failures to the github error codes', async () => {
    stubGithub(() => jsonResponse({ message: 'bad credentials' }, 401))
    const invalid = await call('GET', '/search')
    expect(invalid.status).toBe(400)
    expect((await bodyOf(invalid)).error?.code).toBe('github_token_invalid')

    stubGithub(() =>
      jsonResponse({ message: 'rate' }, 403, { 'x-ratelimit-remaining': '0' }),
    )
    const limited = await call('GET', '/search')
    expect(limited.status).toBe(429)
    expect((await bodyOf(limited)).error?.code).toBe('github_rate_limited')

    stubGithub(() => jsonResponse({ message: 'missing' }, 404))
    const missing = await call('GET', `/gist/detail?gist=${GIST_ID}`)
    expect(missing.status).toBe(404)
    expect((await bodyOf(missing)).error?.code).toBe('github_not_found')
  })

  it('validates proxy query ids before calling GitHub', async () => {
    stubGithub(() => jsonResponse({}))
    expect((await call('GET', '/repo-detail?repo=bad')).status).toBe(400)
    expect((await call('GET', '/gist/detail?gist=zzz')).status).toBe(400)
    expect((await call('GET', '/gist/users/bad%20name/gists')).status).toBe(400)
    expect((await call('GET', '/search?per_page=101')).status).toBe(400)
    expect((await call('GET', '/search?page=41')).status).toBe(400)
  })

  it('returns repo detail warnings and truncation flags', async () => {
    stubGithub((url) => {
      if (url.endsWith('/branches?per_page=100')) return jsonResponse([])
      if (url.endsWith('/tags?per_page=100')) return jsonResponse([])
      if (url.endsWith('/languages')) return jsonResponse({ Rust: 100 })
      if (url.includes('/commits?per_page=10')) return jsonResponse([])
      if (url.endsWith('/releases?per_page=30')) {
        return jsonResponse({ message: 'rate' }, 403, { 'x-ratelimit-remaining': '0' })
      }
      return new Response('# readme')
    })
    const response = await call('GET', '/repo-detail?repo=owner/name&defaultBranch=trunk')
    expect(response.status).toBe(200)
    const detail = (await bodyOf<{
      defaultBranch: string
      languages: unknown[]
      warnings: Array<{ source: string; code: string }>
      rateLimited: boolean
    }>(response)).data!
    expect(detail.defaultBranch).toBe('trunk')
    expect(detail.languages).toEqual([{ name: 'Rust', bytes: 100, percentage: 100 }])
    expect(detail.warnings).toEqual([
      { source: 'releases', code: 'rate_limited', message: 'The GitHub API rate limit has been reached' },
    ])
    expect(detail.rateLimited).toBe(true)
  })

  it('lists public gists, requires an account for mine and reads a detail', async () => {
    const raw = {
      id: GIST_ID,
      description: 'A gist',
      html_url: 'https://gist.github.com/abcdef12',
      public: true,
      owner: { login: 'octocat', avatar_url: '' },
      files: { 'a.txt': { filename: 'a.txt', language: null, content: 'hello', size: 5 } },
      created_at: '2024-01-01T00:00:00Z',
      updated_at: '2024-01-02T00:00:00Z',
    }
    stubGithub((url) => (url.includes('/gists/abcdef12') ? jsonResponse(raw) : jsonResponse([raw])))
    const publicList = await call('GET', '/gist/public?page=1&per_page=30')
    expect(publicList.status).toBe(200)
    expect((await bodyOf<{ items: unknown[] }>(publicList)).data?.items).toHaveLength(1)

    const mine = await call('GET', '/gist/mine')
    expect(mine.status).toBe(400)
    expect((await bodyOf(mine)).error?.code).toBe('github_token_required')

    const detail = await call('GET', `/gist/detail?gist=${GIST_ID}`)
    expect(detail.status).toBe(200)
    expect((await bodyOf<{ files: unknown[] }>(detail)).data?.files).toHaveLength(1)

    expect((await call('GET', '/gist/users/a-/gists')).status).toBe(400)
    expect((await call('GET', '/gist/users/a--b/gists')).status).toBe(400)
  })

  it('reads a remote gist with a single upstream call', async () => {
    await createAccount('octocat')
    let calls = 0
    stubGithub(() => {
      calls += 1
      return jsonResponse({
        id: GIST_ID,
        description: 'A gist',
        html_url: 'https://gist.github.com/abcdef12',
        public: true,
        owner: { login: 'octocat', avatar_url: '' },
        files: {},
        created_at: '2024-01-01T00:00:00Z',
        updated_at: '2024-01-02T00:00:00Z',
      })
    })
    const response = await call('GET', `/gist/github-gists/${GIST_ID}`)
    expect(response.status).toBe(200)
    expect(calls).toBe(1)
  })

  it('lists gist revisions and reads a revision snapshot', async () => {
    const alice = await createAccount('alice', TOKEN_A)
    const snapshot = {
      id: GIST_ID,
      description: 'Older snapshot',
      html_url: 'https://gist.github.com/abcdef12',
      public: false,
      owner: { login: 'alice', avatar_url: '' },
      files: {
        'note.md': { filename: 'note.md', type: 'text/markdown', language: 'Markdown', size: 5, truncated: false, content: 'old' },
      },
      created_at: '2024-01-01T00:00:00Z',
      updated_at: '2024-01-02T00:00:00Z',
    }
    stubGithub((url, init) => {
      const authorized = new Headers(init?.headers).get('authorization')
      if (authorized !== `Bearer ${TOKEN_A}`) return new Response(null, { status: 404 })
      if (url.endsWith(`/gists/${GIST_ID}/commits`)) {
        return jsonResponse([
          {
            url: `https://api.github.com/gists/${GIST_ID}/abc1234`,
            version: 'abc1234',
            user: { login: 'alice', avatar_url: 'https://avatars.example/alice.png' },
            change_status: { additions: 10, deletions: 2, total: 12 },
            committed_at: '2024-01-02T00:00:00Z',
          },
          { version: 'not-a-sha' },
        ])
      }
      if (url.endsWith(`/gists/${GIST_ID}/abc1234`)) return jsonResponse(snapshot)
      return jsonResponse({}, 404)
    })

    const revisions = await call('GET', `/gist/github-gists/${GIST_ID}/revisions?account=${alice.id}`)
    expect(revisions.status).toBe(200)
    expect((await bodyOf<{ revisions: Array<Record<string, unknown>> }>(revisions)).data?.revisions).toEqual([{
      version: 'abc1234',
      url: `https://api.github.com/gists/${GIST_ID}/abc1234`,
      committedAt: '2024-01-02T00:00:00Z',
      authorLogin: 'alice',
      authorAvatarUrl: 'https://avatars.example/alice.png',
      additions: 10,
      deletions: 2,
      total: 12,
    }])

    const snapshotResponse = await call('GET', `/gist/github-gists/${GIST_ID}/revisions/abc1234?account=${alice.id}`)
    expect(snapshotResponse.status).toBe(200)
    expect((await bodyOf<{ gist: { description: string } }>(snapshotResponse)).data?.gist.description).toBe('Older snapshot')
    expect((await call('GET', `/gist/github-gists/${GIST_ID}/revisions/not-a-sha?account=${alice.id}`)).status).toBe(400)
  })

  it('persists auto-check preferences and runs scheduled app checks', async () => {
    const initial = await call('GET', '/apps/preferences')
    expect(initial.status).toBe(200)
    expect((await bodyOf<{ preferences: { autoCheckEnabled: boolean } }>(initial)).data?.preferences.autoCheckEnabled).toBe(true)
    const disabled = await call('PUT', '/apps/preferences', { body: { autoCheckEnabled: false } })
    expect(disabled.status).toBe(200)
    expect((await bodyOf<{ preferences: { autoCheckEnabled: boolean } }>(disabled)).data?.preferences.autoCheckEnabled).toBe(false)
    const enabled = await call('PUT', '/apps/preferences', { body: { autoCheckEnabled: true } })
    expect(enabled.status).toBe(200)

    await createAccount('octocat')
    const saved = await call('PUT', '/apps/123-linux', {
      body: {
        repoId: '123',
        fullName: 'octocat/demo',
        repoUrl: 'https://github.com/octocat/demo',
        platform: 'linux',
        installedTag: 'v1.0.0',
      },
    })
    expect(saved.status).toBe(200)
    stubGithub((url) => {
      if (url.endsWith('/repos/octocat/demo/releases/latest')) {
        return jsonResponse({
          id: 10,
          tag_name: 'v1.2.0',
          name: 'v1.2.0',
          html_url: 'https://github.com/octocat/demo/releases/tag/v1.2.0',
          draft: false,
          prerelease: false,
          created_at: '2026-01-01T00:00:00Z',
          published_at: '2026-01-01T00:00:00Z',
          body: '',
          assets: [{
            id: 99,
            name: 'demo-linux.AppImage',
            size: 1024,
            browser_download_url: 'https://github.com/octocat/demo/releases/download/v1.2.0/demo-linux.AppImage',
            content_type: 'application/octet-stream',
          }],
        })
      }
      return jsonResponse({}, 404)
    })
    expect(await runScheduledGithubAppChecks(env, Date.now())).toBe(1)
    const listed = await call('GET', '/apps')
    const apps = (await bodyOf<{ apps: Array<{ latestTag: string; latestAssetName: string }> }>(listed)).data?.apps ?? []
    expect(apps[0]?.latestTag).toBe('v1.2.0')
    expect(apps[0]?.latestAssetName).toBe('demo-linux.AppImage')
  })

  it('uses the selected account for private gist reads and writes', async () => {
    const alice = await createAccount('alice', TOKEN_A)
    const bob = await createAccount('bob', TOKEN_B)
    sqlite.prepare('UPDATE development_github_accounts SET updated_at = ? WHERE user_id = ? AND id = ?')
      .run(Date.now() + 1_000, USER_A, bob.id)
    const raw = {
      id: GIST_ID,
      description: 'Alice private gist',
      html_url: 'https://gist.github.com/abcdef12',
      public: false,
      owner: { login: 'alice', avatar_url: '' },
      files: {},
      created_at: '2024-01-01T00:00:00Z',
      updated_at: '2024-01-02T00:00:00Z',
    }
    stubGithub((url, init) => {
      const authorized = new Headers(init?.headers).get('authorization')
      if (authorized !== `Bearer ${TOKEN_A}`) return new Response(null, { status: 404 })
      if (init?.method === 'DELETE') return new Response(null, { status: 204 })
      return jsonResponse(init?.method === 'PATCH' ? { ...raw, description: 'Updated' } : raw)
    })

    const detail = await call('GET', `/gist/detail?gist=${GIST_ID}&account=${alice.id}`)
    expect(detail.status).toBe(200)
    const remote = await call('GET', `/gist/github-gists/${GIST_ID}?account=${alice.id}`)
    expect(remote.status).toBe(200)
    expect((await call('GET', `/gist/github-gists/${GIST_ID}`)).status).toBe(404)

    const updated = await call('PATCH', `/gist/github-gists/${GIST_ID}`, {
      body: { description: 'Updated', account: alice.id },
    })
    expect(updated.status).toBe(200)
    expect((await call('PATCH', `/gist/github-gists/${GIST_ID}`, {
      body: { description: 'Wrong account', account: bob.id },
    })).status).toBe(404)
    expect((await call('DELETE', `/gist/github-gists/${GIST_ID}?account=${alice.id}`)).status).toBe(200)
  })

  it('checks gist ownership before updating or deleting', async () => {
    const noAccount = await call('PATCH', `/gist/github-gists/${GIST_ID}`, {
      body: { description: 'Updated' },
    })
    expect(noAccount.status).toBe(400)
    expect((await bodyOf(noAccount)).error?.code).toBe('github_token_required')
    expect((await call('GET', `/gist/github-gists/${GIST_ID}`)).status).toBe(400)

    await createAccount('octocat')
    stubGithub((url, init) => {
      if (init?.method === 'PATCH') {
        return jsonResponse({
          id: GIST_ID,
          description: 'Updated',
          html_url: 'https://gist.github.com/abcdef12',
          public: true,
          owner: { login: 'octocat', avatar_url: '' },
          files: {},
          created_at: '2024-01-01T00:00:00Z',
          updated_at: '2024-01-02T00:00:00Z',
        })
      }
      return jsonResponse({
        id: GIST_ID,
        description: 'A gist',
        html_url: 'https://gist.github.com/abcdef12',
        public: true,
        owner: { login: 'octocat', avatar_url: '' },
        files: {},
        created_at: '2024-01-01T00:00:00Z',
        updated_at: '2024-01-02T00:00:00Z',
      })
    })
    const owned = await call('GET', `/gist/github-gists/${GIST_ID}`)
    expect(owned.status).toBe(200)
    const updated = await call('PATCH', `/gist/github-gists/${GIST_ID}`, {
      body: { description: 'Updated' },
    })
    expect(updated.status).toBe(200)
    expect((await bodyOf<{ gist: { description: string } }>(updated)).data?.gist.description).toBe(
      'Updated',
    )

    stubGithub(() =>
      jsonResponse({
        id: GIST_ID,
        description: 'A gist',
        html_url: 'https://gist.github.com/abcdef12',
        public: true,
        owner: { login: 'someone-else', avatar_url: '' },
        files: {},
        created_at: '2024-01-01T00:00:00Z',
        updated_at: '2024-01-02T00:00:00Z',
      }),
    )
    const foreign = await call('DELETE', `/gist/github-gists/${GIST_ID}`)
    expect(foreign.status).toBe(404)
    expect((await bodyOf(foreign)).error?.code).toBe('github_not_found')
  })

  it('creates a gist with the stored account token', async () => {
    await createAccount('octocat')
    stubGithub(() =>
      jsonResponse({
        id: GIST_ID,
        description: 'Created',
        html_url: 'https://gist.github.com/abcdef12',
        public: false,
        owner: { login: 'octocat', avatar_url: '' },
        files: {},
        created_at: '2024-01-01T00:00:00Z',
        updated_at: '2024-01-02T00:00:00Z',
      }),
    )
    const response = await call('POST', '/gist/github-gists', {
      body: {
        description: 'Created',
        isPublic: false,
        files: [{ filename: 'a.txt', content: 'hello' }],
      },
    })
    expect(response.status).toBe(200)
    expect((await bodyOf<{ gist: { description: string } }>(response)).data?.gist.description).toBe(
      'Created',
    )
  })
})

describe('development github gist summaries', () => {
  it('serves a capped preview in bootstrap and full content on demand', async () => {
    const base = gistBody(GIST_ID)
    const data = base.data as Record<string, unknown>
    const body = {
      ...base,
      data: {
        ...data,
        files: [{ filename: 'big.txt', language: 'Text', content: 'x'.repeat(300), size: 300 }],
      },
    }
    expect((await call('PUT', `/gist/gists/${GIST_ID}`, { body })).status).toBe(200)

    const bootstrap = await call('GET', '/bootstrap')
    const gists = (await bodyOf<{
      gists: Array<{
        id: string
        data: { files: Array<{ content: string; preview?: string; truncated?: boolean; size: number }> }
      }>
    }>(bootstrap)).data!.gists
    const summary = gists.find((gist) => gist.id === GIST_ID)!
    expect(summary.data.files[0]).toMatchObject({ content: '', truncated: true, size: 300 })
    expect(summary.data.files[0]!.preview).toHaveLength(200)

    const full = await call('GET', `/gist/gists/${GIST_ID}`)
    const detail = (await bodyOf<{ gist: { data: { files: Array<{ content: string }> } } }>(full)).data!.gist
    expect(detail.data.files[0]!.content).toHaveLength(300)

    const patched = await call('PATCH', `/gist/gists/${GIST_ID}`, { body: { pinned: true, notes: 'note' } })
    expect(patched.status).toBe(200)
    const patchedGist = (await bodyOf<{ gist: { pinned: boolean; notes: string } }>(patched)).data!.gist
    expect(patchedGist.pinned).toBe(true)
    expect(patchedGist.notes).toBe('note')
    const reread = await call('GET', `/gist/gists/${GIST_ID}`)
    const rereadGist = (await bodyOf<{ gist: { data: { files: Array<{ content: string }> } } }>(reread)).data!.gist
    expect(rereadGist.data.files[0]!.content).toHaveLength(300)

    const found = await call('GET', `/gist/gists/search?q=${encodeURIComponent('xxx')}`)
    expect((await bodyOf<{ ids: string[] }>(found)).data!.ids).toContain(GIST_ID)
    const missing = await call('GET', '/gist/gists/search?q=zzz')
    expect((await bodyOf<{ ids: string[] }>(missing)).data!.ids).toEqual([])
  })
})

describe('development github exports', () => {
  async function createLocalGist(): Promise<void> {
    const response = await call('PUT', `/gist/gists/${GIST_ID}`, { body: gistBody(GIST_ID) })
    expect(response.status).toBe(200)
  }

  it('exports a local gist, serves it as an attachment and deletes it', async () => {
    await createLocalGist()
    const created = await call('POST', `/gists/${GIST_ID}/exports`, { body: { format: 'md' } })
    expect(created.status).toBe(200)
    const exported = (await bodyOf<{ export: GithubExportFile }>(created)).data!.export
    expect(exported).toMatchObject({ format: 'md', filename: `gist-${GIST_ID}.md` })
    expect(bucket.objects.has(`development/github/md/${USER_A}/${exported.id}.md`)).toBe(true)

    const listed = await call('GET', '/exports')
    expect((await bodyOf<{ exports: GithubExportFile[] }>(listed)).data?.exports).toHaveLength(1)

    const downloaded = await call('GET', `/exports/${exported.id}`)
    expect(downloaded.status).toBe(200)
    expect(downloaded.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
    expect(downloaded.headers.get('content-disposition')).toContain('attachment;')
    expect(await downloaded.text()).toContain(`gist ${GIST_ID}`)

    expect((await call('GET', `/exports/${exported.id}`, { user: USER_B })).status).toBe(404)
    expect((await call('DELETE', `/exports/${exported.id}`, { user: USER_B })).status).toBe(404)

    expect((await call('DELETE', `/exports/${exported.id}`)).status).toBe(200)
    expect((await call('GET', `/exports/${exported.id}`)).status).toBe(404)
  })

  it('requires an existing local gist and file storage', async () => {
    expect((await call('POST', `/gists/${GIST_ID}/exports`, { body: { format: 'json' } })).status).toBe(404)

    await createLocalGist()
    const missingStorage = testBindings(db)
    const response = await call('POST', `/gists/${GIST_ID}/exports`, {
      env: missingStorage,
      body: { format: 'json' },
    })
    expect(response.status).toBe(503)
    expect((await bodyOf(response)).error?.code).toBe('storage_unavailable')
  })

  it('keeps the export record when R2 deletion fails', async () => {
    await createLocalGist()
    const created = await call('POST', `/gists/${GIST_ID}/exports`, { body: { format: 'md' } })
    const exported = (await bodyOf<{ export: GithubExportFile }>(created)).data!.export
    bucket.delete = async () => { throw new Error('r2 unavailable') }
    expect((await call('DELETE', `/exports/${exported.id}`)).status).toBe(500)
    const row = sqlite.prepare('SELECT COUNT(*) AS count FROM development_github_exports WHERE user_id = ? AND id = ?').get(USER_A, exported.id) as { count: number }
    expect(row.count).toBe(1)
  })

  it('rejects a new export at the quota and removes its uncompensated object', async () => {
    await createLocalGist()
    for (let index = 0; index < MAX_EXPORTS_PER_USER; index += 1) {
      sqlite.prepare(`INSERT INTO development_github_exports
        (user_id, id, filename, format, r2_key, size, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(USER_A, `existing-${index}`, 'gist.md', 'md', `development/github/md/${USER_A}/existing-${index}.md`, 1, Date.now())
    }
    const response = await call('POST', `/gists/${GIST_ID}/exports`, { body: { format: 'md' } })
    expect(response.status).toBe(429)
    expect(bucket.objects.size).toBe(0)
    const row = sqlite.prepare('SELECT COUNT(*) AS count FROM development_github_exports WHERE user_id = ?').get(USER_A) as { count: number }
    expect(row.count).toBe(MAX_EXPORTS_PER_USER)
  })

  it('refuses and removes an expired export', async () => {
    await createLocalGist()
    const created = await call('POST', `/gists/${GIST_ID}/exports`, { body: { format: 'md' } })
    const exported = (await bodyOf<{ export: GithubExportFile }>(created)).data!.export
    sqlite
      .prepare('UPDATE development_github_exports SET created_at = ? WHERE user_id = ? AND id = ?')
      .run(Date.now() - EXPORT_TTL_MS - 1000, USER_A, exported.id)
    expect((await call('GET', `/exports/${exported.id}`)).status).toBe(404)
    const row = sqlite
      .prepare('SELECT COUNT(*) AS count FROM development_github_exports WHERE user_id = ?')
      .get(USER_A) as { count: number }
    expect(row.count).toBe(0)
  })
})
