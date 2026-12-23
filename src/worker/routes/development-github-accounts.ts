import { Hono } from 'hono'

import { GithubAccountTokenSchema, GithubAppsCheckSchema, GithubDevicePollSchema, GithubMirrorListSchema, GithubMirrorProbeSchema, GithubPreferencesSchema, GithubTrackedAppInputSchema } from '@shared/development/github/schemas'
import type { GithubTrackedApp } from '@shared/development/github/types'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { addGithubAccount, deleteGithubAccount, effectiveGithubToken, listAccountViews } from '../development/github/accounts'
import { checkAppUpdates } from '../development/github/app-updates'
import { pollGithubDeviceFlow, startGithubDeviceFlow } from '../development/github/device-flow'
import { deleteApp, getGithubPreferences, listApps, recordAppCheck, saveGithubPreferences, upsertApp } from '../development/github/apps'
import { assertMirrorUrl, listMirrors, probeMirrors, replaceMirrors } from '../development/github/mirrors'
import { SMALL_BODY_LIMIT, accountPathId, appCheckBudget, githubNotFound, listBudget, parseBody, probeBudget, requireToken, slugId, userIdOf, writeBudget } from './development-github-support'

export function registerGithubAccountRoutes(app: Hono<AppBindings>): void {

app.get('/mirrors', async (c) => {
  const userId = userIdOf(c)
  await listBudget.spend(c.env, userId)
  const mirrors = await listMirrors(c.env.DB, userId)
  return c.json({ ok: true, data: { mirrors } })
})

app.put('/mirrors', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const body = await parseBody(c, GithubMirrorListSchema, SMALL_BODY_LIMIT)
  const saved = await replaceMirrors(c.env.DB, userId, body.mirrors)
  const mirrors = saved.length > 0 ? saved : await listMirrors(c.env.DB, userId)
  return c.json({ ok: true, data: { mirrors } })
})

app.post('/mirrors/probe', async (c) => {
  const userId = userIdOf(c)
  await probeBudget.spend(c.env, userId)
  const body = await parseBody(c, GithubMirrorProbeSchema, SMALL_BODY_LIMIT)
  for (const mirror of body.mirrors) {
    if (mirror.id !== 'github' || mirror.url.trim()) assertMirrorUrl(mirror.url)
  }
  const results = await probeMirrors(body.mirrors)
  return c.json({ ok: true, data: { results } })
})

app.get('/accounts', async (c) => {
  const userId = userIdOf(c)
  await listBudget.spend(c.env, userId)
  const accounts = await listAccountViews(c.env.DB, userId)
  return c.json({ ok: true, data: { accounts } })
})

app.post('/accounts', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const body = await parseBody(c, GithubAccountTokenSchema, SMALL_BODY_LIMIT)
  const account = await addGithubAccount(c.env, c.env.DB, userIdOf(c), body.token)
  return c.json({ ok: true, data: { account } })
})

app.post('/accounts/device/start', async (c) => {
  const userId = userIdOf(c)
  await writeBudget.spend(c.env, userId)
  const flow = await startGithubDeviceFlow(c.env)
  return c.json({ ok: true, data: { flow } })
})

app.post('/accounts/device/poll', async (c) => {
  const userId = userIdOf(c)
  await writeBudget.spend(c.env, userId)
  const body = await parseBody(c, GithubDevicePollSchema, SMALL_BODY_LIMIT)
  const result = await pollGithubDeviceFlow(c.env, body.deviceCode)
  if (result.pending) {
    return c.json({ ok: true, data: { pending: true, slowDown: result.slowDown === true } })
  }
  const account = await addGithubAccount(c.env, c.env.DB, userId, result.token ?? '')
  return c.json({ ok: true, data: { pending: false, account } })
})

app.delete('/accounts/:id', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const id = accountPathId(c)
  if (!(await deleteGithubAccount(c.env.DB, userId, id))) throw githubNotFound('GitHub account not found')
  return c.json({ ok: true, data: { ok: true } })
})
app.get('/apps', async (c) => {
  const userId = userIdOf(c)
  await listBudget.spend(c.env, userId)
  const apps = await listApps(c.env.DB, userId)
  return c.json({ ok: true, data: { apps } })
})

app.get('/apps/preferences', async (c) => {
  const userId = userIdOf(c)
  await listBudget.spend(c.env, userId)
  const preferences = await getGithubPreferences(c.env.DB, userId)
  return c.json({ ok: true, data: { preferences } })
})

app.put('/apps/preferences', async (c) => {
  const userId = userIdOf(c)
  await writeBudget.spend(c.env, userId)
  const body = await parseBody(c, GithubPreferencesSchema, SMALL_BODY_LIMIT)
  const preferences = await saveGithubPreferences(c.env.DB, userId, body)
  return c.json({ ok: true, data: { preferences } })
})

app.put('/apps/:id', async (c) => {
  const userId = userIdOf(c)
  await writeBudget.spend(c.env, userId)
  const id = slugId(c)
  const body = await parseBody(c, GithubTrackedAppInputSchema, SMALL_BODY_LIMIT)
  if (id !== `${body.repoId}-${body.platform}`) {
    throw ApiError.badRequest('A tracked app id must combine its repository id and platform')
  }
  const app = await upsertApp(c.env.DB, userId, {
    id,
    repoId: body.repoId,
    fullName: body.fullName,
    repoUrl: body.repoUrl,
    ownerAvatarUrl: body.ownerAvatarUrl,
    platform: body.platform,
    assetPattern: body.assetPattern,
    installedTag: body.installedTag,
    installedAt: body.installedAt,
    updateCheckEnabled: body.updateCheckEnabled,
    skippedTag: body.skippedTag,
  })
  return c.json({ ok: true, data: { app } })
})

app.delete('/apps/:id', async (c) => {
  const userId = userIdOf(c)
  await writeBudget.spend(c.env, userId)
  const id = slugId(c)
  if (!(await deleteApp(c.env.DB, userId, id))) throw githubNotFound('Tracked app not found')
  return c.json({ ok: true, data: { ok: true } })
})

app.post('/apps/check', async (c) => {
  const userId = userIdOf(c)
  await appCheckBudget.spend(c.env, userId)
  const body = await parseBody(c, GithubAppsCheckSchema, SMALL_BODY_LIMIT)
  const token = requireToken(
    await effectiveGithubToken(c.env, c.env.DB, userId),
    'Add a GitHub account before checking updates',
  )
  const tracked = await listApps(c.env.DB, userId)
  const byId = new Map(tracked.map((app) => [app.id, app]))
  const targets = body.ids.flatMap((id) => {
    const app = byId.get(id)
    return app ? [app] : []
  })
  if (targets.length === 0) throw githubNotFound('Tracked app not found')
  const outcomes = await checkAppUpdates(targets, token)
  const apps: GithubTrackedApp[] = []
  const failed: { id: string; message: string }[] = []
  for (const outcome of outcomes) {
    if (!outcome.patch) {
      failed.push({ id: outcome.id, message: outcome.error?.message ?? 'The update check failed' })
      continue
    }
    const updated = await recordAppCheck(c.env.DB, userId, outcome.id, outcome.patch)
    if (updated) apps.push(updated)
    else failed.push({ id: outcome.id, message: 'The tracked app disappeared while checking' })
  }
  return c.json({ ok: true, data: { apps, checked: apps.length, failed } })
})
}
