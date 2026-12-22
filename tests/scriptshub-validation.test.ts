// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { scriptshubRoutes } from '../src/worker/scriptshub/routes'

const mocks = vi.hoisted(() => ({
  userId: 'user-1',
  methods: {
    overview: vi.fn(),
    listFolders: vi.fn(),
    createFolder: vi.fn(),
    updateFolder: vi.fn(),
    deleteFolder: vi.fn(),
    reorderFolders: vi.fn(),
    listTags: vi.fn(),
    createTag: vi.fn(),
    updateTag: vi.fn(),
    deleteTag: vi.fn(),
    listSnippets: vi.fn(),
    createSnippet: vi.fn(),
    getSnippet: vi.fn(),
    updateSnippet: vi.fn(),
    saveSnippet: vi.fn(),
    deleteSnippet: vi.fn(),
    batch: vi.fn(),
    recordCopy: vi.fn(),
    listRevisions: vi.fn(),
    readRevision: vi.fn(),
    setRevisionProtected: vi.fn(),
    restoreRevision: vi.fn(),
    listPublications: vi.fn(),
    snippetState: vi.fn(),
    publicationById: vi.fn(),
    publicationsForSnippet: vi.fn(),
    publicationsForSnippets: vi.fn(),
    createPublication: vi.fn(),
    updatePublication: vi.fn(),
    rotatePublicationToken: vi.fn(),
    deletePublication: vi.fn(),
    stats: vi.fn(),
    listAssets: vi.fn(),
    createAsset: vi.fn(),
    assetRow: vi.fn(),
    deleteAsset: vi.fn(),
    importEntries: vi.fn(),
    exportEntries: vi.fn(),
  },
}))

vi.mock('../src/worker/middleware/auth', () => ({
  requireAuth: async (c: { set: (key: string, value: string) => void }, next: () => Promise<void>) => {
    c.set('userId', mocks.userId)
    await next()
  },
}))

vi.mock('../src/worker/scriptshub/store', () => ({
  ScriptsHubStore: class {
    overview = mocks.methods.overview
    listFolders = mocks.methods.listFolders
    createFolder = mocks.methods.createFolder
    updateFolder = mocks.methods.updateFolder
    deleteFolder = mocks.methods.deleteFolder
    reorderFolders = mocks.methods.reorderFolders
    listTags = mocks.methods.listTags
    createTag = mocks.methods.createTag
    updateTag = mocks.methods.updateTag
    deleteTag = mocks.methods.deleteTag
    listSnippets = mocks.methods.listSnippets
    createSnippet = mocks.methods.createSnippet
    getSnippet = mocks.methods.getSnippet
    updateSnippet = mocks.methods.updateSnippet
    saveSnippet = mocks.methods.saveSnippet
    deleteSnippet = mocks.methods.deleteSnippet
    batch = mocks.methods.batch
    recordCopy = mocks.methods.recordCopy
    listRevisions = mocks.methods.listRevisions
    readRevision = mocks.methods.readRevision
    setRevisionProtected = mocks.methods.setRevisionProtected
    restoreRevision = mocks.methods.restoreRevision
    listPublications = mocks.methods.listPublications
    publicationById = mocks.methods.publicationById
    publicationsForSnippet = mocks.methods.publicationsForSnippet
    publicationsForSnippets = mocks.methods.publicationsForSnippets
    snippetState = mocks.methods.snippetState
    createPublication = mocks.methods.createPublication
    updatePublication = mocks.methods.updatePublication
    rotatePublicationToken = mocks.methods.rotatePublicationToken
    deletePublication = mocks.methods.deletePublication
    stats = mocks.methods.stats
    listAssets = mocks.methods.listAssets
    createAsset = mocks.methods.createAsset
    assetRow = mocks.methods.assetRow
    deleteAsset = mocks.methods.deleteAsset
    importEntries = mocks.methods.importEntries
    exportEntries = mocks.methods.exportEntries
  },
}))

const ID = 'a'.repeat(26)
const FILE_ID = 'b'.repeat(26)
const FUTURE = 4_102_444_800_000
const app = new Hono<AppBindings>()
app.onError((error, c) => errorResponse(c, error))
app.route('/api/scriptshub', scriptshubRoutes)

