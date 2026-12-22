import type { Env } from '../env'
import { pruneOrphanIcons, retryNavIconDeletions } from './icon-store'
import { pruneOrphanNavArchiveObjects } from './archives'
import { runScheduledNavBackups } from './backup-scheduler'
import { runScheduledNavHealthChecks } from './health'

async function runStep(name: string, task: () => Promise<unknown>): Promise<void> {
  try {
    await task()
  } catch (error) {
    console.warn(`[inkstone] Navigation maintenance ${name} failed:`, error instanceof Error ? error.message : error)
  }
}

export async function runNavMaintenance(env: Env): Promise<void> {
  await runStep('unlock cleanup', () => env.DB.prepare('DELETE FROM nav_category_unlocks WHERE expires_at <= ?1').bind(Date.now()).run())
  await runStep('orphan icon cleanup', () => pruneOrphanIcons(env))
  await runStep('icon deletion retry', () => retryNavIconDeletions(env))
  await runStep('orphan archive cleanup', () => pruneOrphanNavArchiveObjects(env))
  await runStep('scheduled backup', () => runScheduledNavBackups(env))
  await runStep('scheduled health checks', () => runScheduledNavHealthChecks(env))
}
