// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The routes call `requireAuth`; this file's fake session is the one the fixtures mount.
const mocks = vi.hoisted(() => ({ userId: 'u'.repeat(26) }))

vi.mock('../src/worker/middleware/auth', () => ({
  requireAuth: async (c: { set: (key: string, value: string) => void }, next: () => Promise<void>) => {
    c.set('userId', mocks.userId)
    await next()
  },
  requireOwner: async (_c: unknown, next: () => Promise<void>) => {
    await next()
  },
}))

import { ACCOUNT_UNDO_GRACE_MS, deleteAccount, purgeExpiredAccounts } from '../src/worker/cloudflare/accounts'
import { readAccountCredentials } from '../src/worker/cloudflare/credentials'
import { utcDay } from '../src/worker/cloudflare/usage'
import { hashPassword } from '../src/worker/lib/password'
import {
  accountCredentialPath,
  cfJson,
  makeCloudflareBed,
  readJson,
  seedAccount,
  stubCloudflare,
  TEST_USER,
  type CloudflareTestBed,
} from './cloudflare-fixtures'

const OTHER_USER = 'o'.repeat(26)
const FIRST = 'a'.repeat(26)
const SECOND = 'b'.repeat(26)
const THIRD = 'c'.repeat(26)

let bed: CloudflareTestBed