function env(files?: R2Bucket): Env {
  const DB = {
    prepare: () => ({
      bind: () => ({ first: async () => ({ count: 0, bytes: 0 }) }),
    }),
  } as unknown as D1Database
  return { DB, ...(files ? { FILES: files } : {}) } as Env
}

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
}

async function post(path: string, body: unknown, files?: R2Bucket): Promise<Response> {
  return app.request(`/api/scriptshub${path}`, json('POST', body), env(files))
}

async function patch(path: string, body: unknown): Promise<Response> {
  return app.request(`/api/scriptshub${path}`, json('PATCH', body), env())
}

async function put(path: string, body: unknown): Promise<Response> {
  return app.request(`/api/scriptshub${path}`, json('PUT', body), env())
}

beforeEach(() => {
  mocks.userId = 'user-1'
  for (const method of Object.values(mocks.methods)) {
    method.mockReset()
    method.mockRejectedValue(new TypeError('malformed input reached the store'))
  }
  mocks.methods.listPublications.mockResolvedValue([])
  mocks.methods.publicationById.mockResolvedValue(null)
  mocks.methods.publicationsForSnippet.mockResolvedValue([])
  mocks.methods.publicationsForSnippets.mockResolvedValue([])
  mocks.methods.snippetState.mockResolvedValue({ rev: 1, row_version: 0, deleted_at: null, content_safe: 1, history_safe: 1 })
  mocks.methods.reorderFolders.mockResolvedValue(undefined)
})

