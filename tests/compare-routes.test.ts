// @vitest-environment node
/**
 * Route, public share, retention and assistant regressions for the compare tool.
 */
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TOOLS_COMPARE_SCHEMA_STATEMENTS } from '../src/worker/tools/compare/schema'
import { CompareStore } from '../src/worker/tools/compare/store'
import { runCompareRetention } from '../src/worker/tools/compare/retention'
import { toolsCompareRoutes } from '../src/worker/routes/tools-compare'
import { comparePublicPageRoutes, comparePublicRoutes } from '../src/worker/routes/tools-compare-public'
import { clearRateLimit } from '../src/worker/lib/rate-limit'
import { errorResponse } from '../src/worker/lib/errors'
import type { AppBindings, Env } from '../src/worker/env'
import { ASSET_LIMITS } from '../src/shared/tools/compare/types'
import { COMPARE_TOOLS } from '../src/worker/assistant/compare-tools'
import type { ToolContext } from '../src/worker/assistant/tool-contract'
import { testBindings, testR2Bucket, type TestR2Bucket } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const USER = 'compare-route-user'

function makeApp(): Hono<AppBindings> {
  const app = new Hono<AppBindings>()
  app.onError((err, c) => errorResponse(c, err))
  app.use('/api/tools/compare/*', async (c, next) => {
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
  // The public surface has to be mounted before the authenticated router, as it is in app.ts.
  app.route('/api/tools/compare', comparePublicRoutes)
  app.route('/api/tools/compare', toolsCompareRoutes)
  app.route('/tc', comparePublicPageRoutes)
  return app
}

const app = makeApp()
let sqlite: DatabaseSync
let bucket: TestR2Bucket
let env: Env

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of TOOLS_COMPARE_SCHEMA_STATEMENTS) sqlite.exec(statement)
  bucket = testR2Bucket()
  env = testBindings(makeD1(sqlite), { FILES: bucket })
  clearRateLimit()
})

