// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NAV_SCHEMA_STATEMENTS } from '../src/worker/nav/schema'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'

const mocks = vi.hoisted(() => ({
  pruneOrphanIcons: vi.fn(),
  retryNavIconDeletions: vi.fn(),
  runScheduledNavBackups: vi.fn(),
  runScheduledNavHealthChecks: vi.fn(),
}))

vi.mock('../src/worker/nav/icon-store', () => ({
  pruneOrphanIcons: mocks.pruneOrphanIcons,
  retryNavIconDeletions: mocks.retryNavIconDeletions,
}))
vi.mock('../src/worker/nav/backup-scheduler', () => ({ runScheduledNavBackups: mocks.runScheduledNavBackups }))
vi.mock('../src/worker/nav/health', () => ({ runScheduledNavHealthChecks: mocks.runScheduledNavHealthChecks }))

import { runNavMaintenance } from '../src/worker/nav/cleanup'

let sqlite: DatabaseSync
let env: ReturnType<typeof testBindings>

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of NAV_SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = testBindings(makeD1(sqlite))
  mocks.pruneOrphanIcons.mockReset().mockResolvedValue(0)
  mocks.retryNavIconDeletions.mockReset().mockResolvedValue(0)
  mocks.runScheduledNavBackups.mockReset().mockResolvedValue(undefined)
  mocks.runScheduledNavHealthChecks.mockReset().mockResolvedValue(0)
})

afterEach(() => {
  vi.restoreAllMocks()
  sqlite.close()
})

describe('navigation maintenance isolation', () => {
  it('still retries icon deletions and runs backups when orphan cleanup fails', async () => {
    mocks.pruneOrphanIcons.mockRejectedValueOnce(new Error('cleanup failed'))
    await runNavMaintenance(env)
    expect(mocks.retryNavIconDeletions).toHaveBeenCalledOnce()
    expect(mocks.runScheduledNavBackups).toHaveBeenCalledOnce()
  })

  it('still runs every later step when unlock cleanup fails', async () => {
    vi.spyOn(env.DB, 'prepare').mockImplementation(() => { throw new Error('database failed') })
    await runNavMaintenance(env)
    expect(mocks.pruneOrphanIcons).toHaveBeenCalledOnce()
    expect(mocks.retryNavIconDeletions).toHaveBeenCalledOnce()
    expect(mocks.runScheduledNavBackups).toHaveBeenCalledOnce()
  })
})