describe('ScriptsHub authenticated request validation', () => {
  const invalidRequests: Array<{
    name: string
    path: string
    init?: RequestInit
    storeMethod: keyof typeof mocks.methods
  }> = [
    { name: 'folder name type', path: '/folders', init: json('POST', { name: 7 }), storeMethod: 'createFolder' },
    { name: 'folder parent type', path: '/folders', init: json('POST', { name: 'Ops', parentId: [] }), storeMethod: 'createFolder' },
    { name: 'folder icon type', path: '/folders', init: json('POST', { name: 'Ops', icon: {} }), storeMethod: 'createFolder' },
    { name: 'folder colour type', path: '/folders', init: json('POST', { name: 'Ops', color: 1 }), storeMethod: 'createFolder' },
    { name: 'folder patch position', path: `/folders/${ID}`, init: json('PATCH', { position: 1.5 }), storeMethod: 'updateFolder' },
    { name: 'folder reorder duplicate ids', path: '/folders/reorder', init: json('POST', { parentId: null, ids: [ID, ID] }), storeMethod: 'reorderFolders' },
    { name: 'folder reorder id entry', path: '/folders/reorder', init: json('POST', { parentId: null, ids: ['bad'] }), storeMethod: 'reorderFolders' },
    { name: 'unknown folder field', path: '/folders', init: json('POST', { name: 'Ops', unexpected: true }), storeMethod: 'createFolder' },
    { name: 'tag name type', path: '/tags', init: json('POST', { name: null }), storeMethod: 'createTag' },
    { name: 'tag parent type', path: '/tags', init: json('POST', { name: 'ops', parentId: {} }), storeMethod: 'createTag' },
    { name: 'tag colour type', path: `/tags/${ID}`, init: json('PATCH', { color: [] }), storeMethod: 'updateTag' },
    { name: 'snippet title type', path: '/snippets', init: json('POST', { title: false }), storeMethod: 'createSnippet' },
    { name: 'snippet tag list', path: '/snippets', init: json('POST', { title: 'Backup', tags: 'ops' }), storeMethod: 'createSnippet' },
    { name: 'snippet tag entry', path: '/snippets', init: json('POST', { title: 'Backup', tags: [1] }), storeMethod: 'createSnippet' },
    { name: 'snippet language', path: '/snippets', init: json('POST', { title: 'Backup', language: 'nonesuch' }), storeMethod: 'createSnippet' },
    { name: 'snippet patch flag', path: `/snippets/${ID}`, init: json('PATCH', { isFavorite: 'yes' }), storeMethod: 'updateSnippet' },
    { name: 'snippet patch tags', path: `/snippets/${ID}`, init: json('PATCH', { tags: [null] }), storeMethod: 'updateSnippet' },
    { name: 'snippet patch title', path: `/snippets/${ID}`, init: json('PATCH', { title: 'Renamed' }), storeMethod: 'updateSnippet' },
    { name: 'snippet patch description', path: `/snippets/${ID}`, init: json('PATCH', { description: 'Changed' }), storeMethod: 'updateSnippet' },
    { name: 'save files shape', path: `/snippets/${ID}`, init: json('PUT', saveBody({ files: {} })), storeMethod: 'saveSnippet' },
    { name: 'save file entry', path: `/snippets/${ID}`, init: json('PUT', saveBody({ files: [null] })), storeMethod: 'saveSnippet' },
    { name: 'save file content', path: `/snippets/${ID}`, init: json('PUT', saveBody({ files: [{ name: 'backup.sh', language: 'shell', content: 1 }] })), storeMethod: 'saveSnippet' },
    { name: 'save file language', path: `/snippets/${ID}`, init: json('PUT', saveBody({ files: [{ name: 'backup.sh', language: 'nonesuch', content: '' }] })), storeMethod: 'saveSnippet' },
    { name: 'save revision', path: `/snippets/${ID}`, init: json('PUT', saveBody({ expectedRev: 0 })), storeMethod: 'saveSnippet' },
    { name: 'save row version', path: `/snippets/${ID}`, init: json('PUT', saveBody({ expectedRowVersion: -1 })), storeMethod: 'saveSnippet' },
    { name: 'save tags', path: `/snippets/${ID}`, init: json('PUT', saveBody({ tags: [false] })), storeMethod: 'saveSnippet' },
    { name: 'batch action', path: '/snippets/batch', init: json('POST', { action: 'archive', ids: [ID] }), storeMethod: 'batch' },
    { name: 'batch ids', path: '/snippets/batch', init: json('POST', { action: 'delete', ids: 'bad' }), storeMethod: 'batch' },
    { name: 'batch id entry', path: '/snippets/batch', init: json('POST', { action: 'delete', ids: [1] }), storeMethod: 'batch' },
    { name: 'batch tag ids', path: '/snippets/batch', init: json('POST', { action: 'tag', ids: [ID], tagIds: [null] }), storeMethod: 'batch' },
    { name: 'copy file id', path: `/snippets/${ID}/copies`, init: json('POST', { fileId: 4 }), storeMethod: 'recordCopy' },
    { name: 'copy surface', path: `/snippets/${ID}/copies`, init: json('POST', { surface: {} }), storeMethod: 'recordCopy' },
    { name: 'publication visibility', path: `/snippets/${ID}/publications`, init: json('POST', publicationBody({ visibility: 'private' })), storeMethod: 'createPublication' },
    { name: 'publication expiry', path: `/snippets/${ID}/publications`, init: json('POST', publicationBody({ expiresAt: 'later' })), storeMethod: 'createPublication' },
    { name: 'publication patch visibility', path: `/publications/${ID}`, init: json('PATCH', { visibility: 'private' }), storeMethod: 'updatePublication' },
    { name: 'publication patch expiry', path: `/publications/${ID}`, init: json('PATCH', { expiresAt: -1 }), storeMethod: 'updatePublication' },
    { name: 'publication patch enabled', path: `/publications/${ID}`, init: json('PATCH', { isEnabled: 1 }), storeMethod: 'updatePublication' },
    { name: 'import source', path: '/import', init: json('POST', importBody({ source: 'other' })), storeMethod: 'importEntries' },
    { name: 'import entries shape', path: '/import', init: json('POST', importBody({ entries: {} })), storeMethod: 'importEntries' },
    { name: 'import entry', path: '/import', init: json('POST', importBody({ entries: [null] })), storeMethod: 'importEntries' },
    { name: 'import entry tags', path: '/import', init: json('POST', importBody({ entries: [{ ...importEntry(), tags: [1] }] })), storeMethod: 'importEntries' },
    { name: 'import files shape', path: '/import', init: json('POST', importBody({ entries: [{ ...importEntry(), files: 'bad' }] })), storeMethod: 'importEntries' },
    { name: 'import file entry', path: '/import', init: json('POST', importBody({ entries: [{ ...importEntry(), files: [null] }] })), storeMethod: 'importEntries' },
    { name: 'import file content', path: '/import', init: json('POST', importBody({ entries: [{ ...importEntry(), files: [{ name: 'x.sh', language: 'shell', content: {} }] }] })), storeMethod: 'importEntries' },
    { name: 'token body field', path: `/publications/${ID}/token`, init: json('POST', { unexpected: true }), storeMethod: 'rotatePublicationToken' },
    { name: 'malformed token publication id', path: '/publications/not-an-id/token', init: { method: 'POST' }, storeMethod: 'rotatePublicationToken' },
    { name: 'malformed asset id', path: '/assets/not-an-id', storeMethod: 'assetRow' },
    { name: 'malformed revision', path: `/snippets/${ID}/revisions/NaN`, storeMethod: 'readRevision' },
    { name: 'revision protection type', path: `/snippets/${ID}/revisions/1`, init: json('PATCH', { isProtected: 1 }), storeMethod: 'setRevisionProtected' },
    { name: 'revision protection unknown field', path: `/snippets/${ID}/revisions/1`, init: json('PATCH', { isProtected: true, force: true }), storeMethod: 'setRevisionProtected' },
  ]

  it.each(invalidRequests)('returns 400 before the store for $name', async ({ path, init, storeMethod }) => {
    const response = await app.request(`/api/scriptshub${path}`, init ?? { method: 'GET' }, env())
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: { code: 'bad_request' } })
    expect(mocks.methods[storeMethod]).not.toHaveBeenCalled()
  })

  it.each(['NaN', 'Infinity', '-1', '1.5', '101'])('rejects invalid snippet pagination limit=%s', async (limit) => {
    const response = await app.request(`/api/scriptshub/snippets?limit=${limit}`, {}, env())
    expect(response.status).toBe(400)
    expect(mocks.methods.listSnippets).not.toHaveBeenCalled()
  })

  it.each(['NaN', 'Infinity', '-1', '0.5'])('rejects invalid snippet pagination offset=%s', async (offset) => {
    const response = await app.request(`/api/scriptshub/snippets?offset=${offset}`, {}, env())
    expect(response.status).toBe(400)
    expect(mocks.methods.listSnippets).not.toHaveBeenCalled()
  })

  it.each(['quick=nope', 'sort=nope', 'unknown=1'])('rejects invalid snippet query %s', async (query) => {
    const response = await app.request(`/api/scriptshub/snippets?${query}`, {}, env())
    expect(response.status).toBe(400)
    expect(mocks.methods.listSnippets).not.toHaveBeenCalled()
  })

  it.each(['1y', '', '7D'])('rejects invalid stats range %s', async (range) => {
    const response = await app.request(`/api/scriptshub/stats?range=${range}`, {}, env())
    expect(response.status).toBe(400)
    expect(mocks.methods.stats).not.toHaveBeenCalled()
  })

  it('rejects an invalid stats timezone', async () => {
    const response = await app.request('/api/scriptshub/stats?timeZone=Not%2FAZone', {}, env())
    expect(response.status).toBe(400)
    expect(mocks.methods.stats).not.toHaveBeenCalled()
  })

  it.each(['xml', ''])('rejects invalid export format %s', async (format) => {
    const response = await app.request(`/api/scriptshub/export?format=${format}`, {}, env())
    expect(response.status).toBe(400)
    expect(mocks.methods.exportEntries).not.toHaveBeenCalled()
  })

  it('rejects a multipart asset without a file', async () => {
    mocks.methods.snippetState.mockResolvedValue({ rev: 1, row_version: 0, deleted_at: null, content_safe: 1, history_safe: 1 })
    const form = new FormData()
    form.set('name', 'backup.sh')
    const response = await app.request(`/api/scriptshub/snippets/${ID}/assets`, {
      method: 'POST',
      body: form,
    }, env({} as R2Bucket))
    expect(response.status).toBe(400)
    expect(mocks.methods.createAsset).not.toHaveBeenCalled()
  })

  it('rejects unknown multipart asset fields', async () => {
    mocks.methods.snippetState.mockResolvedValue({ rev: 1, row_version: 0, deleted_at: null, content_safe: 1, history_safe: 1 })
    const form = new FormData()
    form.set('file', new File(['echo ok'], 'backup.sh', { type: 'text/plain' }))
    form.set('unexpected', 'value')
    const response = await app.request(`/api/scriptshub/snippets/${ID}/assets`, {
      method: 'POST',
      body: form,
    }, env({} as R2Bucket))
    expect(response.status).toBe(400)
    expect(mocks.methods.createAsset).not.toHaveBeenCalled()
  })
})

