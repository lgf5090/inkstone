// @vitest-environment node
import { Hono } from 'hono'
import { describe, expect, it, vi } from 'vitest'
import type { Context } from 'hono'
import type { AppBindings } from '../src/worker/env'
import { projectWriteResponsePayload, projectWriteTargetIds, resolveProjectWriteTarget } from '../src/worker/project/write-target'
import { projectBoardCursorMiddleware } from '../src/worker/project/board-cursor-middleware'

function writeContext(method: string, path: string, rowBoard = 'b1'): Context<AppBindings> {
  const store = new Map<string, unknown>()
  const context = {
    req: { method, path },
    env: {
      DB: {
        prepare: (sql: string) => ({
          bind: () => ({
            first: async () => (sql.includes('project_cards') ? { board_id: rowBoard } : null),
          }),
        }),
      },
    },
    get: (key: string) => store.get(key),
    set: (key: string, value: unknown) => { store.set(key, value); return context },
    res: new Response(null),
  } as unknown as Context<AppBindings>
  return context
}

describe('project write target resolution', () => {
  it('maps board and child paths to the owning board and realtime entity', async () => {
    await expect(resolveProjectWriteTarget(writeContext('POST', '/api/project/boards/b1/cards'))).resolves.toEqual({
      boardId: 'b1', path: '/api/project/boards/b1/cards', targetId: 'b1', entity: 'card',
    })
    await expect(resolveProjectWriteTarget(writeContext('PATCH', '/api/project/cards/c1'))).resolves.toEqual({
      boardId: 'b1', path: '/api/project/cards/c1', targetId: 'c1', entity: 'card', cardId: 'c1',
    })
    await expect(resolveProjectWriteTarget(writeContext('POST', '/api/project/boards/b1/comments/c1'))).resolves.toMatchObject({ boardId: 'b1', entity: 'comment' })
  })

  it('skips reads, per-reader preferences and boardless routes', async () => {
    await expect(resolveProjectWriteTarget(writeContext('GET', '/api/project/boards/b1'))).resolves.toBeNull()
    await expect(resolveProjectWriteTarget(writeContext('PUT', '/api/project/boards/b1/default-view'))).resolves.toBeNull()
    await expect(resolveProjectWriteTarget(writeContext('POST', '/api/project/boards/import'))).resolves.toBeNull()
    await expect(resolveProjectWriteTarget(writeContext('POST', '/api/project/boards/b1/presence'))).resolves.toBeNull()
    await expect(resolveProjectWriteTarget(writeContext('POST', '/api/project/cards/c1/time/start'))).resolves.toBeNull()
    await expect(resolveProjectWriteTarget(writeContext('POST', '/api/project/cards/c1/time/stop'))).resolves.toBeNull()
  })

  it('reads and updates target ids from the cached JSON response', async () => {
    const c = writeContext('POST', '/api/project/cards/c1')
    c.res = new Response(JSON.stringify({ card: { id: 'c2', cardId: 'c3' } }), { headers: { 'Content-Type': 'application/json' } })
    const target = { boardId: 'b1', path: '/api/project/cards/c1', targetId: 'c1', entity: 'card' as const, cardId: 'c1' }
    await expect(projectWriteTargetIds(c, target)).resolves.toEqual({ targetId: 'c2', cardId: 'c3' })
    await expect(projectWriteResponsePayload(c)).resolves.toEqual({ card: { id: 'c2', cardId: 'c3' } })
  })

  it('runs the cursor middleware after a successful write and skips failed responses', async () => {
    const touched = vi.fn(async () => undefined)
    const app = new Hono<AppBindings>()
    app.use('*', projectBoardCursorMiddleware)
    app.post('/api/project/boards/b1/cards', (c) => c.json({ card: { id: 'c1' } }, 201))
    app.post('/api/project/boards/b1/fail', (c) => c.json({ error: 'no' }, 400))
    const env = { DB: { prepare: () => ({ bind: () => ({ run: touched }), run: touched }) } } as unknown as AppBindings['Bindings']
    const ok = await app.request('http://localhost/api/project/boards/b1/cards', { method: 'POST' }, env)
    expect(ok.status).toBe(201)
    expect(touched).toHaveBeenCalled()
    touched.mockClear()
    const failed = await app.request('http://localhost/api/project/boards/b1/fail', { method: 'POST' }, env)
    expect(failed.status).toBe(400)
    expect(touched).not.toHaveBeenCalled()
  })
})