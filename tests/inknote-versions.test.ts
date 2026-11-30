// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import type { ExecutionContext } from 'hono'
import { beforeEach, describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { inknoteRoutes } from '../src/worker/routes/inknote'
import type { InknoteLibraryResponse, InknoteNoteResponse } from '../src/shared/inknote/api'
import { makeD1 } from './doubles/d1-sqlite'

const ALICE = 'user-alice'
const BOB = 'user-bob'
const mocks = { userId: ALICE }
const app = new Hono<AppBindings>()
app.onError((err, c) => errorResponse(c, err))
app.use('*', async (c, next) => {
  c.set('userId', mocks.userId)
  await next()
})
app.route('/api/inknote', inknoteRoutes)
const ctx: ExecutionContext = { waitUntil() {}, passThroughOnException() {}, props: {} }

let sqlite: DatabaseSync
let db: D1Database

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
  mocks.userId = ALICE
})

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  return await app.request(
    `/api/inknote${path}`,
    body === undefined ? { method } : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
    { DB: db } as unknown as AppBindings['Bindings'],
    ctx,
  )
}

async function read<T>(response: Response): Promise<T> {
  return await response.json() as T
}

async function createNote(title = 'Versioned'): Promise<InknoteNoteResponse> {
  const lib = await read<InknoteLibraryResponse>(await send('GET', '/library'))
  const response = await send('POST', '/notes', { notebookId: lib.notebooks[0]!.id, title })
  expect(response.status).toBe(201)
  return await read<InknoteNoteResponse>(response)
}

function content(text: string): string {
  return JSON.stringify({
    format: 'inknote-page', version: 1, strokes: [], images: [], bg: null,
    texts: [{ id: 'text-1', x: 0.1, y: 0.1, w: 0.6, h: 0.2, text, fontSize: 26, color: '#1e293b', align: 'left', bold: false, italic: false, underline: false, hl: null, lh: 1.3, list: null }],
  })
}

describe('inknote single-note versions', () => {
  it('creates, lists and restores a version atomically', async () => {
    const created = await createNote()
    const noteId = created.note.id
    const pageId = created.pages[0]!.id
    expect((await send('PUT', `/notes/${noteId}/pages/${pageId}`, { content: content('before'), baseRev: 1 })).status).toBe(200)
    const versionResponse = await send('POST', `/notes/${noteId}/versions`, { label: 'Good draft' })
    expect(versionResponse.status).toBe(201)
    const version = await read<{ id: string; label: string; pageCount: number }>(versionResponse)
    expect(version).toMatchObject({ label: 'Good draft', pageCount: 1 })

    expect((await send('PUT', `/notes/${noteId}/pages/${pageId}`, { content: content('after'), baseRev: 2 })).status).toBe(200)
    const restored = await send('POST', `/notes/${noteId}/versions/${version.id}/restore`)
    expect(restored.status).toBe(200)
    const note = await read<InknoteNoteResponse>(await send('GET', `/notes/${noteId}`))
    expect(note.pages[0]!.content.texts[0]!.text).toBe('before')
    expect(note.pages[0]!.rev).toBe(1)
    expect(note.note.rev).toBe(2)
    const listed = await read<{ versions: Array<{ id: string }> }>(await send('GET', `/notes/${noteId}/versions`))
    expect(listed.versions.map((entry) => entry.id)).toEqual([version.id])

    expect((await send('DELETE', `/notes/${noteId}/versions/${version.id}`)).status).toBe(200)
    expect(await read<{ versions: unknown[] }>(await send('GET', `/notes/${noteId}/versions`))).toEqual({ versions: [] })
  })

  it('does not expose versions across accounts', async () => {
    const created = await createNote()
    const version = await read<{ id: string }>(await send('POST', `/notes/${created.note.id}/versions`, { label: 'Private' }))
    mocks.userId = BOB
    expect((await send('GET', `/notes/${created.note.id}/versions`)).status).toBe(404)
    expect((await send('POST', `/notes/${created.note.id}/versions/${version.id}/restore`)).status).toBe(404)
    expect((await send('DELETE', `/notes/${created.note.id}/versions/${version.id}`)).status).toBe(404)
  })
})