describe('ScriptsHub valid request compatibility', () => {
  it('keeps folder creation input and response shape', async () => {
    const folder = { id: ID, name: 'Ops' }
    mocks.methods.createFolder.mockResolvedValue(folder)
    const response = await post('/folders', { name: 'Ops', parentId: null, color: '#112233' })
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual(folder)
    expect(mocks.methods.createFolder).toHaveBeenCalledWith({ name: 'Ops', parentId: null, color: '#112233' })
  })

  it('reorders folder siblings in one request', async () => {
    const response = await post('/folders/reorder', { parentId: null, ids: [ID] })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    expect(mocks.methods.reorderFolders).toHaveBeenCalledWith(null, [ID])
  })

  it('keeps snippet list defaults and numeric pagination', async () => {
    mocks.methods.listSnippets.mockResolvedValue({ items: [], total: 0, limit: 25, offset: 5 })
    const response = await app.request('/api/scriptshub/snippets?limit=25&offset=5&quick=favorites&sort=uses', {}, env())
    expect(response.status).toBe(200)
    expect(mocks.methods.listSnippets).toHaveBeenCalledWith({
      search: '', folderId: null, tagId: null, quick: 'favorites', sort: 'uses', limit: 25, offset: 5,
    })
  })

  it('keeps the default snippet language', async () => {
    mocks.methods.createSnippet.mockResolvedValue({ id: ID })
    const response = await post('/snippets', { title: 'Backup' })
    expect(response.status).toBe(201)
    expect(mocks.methods.createSnippet).toHaveBeenCalledWith({ title: 'Backup', language: 'shell' })
  })

  it('keeps a valid full snippet save unchanged', async () => {
    const body = saveBody({ expectedRev: 1, expectedRowVersion: 0 })
    mocks.methods.saveSnippet.mockResolvedValue({ id: ID })
    const response = await put(`/snippets/${ID}`, body)
    expect(response.status).toBe(200)
    expect(mocks.methods.saveSnippet).toHaveBeenCalledWith(ID, body)
  })

  it('accepts generic export metadata without weakening strict input validation', async () => {
    const entry = {
      ...importEntry(),
      folder: 'Ops/Shell',
      sourceUrl: 'https://example.com/script',
      notes: 'Run locally',
      isFavorite: true,
      isPinned: false,
      isDeprecated: true,
    }
    mocks.methods.importEntries.mockResolvedValue({ created: 1, overwritten: 0, skipped: 0, renamed: 0, tags: 1 })
    const response = await post('/import', importBody({ entries: [entry] }))
    expect(response.status).toBe(200)
    expect(mocks.methods.importEntries).toHaveBeenCalledWith([entry], 'skip', null)
  })

  it('changes revision protection through the validated route', async () => {
    const revision = { version: 1, isProtected: true }
    mocks.methods.setRevisionProtected.mockResolvedValue(revision)
    const response = await patch(`/snippets/${ID}/revisions/1`, { isProtected: true })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(revision)
    expect(mocks.methods.setRevisionProtected).toHaveBeenCalledWith(ID, 1, true)
  })

  it('keeps publication creation and response shape', async () => {
    const publication = { id: ID, path: 'ops/backup', visibility: 'public' }
    mocks.methods.createPublication.mockResolvedValue(publication)
    const response = await post(`/snippets/${ID}/publications`, publicationBody({ createShortlink: false }))
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual(publication)
  })

  it('keeps token rotation response shape', async () => {
    mocks.methods.rotatePublicationToken.mockResolvedValue({ publication: { path: 'ops/backup' }, token: 'secret' })
    const response = await post(`/publications/${ID}/token`, undefined)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      publication: { path: 'ops/backup' },
      token: 'secret',
      tokenUrl: 'http://localhost/sc/ops/backup?token=secret',
    })
  })

  it('keeps stats defaults and valid ranges', async () => {
    mocks.methods.stats.mockResolvedValue({ range: '30d' })
    const defaultResponse = await app.request('/api/scriptshub/stats', {}, env())
    expect(defaultResponse.status).toBe(200)
    expect(mocks.methods.stats).toHaveBeenLastCalledWith('30d')
    const response = await app.request('/api/scriptshub/stats?range=7d', {}, env())
    expect(response.status).toBe(200)
    expect(mocks.methods.stats).toHaveBeenLastCalledWith('7d')
    const zoned = await app.request('/api/scriptshub/stats?range=7d&timeZone=Asia%2FShanghai', {}, env())
    expect(zoned.status).toBe(200)
    expect(mocks.methods.stats).toHaveBeenLastCalledWith('7d', 'Asia/Shanghai')
  })

  it('keeps masscode export shape', async () => {
    mocks.methods.exportEntries.mockResolvedValue([{
      title: 'Backup', description: 'Nightly', tags: ['ops'], folder: null,
      files: [{ name: 'backup.sh', language: 'shell', content: 'echo ok' }],
    }])
    const response = await app.request('/api/scriptshub/export?format=masscode', {}, env())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual([{
      name: 'Backup', description: 'Nightly', tags: ['ops'],
      content: [{ language: 'shell', name: 'backup.sh', value: 'echo ok' }],
    }])
  })

  it('keeps valid import entries unchanged', async () => {
    mocks.methods.importEntries.mockResolvedValue({ created: 1, overwritten: 0, skipped: 0, renamed: 0, tags: 1 })
    const body = importBody()
    const response = await post('/import', body)
    expect(response.status).toBe(200)
    expect(mocks.methods.importEntries).toHaveBeenCalledWith(body.entries, body.conflict, body.folderId)
  })

  it('keeps valid asset upload response shape', async () => {
    mocks.methods.snippetState.mockResolvedValue({ rev: 1, row_version: 0, deleted_at: null, content_safe: 1, history_safe: 1 })
    mocks.methods.createAsset.mockResolvedValue(undefined)
    const files = { put: vi.fn().mockResolvedValue(undefined) } as unknown as R2Bucket
    const form = new FormData()
    form.set('file', new File(['echo ok'], 'backup.sh', { type: 'text/plain' }))
    const response = await app.request(`/api/scriptshub/snippets/${ID}/assets`, {
      method: 'POST', body: form,
    }, env(files))
    expect(response.status).toBe(201)
    expect(await response.json()).toMatchObject({
      asset: { snippetId: ID, fileName: 'backup.sh', contentType: 'text/plain', byteSize: 7 },
    })
    expect(mocks.methods.createAsset).toHaveBeenCalledWith(expect.objectContaining({ snippetId: ID, fileName: 'backup.sh' }))
  })
})

function saveBody(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: 'Backup',
    description: 'Nightly',
    folderId: null,
    language: 'shell',
    sourceUrl: '',
    notes: '',
    tags: [],
    files: [{ name: 'backup.sh', language: 'shell', content: 'echo ok' }],
    ...patch,
  }
}

function publicationBody(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return { fileId: FILE_ID, path: 'ops/backup', visibility: 'public', allowVersions: true, expiresAt: FUTURE, ...patch }
}

function importBody(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return { source: 'generic', conflict: 'skip', folderId: null, entries: [importEntry()], ...patch }
}

function importEntry(): Record<string, unknown> {
  return {
    title: 'Backup', description: 'Nightly', tags: ['ops'],
    files: [{ name: 'backup.sh', language: 'shell', content: 'echo ok' }],
  }
}
