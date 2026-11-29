// @vitest-environment jsdom
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import type { ExecutionContext } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useInknoteStore } from '../src/client/features/inknote/store'
import { inknoteApi } from '../src/client/features/inknote/api'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { inknoteRoutes } from '../src/worker/routes/inknote'
import { inknoteSettingsRoutes } from '../src/worker/routes/inknote-settings'
import { emptyPageContent, serializePageContent } from '../src/shared/inknote/parse'
import type { InknotePageContent } from '../src/shared/inknote/types'
import { makeD1 } from './doubles/d1-sqlite'

const USER_ID = 'user-history'
const app = new Hono<AppBindings>()
app.onError((err, c) => errorResponse(c, err))
app.use('*', async (c, next) => {
  c.set('userId', USER_ID)
  await next()
})
app.route('/api/inknote', inknoteRoutes)
app.route('/api/inknote', inknoteSettingsRoutes)

const ctx: ExecutionContext = { waitUntil() {}, passThroughOnException() {}, props: {} }
let sqlite: DatabaseSync
let db: D1Database
let failNextSave = false
let reenterOnSave = false
let applyingDuringSave: boolean | null = null

function textContent(text: string): InknotePageContent {
  return {
    ...emptyPageContent(),
    texts: [{
      id: 'text-1',
      x: 0.1,
      y: 0.1,
      w: 0.6,
      h: 0.2,
      text,
      fontSize: 26,
      color: '#1e293b',
      align: 'left',
      bold: false,
      italic: false,
      underline: false,
      hl: null,
      lh: 1.3,
      list: null,
    }],
  }
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
  failNextSave = false
  reenterOnSave = false
  applyingDuringSave = null
  localStorage.clear()
  useInknoteStore.setState({
    library: null,
    note: null,
    pages: [],
    activePageId: null,
    activePageIndex: 0,
    tabs: [],
    contentVersion: 0,
    saveState: 'idle',
    saveError: null,
    conflicts: {},
    drafts: {},
    replaying: false,
    undoStack: [],
    redoStack: [],
    applyingHistory: false,
    loading: false,
    opening: false,
    error: null,
    unauthorized: false,
    settingsUpdatedAt: 0,
    initialized: false,
  })
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (init?.method === 'PUT' && url.includes('/pages/')) {
      if (failNextSave) {
        failNextSave = false
        return new Response(JSON.stringify({ error: { code: 'internal', message: 'save failed' } }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (reenterOnSave) {
        reenterOnSave = false
        applyingDuringSave = useInknoteStore.getState().applyingHistory
        await useInknoteStore.getState().undo()
      }
    }
    return await app.request(
      url,
      init,
      { DB: db } as unknown as AppBindings['Bindings'],
      ctx,
    )
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  sqlite.close()
})

async function editedNoteWithHistory(): Promise<{ noteId: string; pageId: string; edited: InknotePageContent }> {
  const store = useInknoteStore.getState()
  await store.bootstrap()
  expect(useInknoteStore.getState().library, useInknoteStore.getState().error ?? 'bootstrap failed').not.toBeNull()
  const noteId = await store.createNote(undefined, 'History integration')
  expect(noteId, useInknoteStore.getState().error ?? 'note creation failed').not.toBeNull()
  const pageId = useInknoteStore.getState().pages[0]!.id
  const edited = textContent('edited version')
  useInknoteStore.setState((state) => ({
    note: state.note ? { ...state.note, coverAssetId: 'cover-test' } : null,
  }))
  useInknoteStore.getState().replacePageContent(pageId, edited)
  expect(await useInknoteStore.getState().savePage(pageId)).toBe(true)
  useInknoteStore.getState().recordContentHistory(
    pageId,
    serializePageContent(emptyPageContent()),
    serializePageContent(edited),
    'edit',
  )
  return { noteId: noteId!, pageId, edited }
}

describe('inknote content history persistence', () => {
  it('titles an unnamed note using the browser locale', async () => {
    const localized = vi.spyOn(Date.prototype, 'toLocaleString').mockReturnValue('Local date title')
    try {
      await useInknoteStore.getState().bootstrap()
      const noteId = await useInknoteStore.getState().createNote()
      expect(noteId).not.toBeNull()
      expect(localized).toHaveBeenCalled()
      expect((await inknoteApi.note(noteId!, 'all')).note.title).toBe('Local date title')
    } finally {
      localized.mockRestore()
    }
  })

  it('saves undo and redo through the API and reloads the same content', async () => {
    const { noteId, pageId, edited } = await editedNoteWithHistory()
    expect(useInknoteStore.getState().pages[0]!.rev).toBe(2)

    reenterOnSave = true
    await useInknoteStore.getState().undo()

    expect(applyingDuringSave).toBe(true)
    expect(useInknoteStore.getState().applyingHistory).toBe(false)
    expect(useInknoteStore.getState().undoStack).toHaveLength(0)
    expect(useInknoteStore.getState().redoStack).toHaveLength(1)
    expect(useInknoteStore.getState().pages[0]!.content).toEqual(emptyPageContent())

    const undone = await inknoteApi.note(noteId, 'all')
    expect(undone.pages[0]!.rev).toBe(3)
    expect(undone.pages[0]!.content).toEqual(emptyPageContent())

    await useInknoteStore.getState().redo()

    expect(useInknoteStore.getState().applyingHistory).toBe(false)
    expect(useInknoteStore.getState().undoStack).toHaveLength(1)
    expect(useInknoteStore.getState().redoStack).toHaveLength(0)
    expect(useInknoteStore.getState().pages[0]!.rev).toBe(4)
    expect(useInknoteStore.getState().pages[0]!.content).toEqual(edited)

    const redone = await inknoteApi.note(noteId, 'all')
    expect(redone.pages[0]!.rev).toBe(4)
    expect(redone.pages[0]!.content).toEqual(edited)

    await useInknoteStore.getState().openNote(noteId)
    expect(useInknoteStore.getState().pages.find((page) => page.id === pageId)?.content).toEqual(edited)
  })

  it('discards a local draft and restores the last server content', async () => {
    const { noteId, pageId } = await editedNoteWithHistory()
    failNextSave = true
    useInknoteStore.getState().replacePageContent(pageId, textContent('discard me'))
    expect(await useInknoteStore.getState().savePage(pageId)).toBe(false)
    expect(useInknoteStore.getState().drafts[pageId]).toBeDefined()

    await expect(useInknoteStore.getState().discardDrafts()).resolves.toBe(true)

    const server = await inknoteApi.note(noteId, 'all')
    expect(server.pages[0]!.content.texts[0]!.text).toBe('edited version')
    expect(useInknoteStore.getState().pages[0]!.content).toEqual(server.pages[0]!.content)
    expect(useInknoteStore.getState().drafts).toEqual({})
    expect(localStorage.getItem(`inknote-draft:${noteId}:${pageId}`)).toBeNull()
  })

  it('keeps a failed history save dirty and retries it without moving the history stacks', async () => {
    const { noteId, pageId } = await editedNoteWithHistory()
    failNextSave = true

    await useInknoteStore.getState().undo()

    expect(useInknoteStore.getState().applyingHistory).toBe(false)
    expect(useInknoteStore.getState().undoStack).toHaveLength(1)
    expect(useInknoteStore.getState().redoStack).toHaveLength(0)
    expect(useInknoteStore.getState().saveState).toBe('error')
    expect(useInknoteStore.getState().saveError).toBeTruthy()
    expect(useInknoteStore.getState().pages[0]!.content).toEqual(emptyPageContent())

    const beforeRetry = await inknoteApi.note(noteId, 'all')
    expect(beforeRetry.pages[0]!.rev).toBe(2)
    expect(beforeRetry.pages[0]!.content.texts[0]!.text).toBe('edited version')

    await useInknoteStore.getState().saveAll()

    const afterRetry = await inknoteApi.note(noteId, 'all')
    expect(afterRetry.pages[0]!.rev).toBe(3)
    expect(afterRetry.pages[0]!.content).toEqual(emptyPageContent())
    expect(useInknoteStore.getState().saveState).toBe('saved')
  })
})
