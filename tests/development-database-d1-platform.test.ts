// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { listD1DatabasePage, listD1Databases } from '../src/worker/development/database/d1'
import {
  createD1Database,
  deleteD1Database,
  getD1TimeTravelInfo,
  pollD1SqlImport,
  requestD1Export,
  restoreD1Bookmark,
  startD1SqlImport,
} from '../src/worker/development/database/platform'

const ACCOUNT_ID = 'acct-1'
const DATABASE_ID = 'db-1'
const TOKEN = 'd1-platform-token'
const TARGET = { accountId: ACCOUNT_ID, apiToken: TOKEN, databaseId: DATABASE_ID }
const SQL = 'CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT);\nINSERT INTO items VALUES (1, \'one\');'

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('D1 database platform API', () => {
  it('requests an explicit database page and normalizes pagination metadata', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({
      success: true,
      result: [{ uuid: DATABASE_ID, name: 'production' }, { uuid: 2, name: 'ignored' }],
      result_info: { page: 2, per_page: 20, total_count: 42 },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const page = await listD1DatabasePage({
      accountId: ACCOUNT_ID,
      apiToken: TOKEN,
      page: 2,
      perPage: 20,
      name: 'prod',
    })

    expect(page).toEqual({
      databases: [{ uuid: DATABASE_ID, name: 'production' }],
      pagination: { page: 2, perPage: 20, totalCount: 42, totalPages: 3 },
    })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.cloudflare.com/client/v4/accounts/acct-1/d1/database?per_page=20&page=2&name=prod')
    expect(init.redirect).toBe('manual')
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`)
  })

  it('keeps the existing list helper returning only usable database identities', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ success: true, result: [{ uuid: DATABASE_ID, name: 'main' }] }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(listD1Databases({ accountId: ACCOUNT_ID, apiToken: TOKEN })).resolves.toEqual([
      { uuid: DATABASE_ID, name: 'main' },
    ])
    const [url] = fetchMock.mock.calls[0] as unknown as [string]
    expect(url).toBe('https://api.cloudflare.com/client/v4/accounts/acct-1/d1/database?per_page=100')
  })

  it('creates and deletes databases through the documented control-plane endpoints', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ success: true, result: { uuid: DATABASE_ID, name: 'new-db' } }))
      .mockResolvedValueOnce(jsonResponse({ success: true, result: {} }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(createD1Database({ accountId: ACCOUNT_ID, apiToken: TOKEN, name: 'new-db' })).resolves.toEqual({
      uuid: DATABASE_ID,
      name: 'new-db',
    })
    await expect(deleteD1Database(TARGET)).resolves.toBeUndefined()

    const [createUrl, createInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(createUrl).toBe('https://api.cloudflare.com/client/v4/accounts/acct-1/d1/database')
    expect(createInit.method).toBe('POST')
    expect(JSON.parse(String(createInit.body))).toEqual({ name: 'new-db' })
    const [deleteUrl, deleteInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit]
    expect(deleteUrl).toBe('https://api.cloudflare.com/client/v4/accounts/acct-1/d1/database/db-1')
    expect(deleteInit.method).toBe('DELETE')
    expect(deleteInit.redirect).toBe('manual')
  })

  it('reports production Time Travel bookmarks and plan-based retention', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ success: true, result: { uuid: DATABASE_ID, version: 'production' } }))
      .mockResolvedValueOnce(jsonResponse({ success: true, result: { bookmark: '00000085-bookmark' } }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(getD1TimeTravelInfo(TARGET)).resolves.toEqual({
      supported: true,
      databaseVersion: 'production',
      bookmark: '00000085-bookmark',
      retention: { freeDays: 7, paidDays: 30 },
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const [bookmarkUrl, bookmarkInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit]
    expect(bookmarkUrl).toBe('https://api.cloudflare.com/client/v4/accounts/acct-1/d1/database/db-1/time_travel/bookmark?')
    expect(bookmarkInit.method).toBe('GET')
  })

  it('does not request a bookmark for legacy alpha databases', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({
      success: true,
      result: { uuid: DATABASE_ID, version: 'alpha' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const info = await getD1TimeTravelInfo(TARGET)
    expect(info.supported).toBe(false)
    expect(info.reason).toMatch(/alpha|production/i)
    expect(info.retention).toEqual({ freeDays: 7, paidDays: 30 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('restores a bookmark and returns the undo bookmark', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({
      success: true,
      result: { bookmark: 'new-bookmark', previous_bookmark: 'old-bookmark', message: 'restored' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(restoreD1Bookmark({ ...TARGET, bookmark: 'target-bookmark' })).resolves.toEqual({
      bookmark: 'new-bookmark',
      previousBookmark: 'old-bookmark',
      message: 'restored',
    })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.cloudflare.com/client/v4/accounts/acct-1/d1/database/db-1/time_travel/restore?bookmark=target-bookmark')
    expect(init.method).toBe('POST')
    expect(init.redirect).toBe('manual')
  })

  it('polls native SQL exports without downloading the dump into the Worker', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        success: true,
        result: { status: 'pending', at_bookmark: 'export-job', messages: ['part 1'] },
      }))
      .mockResolvedValueOnce(jsonResponse({
        success: true,
        result: {
          status: 'complete',
          at_bookmark: 'export-job',
          messages: [],
          result: { filename: 'main.sql', signed_url: 'https://r2.example/export.sql?sig=secret' },
        },
      }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(requestD1Export(TARGET)).resolves.toMatchObject({
      status: 'pending',
      currentBookmark: 'export-job',
      messages: ['part 1'],
    })
    await expect(requestD1Export({ ...TARGET, currentBookmark: 'export-job' })).resolves.toMatchObject({
      status: 'complete',
      filename: 'main.sql',
      signedUrl: 'https://r2.example/export.sql?sig=secret',
    })
    const [, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit]
    expect(JSON.parse(String(init.body))).toEqual({ output_format: 'polling', current_bookmark: 'export-job' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('uploads SQL to the presigned R2 URL, verifies ETag, starts ingestion and polls', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        success: true,
        result: {
          status: 'pending',
          at_bookmark: 'import-job',
          filename: 'db-etag.sql',
          upload_url: 'https://r2.example/upload?sig=secret',
          messages: [],
        },
      }))
      .mockResolvedValueOnce(new Response(null, {
        status: 200,
        headers: { ETag: '"24e528001e18475ca44823ff46576833"' },
      }))
      .mockResolvedValueOnce(jsonResponse({
        success: true,
        result: { status: 'pending', at_bookmark: 'import-job', messages: [] },
      }))
      .mockResolvedValueOnce(jsonResponse({
        success: true,
        result: {
          status: 'complete',
          messages: [],
          result: { final_bookmark: 'after-import', num_queries: 2 },
        },
      }))
    vi.stubGlobal('fetch', fetchMock)

    const started = await startD1SqlImport({ ...TARGET, sql: SQL })
    expect(started).toMatchObject({ status: 'pending', currentBookmark: 'import-job' })
    const [initUrl, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(initUrl).toBe('https://api.cloudflare.com/client/v4/accounts/acct-1/d1/database/db-1/import')
    expect(JSON.parse(String(init.body))).toEqual({
      action: 'init',
      etag: '24e528001e18475ca44823ff46576833',
    })
    const [uploadUrl, uploadInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit]
    expect(uploadUrl).toBe('https://r2.example/upload?sig=secret')
    expect(uploadInit.method).toBe('PUT')
    expect(uploadInit.body).toBe(SQL)
    expect(uploadInit.redirect).toBe('manual')
    expect((uploadInit.headers as Record<string, string>).Authorization).toBeUndefined()
    const [, ingestInit] = fetchMock.mock.calls[2] as unknown as [string, RequestInit]
    expect(JSON.parse(String(ingestInit.body))).toEqual({
      action: 'ingest',
      etag: '24e528001e18475ca44823ff46576833',
      filename: 'db-etag.sql',
    })

    await expect(pollD1SqlImport({ ...TARGET, currentBookmark: 'import-job' })).resolves.toMatchObject({
      status: 'complete',
      finalBookmark: 'after-import',
      numQueries: 2,
    })
  })

  it('reuses an already uploaded import and rejects redirects or ETag mismatches', async () => {
    const dedupedFetch = vi.fn(async () => jsonResponse({
      success: true,
      result: { status: 'pending', at_bookmark: 'import-job', messages: [] },
    }))
    vi.stubGlobal('fetch', dedupedFetch)
    await expect(startD1SqlImport({ ...TARGET, sql: SQL })).resolves.toMatchObject({
      status: 'pending',
      currentBookmark: 'import-job',
    })
    expect(dedupedFetch).toHaveBeenCalledTimes(1)

    const mismatchFetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        success: true,
        result: { upload_url: 'https://r2.example/upload', filename: 'db.sql' },
      }))
      .mockResolvedValueOnce(new Response(null, { status: 200, headers: { ETag: '"wrong"' } }))
    vi.stubGlobal('fetch', mismatchFetch)
    await expect(startD1SqlImport({ ...TARGET, sql: SQL })).rejects.toThrow(/ETag/i)

    const redirectFetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        success: true,
        result: { upload_url: 'https://r2.example/upload', filename: 'db.sql' },
      }))
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }))
    vi.stubGlobal('fetch', redirectFetch)
    await expect(startD1SqlImport({ ...TARGET, sql: SQL })).rejects.toThrow(/redirect/i)
  })
})
