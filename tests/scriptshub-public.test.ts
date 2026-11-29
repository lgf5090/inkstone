// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { SCRIPTSHUB_SCHEMA_STATEMENTS } from '../src/worker/scriptshub/schema'
import { scriptshubPublicRoutes } from '../src/worker/scriptshub/public'
import { ScriptsHubStore } from '../src/worker/scriptshub/store'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'
import { sha256Hex } from '../src/worker/lib/encoding'

const ME = 'user-a'

let sqlite: DatabaseSync
let store: ScriptsHubStore

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(SCRIPTSHUB_SCHEMA_STATEMENTS.join(';'))
  store = new ScriptsHubStore(makeD1(sqlite), ME)
})

async function request(path: string): Promise<Response> {
  const pending: Promise<unknown>[] = []
  const executionCtx = {
    waitUntil(promise: Promise<unknown>) { pending.push(promise) },
    passThroughOnException() {},
  } as unknown as ExecutionContext
  const response = await scriptshubPublicRoutes.request(
    `https://inkstone.test${path}`,
    { method: 'GET', headers: { 'cf-connecting-ip': '203.0.113.1', 'user-agent': 'audit-test' } },
    testBindings(makeD1(sqlite), { APP_NAME: 'Inkstone', SHORTLINKS_SECRET: 'test-secret' }),
    executionCtx,
  )
  await Promise.all(pending)
  return response
}

describe('published file history', () => {
  it('never falls back to a different file when the published file did not exist in that revision', async () => {
    const created = await store.createSnippet({ title: 'Private first file', language: 'shell' })
    const first = created.files[0]!
    await store.saveSnippet(created.id, {
      title: created.title,
      description: '',
      folderId: null,
      language: 'shell',
      sourceUrl: '',
      notes: '',
      tags: [],
      files: [{ id: first.id, name: first.name, language: 'shell', content: 'PRIVATE-FIRST-FILE' }],
    })
    const saved = await store.saveSnippet(created.id, {
      title: created.title,
      description: '',
      folderId: null,
      language: 'shell',
      sourceUrl: '',
      notes: '',
      tags: [],
      files: [
        { id: first.id, name: first.name, language: 'shell', content: 'PRIVATE-FIRST-FILE' },
        { name: 'public.sh', language: 'shell', content: 'PUBLIC-SECOND-FILE' },
      ],
    })
    const published = saved.files.find((file) => file.name === 'public.sh')!
    await store.createPublication(created.id, {
      fileId: published.id,
      path: 'tools/public.sh',
      visibility: 'public',
      allowVersions: true,
    })

    const response = await request('/sc/tools/public.sh@2')
    expect(response.status).toBe(404)
    expect(await response.text()).not.toContain('PRIVATE-FIRST-FILE')

    const currentRevision = await request('/sc/tools/public.sh@3')
    expect(currentRevision.status).toBe(200)
    expect(await currentRevision.text()).toBe('PUBLIC-SECOND-FILE')
  })

  it('stops serving a publication as soon as the snippet moves to trash', async () => {
    const created = await store.createSnippet({ title: 'Trashed publication', language: 'shell' })
    await store.createPublication(created.id, {
      fileId: created.files[0]!.id,
      path: 'tools/trashed.sh',
      visibility: 'public',
    })
    await store.deleteSnippet(created.id)
    const response = await request('/sc/tools/trashed.sh')
    expect(response.status).toBe(404)
  })

  it('rate limits repeated forbidden requests before token evaluation', async () => {
    const created = await store.createSnippet({ title: 'Rate limited', language: 'shell' })
    await store.createPublication(created.id, {
      fileId: created.files[0]!.id,
      path: 'tools/rate-limited.sh',
      visibility: 'token',
    })
    const fingerprint = (await sha256Hex('test-secret|203.0.113.1|audit-test')).slice(0, 16)
    const windowStart = Math.floor(Date.now() / 1000 / 60) * 60
    sqlite.prepare(
      'INSERT INTO scriptshub_rate_limits (user_id, scope, window_start, count) VALUES (?, ?, ?, 120)',
    ).run(ME, fingerprint, windowStart)

    const response = await request('/sc/tools/rate-limited.sh')
    expect(response.status).toBe(429)
    expect(response.headers.get('retry-after')).toBeTruthy()
    await response.text()
  })

  it('keeps historical versions disabled unless the publication opts in', async () => {
    const created = await store.createSnippet({ title: 'Version policy', language: 'shell' })
    const first = created.files[0]!
    const saved = await store.saveSnippet(created.id, {
      title: created.title,
      description: '',
      folderId: null,
      language: 'shell',
      sourceUrl: '',
      notes: '',
      tags: [],
      files: [{ id: first.id, name: first.name, language: 'shell', content: 'CURRENT' }],
    })
    await store.createPublication(created.id, {
      fileId: saved.files[0]!.id,
      path: 'tools/current.sh',
      visibility: 'public',
    })

    const response = await request('/sc/tools/current.sh@2')
    expect(response.status).toBe(404)
  })
})