async function jsonRequest(
  method: string,
  path: string,
  options: { user?: string | null; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Response> {
  const userId = options.user === undefined ? USER : options.user
  const headers: Record<string, string> = { ...options.headers }
  if (userId) headers['x-test-user'] = userId
  if (options.body !== undefined) headers['content-type'] = 'application/json'
  return app.fetch(
    new Request(`http://localhost${path}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    env,
  )
}

async function upload(
  kind: string,
  filename: string,
  mime: string,
  content: string | Uint8Array,
  user = USER,
): Promise<Response> {
  const form = new FormData()
  form.append('kind', kind)
  const blob = new Blob([content as BlobPart], { type: mime })
  form.append('file', blob, filename)
  return app.fetch(
    new Request('http://localhost/api/tools/compare/assets', {
      method: 'POST',
      headers: { 'x-test-user': user },
      body: form,
    }),
    env,
  )
}

async function uploadedAssetId(kind: string, filename: string, mime: string, content: string | Uint8Array, user = USER): Promise<string> {
  const response = await upload(kind, filename, mime, content, user)
  expect(response.status).toBe(200)
  const body = await response.json() as { data: { id: string } }
  return body.data.id
}

async function createProject(body: Record<string, unknown>, user = USER): Promise<{ id: number }> {
  const response = await jsonRequest('POST', '/api/tools/compare/projects', { user, body })
  expect(response.status).toBe(200)
  return (await response.json() as { data: { id: number } }).data
}

async function shareProject(id: number, user = USER): Promise<{ slug: string; expires_at: number }> {
  const response = await jsonRequest('POST', `/api/tools/compare/projects/${id}/share`, { user })
  expect(response.status).toBe(200)
  return (await response.json() as { data: { slug: string; expires_at: number } }).data
}

describe('compare uploads and content responses (T-15, T-16)', () => {
  it('rolls back the metadata row when R2 put fails', async () => {
    const broken = testR2Bucket()
    broken.put = (async () => {
      throw new Error('r2 is down')
    }) as R2Bucket['put']
    const brokenEnv = testBindings(env.DB, { FILES: broken })
    const form = new FormData()
    form.append('kind', 'text')
    form.append('file', new Blob(['hello'], { type: 'text/plain' }), 'a.txt')
    const response = await app.fetch(
      new Request('http://localhost/api/tools/compare/assets', {
        method: 'POST',
        headers: { 'x-test-user': USER },
        body: form,
      }),
      brokenEnv,
    )
    expect(response.status).toBe(500)
    const rows = sqlite.prepare('SELECT COUNT(*) AS count FROM tools_compare_assets').get() as { count: number }
    expect(rows.count).toBe(0)
    expect(broken.objects.size).toBe(0)
  })

  it('serves UTF-8 filenames with nosniff, CSP and no-store headers', async () => {
    const id = await uploadedAssetId('text', '说明.txt', 'text/plain', 'hello')
    const response = await jsonRequest('GET', `/api/tools/compare/assets/${id}/content`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/plain')
    expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename\*=UTF-8''/)
    expect(response.headers.get('content-disposition')).toContain('%E8%AF%B4%E6%98%8E.txt')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.text()).toBe('hello')
    expect((await jsonRequest('GET', `/api/tools/compare/assets/${id}/content`, { user: 'someone-else' })).status).toBe(404)
  })

  it('rejects text/html uploads as text and serves binary uploads as octet-stream attachments', async () => {
    const rejected = await upload('text', 'x.html', 'text/html', '<script>alert(1)</script>')
    expect(rejected.status).toBe(400)
    const binaryId = await uploadedAssetId('binary', 'x.html', 'text/html', '<script>alert(1)</script>')
    const response = await jsonRequest('GET', `/api/tools/compare/assets/${binaryId}/content`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/octet-stream')
    expect(response.headers.get('content-disposition')).toMatch(/^attachment;/)
  })

  it('refuses oversized files and malformed directory manifests', async () => {
    const big = new Uint8Array(ASSET_LIMITS.image + 1)
    const oversized = await upload('image', 'bomb.png', 'image/png', big)
    expect(oversized.status).toBe(413)
    const notJson = await upload('dir', 'manifest.json', 'application/json', 'not json')
    expect(notJson.status).toBe(400)
    const badShape = await upload('dir', 'manifest.json', 'application/json', JSON.stringify({ root: 'r', entries: [{ path: '../x', size: -1, sha256: 'a' }] }))
    expect(badShape.status).toBe(400)
    const good = await upload('dir', 'manifest.json', 'application/json', JSON.stringify({ root: 'r', entries: [] }))
    expect(good.status).toBe(200)
  })
})


describe('compare project updates and sharing (T-14, T-17, T-18)', () => {
  it('patches options partially and clears a range with null', async () => {
    const project = await createProject({
      name: 'Patch me',
      kind: 'text',
      options: { ignoreWhitespace: true, ignoreCase: true, leftRange: { from: 1, to: 5 } },
    })
    const response = await jsonRequest('PATCH', `/api/tools/compare/projects/${project.id}`, {
      body: { options: { ignoreCase: false, leftRange: null } },
    })
    expect(response.status).toBe(200)
    const updated = (await response.json() as { data: { options: Record<string, unknown> } }).data
    expect(updated.options).toMatchObject({ ignoreWhitespace: true, ignoreCase: false, leftRange: null })
    const invalid = await jsonRequest('PATCH', `/api/tools/compare/projects/${project.id}`, {
      body: { options: { leftRange: { from: 5, to: 2 } } },
    })
    expect(invalid.status).toBe(400)
    const unknownOption = await jsonRequest('PATCH', `/api/tools/compare/projects/${project.id}`, {
      body: { options: { surprise: true } },
    })
    expect(unknownOption.status).toBe(400)
  })

  it('rejects unknown summary fields and oversized notes without storing them', async () => {
    const project = await createProject({ name: 'Summary', kind: 'text' })
    const response = await jsonRequest('PATCH', `/api/tools/compare/projects/${project.id}`, {
      body: { summary: { added: 1, surprise: 'nope' } },
    })
    expect(response.status).toBe(400)
    const longNote = await jsonRequest('PATCH', `/api/tools/compare/projects/${project.id}`, {
      body: { summary: { note: 'x'.repeat(2001) } },
    })
    expect(longNote.status).toBe(400)
  })

  it('requires attachments to be owned and of the matching kind', async () => {
    const imageId = await uploadedAssetId('image', 'pic.png', 'image/png', new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
    const wrongKind = await jsonRequest('POST', '/api/tools/compare/projects', {
      body: { name: 'Wrong kind', kind: 'text', left_asset_id: imageId },
    })
    expect(wrongKind.status).toBe(400)
    const foreign = await jsonRequest('POST', '/api/tools/compare/projects', {
      user: 'other-user',
      body: { name: 'Foreign', kind: 'image', left_asset_id: imageId },
    })
    expect(foreign.status).toBe(400)
    const good = await jsonRequest('POST', '/api/tools/compare/projects', {
      body: { name: 'Matching', kind: 'image', left_asset_id: imageId },
    })
    expect(good.status).toBe(200)
  })

  it('reuses an active share, expires old links and deletes idempotently', async () => {
    const project = await createProject({ name: 'Shared', kind: 'text' })
    const first = await shareProject(project.id)
    expect(first.slug).toMatch(/^[a-z0-9]{20}$/)
    expect(first.expires_at).toBeGreaterThan(Math.floor(Date.now() / 1000) + 29 * 86_400)
    const second = await shareProject(project.id)
    expect(second.slug).toBe(first.slug)

    const removed = await jsonRequest('DELETE', `/api/tools/compare/projects/${project.id}/share`)
    expect(removed.status).toBe(200)
    expect(await removed.json()).toMatchObject({ data: { shared: false, removed: true } })
    const again = await jsonRequest('DELETE', `/api/tools/compare/projects/${project.id}/share`)
    expect(await again.json()).toMatchObject({ data: { shared: false, removed: false } })
    expect((await jsonRequest('DELETE', '/api/tools/compare/projects/99999/share')).status).toBe(404)
  })

  it('retries share allocation only on a unique-index collision', async () => {
    const project = await createProject({ name: 'Retry', kind: 'text' })
    const spy = vi.spyOn(CompareStore.prototype, 'setShareSlug')
    spy.mockRejectedValueOnce(new Error('UNIQUE constraint failed: tools_compare_projects.share_slug'))
    const retried = await shareProject(project.id)
    expect(retried.slug).toHaveLength(20)
    expect(spy).toHaveBeenCalledTimes(2)

    spy.mockClear()
    const fresh = await createProject({ name: 'Retry failure', kind: 'text' })
    spy.mockRejectedValueOnce(new Error('disk full'))
    const response = await jsonRequest('POST', `/api/tools/compare/projects/${fresh.id}/share`, { body: { expiresInDays: 1 } })
    expect(response.status).toBe(500)
    expect(spy).toHaveBeenCalledTimes(1)
    spy.mockRestore()
  })
})

describe('compare rate limits and auth (T-17, T-22)', () => {
  it('returns 401 on private routes without a session and leaves public routes reachable', async () => {
    const store = new CompareStore(env.DB, USER)
    await store.createAsset({ id: 'a1', kind: 'text', filename: 'a.txt', mime: 'text/plain', size: 1, encoding: 'utf-8', sha256: null, r2Key: 'k/a1' })
    await bucket.put('k/a1', new TextEncoder().encode('a'))
    const project = await store.createProject({ name: 'Public', kind: 'text', left_asset_id: 'a1' })
    await store.setShareSlug(project.id, 'publicslug1234567890', Math.floor(Date.now() / 1000) + 3600)

    expect((await jsonRequest('GET', '/api/tools/compare/projects', { user: null })).status).toBe(401)
    expect((await jsonRequest('POST', '/api/tools/compare/runs', { user: null, body: { kind: 'text', mode: 'side_by_side' } })).status).toBe(401)
    const publicAsset = await jsonRequest('GET', '/api/tools/compare/public/publicslug1234567890/asset/left', { user: null })
    expect(publicAsset.status).toBe(200)
  })

  it('limits recorded runs per caller', async () => {
    const user = 'rate-limit-runs-user'
    let last = 0
    for (let index = 0; index < 61; index++) {
      const response = await jsonRequest('POST', '/api/tools/compare/runs', {
        user,
        body: { kind: 'text', mode: 'side_by_side', duration_ms: 1 },
      })
      last = response.status
      if (index < 60) expect(response.status).toBe(200)
    }
    expect(last).toBe(429)
  })
})

describe('compare public share pages (T-20, T-33)', () => {
  async function seedText(options: Record<string, unknown> = {}, leftText = 'a\nb', rightText = 'a\nB') {
    const store = new CompareStore(env.DB, USER)
    await store.createAsset({ id: 'left', kind: 'text', filename: 'old.txt', mime: 'text/plain', size: leftText.length, encoding: 'utf-8', sha256: null, r2Key: 'k/left' })
    await store.createAsset({ id: 'right', kind: 'text', filename: 'new.txt', mime: 'text/plain', size: rightText.length, encoding: 'utf-8', sha256: null, r2Key: 'k/right' })
    await bucket.put('k/left', new TextEncoder().encode(leftText))
    await bucket.put('k/right', new TextEncoder().encode(rightText))
    const project = await store.createProject({ name: 'Shared <text>', kind: 'text', options, left_asset_id: 'left', right_asset_id: 'right' })
    await store.setShareSlug(project.id, 'textslug123456789012', Math.floor(Date.now() / 1000) + 3600)
    return project
  }

  it('renders a shared text diff with escaped content, language and security headers', async () => {
    await seedText({}, 'a\nb', 'a\nB <tag>')
    const response = await jsonRequest('GET', '/tc/textslug123456789012', { user: null, headers: { 'accept-language': 'zh-CN,zh;q=0.9' } })
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('<html lang="zh-CN">')
    expect(html).toContain('Shared &lt;text&gt;')
    expect(html).toContain('+B &lt;tag&gt;')
    expect(html).not.toContain('<tag>')
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
  })

  it('falls back with a note when the saved ignore pattern is invalid or unsafe', async () => {
    await seedText({ ignoreRegex: '[' })
    const syntax = await jsonRequest('GET', '/tc/textslug123456789012', { user: null, headers: { 'accept-language': 'en-US' } })
    expect(syntax.status).toBe(200)
    const syntaxHtml = await syntax.text()
    expect(syntaxHtml).toContain('ignores it')
    expect(syntaxHtml).toContain('+B')
    expect(syntaxHtml).toContain('<html lang="en">')

    sqlite.prepare('UPDATE tools_compare_projects SET options_json = ?').run(JSON.stringify({ ignoreRegex: '(a+)+$' }))
    const unsafe = await jsonRequest('GET', '/tc/textslug123456789012', { user: null })
    expect(unsafe.status).toBe(200)
    expect(await unsafe.text()).toContain('ignores it')
  })

  it('summarizes oversized text and refuses missing assets, revoked and expired shares', async () => {
    const store = new CompareStore(env.DB, USER)
    await store.createAsset({ id: 'big', kind: 'text', filename: 'big.txt', mime: 'text/plain', size: 2 * 1024 * 1024, encoding: 'utf-8', sha256: null, r2Key: 'k/big' })
    await store.createAsset({ id: 'big2', kind: 'text', filename: 'big2.txt', mime: 'text/plain', size: 2 * 1024 * 1024, encoding: 'utf-8', sha256: null, r2Key: 'k/big2' })
    await bucket.put('k/big', new TextEncoder().encode('small bytes'))
    await bucket.put('k/big2', new TextEncoder().encode('small bytes'))
    const oversized = await store.createProject({ name: 'Big', kind: 'text', left_asset_id: 'big', right_asset_id: 'big2' })
    await store.setShareSlug(oversized.id, 'bigslug1234567890123', Math.floor(Date.now() / 1000) + 3600)
    const bigPage = await jsonRequest('GET', '/tc/bigslug1234567890123', { user: null })
    expect(bigPage.status).toBe(200)
    expect(await bigPage.text()).toContain('too large')

    await store.createAsset({ id: 'ml', kind: 'text', filename: 'ml.txt', mime: 'text/plain', size: 1, encoding: 'utf-8', sha256: null, r2Key: 'k/ml' })
    await store.createAsset({ id: 'mr', kind: 'text', filename: 'mr.txt', mime: 'text/plain', size: 1, encoding: 'utf-8', sha256: null, r2Key: 'k/mr' })
    const missing = await store.createProject({ name: 'Missing', kind: 'text', left_asset_id: 'ml', right_asset_id: 'mr' })
    await store.setShareSlug(missing.id, 'missingslug123456789', Math.floor(Date.now() / 1000) + 3600)
    expect((await jsonRequest('GET', '/tc/missingslug123456789', { user: null })).status).toBe(404)

    await seedText()
    const revoked = await jsonRequest('DELETE', `/api/tools/compare/projects/${(sqlite.prepare('SELECT id FROM tools_compare_projects WHERE share_slug = ?').get('textslug123456789012') as { id: number }).id}/share`)
    expect(revoked.status).toBe(200)
    expect((await jsonRequest('GET', '/tc/textslug123456789012', { user: null })).status).toBe(404)
    expect((await jsonRequest('GET', '/api/tools/compare/public/textslug123456789012/asset/left', { user: null })).status).toBe(404)

    sqlite.prepare("UPDATE tools_compare_projects SET share_slug = 'expiredslug123456789', share_expires_at = 1 WHERE name = 'Shared <text>'").run()
    expect((await jsonRequest('GET', '/tc/expiredslug123456789', { user: null })).status).toBe(404)
  })

  it('renders image and directory shares and serves whitelisted image bytes', async () => {
    const store = new CompareStore(env.DB, USER)
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    await store.createAsset({ id: 'img-l', kind: 'image', filename: '左图.png', mime: 'image/png', size: pngBytes.length, encoding: null, sha256: null, r2Key: 'k/img-l' })
    await store.createAsset({ id: 'img-r', kind: 'image', filename: 'right.png', mime: 'image/png', size: pngBytes.length, encoding: null, sha256: null, r2Key: 'k/img-r' })
    await bucket.put('k/img-l', pngBytes)
    await bucket.put('k/img-r', pngBytes)
    const image = await store.createProject({ name: 'Images', kind: 'image', left_asset_id: 'img-l', right_asset_id: 'img-r' })
    await store.setShareSlug(image.id, 'imageslug1234567890', Math.floor(Date.now() / 1000) + 3600)
    const page = await jsonRequest('GET', '/tc/imageslug1234567890', { user: null })
    expect(page.status).toBe(200)
    const pageHtml = await page.text()
    expect(pageHtml).toContain('/api/tools/compare/public/imageslug1234567890/asset/left')
    const asset = await jsonRequest('GET', '/api/tools/compare/public/imageslug1234567890/asset/left', { user: null })
    expect(asset.status).toBe(200)
    expect(asset.headers.get('content-type')).toBe('image/png')
    expect(asset.headers.get('x-content-type-options')).toBe('nosniff')
    expect(asset.headers.get('content-disposition')).toMatch(/^inline; filename\*=UTF-8''/)
    expect((await jsonRequest('GET', '/api/tools/compare/public/imageslug1234567890/asset/middle', { user: null })).status).toBe(404)
    await bucket.delete('k/img-r')
    expect((await jsonRequest('GET', '/api/tools/compare/public/imageslug1234567890/asset/right', { user: null })).status).toBe(404)
    expect((await jsonRequest('GET', '/tc/imageslug1234567890', { user: null })).status).toBe(200)

    const dir = await store.createProject({ name: 'Dirs', kind: 'dir', summary: { dirCounts: { same: 2, different: 1, leftOnly: 3, rightOnly: 4 } } })
    await store.setShareSlug(dir.id, 'dirslug1234567890123', Math.floor(Date.now() / 1000) + 3600)
    const dirPage = await jsonRequest('GET', '/tc/dirslug1234567890123', { user: null })
    expect(dirPage.status).toBe(200)
    expect(await dirPage.text()).toContain('left only 3')
  })

  it('answers 404 for unknown slugs', async () => {
    const response = await jsonRequest('GET', '/tc/doesnotexist12345678', { user: null })
    expect(response.status).toBe(404)
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'")
  })
})

describe('compare retention sweep (T-19)', () => {
  it('removes only stale unreferenced assets, old runs and keeps referenced ones', async () => {
    const store = new CompareStore(env.DB, USER)
    const old = Math.floor(Date.now() / 1000) - 3 * 86_400
    await store.createAsset({ id: 'orphan', kind: 'text', filename: 'orphan.txt', mime: 'text/plain', size: 1, encoding: 'utf-8', sha256: null, r2Key: 'k/orphan' })
    await store.createAsset({ id: 'kept', kind: 'text', filename: 'kept.txt', mime: 'text/plain', size: 1, encoding: 'utf-8', sha256: null, r2Key: 'k/kept' })
    await store.createAsset({ id: 'fresh', kind: 'text', filename: 'fresh.txt', mime: 'text/plain', size: 1, encoding: 'utf-8', sha256: null, r2Key: 'k/fresh' })
    await bucket.put('k/orphan', new Uint8Array([1]))
    await bucket.put('k/kept', new Uint8Array([1]))
    await bucket.put('k/fresh', new Uint8Array([1]))
    await store.createProject({ name: 'Keep', kind: 'text', left_asset_id: 'kept' })
    sqlite.prepare('UPDATE tools_compare_assets SET created_at = ? WHERE id IN (?, ?)').run(old, 'orphan', 'kept')

    const now = Date.now()
    sqlite.prepare(`INSERT INTO tools_compare_runs (user_id, kind, mode, created_at) VALUES (?, 'text', 'side_by_side', ?)`).run(USER, Math.floor(now / 1000) - 400 * 86_400)
    sqlite.prepare(`INSERT INTO tools_compare_runs (user_id, kind, mode, created_at) VALUES (?, 'text', 'side_by_side', ?)`).run(USER, Math.floor(now / 1000))

    await runCompareRetention(env, now)
    expect(await store.getAsset('orphan')).toBeNull()
    expect(bucket.objects.has('k/orphan')).toBe(false)
    expect(await store.getAsset('kept')).not.toBeNull()
    expect(bucket.objects.has('k/kept')).toBe(true)
    expect(await store.getAsset('fresh')).not.toBeNull()
    const runs = sqlite.prepare('SELECT COUNT(*) AS count FROM tools_compare_runs WHERE user_id = ?').get(USER) as { count: number }
    expect(runs.count).toBe(1)
  })

  it('keeps metadata rows when deleting the R2 objects fails so the next sweep retries', async () => {
    const store = new CompareStore(env.DB, USER)
    await store.createAsset({ id: 'orphan', kind: 'text', filename: 'orphan.txt', mime: 'text/plain', size: 1, encoding: 'utf-8', sha256: null, r2Key: 'k/orphan' })
    await bucket.put('k/orphan', new Uint8Array([1]))
    sqlite.prepare("UPDATE tools_compare_assets SET created_at = 1 WHERE id = 'orphan'").run()
    const failing = testR2Bucket()
    failing.delete = (async () => {
      throw new Error('r2 delete failed')
    }) as R2Bucket['delete']
    const failingEnv = testBindings(env.DB, { FILES: failing })
    await expect(runCompareRetention(failingEnv, Date.now())).rejects.toThrow(/delete failed/)
    expect(await store.getAsset('orphan')).not.toBeNull()
  })
})

describe('compare assistant tools (T-21)', () => {
  const ctx = () => ({ env, store: { userId: USER } } as unknown as ToolContext)
  const tool = (name: string) => COMPARE_TOOLS.find((entry) => entry.name === name)!

  it('rejects an unsafe ignore regex and reports truncated patches with total length', async () => {
    await expect(tool('compare_texts').run({ left: 'a', right: 'b', ignore_regex: '(a+)+$' }, ctx()))
      .rejects.toThrow(/regular expression/i)
    const left = Array.from({ length: 1200 }, (_, index) => `left-${index}`).join('\n')
    const right = Array.from({ length: 1200 }, (_, index) => `right-${index}`).join('\n')
    const result = await tool('compare_texts').run({ left, right }, ctx()) as Record<string, unknown>
    expect(result.truncated).toBe(true)
    expect(String(result.patch)).toContain('truncated')
    expect(Number(result.total_chars)).toBeGreaterThan(String(result.patch).length)
  })

  it('validates kind filter and reports expired shares as not shared', async () => {
    await expect(tool('list_comparisons').run({ kind: 'file' }, ctx())).rejects.toThrow(/must be one of/i)
    const store = new CompareStore(env.DB, USER)
    const project = await store.createProject({ name: 'Expired shared', kind: 'text' })
    await store.setShareSlug(project.id, 'expired1234567890123', 1)
    const listed = await tool('list_comparisons').run({}, ctx()) as { items: Array<Record<string, unknown>>; total: number }
    expect(listed.total).toBe(1)
    expect(listed.items[0]!.shared).toBe(false)
  })
})
