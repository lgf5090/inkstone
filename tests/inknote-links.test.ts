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
app.use('*', async (c, next) => { c.set('userId', mocks.userId); await next() })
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
  return await app.request(`/api/inknote${path}`, body === undefined ? { method } : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, { DB: db } as unknown as AppBindings['Bindings'], ctx)
}

async function read<T>(response: Response): Promise<T> { return await response.json() as T }

async function createNote(title: string): Promise<InknoteNoteResponse> {
  const lib = await read<InknoteLibraryResponse>(await send('GET', '/library'))
  const response = await send('POST', '/notes', { notebookId: lib.notebooks[0]!.id, title })
  expect(response.status).toBe(201)
  return await read<InknoteNoteResponse>(response)
}

describe('inknote links and bookmarks', () => {
  it('creates outgoing links, backlinks and page bookmarks', async () => {
    const source = await createNote('Source')
    const target = await createNote('Target')
    const linkResponse = await send('POST', `/notes/${source.note.id}/links`, {
      targetNoteId: target.note.id,
      targetPageId: target.pages[0]!.id,
      label: 'Related',
    })
    expect(linkResponse.status).toBe(201)
    const link = await read<{ id: string }>(linkResponse)
    const sourceLinks = await read<{ outgoing: Array<{ targetTitle: string; targetPagePosition: number }>; backlinks: unknown[] }>(await send('GET', `/notes/${source.note.id}/links`))
    expect(sourceLinks.outgoing[0]).toMatchObject({ targetTitle: 'Target', targetPagePosition: 0 })
    const targetLinks = await read<{ backlinks: Array<{ sourceTitle: string }> }>(await send('GET', `/notes/${target.note.id}/links`))
    expect(targetLinks.backlinks[0]?.sourceTitle).toBe('Source')

    expect((await send('POST', `/notes/${source.note.id}/bookmarks`, { pageId: source.pages[0]!.id })).status).toBe(201)
    const bookmarks = await read<{ bookmarks: Array<{ pageId: string; pagePosition: number }> }>(await send('GET', `/notes/${source.note.id}/links`))
    expect(bookmarks.bookmarks[0]).toMatchObject({ pageId: source.pages[0]!.id, pagePosition: 0 })
    expect((await send('DELETE', `/notes/${source.note.id}/links/${link.id}`)).status).toBe(200)
    expect((await send('DELETE', `/notes/${source.note.id}/bookmarks/${source.pages[0]!.id}`)).status).toBe(200)
  })

  it('rejects cross-account targets and page bookmarks', async () => {
    const source = await createNote('Source')
    mocks.userId = BOB
    const target = await createNote('Target')
    mocks.userId = ALICE
    expect((await send('POST', `/notes/${source.note.id}/links`, { targetNoteId: target.note.id })).status).toBe(404)
    expect((await send('POST', `/notes/${source.note.id}/bookmarks`, { pageId: target.pages[0]!.id })).status).toBe(400)
  })
})
