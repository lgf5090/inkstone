/**
 * `/api/cloudflare/builds` — Workers Builds read and cancellation.
 *
 * Starts from the reader's account credential, proves nothing about a zone, and audits the one write
 * (cancelling a queued or running build).
 */
import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { assertNotDemo, loadAccount, type LoadedAccount } from '../../cloudflare/accounts'
import { createAuditLog } from '../../cloudflare/audit'
import {
  cancelWorkerBuild,
  listBuildWorkers,
  listWorkerBuilds,
  readBuildLogs,
} from '../../cloudflare/builds'

export const buildsRouter = new Hono<AppBindings>()

type AppContext = import('hono').Context<AppBindings>

function pathId(value: string, label: string): string {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw ApiError.badRequest(`Invalid ${label}`)
  return value
}

async function loadBuildAccount(c: AppContext): Promise<LoadedAccount> {
  const account = await loadAccount(c.env, c.get('userId'), c.req.param('accountId') ?? '')
  if (!account.row.cf_account_id) throw ApiError.badRequest('That account has no Cloudflare account id yet')
  return account
}

buildsRouter.get('/:accountId/workers', async (c) => {
  const account = await loadBuildAccount(c)
  return c.json({ workers: await listBuildWorkers(account.auth, account.row.cf_account_id ?? '') })
})

buildsRouter.get('/:accountId/workers/:tag/builds', async (c) => {
  const account = await loadBuildAccount(c)
  const tag = pathId(c.req.param('tag'), 'worker tag')
  return c.json({ builds: await listWorkerBuilds(account.auth, account.row.cf_account_id ?? '', tag) })
})

buildsRouter.get('/:accountId/builds/:buildUuid/logs', async (c) => {
  const account = await loadBuildAccount(c)
  const buildUuid = pathId(c.req.param('buildUuid'), 'build id')
  const cursor = (c.req.query('cursor') ?? '').trim()
  if (cursor && !/^[A-Za-z0-9_-]{1,512}$/.test(cursor)) throw ApiError.badRequest('Invalid log cursor')
  return c.json(await readBuildLogs(account.auth, account.row.cf_account_id ?? '', buildUuid, cursor))
})

buildsRouter.put('/:accountId/builds/:buildUuid/cancel', async (c) => {
  const account = await loadBuildAccount(c)
  const buildUuid = pathId(c.req.param('buildUuid'), 'build id')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const result = await cancelWorkerBuild(account.auth, account.row.cf_account_id ?? '', buildUuid)
  await createAuditLog(
    c.env,
    c.get('userId'),
    account.row.id,
    'cancel_worker_build',
    buildUuid,
    result.outcome || 'cancelled',
    'success',
  )
  return c.json(result)
})