beforeEach(async () => {
  mocks.userId = TEST_USER
  bed = await makeCloudflareBed()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  const url = path === '/' ? '/api/cloudflare/accounts' : `/api/cloudflare/accounts${path}`
  return bed.app.request(url, init, bed.env)
}

async function sendForm(path: string, form: FormData): Promise<Response> {
  return bed.app.request(`/api/cloudflare/accounts${path}`, { method: 'POST', body: form }, bed.env)
}

function stubHappyCloudflare(rejectedTokens: readonly string[] = []): void {
  stubCloudflare((url, init) => {
    const headers = new Headers(init?.headers)
    const token = headers.get('Authorization')?.replace(/^Bearer\s+/i, '') ?? headers.get('X-Auth-Key') ?? ''
    const path = url.pathname
    const verification = path.endsWith('/user')
      || path.endsWith('/user/tokens/verify')
      || /\/accounts\/[^/]+\/tokens\/verify$/.test(path)
    if (verification) {
      if (rejectedTokens.includes(token)) {
        return Response.json({ success: false, errors: [{ message: 'Invalid API Token' }] }, { status: 403 })
      }
      return cfJson({ id: 'user-1' })
    }
    if (path.endsWith('/accounts')) return cfJson([{ id: 'cf-account-1', name: 'Primary' }])
    if (path.includes('/r2/buckets')) return cfJson([])
    return new Response('not found', { status: 404 })
  })
}

async function seedLogin(password: string): Promise<void> {
  await bed.env.DB.prepare(
    `INSERT INTO users (id, username, password_hash, login, created_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(TEST_USER, 'tester', await hashPassword(password), 'tester', Date.now(), Date.now())
    .run()
}

async function auditActions(): Promise<string[]> {
  const rows = await bed.env.DB.prepare(
    'SELECT action FROM cloudflare_log WHERE user_id = ? ORDER BY created_at ASC, action ASC',
  )
    .bind(TEST_USER)
    .all<{ action: string }>()
  return (rows.results ?? []).map((row) => row.action)
}

interface AccountPageBody {
  accounts: Array<{ id: string; name: string; is_demo: boolean }>
  total: number
  counts: { all: number; active: number; unverified: number }
  quota: Array<{ account_id: string }>
}

describe('GET /accounts', () => {
  it('paginates, filters and searches within one reader', async () => {
    await seedAccount(bed, TEST_USER, { id: FIRST, name: 'Alpha', accountId: 'cf-a' })
    await seedAccount(bed, TEST_USER, { id: SECOND, name: 'Beta', accountId: null })
    await seedAccount(bed, TEST_USER, { id: THIRD, name: 'Gamma', active: false })

    const paged = await readJson<AccountPageBody>(await send('GET', '?page=1&pageSize=2'))
    expect(paged.total).toBe(3)
    expect(paged.accounts).toHaveLength(2)
    expect(paged.counts).toEqual({ all: 3, active: 2, unverified: 1 })
    expect(paged.quota).toHaveLength(2)

    const secondPage = await readJson<AccountPageBody>(await send('GET', '?page=2&pageSize=2'))
    expect(secondPage.accounts).toHaveLength(1)
    expect(secondPage.total).toBe(3)

    const unverified = await readJson<AccountPageBody>(await send('GET', '?filter=unverified'))
    expect(unverified.accounts.map((account) => account.name)).toEqual(['Beta'])

    const active = await readJson<AccountPageBody>(await send('GET', '?filter=active'))
    expect(active.accounts.map((account) => account.name).sort()).toEqual(['Alpha', 'Beta'])

    const searched = await readJson<AccountPageBody>(await send('GET', '?search=Gam'))
    expect(searched.accounts.map((account) => account.name)).toEqual(['Gamma'])
  })
})

describe('POST /accounts', () => {
  it('verifies, writes the sealed file, detects the account id and probes R2', async () => {
    stubHappyCloudflare()
    const response = await send('POST', '/', { name: 'Personal', auth_type: 'token', api_token: 'tok-1' })
    expect(response.status).toBe(201)
    const account = await readJson<{
      id: string
      cf_account_id: string | null
      available_features: string
      has_credentials: number
    }>(response)
    expect(account.cf_account_id).toBe('cf-account-1')
    expect(account.available_features).toBe('r2')
    expect(account.has_credentials).toBe(1)
    expect(bed.files.objects.has(accountCredentialPath(account.id))).toBe(true)
    expect(await readAccountCredentials(bed.env, account.id)).toEqual({ api_token: 'tok-1' })
    expect(await auditActions()).toEqual(['create_account'])
  })

  it('refuses a credential Cloudflare rejects and writes nothing', async () => {
    stubCloudflare(() => Response.json(
      { success: false, errors: [{ message: 'Invalid API Token' }] },
      { status: 403 },
    ))
    const response = await send('POST', '/', { name: 'Bad', auth_type: 'token', api_token: 'nope' })
    expect(response.status).toBe(400)
    const rows = await bed.env.DB.prepare('SELECT count(*) AS n FROM cloudflare_account').first<{ n: number }>()
    expect(rows?.n).toBe(0)
    expect([...bed.files.objects.keys()]).toEqual([])
  })

  it('keeps a transport failure as an upstream error instead of calling the request malformed', async () => {
    stubCloudflare(() => { throw new TypeError('fetch failed') })
    const response = await send('POST', '/', { name: 'Offline', auth_type: 'token', api_token: 'tok' })
    expect(response.status).toBe(502)
    const body = await readJson<{ error: { code: string; message: string } }>(response)
    expect(body.error.code).toBe('cloudflare_upstream')
    expect(body.error.message).toContain('could not be reached')
  })

  it('accepts a narrow user token that /user refuses', async () => {
    stubCloudflare((url) => {
      const path = url.pathname
      if (path.endsWith('/user')) {
        return Response.json({ success: false, errors: [{ message: 'Authentication error' }] }, { status: 403 })
      }
      if (path.endsWith('/user/tokens/verify')) return cfJson({ id: 'tok-narrow', status: 'active' })
      if (path.endsWith('/accounts')) return cfJson([{ id: 'cf-account-1', name: 'Primary' }])
      if (path.includes('/r2/buckets')) return cfJson([])
      return new Response('not found', { status: 404 })
    })

    const response = await send('POST', '/', { name: 'Narrow', auth_type: 'token', api_token: 'tok-narrow' })
    expect(response.status).toBe(201)
    expect((await readJson<{ cf_account_id: string }>(response)).cf_account_id).toBe('cf-account-1')
  })

  it('verifies an account-owned token at the account endpoint only', async () => {
    const paths: string[] = []
    stubCloudflare((url) => {
      const path = url.pathname
      paths.push(path)
      if (path.endsWith('/accounts/cf-owned/tokens/verify')) return cfJson({ id: 'tok-owned', status: 'active' })
      if (path.includes('/r2/buckets')) return cfJson([])
      return Response.json({ success: false, errors: [{ message: 'Invalid API Token' }] }, { status: 403 })
    })

    const response = await send('POST', '/', {
      name: 'Owned',
      auth_type: 'token',
      api_token: 'tok-owned',
      cf_account_id: 'cf-owned',
    })
    expect(response.status).toBe(201)
    expect((await readJson<{ cf_account_id: string }>(response)).cf_account_id).toBe('cf-owned')
    expect(paths.some((path) => path.endsWith('/accounts/cf-owned/tokens/verify'))).toBe(true)
    expect(paths.some((path) => path.endsWith('/user/tokens/verify'))).toBe(false)
  })

  it('lists every visible account for the add dialog', async () => {
    stubCloudflare((url) => {
      const path = url.pathname
      if (path.endsWith('/user/tokens/verify')) return cfJson({ id: 'tok-multi', status: 'active' })
      if (path.endsWith('/accounts')) {
        return cfJson([
          { id: 'cf-a', name: 'Alpha' },
          { id: 'cf-b', name: 'Beta' },
        ])
      }
      return new Response('not found', { status: 404 })
    })

    const response = await send('POST', '/discover', { auth_type: 'token', api_token: 'tok-multi' })
    expect(response.status).toBe(200)
    expect(await readJson(response)).toEqual({
      accounts: [{ id: 'cf-a', name: 'Alpha' }, { id: 'cf-b', name: 'Beta' }],
    })
  })

  it('keeps a verified token usable when its scope cannot list accounts', async () => {
    stubCloudflare((url) => {
      const path = url.pathname
      if (path.endsWith('/user/tokens/verify')) return cfJson({ id: 'tok-narrow', status: 'active' })
      return Response.json({ success: false, errors: [{ message: 'Unauthorized' }] }, { status: 403 })
    })

    const discovered = await send('POST', '/discover', { auth_type: 'token', api_token: 'tok-narrow' })
    expect(discovered.status).toBe(200)
    expect(await readJson(discovered)).toEqual({ accounts: [] })

    const created = await send('POST', '/', {
      name: 'Manual',
      auth_type: 'token',
      api_token: 'tok-narrow',
      cf_account_id: 'cf-manual',
    })
    expect(created.status).toBe(201)
    const account = await readJson<{ cf_account_id: string; available_features: string }>(created)
    expect(account.cf_account_id).toBe('cf-manual')
    expect(account.available_features).toBe('')
  })

  it('refuses an email that is not an address, and stores the one that is', async () => {
    stubHappyCloudflare()
    const refused = await send('POST', '/', {
      name: 'Typo', auth_type: 'global_key', api_key: 'key-1', email: 'not-an-email',
    })
    expect(refused.status).toBe(400)
    expect(await bed.env.DB.prepare('SELECT count(*) AS n FROM cloudflare_account').first<{ n: number }>())
      .toEqual({ n: 0 })

    const accepted = await send('POST', '/', {
      name: 'Real', auth_type: 'global_key', api_key: 'key-2', email: '  owner@example.com ',
    })
    expect(accepted.status).toBe(201)
    expect((await readJson<{ email: string }>(accepted)).email).toBe('owner@example.com')
  })
})

describe('PUT /accounts/:id', () => {
  it('keeps the stored token when the edit does not mention it, and clears it when emptied', async () => {
    const { id } = await seedAccount(bed, TEST_USER, { token: 'keep-me' })

    const renamed = await send('PUT', `/${id}`, { name: 'Renamed' })
    expect(renamed.status).toBe(200)
    expect((await readJson<{ name: string }>(renamed)).name).toBe('Renamed')
    expect(await readAccountCredentials(bed.env, id)).toEqual({ api_token: 'keep-me' })

    const cleared = await send('PUT', `/${id}`, { api_token: '' })
    expect(cleared.status).toBe(200)
    expect(await readAccountCredentials(bed.env, id)).toBeNull()
    expect(bed.files.objects.has(accountCredentialPath(id))).toBe(false)
    expect(await auditActions()).toEqual(['update_account', 'update_account'])
  })

  it('refuses a malformed email on edit and leaves the stored row alone', async () => {
    const { id } = await seedAccount(bed, TEST_USER, { token: 'keep-me' })
    const refused = await send('PUT', `/${id}`, { email: 'not-an-email' })
    expect(refused.status).toBe(400)
    const row = await bed.env.DB.prepare('SELECT email, name FROM cloudflare_account WHERE id = ?')
      .bind(id)
      .first<{ email: string | null; name: string }>()
    expect(row?.email).toBeNull()
    expect(await auditActions()).toEqual([])
  })
})

describe('credentials', () => {
  it('returns a masked summary without the plaintext or an audit row', async () => {
    const { id } = await seedAccount(bed, TEST_USER, { token: 'secret-token' })
    const response = await send('GET', `/${id}/credentials`)
    expect(response.status).toBe(200)
    const credentials = await readJson<{
      api_token: string | null
      api_key: string | null
      has_api_token: boolean
      has_api_key: boolean
    }>(response)
    expect(credentials.api_token).toBe('••••oken')
    expect(credentials.api_key).toBeNull()
    expect(credentials.has_api_token).toBe(true)
    expect(credentials.has_api_key).toBe(false)
    expect(await auditActions()).toEqual([])
  })

  it('reveals only after the current password and audits the reveal', async () => {
    await seedLogin('correct horse')
    const { id } = await seedAccount(bed, TEST_USER, { token: 'secret-token' })

    const refused = await send('POST', `/${id}/credentials/reveal`, { password: 'wrong horse' })
    expect(refused.status).toBe(401)
    expect(await auditActions()).toEqual([])

    const response = await send('POST', `/${id}/credentials/reveal`, { password: 'correct horse' })
    expect(response.status).toBe(200)
    expect(await readJson(response)).toEqual({
      id,
      api_token: 'secret-token',
      api_key: null,
    })
    const logs = await bed.env.DB.prepare(
      'SELECT action, detail FROM cloudflare_log WHERE user_id = ?',
    )
      .bind(TEST_USER)
      .all<{ action: string; detail: string | null }>()
    expect(logs.results).toEqual([{ action: 'view_credentials', detail: 'reveal auth_type=token' }])
    expect(JSON.stringify(logs.results)).not.toContain('secret-token')
  })
})

describe('DELETE /accounts/:id', () => {
  it('hides the account at once and keeps the credential file for the undo window', async () => {
    const { id } = await seedAccount(bed, TEST_USER)
    const response = await send('DELETE', `/${id}`)
    expect(response.status).toBe(200)
    const row = await bed.env.DB.prepare('SELECT id FROM cloudflare_account WHERE id = ?').bind(id).first()
    expect(row).toBeNull()
    const page = await readJson<{ total: number }>(await send('GET', '/'))
    expect(page.total).toBe(0)
    // Nothing irreversible has happened yet: the file waits out the window with the trash row.
    expect(bed.files.objects.has(accountCredentialPath(id))).toBe(true)
    expect(await auditActions()).toEqual(['delete_account'])
  })

  it('brings the account and its sealed credential back within the window', async () => {
    const { id } = await seedAccount(bed, TEST_USER, { token: 'keep-me' })
    await send('DELETE', `/${id}`)
    const restored = await send('POST', `/${id}/restore`)
    expect(restored.status).toBe(200)
    expect((await readJson<{ id: string }>(restored)).id).toBe(id)
    expect(await readAccountCredentials(bed.env, id)).toEqual({ api_token: 'keep-me' })
    const page = await readJson<{ total: number }>(await send('GET', '/'))
    expect(page.total).toBe(1)
    expect(await auditActions()).toEqual(['delete_account', 'restore_account'])
  })

  it('drops the credential file and the counters once the window has passed', async () => {
    const { id } = await seedAccount(bed, TEST_USER)
    await bed.env.DB.prepare(
      'INSERT INTO cloudflare_quota_usage (user_id, account_id, resource, date, count) VALUES (?, ?, ?, ?, 3)',
    )
      .bind(TEST_USER, id, 'ai_neurons', utcDay())
      .run()
    await send('DELETE', `/${id}`)
    // A row that has sat in the trash past the window is what the next list read is looking for.
    const longAgo = Date.now() - 10 * 60_000
    await bed.env.DB.prepare('UPDATE cloudflare_account_trash SET deleted_at = ?, purge_after = ? WHERE id = ?')
      .bind(longAgo, longAgo, id)
      .run()
    await send('GET', '/')
    expect(bed.files.objects.has(accountCredentialPath(id))).toBe(false)
    const trash = await bed.env.DB.prepare('SELECT id FROM cloudflare_account_trash WHERE id = ?').bind(id).first()
    expect(trash).toBeNull()
    const quota = await bed.env.DB.prepare('SELECT count(*) AS n FROM cloudflare_quota_usage WHERE account_id = ?')
      .bind(id)
      .first<{ n: number }>()
    expect(quota?.n).toBe(0)
    expect((await send('POST', `/${id}/restore`)).status).toBe(404)
  })

  it('records when the trashed row becomes purgeable and the cron sweep clears it across readers in bounded batches', async () => {
    const mine = await seedAccount(bed, TEST_USER, { id: FIRST })
    const theirs = await seedAccount(bed, OTHER_USER, { id: SECOND })
    const fresh = await seedAccount(bed, TEST_USER, { id: THIRD })
    await send('DELETE', `/${mine.id}`)
    await deleteAccount(bed.env, OTHER_USER, theirs.id)
    await deleteAccount(bed.env, TEST_USER, fresh.id)

    const trashed = await bed.env.DB.prepare(
      'SELECT deleted_at, purge_after FROM cloudflare_account_trash WHERE user_id = ? AND id = ?',
    ).bind(TEST_USER, mine.id).first<{ deleted_at: number; purge_after: number }>()
    expect(trashed?.purge_after).toBe((trashed?.deleted_at ?? 0) + ACCOUNT_UNDO_GRACE_MS)

    const past = Date.now() - 1000
    await bed.env.DB.prepare('UPDATE cloudflare_account_trash SET purge_after = ? WHERE id IN (?, ?)')
      .bind(past, mine.id, theirs.id)
      .run()

    expect(await purgeExpiredAccounts(bed.env, 1)).toBe(1)
    const remainingAfterOne = await bed.env.DB.prepare(
      'SELECT count(*) AS n FROM cloudflare_account_trash WHERE id IN (?, ?)',
    ).bind(mine.id, theirs.id).first<{ n: number }>()
    expect(remainingAfterOne?.n).toBe(1)

    expect(await purgeExpiredAccounts(bed.env)).toBe(1)
    expect(bed.files.objects.has(accountCredentialPath(mine.id))).toBe(false)
    expect(bed.files.objects.has(accountCredentialPath(theirs.id))).toBe(false)
    expect(bed.files.objects.has(accountCredentialPath(fresh.id))).toBe(true)
    const kept = await bed.env.DB.prepare(
      'SELECT id FROM cloudflare_account_trash WHERE id IN (?, ?)',
    ).bind(mine.id, theirs.id).all()
    expect(kept.results).toEqual([])
    const freshRow = await bed.env.DB.prepare('SELECT id FROM cloudflare_account_trash WHERE id = ?').bind(fresh.id).first()
    expect(freshRow).not.toBeNull()
  })
})

describe('POST /accounts/:id/test', () => {
  it('re-verifies and stores what the credential can reach', async () => {
    stubHappyCloudflare()
    const { id } = await seedAccount(bed, TEST_USER, { token: 'test-token', accountId: 'cf-existing' })
    const response = await send('POST', `/${id}/test`)
    expect(response.status).toBe(200)
    expect(await readJson<{ ok: boolean; cf_account_id: string; available_features: string }>(response)).toEqual({
      ok: true,
      cf_account_id: 'cf-existing',
      available_features: 'r2',
    })
    const row = await bed.env.DB.prepare(
      'SELECT available_features FROM cloudflare_account WHERE id = ?',
    )
      .bind(id)
      .first<{ available_features: string }>()
    expect(row?.available_features).toBe('r2')
    expect(await auditActions()).toEqual(['test_account'])
  })

  it('answers 404 for another reader’s account', async () => {
    const { id } = await seedAccount(bed, OTHER_USER, { id: 'z'.repeat(26) })
    expect((await send('POST', `/${id}/test`)).status).toBe(404)
  })
})

describe('POST /accounts/import-csv', () => {
  it('dedupes, extracts the name and keeps a failed row from stopping the rest', async () => {
    stubHappyCloudflare(['key-3'])
    const csv = [
      'email,apiKey,password',
      'lauren.bailey2701@example.com,key-1,pw',
      'lauren.bailey2701@example.com,key-2,',
      'not-an-email,key-3,',
      'second@example.com,key-3,',
    ].join('\n')
    const form = new FormData()
    form.append('file', new File([csv], 'accounts.csv', { type: 'text/csv' }))
    const response = await sendForm('/import-csv', form)
    expect(response.status).toBe(200)
    const body = await readJson<{
      summary: { total: number; success: number; skipped: number; error: number }
      results: Array<{ email: string; name: string; status: string; message?: string }>
    }>(response)
    expect(body.summary).toEqual({ total: 4, success: 1, skipped: 1, error: 2 })
    expect(body.results[0]).toMatchObject({ email: 'lauren.bailey2701@example.com', name: 'bailey2701', status: 'success' })
    expect(body.results[1]).toMatchObject({ status: 'skipped' })
    expect(body.results[2]).toMatchObject({ status: 'error' })
    expect(body.results[3]).toMatchObject({ status: 'error' })

    const created = await bed.env.DB.prepare(
      'SELECT name, cf_account_id, has_credentials FROM cloudflare_account WHERE user_id = ?',
    )
      .bind(TEST_USER)
      .all<{ name: string; cf_account_id: string | null; has_credentials: number }>()
    expect(created.results).toEqual([{ name: 'bailey2701', cf_account_id: 'cf-account-1', has_credentials: 1 }])
    expect(await auditActions()).toEqual(['create_account'])
  })

  it('imports without calling Cloudflare when skipVerify is set', async () => {
    stubCloudflare(() => {
      throw new Error('skipVerify must not call Cloudflare')
    })
    const form = new FormData()
    form.append('file', new File(['email,apiKey\nskip@example.com,key-4'], 'accounts.csv', { type: 'text/csv' }))
    form.append('skipVerify', '1')
    const response = await sendForm('/import-csv', form)
    expect(response.status).toBe(200)
    const body = await readJson<{ summary: { success: number } }>(response)
    expect(body.summary.success).toBe(1)
    const row = await bed.env.DB.prepare(
      'SELECT cf_account_id, has_credentials, name FROM cloudflare_account WHERE user_id = ?',
    )
      .bind(TEST_USER)
      .first<{ cf_account_id: string | null; has_credentials: number; name: string }>()
    expect(row).toEqual({ cf_account_id: null, has_credentials: 1, name: 'skip' })
  })

  it('rejects a file without the required header', async () => {
    const form = new FormData()
    form.append('file', new File(['name,key\nA,b'], 'accounts.csv', { type: 'text/csv' }))
    const response = await sendForm('/import-csv', form)
    expect(response.status).toBe(400)
  })

  it('treats emails that differ only in case or spacing as one account', async () => {
    stubHappyCloudflare()
    const csv = [
      'email,apiKey,password',
      'Mixed.Case@Example.com,key-1,',
      '  mixed.case@example.com ,key-2,',
    ].join('\n')
    const form = new FormData()
    form.append('file', new File([csv], 'accounts.csv', { type: 'text/csv' }))
    const response = await sendForm('/import-csv', form)
    expect(response.status).toBe(200)
    const body = await readJson<{
      summary: { total: number; success: number; skipped: number; error: number }
      results: Array<{ email: string; status: string }>
    }>(response)
    expect(body.summary).toEqual({ total: 2, success: 1, skipped: 1, error: 0 })
    expect(body.results[0]).toMatchObject({ email: 'mixed.case@example.com', status: 'success' })
    expect(body.results[1]).toMatchObject({ email: 'mixed.case@example.com', status: 'skipped' })
  })
})

describe('batch endpoints', () => {
  it('sets features and deletes in one call, reporting each account', async () => {
    await seedAccount(bed, TEST_USER, { id: FIRST, name: 'One' })
    await seedAccount(bed, TEST_USER, { id: SECOND, name: 'Two' })

    const features = await send('POST', '/batch/features', { ids: [FIRST, SECOND], enabled_features: 'ai,dns' })
    expect(features.status).toBe(200)
    const featuresBody = await readJson<{ summary: { total: number; success: number } }>(features)
    expect(featuresBody.summary).toMatchObject({ total: 2, success: 2 })
    const enabled = await bed.env.DB.prepare(
      'SELECT enabled_features FROM cloudflare_account WHERE id = ?',
    )
      .bind(FIRST)
      .first<{ enabled_features: string }>()
    expect(enabled?.enabled_features).toBe('ai,dns')

    const deleted = await send('POST', '/batch/delete', { ids: [SECOND, 'm'.repeat(26)] })
    expect(deleted.status).toBe(200)
    const deletedBody = await readJson<{ summary: { success: number; error: number } }>(deleted)
    expect(deletedBody.summary).toMatchObject({ success: 1, error: 1 })
    // A batch delete uses the same undo window, so the sealed file is released later, not now.
    expect(bed.files.objects.has(accountCredentialPath(SECOND))).toBe(true)
    expect(bed.files.objects.has(accountCredentialPath(FIRST))).toBe(true)
  })

  it('tests unverified accounts and refreshes their account id', async () => {
    stubHappyCloudflare()
    const { id } = await seedAccount(bed, TEST_USER, { id: THIRD, token: 'test-token', accountId: null })
    const response = await send('POST', '/test-batch', { onlyUnverified: true })
    expect(response.status).toBe(200)
    const body = await readJson<{
      summary: { total: number; success: number; error: number; skipped: number }
      results: Array<{ id: string; status: string }>
    }>(response)
    expect(body.summary).toEqual({ total: 1, success: 1, skipped: 0, error: 0 })
    expect(body.results[0]).toMatchObject({ id, status: 'success' })
    const row = await bed.env.DB.prepare(
      'SELECT cf_account_id FROM cloudflare_account WHERE id = ?',
    )
      .bind(id)
      .first<{ cf_account_id: string | null }>()
    expect(row?.cf_account_id).toBe('cf-account-1')
  })
})

describe('ownership', () => {
  it('answers 404, never 403, for every per-account route of another reader', async () => {
    const { id } = await seedAccount(bed, OTHER_USER, { id: 'z'.repeat(26), token: 'theirs' })

    expect((await send('GET', `/${id}/credentials`)).status).toBe(404)
    expect((await send('PUT', `/${id}`, { name: 'Mine now' })).status).toBe(404)
    expect((await send('PATCH', `/${id}/features`, { enabled_features: 'ai' })).status).toBe(404)
    expect((await send('POST', `/${id}/clear-exhausted`)).status).toBe(404)
    expect((await send('DELETE', `/${id}`)).status).toBe(404)
    expect((await send('POST', `/${id}/test`)).status).toBe(404)

    const row = await bed.env.DB.prepare('SELECT name FROM cloudflare_account WHERE id = ?')
      .bind(id)
      .first<{ name: string }>()
    expect(row?.name).toBe('Test account')
  })

  it('does not reveal another reader’s account through a batch call', async () => {
    const { id } = await seedAccount(bed, OTHER_USER, { id: 'y'.repeat(26) })
    const response = await send('POST', '/batch/features', { ids: [id], enabled_features: 'ai' })
    const body = await readJson<{ summary: { error: number }; results: Array<{ status: string }> }>(response)
    expect(body.summary.error).toBe(1)
    expect(body.results[0]?.status).toBe('error')
  })
})
