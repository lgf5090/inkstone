import type { Hono } from 'hono'
import type { AppBindings } from '../env'
import { projectBoardToMarkdown } from '@shared/project/markdown'
import { ApiError } from '../lib/errors'
import { consumeAttemptBudget } from '../lib/throttle'
import { exportProjectAccountArchive } from './archive'
import { projectUserId, requireBoard } from './auth'
import { listBoardLinks, listProjectActivity } from './enhance'
import { readAllProjectBoardBundle } from './bundle'
import { searchProject } from './search'
import { topProjectBoards } from './insights'
import { projectStatistics } from './statistics'
import { listProjectMyTasks } from './my-tasks'
import { defaultWorkloadRange, readProjectWorkload } from './workload'
import { listProjectBoardPresence, touchProjectBoardPresence } from './presence'
import { projectExportFilename, store } from './routes-support'

export function registerProjectBoardOverviewRoutes(projectRoutes: Hono<AppBindings>): void {
projectRoutes.get('/boards', async (c) => {
  return c.json({ boards: await store(c).boards() })
})

projectRoutes.get('/my-tasks', async (c) => {
  return c.json({ tasks: await listProjectMyTasks(c.env.DB, projectUserId(c)) })
})

projectRoutes.get('/statistics', async (c) => {
  return c.json(await projectStatistics(c.env.DB, projectUserId(c)))
})

projectRoutes.get('/workload', async (c) => {
  const now = Date.now()
  const fallback = defaultWorkloadRange(now)
  const from = Number(c.req.query('from') ?? fallback.from)
  const to = Number(c.req.query('to') ?? fallback.to)
  try {
    return c.json(await readProjectWorkload(c.env.DB, projectUserId(c), from, to, now))
  } catch (error) {
    if (error instanceof Error && error.message === 'Invalid workload range') throw ApiError.badRequest(error.message)
    throw error
  }
})

projectRoutes.get('/search', async (c) => {
  const query = (c.req.query('q') ?? '').trim().slice(0, 200)
  if (!query) return c.json({ boards: [], cards: [] })
  return c.json(await searchProject(c.env.DB, projectUserId(c), query))
})

projectRoutes.get('/export', async (c) => {
  const userId = projectUserId(c)
  await consumeAttemptBudget(c.env.DB, [{ key: `project-export:${userId}`, maxAttempts: 10, windowMs: 60 * 60 * 1000 }])
  const archive = await exportProjectAccountArchive(c.env.DB, { r2: c.env.FILES, kv: c.env.FILES_KV }, userId)
  return new Response(archive.body, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="inkstone-project.zip"',
      'Content-Length': String(archive.size),
      'Cache-Control': 'private, no-store',
    },
  })
})

projectRoutes.get('/insights/top-boards', async (c) => {
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 10) || 10, 1), 50)
  const offset = Math.max(Number(c.req.query('offset') ?? 0) || 0, 0)
  return c.json(await topProjectBoards(c.env.DB, projectUserId(c), limit, offset))
})

/** The restore list: soft-deleted boards this account owns, which the live list deliberately hides. */
projectRoutes.get('/trash', async (c) => {
  return c.json({ boards: await store(c).deletedBoards() })
})

/** Archived boards this account owns: hidden from the live list, kept whole for restore. */
projectRoutes.get('/archived', async (c) => {
  return c.json({ boards: await store(c).archivedBoards() })
})

/** Soft-deleted cards on one board, for the same restore panel. */
projectRoutes.get('/boards/:id/trash', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'admin', { allowDeleted: true })
  const { results } = await c.env.DB
    .prepare('SELECT id, title, delete_at FROM project_cards WHERE board_id = ?1 AND delete_at != 0 ORDER BY delete_at DESC LIMIT 200')
    .bind(board.id).all<{ id: string, title: string, delete_at: number }>()
  return c.json({ cards: results.map((row) => ({ id: row.id, title: row.title, deleteAt: row.delete_at })) })
})

projectRoutes.get('/boards/:id/activity', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'viewer')
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 50) || 50, 1), 200)
  return c.json({ activity: await listProjectActivity(c.env.DB, board.id, limit) })
})

projectRoutes.post('/boards/:id/presence', async (c) => {
  const { board, userId } = await requireBoard(c, c.req.param('id'), 'viewer')
  const now = Date.now()
  await touchProjectBoardPresence(c.env.DB, board.id, userId, now)
  return c.json({ users: await listProjectBoardPresence(c.env.DB, board.id, now) }, 202)
})

projectRoutes.get('/boards/:id/links', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'viewer')
  return c.json({ links: await listBoardLinks(c.env.DB, board.id) })
})

projectRoutes.get('/boards/:id/markdown', async (c) => {
  const { board, role } = await requireBoard(c, c.req.param('id'), 'viewer')
  const bundle = await readAllProjectBoardBundle(c.env.DB, board, role, projectUserId(c))
  const markdown = projectBoardToMarkdown(bundle, c.req.query('groupById'))
  return new Response(markdown, {
    headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': `attachment; filename="${projectExportFilename(board.id, 'md')}"` },
  })
})
}