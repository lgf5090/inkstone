// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  TOOLS_ID_PHOTO_ORPHAN_SCHEMA_STATEMENTS,
  TOOLS_ID_PHOTO_REQUIRED_COLUMNS,
  TOOLS_ID_PHOTO_REQUIRED_INDEXES,
  TOOLS_ID_PHOTO_REQUIRED_TABLES,
  TOOLS_ID_PHOTO_SCHEMA_STATEMENTS,
} from '../src/worker/tools/id-photo/schema'
import { errorResponse } from '../src/worker/lib/errors'
import type { AppBindings, Env } from '../src/worker/env'
import { toolsIdPhotoRoutes } from '../src/worker/routes/tools-id-photo'
import { IdPhotoStore } from '../src/worker/tools/id-photo/store'
import { deleteIdPhotoFromR2 } from '../src/worker/tools/id-photo/r2'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const USER_A = 'user-alice'
const USER_B = 'user-bob'

interface CallOptions {
  user?: string | null
  body?: unknown
  rawBody?: string
  headers?: Record<string, string>
}

function testApp(): Hono<AppBindings> {
  const app = new Hono<AppBindings>()
  app.onError((err, c) => errorResponse(c, err))

  app.use('/api/tools/id-photo/*', async (c, next) => {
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

  app.route('/api/tools/id-photo', toolsIdPhotoRoutes)
  return app
}

const app = testApp()

let sqlite: DatabaseSync
let env: Env

async function call(
  method: string,
  path: string,
  options: CallOptions = {},
): Promise<Response> {
  const userId = options.user === undefined ? USER_A : options.user
  const headers: Record<string, string> = { ...(options.headers ?? {}) }
  if (userId) {
    headers['x-test-user'] = userId
  }
  if (method !== 'GET' && method !== 'HEAD') {
    headers['X-Inkstone-Client'] = '1'
  }
  let body: BodyInit | undefined
  if (options.rawBody !== undefined) {
    headers['content-type'] = headers['content-type'] ?? 'application/json'
    body = options.rawBody
  } else if (options.body !== undefined) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  return app.fetch(
    new Request(`http://localhost${path}`, { method, headers, body }),
    env,
  )
}

describe('ID Photo Tool D1 Schema & Invariants', () => {
  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:')
    for (const statement of [...TOOLS_ID_PHOTO_SCHEMA_STATEMENTS, ...TOOLS_ID_PHOTO_ORPHAN_SCHEMA_STATEMENTS]) {
      sqlite.exec(statement)
    }
  })

  afterEach(() => {
    sqlite.close()
  })

  it('creates every required table and index', () => {
    const tables = sqlite
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
      .all()
      .map((row: unknown) => (row as { name: string }).name)

    for (const table of TOOLS_ID_PHOTO_REQUIRED_TABLES) {
      expect(tables).toContain(table)
    }

    const indexes = sqlite
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'index'`)
      .all()
      .map((row: unknown) => (row as { name: string }).name)

    for (const index of TOOLS_ID_PHOTO_REQUIRED_INDEXES) {
      expect(indexes).toContain(index)
    }

    for (const [table, columns] of Object.entries(TOOLS_ID_PHOTO_REQUIRED_COLUMNS)) {
      const tableCols = sqlite
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((row: unknown) => (row as { name: string }).name)

      for (const col of columns) {
        expect(tableCols, `Table ${table} must contain column ${col}`).toContain(col)
      }
    }
  })
})

describe('ID Photo Routes, Tenant Isolation & R2 Storage', () => {
  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:')
    for (const statement of [...TOOLS_ID_PHOTO_SCHEMA_STATEMENTS, ...TOOLS_ID_PHOTO_ORPHAN_SCHEMA_STATEMENTS]) {
      sqlite.exec(statement)
    }
    const bucket = testR2Bucket()
    env = testBindings(makeD1(sqlite), {
      FILES: bucket,
    })
  })

  afterEach(() => {
    sqlite.close()
  })

  it('rejects unauthenticated requests with 401', async () => {
    const res = await call('GET', '/api/tools/id-photo/records', { user: null })
    expect(res.status).toBe(401)
  })

  async function createRecord(user: string, title: string): Promise<string> {
    const jpegBytes = [0xff, 0xd8, 0xff, 0xe0, ...new TextEncoder().encode('fake-jpeg-photo-bytes')]
    const jpeg = 'data:image/jpeg;base64,' + btoa(String.fromCharCode(...jpegBytes))
    const res = await call('POST', '/api/tools/id-photo/records', {
      user,
      body: {
        title,
        specId: 'cn_one_inch',
        specName: '标准一寸',
        widthPx: 295,
        heightPx: 413,
        widthMm: 25,
        heightMm: 35,
        dpi: 300,
        bgColor: '#ffffff',
        options: { brightness: 10 },
        fileData: jpeg,
        fileType: 'jpg',
      },
    })
    expect(res.status).toBe(201)
    const json = (await res.json()) as { data: { id: string } }
    return json.data.id
  }

  describe('renaming a record', () => {
    it('renames the record and keeps every other field', async () => {
      const id = await createRecord(USER_A, 'before')
      const res = await call('PATCH', `/api/tools/id-photo/records/${id}`, { body: { title: '  报名照 · 一寸  ' } })
      expect(res.status).toBe(200)
      const json = (await res.json()) as { data: Record<string, unknown> & { id: string; title: string; specId: string; updatedAt: number } }
      expect(json.data.id).toBe(id)
      // The server trims, so what the client sends and what the list later shows agree.
      expect(json.data.title).toBe('报名照 · 一寸')
      expect(json.data.specId).toBe('cn_one_inch')
      expect('r2Key' in json.data).toBe(false)
      expect('printR2Key' in json.data).toBe(false)

      const read = await call('GET', `/api/tools/id-photo/records/${id}`)
      const readJson = (await read.json()) as { data: { title: string; updatedAt: number } }
      expect(readJson.data.title).toBe('报名照 · 一寸')
      expect(json.data.updatedAt).toBe(readJson.data.updatedAt)
    })

    it('refuses a title that is empty, blank or over the cap', async () => {
      const id = await createRecord(USER_A, 'before')
      for (const title of ['', '   ', 'x'.repeat(121)]) {
        const res = await call('PATCH', `/api/tools/id-photo/records/${id}`, { body: { title } })
        expect(res.status, JSON.stringify(title.slice(0, 6))).toBe(400)
      }
      const still = await call('GET', `/api/tools/id-photo/records/${id}`)
      expect(((await still.json()) as { data: { title: string } }).data.title).toBe('before')
    })

    it('does not let another user rename the record', async () => {
      const id = await createRecord(USER_A, 'alice photo')
      const res = await call('PATCH', `/api/tools/id-photo/records/${id}`, { user: USER_B, body: { title: 'bob photo' } })
      expect(res.status).toBe(404)
      const still = await call('GET', `/api/tools/id-photo/records/${id}`)
      expect(((await still.json()) as { data: { title: string } }).data.title).toBe('alice photo')
    })

    it('rejects an unauthenticated rename and an unknown record id', async () => {
      const id = await createRecord(USER_A, 'before')
      expect((await call('PATCH', `/api/tools/id-photo/records/${id}`, { user: null, body: { title: 'x' } })).status).toBe(401)
      expect((await call('PATCH', '/api/tools/id-photo/records/nope_no_id', { body: { title: 'x' } })).status).toBe(404)
    })

    it('requires a title rather than failing open on a missing key', async () => {
      const id = await createRecord(USER_A, 'before')
      expect((await call('PATCH', `/api/tools/id-photo/records/${id}`, { body: {} })).status).toBe(400)
      expect((await call('PATCH', `/api/tools/id-photo/records/${id}`, { body: { title: 42 } })).status).toBe(400)
    })
  })

  it('creates, lists, reads, downloads and deletes ID photo record with R2 files', async () => {
    const jpegBytes = [0xff, 0xd8, 0xff, 0xe0, ...new TextEncoder().encode('fake-jpeg-photo-bytes')]
    const fakeImageBase64 = 'data:image/jpeg;base64,' + btoa(String.fromCharCode(...jpegBytes))
    const fakePrintBase64 = 'data:image/jpeg;base64,' + btoa(String.fromCharCode(...jpegBytes))

    const createRes = await call('POST', '/api/tools/id-photo/records', {
      user: USER_A,
      body: {
        title: 'My 1 Inch Photo',
        specId: 'cn_one_inch',
        specName: '标准一寸',
        widthPx: 295,
        heightPx: 413,
        widthMm: 25,
        heightMm: 35,
        dpi: 300,
        bgColor: '#ffffff',
        options: { brightness: 10, smoothness: 20 },
        fileData: fakeImageBase64,
        printFileData: fakePrintBase64,
        fileType: 'jpg',
      },
    })

    expect(createRes.status).toBe(201)
    const createdJson = (await createRes.json()) as { ok: boolean; data: Record<string, unknown> & { id: string; hasPrintSheet: boolean } }
    expect(createdJson.ok).toBe(true)
    const recordId = createdJson.data.id
    expect(createdJson.data.hasPrintSheet).toBe(true)
    expect('r2Key' in createdJson.data).toBe(false)
    expect('printR2Key' in createdJson.data).toBe(false)

    // Verify list
    const listRes = await call('GET', '/api/tools/id-photo/records', { user: USER_A })
    expect(listRes.status).toBe(200)
    const listJson = (await listRes.json()) as { ok: boolean; data: { records: Array<Record<string, unknown> & { id: string; title: string }>; total: number; nextCursor: string | null } }
    expect(listJson.data.total).toBe(1)
    expect(listJson.data.records[0].id).toBe(recordId)
    expect(listJson.data.records[0].title).toBe('My 1 Inch Photo')
    expect('r2Key' in listJson.data.records[0]).toBe(false)
    expect(listJson.data.nextCursor).toBeNull()

    // Verify isolation - user B should have 0 records
    const listBRes = await call('GET', '/api/tools/id-photo/records', { user: USER_B })
    const listBJson = (await listBRes.json()) as { ok: boolean; data: { total: number } }
    expect(listBJson.data.total).toBe(0)

    // Download single photo
    const downloadRes = await call('GET', `/api/tools/id-photo/records/${recordId}/file`, { user: USER_A })
    expect(downloadRes.status).toBe(200)
    expect(downloadRes.headers.get('content-type')).toBe('image/jpeg')
    const bytes = new Uint8Array(await downloadRes.arrayBuffer())
    expect(Array.from(bytes.slice(0, 4))).toEqual([0xff, 0xd8, 0xff, 0xe0])
    expect(new TextDecoder().decode(bytes.subarray(4))).toBe('fake-jpeg-photo-bytes')

    // Download print sheet
    const downloadPrintRes = await call('GET', `/api/tools/id-photo/records/${recordId}/print-file`, { user: USER_A })
    expect(downloadPrintRes.status).toBe(200)
    const printBytes = new Uint8Array(await downloadPrintRes.arrayBuffer())
    expect(new TextDecoder().decode(printBytes.subarray(4))).toBe('fake-jpeg-photo-bytes')

    // Delete record
    const deleteRes = await call('DELETE', `/api/tools/id-photo/records/${recordId}`, { user: USER_A })
    expect(deleteRes.status).toBe(200)

    // Verify deleted
    const getRes = await call('GET', `/api/tools/id-photo/records/${recordId}`, { user: USER_A })
    expect(getRes.status).toBe(404)
  })

  it('manages custom specs and user settings with tenant isolation', async () => {
    // Create custom spec
    const createSpecRes = await call('POST', '/api/tools/id-photo/specs', {
      user: USER_A,
      body: {
        name: 'Custom Visa 40x50',
        category: 'custom',
        countryCode: 'XX',
        widthMm: 40,
        heightMm: 50,
        dpi: 300,
        recommendedBgColors: ['#ffffff', '#438EDB'],
        faceRatioMin: 0.65,
        faceRatioMax: 0.75,
      },
    })

    expect(createSpecRes.status).toBe(201)
    const specJson = (await createSpecRes.json()) as { ok: boolean; data: { id: string; name: string } }
    expect(specJson.data.name).toBe('Custom Visa 40x50')
    const specId = specJson.data.id

    // User A can list it
    const listSpecsRes = await call('GET', '/api/tools/id-photo/specs', { user: USER_A })
    const listSpecsJson = (await listSpecsRes.json()) as { ok: boolean; data: Array<{ id: string }> }
    expect(listSpecsJson.data.length).toBe(1)
    expect(listSpecsJson.data[0].id).toBe(specId)

    // User B cannot see user A's custom spec
    const listSpecsBRes = await call('GET', '/api/tools/id-photo/specs', { user: USER_B })
    const listSpecsBJson = (await listSpecsBRes.json()) as { ok: boolean; data: Array<{ id: string }> }
    expect(listSpecsBJson.data.length).toBe(0)

    // Settings API
    const getSettingsRes = await call('GET', '/api/tools/id-photo/settings', { user: USER_A })
    expect(getSettingsRes.status).toBe(200)
    const settingsJson = (await getSettingsRes.json()) as { ok: boolean; data: Record<string, unknown> }
    expect(settingsJson.data.defaultSpecId).toBe('cn_one_inch')
    expect('defaultDpi' in settingsJson.data).toBe(false)

    const updateSettingsRes = await call('PUT', '/api/tools/id-photo/settings', {
      user: USER_A,
      body: {
        defaultSpecId: 'intl_us_passport',
        defaultBgColor: '#004098',
        printPaperSize: '5inch',
      },
    })
    expect(updateSettingsRes.status).toBe(200)
    const updatedJson = (await updateSettingsRes.json()) as { ok: boolean; data: { defaultSpecId: string; defaultBgColor: string } }
    expect(updatedJson.data.defaultSpecId).toBe('intl_us_passport')
    expect(updatedJson.data.defaultBgColor).toBe('#004098')

    // User B's settings remain untouched
    const getSettingsBRes = await call('GET', '/api/tools/id-photo/settings', { user: USER_B })
    const settingsBJson = (await getSettingsBRes.json()) as { ok: boolean; data: { defaultSpecId: string } }
    expect(settingsBJson.data.defaultSpecId).toBe('cn_one_inch')

    // Delete custom spec
    const deleteSpecRes = await call('DELETE', `/api/tools/id-photo/specs/${specId}`, { user: USER_A })
    expect(deleteSpecRes.status).toBe(200)
  })

  it('refuses an archive whose bytes are not a real image', async () => {
    const res = await call('POST', '/api/tools/id-photo/records', {
      user: USER_A,
      body: {
        title: 'bad bytes',
        specId: 'cn_one_inch',
        specName: 'Standard 1-Inch',
        widthPx: 295,
        heightPx: 413,
        bgColor: '#ffffff',
        options: {},
        fileData: 'data:image/jpeg;base64,' + btoa('definitely-not-an-image'),
        fileType: 'jpg',
      },
    })
    expect(res.status).toBe(400)
  })

  it('rejects adjustment values outside their ranges', async () => {
    const res = await call('POST', '/api/tools/id-photo/records', {
      user: USER_A,
      body: {
        title: 'wild options',
        specId: 'cn_one_inch',
        specName: 'Standard 1-Inch',
        widthPx: 295,
        heightPx: 413,
        bgColor: '#ffffff',
        options: { brightness: 1200, rotation: 99999 },
        fileData:
          'data:image/jpeg;base64,' + btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0) + 'payload-bytes'),
        fileType: 'jpg',
      },
    })
    expect(res.status).toBe(400)
  })

  it('paginates the archive with a stable keyset cursor', async () => {
    const first = await createRecord(USER_A, 'first')
    const second = await createRecord(USER_A, 'second')
    const third = await createRecord(USER_A, 'third')

    const page1 = await call('GET', '/api/tools/id-photo/records?limit=2', { user: USER_A })
    const json1 = (await page1.json()) as {
      data: { records: Array<{ id: string }>; total: number; nextCursor: string | null }
    }
    expect(json1.data.total).toBe(3)
    expect(json1.data.records).toHaveLength(2)
    expect(json1.data.nextCursor).toBeTruthy()

    const page2 = await call(
      'GET',
      `/api/tools/id-photo/records?limit=2&cursor=${encodeURIComponent(json1.data.nextCursor!)}`,
      { user: USER_A },
    )
    const json2 = (await page2.json()) as {
      data: { records: Array<{ id: string }>; total: number; nextCursor: string | null }
    }
    expect(json2.data.total).toBe(3)
    expect(json2.data.records).toHaveLength(1)
    expect(json2.data.nextCursor).toBeNull()
    const seen = [...json1.data.records, ...json2.data.records].map((item) => item.id)
    expect(new Set(seen)).toEqual(new Set([first, second, third]))

    const invalid = await call('GET', '/api/tools/id-photo/records?cursor=broken', { user: USER_A })
    expect(invalid.status).toBe(400)
  })

  it('serves an archived portrait with private caching and ETag revalidation', async () => {
    const created = await call('POST', '/api/tools/id-photo/records', {
      user: USER_A,
      body: {
        title: 'private bytes',
        specId: 'cn_one_inch',
        specName: 'Standard 1-Inch',
        widthPx: 295,
        heightPx: 413,
        bgColor: '#ffffff',
        options: { brightness: 10 },
        fileData:
          'data:image/jpeg;base64,' + btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0) + 'payload-bytes'),
        fileType: 'jpg',
      },
    })
    expect(created.status).toBe(201)
    const recordId = ((await created.json()) as { data: { id: string } }).data.id

    const file = await call('GET', `/api/tools/id-photo/records/${recordId}/file`)
    expect(file.status).toBe(200)
    expect(file.headers.get('cache-control')).toBe('private, max-age=300')
    expect(file.headers.get('x-content-type-options')).toBe('nosniff')
    expect(file.headers.get('content-disposition')).toBeNull()
    const etag = file.headers.get('etag')
    expect(etag).toBeTruthy()
    expect(file.headers.get('content-length')).toBeTruthy()

    const revalidated = await app.fetch(
      new Request(`http://localhost/api/tools/id-photo/records/${recordId}/file`, {
        headers: { 'x-test-user': USER_A, 'X-Inkstone-Client': '1', 'if-none-match': etag! },
      }),
      env,
    )
    expect(revalidated.status).toBe(304)

    const download = await call('GET', `/api/tools/id-photo/records/${recordId}/file?download=1`)
    expect(download.headers.get('cache-control')).toContain('no-store')
    expect(download.headers.get('content-disposition')).toContain('attachment')
  })

  it('rejects oversized payloads before parsing and malformed base64 before decoding', async () => {
    const tooLarge = await call('POST', '/api/tools/id-photo/records', {
      user: 'oversize-user',
      rawBody: '{}',
      headers: { 'content-length': String(16 * 1024 * 1024 + 1) },
    })
    expect(tooLarge.status).toBe(413)

    const invalidBase64 = await call('POST', '/api/tools/id-photo/records', {
      user: 'invalid-base64-user',
      body: {
        title: 'bad payload',
        specId: 'cn_one_inch',
        specName: 'Standard 1-Inch',
        widthPx: 295,
        heightPx: 413,
        bgColor: '#ffffff',
        options: {},
        fileData: 'data:image/jpeg;base64,' + '!'.repeat(64),
      },
    })
    expect(invalidBase64.status).toBe(400)
    expect(await invalidBase64.text()).toContain('Invalid base64 payload')
  })

  it('applies write budgets before parsing request bodies', async () => {
    const recordUser = 'budget-record-user'
    for (let attempt = 0; attempt < 24; attempt += 1) {
      const res = await call('POST', '/api/tools/id-photo/records', {
        user: recordUser,
        rawBody: 'not-json',
      })
      expect(res.status).toBe(400)
    }
    const throttledRecord = await call('POST', '/api/tools/id-photo/records', {
      user: recordUser,
      rawBody: 'not-json',
    })
    expect(throttledRecord.status).toBe(429)

    const specUser = 'budget-spec-user'
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const res = await call('POST', '/api/tools/id-photo/specs', {
        user: specUser,
        rawBody: 'not-json',
      })
      expect(res.status).toBe(400)
    }
    expect(
      (await call('POST', '/api/tools/id-photo/specs', { user: specUser, rawBody: 'not-json' })).status,
    ).toBe(429)

    const settingsUser = 'budget-settings-user'
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const res = await call('PUT', '/api/tools/id-photo/settings', {
        user: settingsUser,
        rawBody: 'not-json',
      })
      expect(res.status).toBe(400)
    }
    expect(
      (await call('PUT', '/api/tools/id-photo/settings', { user: settingsUser, rawBody: 'not-json' }))
        .status,
    ).toBe(429)
  })

  it('never stores more than the per-user archive cap even under concurrent inserts', async () => {
    const db = makeD1(sqlite)
    const store = new IdPhotoStore(db, 'cap-record-user')
    const attempts = Array.from({ length: 205 }, (_, index) =>
      store.createRecord({
        id: `idp_cap_${index}`,
        title: `photo ${index}`,
        specId: 'cn_one_inch',
        specName: 'Standard 1-Inch',
        widthPx: 295,
        heightPx: 413,
        widthMm: 25,
        heightMm: 35,
        dpi: 300,
        bgColor: '#ffffff',
        optionsJson: '{}',
        r2Key: `u/cap/${index}.jpg`,
        fileType: 'jpg',
        fileSize: 10,
      }),
    )
    const settled = await Promise.allSettled(attempts)
    expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(200)
    const rejected = settled.filter((result) => result.status === 'rejected')
    expect(rejected).toHaveLength(5)
    for (const result of rejected) {
      if (result.status === 'rejected') {
        expect((result.reason as { status?: number }).status).toBe(409)
      }
    }
    expect(await store.countRecords()).toBe(200)
  })

  it('caps custom specifications per user', async () => {
    const db = makeD1(sqlite)
    const store = new IdPhotoStore(db, 'cap-spec-user')
    const baseSpec = {
      name: 'Custom',
      category: 'custom' as const,
      countryCode: 'XX',
      widthMm: 35,
      heightMm: 45,
      widthPx: 413,
      heightPx: 531,
      dpi: 300,
      recommendedBgColors: ['#ffffff'],
      faceRatioMin: 0.6,
      faceRatioMax: 0.8,
    }
    for (let index = 0; index < 50; index += 1) {
      await store.createSpec({ ...baseSpec, id: `spec_cap_${index}`, name: `Custom ${index}` })
    }
    await expect(
      store.createSpec({ ...baseSpec, id: 'spec_cap_overflow', name: 'Overflow' }),
    ).rejects.toMatchObject({ status: 409 })
    expect(await store.countSpecs()).toBe(50)
  })

  it('falls back to safe values when stored JSON columns are corrupt', async () => {
    sqlite
      .prepare(
        `INSERT INTO tools_id_photo_specs (
          user_id, id, name, category, country_code, width_mm, height_mm, width_px, height_px,
          dpi, bg_colors_json, face_ratio_min, face_ratio_max, file_size_max_kb, is_favorite,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('corrupt-user', 'spec_bad', 'Bad Row', 'bogus_category', 'XX', 35, 45, 413, 531, 300, 'not-json', 0.6, 0.8, 0, 0, 1, 1)
    sqlite
      .prepare(
        `INSERT INTO tools_id_photo_settings (
          user_id, default_spec_id, default_bg_color, default_export_format,
          auto_save_history, auto_face_align, print_paper_size, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('corrupt-user', 'cn_one_inch', 'red', 'bmp', 1, 1, 'letter', 1)

    const specsRes = await call('GET', '/api/tools/id-photo/specs', { user: 'corrupt-user' })
    expect(specsRes.status).toBe(200)
    const specsJson = (await specsRes.json()) as {
      data: Array<{ category: string; recommendedBgColors: string[] }>
    }
    expect(specsJson.data[0].category).toBe('custom')
    expect(specsJson.data[0].recommendedBgColors).toEqual(['#ffffff'])

    const settingsRes = await call('GET', '/api/tools/id-photo/settings', { user: 'corrupt-user' })
    expect(settingsRes.status).toBe(200)
    const settingsJson = (await settingsRes.json()) as {
      data: { defaultBgColor: string; defaultExportFormat: string; printPaperSize: string }
    }
    expect(settingsJson.data.defaultBgColor).toBe('#ffffff')
    expect(settingsJson.data.defaultExportFormat).toBe('jpg')
    expect(settingsJson.data.printPaperSize).toBe('6inch')
  })

  it('treats search wildcards literally and reports storage key errors instead of succeeding', async () => {
    await call('POST', '/api/tools/id-photo/records', {
      user: 'search-user',
      body: {
        title: '100% match',
        specId: 'cn_one_inch',
        specName: 'Standard 1-Inch',
        widthPx: 295,
        heightPx: 413,
        bgColor: '#ffffff',
        options: {},
        fileData:
          'data:image/jpeg;base64,' + btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0) + 'search-bytes'),
      },
    })
    await call('POST', '/api/tools/id-photo/records', {
      user: 'search-user',
      body: {
        title: 'plain title',
        specId: 'cn_one_inch',
        specName: 'Standard 1-Inch',
        widthPx: 295,
        heightPx: 413,
        bgColor: '#ffffff',
        options: {},
        fileData:
          'data:image/jpeg;base64,' + btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0) + 'search-bytes'),
      },
    })
    const percentRes = await call(
      'GET',
      `/api/tools/id-photo/records?search=${encodeURIComponent('%')}`,
      { user: 'search-user' },
    )
    const percentJson = (await percentRes.json()) as { data: { records: Array<{ title: string }> } }
    expect(percentJson.data.records.map((record) => record.title)).toEqual(['100% match'])

    const underscoreRes = await call(
      'GET',
      `/api/tools/id-photo/records?search=${encodeURIComponent('_')}`,
      { user: 'search-user' },
    )
    const underscoreJson = (await underscoreRes.json()) as { data: { records: unknown[] } }
    expect(underscoreJson.data.records).toHaveLength(0)

    await expect(deleteIdPhotoFromR2(undefined, 'some/key')).rejects.toMatchObject({ status: 503 })
    await expect(deleteIdPhotoFromR2(testR2Bucket(), '')).rejects.toMatchObject({ status: 400 })
  })
})
