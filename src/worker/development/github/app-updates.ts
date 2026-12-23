import { GITHUB_DETAIL_TIMEOUT_MS } from '@shared/development/github/limits'
import { pickReleaseAsset } from '@shared/development/github/platforms'
import type { GithubTrackedApp } from '@shared/development/github/types'
import { ApiError } from '../../lib/errors'
import type { TrackedAppCheckPatch } from './apps'
import { githubJson } from './github-http'
import { normalizeLatestStableRelease } from './github-repos'

import type { Env } from '../../env'
import { effectiveGithubAccount } from './accounts'
import { listAppsForUser, recordAppCheck } from './apps'

const SCHEDULED_CHECK_INTERVAL_MS = 6 * 60 * 60_000
const SCHEDULED_MAX_APPS_PER_USER = 30
const SCHEDULED_MAX_USERS_PER_RUN = 50

export interface AppCheckOutcome {
  id: string
  patch: TrackedAppCheckPatch | null
  error: ApiError | null
}

async function checkOne(app: GithubTrackedApp, token: string | null): Promise<AppCheckOutcome> {
  const parts = app.fullName.split('/')
  if (parts.length !== 2) {
    return { id: app.id, patch: null, error: ApiError.badRequest('A tracked app needs a valid repository name') }
  }
  try {
    const { data } = await githubJson<unknown>(
      `/repos/${encodeURIComponent(parts[0]!)}/${encodeURIComponent(parts[1]!)}/releases/latest`,
      { token, timeoutMs: GITHUB_DETAIL_TIMEOUT_MS },
    )
    const release = normalizeLatestStableRelease([data])
    if (!release) {
      return { id: app.id, patch: null, error: new ApiError(404, 'github_not_found', 'This repository has no stable release') }
    }
    const asset = pickReleaseAsset(release.assets, app.platform, app.assetPattern)
    return {
      id: app.id,
      patch: {
        latestTag: release.tagName,
        latestAssetName: asset?.name ?? '',
        latestAssetUrl: asset?.downloadUrl ?? '',
        latestPublishedAt: release.publishedAt,
        checkedAt: Date.now(),
      },
      error: null,
    }
  } catch (error) {
    if (error instanceof ApiError) return { id: app.id, patch: null, error }
    return { id: app.id, patch: null, error: new ApiError(502, 'github_upstream', 'The update check failed') }
  }
}

export async function checkAppUpdates(
  apps: readonly GithubTrackedApp[],
  token: string | null,
  limit = 4,
): Promise<AppCheckOutcome[]> {
  const results = new Array<AppCheckOutcome>(apps.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, apps.length) }, async () => {
    while (cursor < apps.length) {
      const index = cursor
      cursor += 1
      results[index] = await checkOne(apps[index]!, token)
    }
  })
  await Promise.all(workers)
  return results
}

export async function runScheduledGithubAppChecks(env: Env, now = Date.now()): Promise<number> {
  const cutoff = now - SCHEDULED_CHECK_INTERVAL_MS
  const dueUsers = await env.DB
    .prepare(`SELECT DISTINCT a.user_id AS user_id
      FROM development_github_tracked_apps a
      LEFT JOIN development_github_preferences p ON p.user_id = a.user_id
      WHERE a.update_check_enabled = 1
        AND COALESCE(p.auto_check_enabled, 1) = 1
        AND a.checked_at < ?1
      ORDER BY a.user_id ASC
      LIMIT ?2`)
    .bind(cutoff, SCHEDULED_MAX_USERS_PER_RUN)
    .all<{ user_id: string }>()
  let checked = 0
  for (const row of dueUsers.results ?? []) {
    try {
      const account = await effectiveGithubAccount(env, env.DB, row.user_id)
      if (!account) continue
      const apps = await listAppsForUser(env.DB, row.user_id, cutoff, SCHEDULED_MAX_APPS_PER_USER)
      if (apps.length === 0) continue
      const outcomes = await checkAppUpdates(apps, account.token)
      for (const outcome of outcomes) {
        if (!outcome.patch) continue
        const updated = await recordAppCheck(env.DB, row.user_id, outcome.id, outcome.patch)
        if (updated) checked += 1
      }
    } catch (error) {
      console.warn('[inkstone] GitHub scheduled app check failed:', (error as Error).message)
    }
  }
  return checked
}
