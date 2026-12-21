/**
 * `/api/cloudflare/workers` — Workers and Pages, their settings, deployments and batch operations.
 *
 * Every account-addressed route starts by loading the row under the reader's own id, so an account
 * that belongs to somebody else is a 404 rather than a request made with their credential. Names that
 * end up in upstream paths are validated here before a URL is built.
 *
 * Static addresses (`/summary`, `/usage`, `/batch-deploy`, `/batch-deploy-pages`, `/env-sync/*`) are
 * registered before the `/:accountId` arm. Hono answers in registration order, and a `summary`
 * swallowed as an account id would make the screen's first request a 404.
 */
import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { assertNotDemo, type LoadedAccount } from '../../cloudflare/accounts'
import { createAuditLog } from '../../cloudflare/audit'
import { CloudflareApiError, cfFetch, cfFetchRaw, upstreamApiError } from '../../cloudflare/cf-api'
import { assertCronExpression, assertHostname, assertRoutePattern, assertSafeId, assertSecretName, assertWorkerName, errorText, extractWorkerSource, listWorkers, loadWorkerAccount, scriptPath, workerSummary, workersUsage } from '../../cloudflare/workers'
import { readWorkerMetrics } from '../../cloudflare/worker-metrics'
import { deployPagesProject, executeEnvSync, fetchScriptFromUrl, parseDeployBindings, parseDeployTargets, parseDeployVars, previewEnvSync } from '../../cloudflare/deploy'
import { MAX_DELETE_IDS, MAX_UPLOAD_BYTES, asArray, asRecord, audited, batchSummary, configBindings, configVars, formFile, formText, jsonField, loadSyncAccounts, pagesTarget, parseDeploymentVersions, parseSecretValues, parseSettingsPatch, parseSyncKeys, parseSyncSource, parseSyncTargets, readBody, readPagesProject, readWorkerDeployments, readWorkerSettings, readWorkerVersions, requiredText, resolveTargets, resourceAccount, runLimited, textOf, workerTarget } from './workers-support'
import type { DeployOutcomeRow } from './workers-support'
export const workersRouter = new Hono<AppBindings>()

// ---------------------------------------------------------------------------------------------
// Static addresses. They must be registered before any `/:accountId` arm.
// ---------------------------------------------------------------------------------------------

workersRouter.get('/', async (c) => {
  const accountId = c.req.query('accountId')?.trim() || null
  return c.json(await listWorkers(c.env, c.get('userId'), accountId))
})

workersRouter.get('/summary', async (c) => {
  return c.json(await workerSummary(c.env, c.get('userId')))
})

workersRouter.get('/usage', async (c) => {
  return c.json(await workersUsage(c.env, c.get('userId')))
})

workersRouter.post('/batch-deploy', async (c) => {
  const form = await c.req.parseBody()
  const targets = parseDeployTargets(jsonField(form, 'targets'))
  const vars = parseDeployVars(jsonField(form, 'vars'))
  const bindings = parseDeployBindings(jsonField(form, 'bindings'))
  const isRedeploy = formText(form, 'isRedeploy') === 'true'
  const mainModule = formText(form, 'mainModule').trim() || undefined
  const compatibilityDate = formText(form, 'compatibilityDate').trim() || undefined

  let script: Uint8Array | undefined
  let zip: Uint8Array | undefined
  const file = formFile(form, 'script')
  if (file) {
    if (file.size > MAX_UPLOAD_BYTES) throw ApiError.tooLarge('The script is larger than 10 MB')
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (/\.zip$/i.test(file.name)) zip = bytes
    else script = bytes
  } else {
    const url = formText(form, 'url').trim()
    if (url) script = await fetchScriptFromUrl(url)
    else if (!isRedeploy) throw ApiError.badRequest('A script file or a script URL is required')
  }

  const results = await resolveTargets(
    c,
    targets,
    vars,
    bindings,
    script,
    zip,
    mainModule,
    compatibilityDate,
    isRedeploy,
  )
  return c.json(batchSummary(results))
})

workersRouter.post('/batch-deploy-pages', async (c) => {
  const form = await c.req.parseBody()
  const targets = parseDeployTargets(jsonField(form, 'targets'))
  const vars = parseDeployVars(jsonField(form, 'vars'))
  const bindings = parseDeployBindings(jsonField(form, 'bindings'))
  const file = formFile(form, 'zipFile')
  if (!file) throw ApiError.badRequest('zipFile is required')
  if (file.size > MAX_UPLOAD_BYTES) throw ApiError.tooLarge('The archive is larger than 10 MB')
  const zip = new Uint8Array(await file.arrayBuffer())

  const results = await runLimited(targets, 3, async (target): Promise<DeployOutcomeRow> => {
    let account: LoadedAccount | null = null
    try {
      account = await loadWorkerAccount(c.env, c.get('userId'), target.accountId)
      await assertNotDemo(c.env, c.get('userId'), account.row.id)
      const outcome = await deployPagesProject({
        account,
        name: target.workerName,
        zip,
        vars,
        bindings,
      })
      await createAuditLog(
        c.env,
        c.get('userId'),
        account.row.id,
        'deploy_pages',
        target.workerName,
        outcome.url ?? null,
        'success',
      )
      return {
        accountId: target.accountId,
        workerName: target.workerName,
        success: true,
        ...(outcome.url ? { url: outcome.url } : {}),
      }
    } catch (error) {
      await createAuditLog(
        c.env,
        c.get('userId'),
        account?.row.id ?? null,
        'deploy_pages',
        target.workerName,
        errorText(error),
        'error',
      )
      return {
        accountId: target.accountId,
        workerName: target.workerName,
        success: false,
        error: errorText(error),
      }
    }
  })
  return c.json(batchSummary(results))
})

workersRouter.post('/env-sync/preview', async (c) => {
  const body = await readBody(c)
  const source = parseSyncSource(body.source)
  const targets = parseSyncTargets(body.targets)
  const loaded = await loadSyncAccounts(c, source, targets)
  return c.json(await previewEnvSync(loaded.sourceAccount, source.workerName, loaded.targets))
})

workersRouter.post('/env-sync/execute', async (c) => {
  const body = await readBody(c)
  const source = parseSyncSource(body.source)
  const targets = parseSyncTargets(body.targets)
  const keys = parseSyncKeys(body.keys)
  const secretValues = parseSecretValues(body.secretValues)
  const loaded = await loadSyncAccounts(c, source, targets)
  for (const target of loaded.targets) {
    await assertNotDemo(c.env, c.get('userId'), target.account.row.id)
  }
  const results = await executeEnvSync(
    loaded.sourceAccount,
    source.workerName,
    loaded.targets,
    keys,
    secretValues,
  )
  for (const result of results) {
    await createAuditLog(
      c.env,
      c.get('userId'),
      result.accountId,
      'env_sync',
      `${source.workerName} -> ${result.workerName}`,
      result.success ? `keys=${result.applied.join(',')}` : errorText(result.error),
      result.success ? 'success' : 'error',
    )
  }
  return c.json(results)
})

// ---------------------------------------------------------------------------------------------
// Worker detail and settings.
// ---------------------------------------------------------------------------------------------

workersRouter.get('/:accountId/workers/:name', async (c) => {
  const { account, name } = await workerTarget(c)
  const body = await cfFetch<{ result?: Record<string, unknown> | unknown[] }>(account.auth, scriptPath(account, name))
  return c.json(body.result ?? null)
})

workersRouter.delete('/:accountId/workers/:name', async (c) => {
  const { account, name } = await workerTarget(c)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  await audited(c, account, 'delete_worker', name, async () => {
    await cfFetch(account.auth, scriptPath(account, name), { method: 'DELETE' })
  })
  return c.json({ success: true })
})

workersRouter.get('/:accountId/workers/:name/metrics', async (c) => {
  const { account, name } = await workerTarget(c)
  const raw = Number(c.req.query('days') ?? 7)
  if (!Number.isInteger(raw) || raw < 1 || raw > 30) {
    throw ApiError.badRequest('days must be a whole number between 1 and 30')
  }
  const cfAccountId = account.row.cf_account_id ?? ''
  return c.json(await readWorkerMetrics(account.auth, cfAccountId, name, raw))
})

/**
 * A live tail: create Cloudflare's tail session, open the upstream WebSocket from this Worker and
 * bridge it to the browser's socket.
 *
 * The upstream is fetched as an HTTP upgrade (not a `wss://` URL), which is how the Worker runtime
 * connects to a WebSocket server. The tail URL already carries Cloudflare's one-time token; the
 * reader's own credential is only used to create and delete the session.
 */
workersRouter.get('/:accountId/workers/:name/tail', async (c) => {
  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') {
    throw ApiError.badRequest('This endpoint accepts only WebSocket upgrade requests.')
  }
  const origin = c.req.header('Origin')
  if (origin && origin !== new URL(c.req.url).origin) {
    throw ApiError.forbidden('The tail connection origin is not trusted')
  }
  const { account, name } = await workerTarget(c)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)

  const session = await cfFetch<{ result?: { id?: string; url?: string } }>(
    account.auth,
    `${scriptPath(account, name)}/tails`,
    { method: 'POST', body: {} },
  )
  const tailId = session.result?.id ?? ''
  const tailUrl = session.result?.url ?? ''
  if (!tailUrl) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare did not return a tail URL')

  const target = new URL(tailUrl)
  target.protocol = target.protocol === 'wss:' ? 'https:' : 'http:'
  const upstreamResponse = await fetch(target.toString(), { headers: { Upgrade: 'websocket' } })
  const upstream = upstreamResponse.webSocket
  if (!upstream) {
    throw new ApiError(502, 'cloudflare_upstream', `Cloudflare refused the tail socket (HTTP ${upstreamResponse.status})`)
  }
  upstream.accept()

  const pair = new WebSocketPair()
  const [client, server] = [pair[0], pair[1]]
  server.accept()
  let closed = false
  const finish = async (): Promise<void> => {
    if (closed) return
    closed = true
    try { server.close(1000, 'tail closed') } catch { /* already closed */ }
    try { upstream.close(1000, 'tail closed') } catch { /* already closed */ }
    if (tailId) {
      await cfFetch(account.auth, `${scriptPath(account, name)}/tails/${encodeURIComponent(tailId)}`, {
        method: 'DELETE',
      }).catch((error: unknown) => {
        console.warn('[inkstone] Tail session cleanup failed:', errorText(error))
      })
    }
  }

  upstream.addEventListener('message', (event) => {
    if (typeof event.data !== 'string') return
    try { server.send(event.data) } catch { void finish() }
  })
  upstream.addEventListener('close', () => { void finish() })
  upstream.addEventListener('error', () => { void finish() })
  server.addEventListener('close', () => { void finish() })
  server.addEventListener('message', () => { /* the tail stream is read-only */ })

  return new Response(null, { status: 101, webSocket: client })
})

workersRouter.get('/:accountId/workers/:name/deployments', async (c) => {
  const { account, name } = await workerTarget(c)
  return c.json(await readWorkerDeployments(account, name))
})

workersRouter.get('/:accountId/workers/:name/versions', async (c) => {
  const { account, name } = await workerTarget(c)
  return c.json(await readWorkerVersions(account, name))
})

workersRouter.delete('/:accountId/workers/:name/deployments/:deploymentId', async (c) => {
  const { account, name } = await workerTarget(c)
  const deploymentId = assertSafeId(c.req.param('deploymentId') ?? '', 'deployment id')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const result = await audited(c, account, 'workers.deployment.delete', `${name}/${deploymentId}`, async () => {
    await cfFetch(
      account.auth,
      `${scriptPath(account, name)}/deployments/${encodeURIComponent(deploymentId)}`,
      { method: 'DELETE' },
    )
    return { deleted: true }
  })
  return c.json(result)
})

workersRouter.post('/:accountId/workers/:name/deployments', async (c) => {
  const { account, name } = await workerTarget(c)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const body = await readBody(c)
  const versions = parseDeploymentVersions(body.versions)
  const message = textOf(body.message).trim().slice(0, 1000)
  const userId = c.get('userId')
  try {
    const result = await cfFetch<{ result?: Record<string, unknown> }>(
      account.auth,
      `${scriptPath(account, name)}/deployments`,
      {
        method: 'POST',
        body: {
          strategy: 'percentage',
          versions,
          ...(message ? { annotations: { 'workers/message': message } } : {}),
        },
      },
    )
    await createAuditLog(c.env, userId, account.row.id, 'workers.deployment.create', name,
      JSON.stringify({ versions, message }), 'success')
    return c.json(result.result ?? {}, 201)
  } catch (error) {
    await createAuditLog(c.env, userId, account.row.id, 'workers.deployment.create', name,
      errorText(error), 'error')
    throw error
  }
})

workersRouter.get('/:accountId/workers/:name/schedules', async (c) => {
  const { account, name } = await workerTarget(c)
  const body = await cfFetch<{ result?: Record<string, unknown> | unknown[] }>(account.auth, `${scriptPath(account, name)}/schedules`)
  return c.json(body.result ?? { schedules: [] })
})

workersRouter.get('/:accountId/workers/:name/logs', async (c) => {
  const { account, name } = await workerTarget(c)
  const body = await cfFetch<{ result?: Record<string, unknown> | unknown[] }>(account.auth, `${scriptPath(account, name)}/tails`)
  return c.json(body.result ?? null)
})

workersRouter.put('/:accountId/workers/:name/schedules', async (c) => {
  const { account, name } = await workerTarget(c)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const body = await readBody(c)
  if (!Array.isArray(body.crons)) throw ApiError.badRequest('crons must be an array')
  if (body.crons.length > 20) throw ApiError.badRequest('At most 20 cron expressions can be saved')
  const crons = body.crons.map((cron) => assertCronExpression(textOf(cron)))
  const result = await audited(c, account, 'update_schedules', name, async () => {
    const answer = await cfFetch<{ result?: Record<string, unknown> | unknown[] }>(account.auth, `${scriptPath(account, name)}/schedules`, {
      method: 'PUT',
      body: crons.map((cron) => ({ cron })),
    })
    return answer.result ?? answer
  })
  return c.json(result)
})

workersRouter.get('/:accountId/workers/:name/secrets', async (c) => {
  const { account, name } = await workerTarget(c)
  const body = await cfFetch<{ result?: unknown[] }>(account.auth, `${scriptPath(account, name)}/secrets`)
  return c.json(body.result ?? [])
})

workersRouter.put('/:accountId/workers/:name/secrets', async (c) => {
  const { account, name } = await workerTarget(c)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const body = await readBody(c)
  const secretName = assertSecretName(requiredText(body, 'name'))
  const type = textOf(body.type)
  if (type !== 'secret_text' && type !== 'plain_text' && type !== 'key_base64') {
    throw ApiError.badRequest('Invalid secret type')
  }
  const value = type === 'key_base64' ? textOf(body.key_base64) : textOf(body.text)
  if (!value) throw ApiError.badRequest('A secret value is required')
  const result = await audited(c, account, 'update_secret', `${name}/${secretName}`, async () => {
    const answer = await cfFetch<{ result?: Record<string, unknown> | unknown[] }>(account.auth, `${scriptPath(account, name)}/secrets`, {
      method: 'PUT',
      body: {
        name: secretName,
        type,
        ...(type === 'key_base64' ? { key_base64: value } : { text: value }),
      },
    })
    return answer.result ?? answer
  }, `type=${type}`)
  return c.json(result)
})

workersRouter.delete('/:accountId/workers/:name/secrets/:secretName', async (c) => {
  const { account, name } = await workerTarget(c)
  const secretName = assertSecretName(c.req.param('secretName'))
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  await audited(c, account, 'delete_secret', `${name}/${secretName}`, async () => {
    await cfFetch(
      account.auth,
      `${scriptPath(account, name)}/secrets/${encodeURIComponent(secretName)}`,
      { method: 'DELETE' },
    )
  })
  return c.json({ success: true })
})

workersRouter.patch('/:accountId/workers/:name/secrets-bulk', async (c) => {
  const { account, name } = await workerTarget(c)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const body = await readBody(c)
  const set = asRecord(body.set)
  const remove = Array.isArray(body.delete) ? body.delete : []
  const secrets: Record<string, unknown> = {}
  for (const [rawName, rawValue] of Object.entries(set)) {
    const secretName = assertSecretName(rawName)
    const value = textOf(rawValue)
    if (!value) throw ApiError.badRequest(`Secret ${secretName} needs a value`)
    if (value.length > 4096) throw ApiError.badRequest(`Secret ${secretName} is too long`)
    secrets[secretName] = { name: secretName, type: 'secret_text', text: value }
  }
  for (const rawName of remove) {
    const secretName = assertSecretName(textOf(rawName))
    secrets[secretName] = null
  }
  if (Object.keys(secrets).length === 0) throw ApiError.badRequest('No secret changes were supplied')
  if (Object.keys(secrets).length > 50) throw ApiError.badRequest('At most 50 secret changes are allowed at once')
  const result = await audited(c, account, 'bulk_update_secrets', name, async () => {
    const answer = await cfFetch<{ result?: Record<string, unknown> }>(
      account.auth,
      `${scriptPath(account, name)}/secrets-bulk`,
      { method: 'PATCH', body: { secrets } },
    )
    return answer.result ?? { saved: true }
  }, `set=${Object.keys(set).length} delete=${remove.length}`)
  return c.json(result)
})

workersRouter.get('/:accountId/workers/:name/domains', async (c) => {
  const { account, name } = await workerTarget(c)
  const cfId = account.row.cf_account_id ?? ''
  const body = await cfFetch<{ result?: unknown[] }>(
    account.auth,
    `/accounts/${encodeURIComponent(cfId)}/workers/domains?service=${encodeURIComponent(name)}`,
  )
  return c.json(body.result ?? [])
})

workersRouter.post('/:accountId/workers/:name/domains', async (c) => {
  const { account, name } = await workerTarget(c)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const body = await readBody(c)
  const hostname = assertHostname(requiredText(body, 'hostname'))
  const environment = textOf(body.environment) || 'production'
  if (environment !== 'production' && environment !== 'staging') {
    throw ApiError.badRequest('environment must be production or staging')
  }
  const cfId = account.row.cf_account_id ?? ''
  const result = await audited(c, account, 'create_worker_domain', `${name}/${hostname}`, async () => {
    const answer = await cfFetch<{ result?: Record<string, unknown> | unknown[] }>(
      account.auth,
      `/accounts/${encodeURIComponent(cfId)}/workers/domains`,
      { method: 'PUT', body: { hostname, service: name, environment } },
    )
    return answer.result ?? answer
  })
  return c.json(result, 201)
})

workersRouter.delete('/:accountId/workers/:name/domains/:domainId', async (c) => {
  const { account, name } = await workerTarget(c)
  const domainId = assertSafeId(c.req.param('domainId'), 'domain id')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const cfId = account.row.cf_account_id ?? ''
  await audited(c, account, 'delete_worker_domain', `${name}/${domainId}`, async () => {
    await cfFetch(
      account.auth,
      `/accounts/${encodeURIComponent(cfId)}/workers/domains/${encodeURIComponent(domainId)}`,
      { method: 'DELETE' },
    )
  })
  return c.json({ success: true })
})

workersRouter.get('/:accountId/workers/:name/subdomain', async (c) => {
  const { account, name } = await workerTarget(c)
  const cfId = account.row.cf_account_id ?? ''
  const body = await cfFetch<{ result?: Record<string, unknown> }>(account.auth, `${scriptPath(account, name)}/subdomain`)
  const scriptSubdomain = asRecord(body.result)
  let accountSubdomain = ''
  try {
    const answer = await cfFetch<{ result?: { subdomain?: string } }>(
      account.auth,
      `/accounts/${encodeURIComponent(cfId)}/workers/subdomain`,
    )
    accountSubdomain = textOf(answer.result?.subdomain)
  } catch (error) {
    console.warn('[inkstone] Workers account subdomain lookup failed:', errorText(error))
  }
  const enabled = scriptSubdomain.enabled === true
  return c.json({
    ...scriptSubdomain,
    accountSubdomain,
    url: enabled && accountSubdomain ? `https://${name}.${accountSubdomain}.workers.dev` : '',
  })
})

workersRouter.put('/:accountId/workers/:name/subdomain', async (c) => {
  const { account, name } = await workerTarget(c)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const body = await readBody(c)
  if (typeof body.enabled !== 'boolean') throw ApiError.badRequest('enabled must be a boolean')
  const result = await audited(c, account, 'update_subdomain', name, async () => {
    const answer = await cfFetch<{ result?: Record<string, unknown> | unknown[] }>(account.auth, `${scriptPath(account, name)}/subdomain`, {
      method: 'POST',
      body: { enabled: body.enabled },
    })
    return answer.result ?? answer
  }, `enabled=${body.enabled}`)
  return c.json(result)
})

workersRouter.get('/:accountId/workers/:name/settings', async (c) => {
  const { account, name } = await workerTarget(c)
  return c.json(await readWorkerSettings(account, name))
})

workersRouter.patch('/:accountId/workers/:name/settings', async (c) => {
  const { account, name } = await workerTarget(c)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const patch = parseSettingsPatch(await readBody(c))
  const result = await audited(c, account, 'update_worker_settings', name, async () => {
    const answer = await cfFetch<{ result?: Record<string, unknown> | unknown[] }>(account.auth, `${scriptPath(account, name)}/settings`, {
      method: 'PATCH',
      body: patch,
    })
    return answer.result ?? answer
  }, `keys=${Object.keys(patch).join(',')}`)
  return c.json(result)
})

workersRouter.get('/:accountId/workers/:name/content', async (c) => {
  const { account, name } = await workerTarget(c)
  const response = await cfFetchRaw(account.auth, scriptPath(account, name), {
    headers: { Accept: '*/*' },
  })
  if (!response.ok) {
    throw upstreamApiError(new CloudflareApiError({ status: response.status, body: await response.text() }))
  }
  const contentType = response.headers.get('content-type') ?? ''
  const buffer = await response.arrayBuffer()
  if (!/multipart\/form-data/i.test(contentType)) {
    return c.json(new TextDecoder().decode(buffer))
  }
  const source = extractWorkerSource(buffer, contentType)
  return c.json(source ?? 'No Worker entry module (worker.js / index.js) was found')
})

workersRouter.get('/:accountId/workers/:name/config', async (c) => {
  const { account, name } = await workerTarget(c)
  const [settings, deployments] = await Promise.all([
    readWorkerSettings(account, name),
    readWorkerDeployments(account, name),
  ])
  return c.json({
    settings,
    deployments,
    vars: configVars(settings),
    bindings: configBindings(settings),
  })
})

workersRouter.get('/:accountId/workers/:name/routes', async (c) => {
  const { account } = await workerTarget(c)
  const zoneId = assertSafeId(c.req.query('zone_id')?.trim() ?? '', 'zone id')
  const body = await cfFetch<{ result?: unknown[] }>(
    account.auth,
    `/zones/${encodeURIComponent(zoneId)}/workers/routes`,
  )
  return c.json(body.result ?? [])
})

workersRouter.post('/:accountId/workers/:name/routes', async (c) => {
  const { account, name } = await workerTarget(c)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const body = await readBody(c)
  const zoneId = assertSafeId(requiredText(body, 'zone_id'), 'zone id')
  const pattern = assertRoutePattern(requiredText(body, 'pattern'))
  const script = textOf(body.script).trim() || name
  assertWorkerName(script)
  const result = await audited(c, account, 'create_worker_route', `${name}/${pattern}`, async () => {
    const answer = await cfFetch<{ result?: Record<string, unknown> | unknown[] }>(
      account.auth,
      `/zones/${encodeURIComponent(zoneId)}/workers/routes`,
      { method: 'POST', body: { pattern, script } },
    )
    return answer.result ?? answer
  }, `zone=${zoneId}`)
  return c.json(result, 201)
})

workersRouter.delete('/:accountId/workers/:name/routes/:routeId', async (c) => {
  const { account, name } = await workerTarget(c)
  const routeId = assertSafeId(c.req.param('routeId'), 'route id')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const zoneId = assertSafeId(c.req.query('zone_id')?.trim() ?? '', 'zone id')
  await audited(c, account, 'delete_worker_route', `${name}/${routeId}`, async () => {
    await cfFetch(
      account.auth,
      `/zones/${encodeURIComponent(zoneId)}/workers/routes/${encodeURIComponent(routeId)}`,
      { method: 'DELETE' },
    )
  }, `zone=${zoneId}`)
  return c.json({ success: true })
})

// ---------------------------------------------------------------------------------------------
// Resources used by the deploy dialog.
// ---------------------------------------------------------------------------------------------

workersRouter.get('/:accountId/resources/kv', async (c) => {
  const account = await resourceAccount(c)
  const cfId = account.row.cf_account_id ?? ''
  const body = await cfFetch<{ result?: unknown[] }>(
    account.auth,
    `/accounts/${encodeURIComponent(cfId)}/storage/kv/namespaces`,
  )
  return c.json(body.result ?? [])
})

workersRouter.get('/:accountId/resources/d1', async (c) => {
  const account = await resourceAccount(c)
  const cfId = account.row.cf_account_id ?? ''
  const body = await cfFetch<{ result?: unknown[] }>(
    account.auth,
    `/accounts/${encodeURIComponent(cfId)}/d1/database`,
  )
  return c.json(body.result ?? [])
})

workersRouter.get('/:accountId/resources/r2', async (c) => {
  const account = await resourceAccount(c)
  const cfId = account.row.cf_account_id ?? ''
  try {
    const body = await cfFetch<{ result?: { buckets?: unknown[] } }>(
      account.auth,
      `/accounts/${encodeURIComponent(cfId)}/r2/buckets`,
    )
    return c.json({ buckets: body.result?.buckets ?? [], r2_not_enabled: false })
  } catch (error) {
    if (/10042|enable R2|Please enable R2/i.test(errorText(error))) {
      return c.json({ buckets: [], r2_not_enabled: true })
    }
    throw error
  }
})

workersRouter.get('/:accountId/resources/zones', async (c) => {
  const account = await resourceAccount(c)
  const cfId = account.row.cf_account_id ?? ''
  const zones = await cfFetchAllJson(account, `/zones`, 100)
  return c.json(zones.filter((zone) => asRecord(zone.account).id === cfId))
})

async function cfFetchAllJson(account: LoadedAccount, path: string, perPage: number): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = []
  for (let page = 1; page <= 20; page++) {
    const separator = path.includes('?') ? '&' : '?'
    const body = await cfFetch<{ result?: unknown[]; result_info?: { total_pages?: number } }>(
      account.auth,
      `${path}${separator}page=${page}&per_page=${perPage}`,
    )
    const items = asArray(body.result).map((item) => asRecord(item))
    out.push(...items)
    if (items.length === 0 || page >= (body.result_info?.total_pages ?? 1)) break
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Pages.
// ---------------------------------------------------------------------------------------------

workersRouter.get('/:accountId/pages/:name/project', async (c) => {
  const { account, name } = await pagesTarget(c)
  return c.json(await readPagesProject(account, name))
})

workersRouter.patch('/:accountId/pages/:name/project', async (c) => {
  const { account, name } = await pagesTarget(c)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const body = await readBody(c)
  const patch: Record<string, unknown> = {}
  for (const key of ['deployment_configs', 'production_branch', 'build_config', 'source']) {
    if (body[key] === undefined) continue
    patch[key] = body[key]
  }
  if (Object.keys(patch).length === 0) throw ApiError.badRequest('No project fields were supplied')
  if (patch.deployment_configs !== undefined && Object.keys(asRecord(patch.deployment_configs)).length === 0) {
    throw ApiError.badRequest('deployment_configs is required')
  }
  const result = await audited(c, account, 'update_pages_project', name, async () => {
    const cfId = account.row.cf_account_id ?? ''
    const answer = await cfFetch<{ result?: Record<string, unknown> | unknown[] }>(
      account.auth,
      `/accounts/${encodeURIComponent(cfId)}/pages/projects/${encodeURIComponent(name)}`,
      { method: 'PATCH', body: patch },
    )
    return answer.result ?? answer
  })
  return c.json(result)
})

workersRouter.delete('/:accountId/pages/:name', async (c) => {
  const { account, name } = await pagesTarget(c)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  await audited(c, account, 'delete_pages_project', name, async () => {
    const cfId = account.row.cf_account_id ?? ''
    await cfFetch(
      account.auth,
      `/accounts/${encodeURIComponent(cfId)}/pages/projects/${encodeURIComponent(name)}`,
      { method: 'DELETE' },
    )
  })
  return c.json({ success: true })
})

workersRouter.get('/:accountId/pages/:name/domains', async (c) => {
  const { account, name } = await pagesTarget(c)
  const cfId = account.row.cf_account_id ?? ''
  const body = await cfFetch<{ result?: unknown[] }>(
    account.auth,
    `/accounts/${encodeURIComponent(cfId)}/pages/projects/${encodeURIComponent(name)}/domains`,
  )
  return c.json(body.result ?? [])
})

workersRouter.post('/:accountId/pages/:name/domains', async (c) => {
  const { account, name } = await pagesTarget(c)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const body = await readBody(c)
  const hostname = assertHostname(requiredText(body, 'hostname'))
  const result = await audited(c, account, 'create_pages_domain', `${name}/${hostname}`, async () => {
    const cfId = account.row.cf_account_id ?? ''
    const answer = await cfFetch<{ result?: Record<string, unknown> | unknown[] }>(
      account.auth,
      `/accounts/${encodeURIComponent(cfId)}/pages/projects/${encodeURIComponent(name)}/domains`,
      { method: 'POST', body: { name: hostname } },
    )
    return answer.result ?? answer
  })
  return c.json(result, 201)
})

workersRouter.delete('/:accountId/pages/:name/domains/:hostname', async (c) => {
  const { account, name } = await pagesTarget(c)
  const hostname = assertHostname(c.req.param('hostname'))
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  await audited(c, account, 'delete_pages_domain', `${name}/${hostname}`, async () => {
    const cfId = account.row.cf_account_id ?? ''
    await cfFetch(
      account.auth,
      `/accounts/${encodeURIComponent(cfId)}/pages/projects/${encodeURIComponent(name)}/domains/${encodeURIComponent(hostname)}`,
      { method: 'DELETE' },
    )
  })
  return c.json({ success: true })
})

workersRouter.get('/:accountId/pages/:name/deployments', async (c) => {
  const { account, name } = await pagesTarget(c)
  const cfId = account.row.cf_account_id ?? ''
  const body = await cfFetch<{ result?: Record<string, unknown> | unknown[] }>(
    account.auth,
    `/accounts/${encodeURIComponent(cfId)}/pages/projects/${encodeURIComponent(name)}/deployments`,
  )
  return c.json(body.result ?? [])
})

workersRouter.post('/:accountId/pages/:name/deployments', async (c) => {
  const { account, name } = await pagesTarget(c)
  const body = await readBody(c)
  const rawBranch = textOf(body.branch).trim()
  if (rawBranch && (!/^[A-Za-z0-9._/-]{1,255}$/.test(rawBranch) || rawBranch.includes('..'))) {
    throw ApiError.badRequest('Invalid branch name')
  }
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const cfId = account.row.cf_account_id ?? ''
  const result = await audited(c, account, 'create_pages_deployment', name, async () => {
    const answer = await cfFetch<{ result?: Record<string, unknown> | unknown[] }>(
      account.auth,
      `/accounts/${encodeURIComponent(cfId)}/pages/projects/${encodeURIComponent(name)}/deployments`,
      { method: 'POST', body: rawBranch ? { branch: rawBranch } : {} },
    )
    return answer.result ?? answer
  }, rawBranch ? `branch=${rawBranch}` : 'production branch')
  return c.json(result, 201)
})

workersRouter.get('/:accountId/pages/:name/deployments/:id/logs', async (c) => {
  const { account, name } = await pagesTarget(c)
  const deploymentId = assertSafeId(c.req.param('id') ?? '', 'deployment id')
  const cfId = account.row.cf_account_id ?? ''
  const body = await cfFetch<{
    result?: { data?: unknown[]; includes_container_logs?: boolean; total?: number }
  }>(
    account.auth,
    `/accounts/${encodeURIComponent(cfId)}/pages/projects/${encodeURIComponent(name)}/deployments/${encodeURIComponent(deploymentId)}/history/logs`,
  )
  const result = asRecord(body.result)
  return c.json({
    data: asArray(result.data).map((line) => {
      const row = asRecord(line)
      return { line: textOf(row.line), ts: textOf(row.ts) }
    }),
    total: typeof result.total === 'number' ? result.total : 0,
    includesContainerLogs: result.includes_container_logs === true,
  })
})

workersRouter.post('/:accountId/pages/:name/deployments/:id/retry', async (c) => {
  const { account, name } = await pagesTarget(c)
  const deploymentId = assertSafeId(c.req.param('id') ?? '', 'deployment id')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const cfId = account.row.cf_account_id ?? ''
  const result = await audited(c, account, 'retry_pages_deployment', `${name}/${deploymentId}`, async () => {
    const answer = await cfFetch<{ result?: Record<string, unknown> | unknown[] }>(
      account.auth,
      `/accounts/${encodeURIComponent(cfId)}/pages/projects/${encodeURIComponent(name)}/deployments/${encodeURIComponent(deploymentId)}/retry`,
      { method: 'POST', body: {} },
    )
    return answer.result ?? answer
  })
  return c.json(result)
})

workersRouter.post('/:accountId/pages/:name/deployments/:id/rollback', async (c) => {
  const { account, name } = await pagesTarget(c)
  const deploymentId = assertSafeId(c.req.param('id') ?? '', 'deployment id')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const cfId = account.row.cf_account_id ?? ''
  const result = await audited(c, account, 'rollback_pages_deployment', `${name}/${deploymentId}`, async () => {
    const answer = await cfFetch<{ result?: Record<string, unknown> | unknown[] }>(
      account.auth,
      `/accounts/${encodeURIComponent(cfId)}/pages/projects/${encodeURIComponent(name)}/deployments/${encodeURIComponent(deploymentId)}/rollback`,
      { method: 'POST', body: {} },
    )
    return answer.result ?? answer
  })
  return c.json(result)
})

workersRouter.delete('/:accountId/pages/:name/deployments', async (c) => {
  const { account, name } = await pagesTarget(c)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const body = await readBody(c)
  if (!Array.isArray(body.ids) || body.ids.length === 0) throw ApiError.badRequest('ids must be a non-empty array')
  if (body.ids.length > MAX_DELETE_IDS) throw ApiError.badRequest(`At most ${MAX_DELETE_IDS} deployments can be deleted at once`)
  const ids = body.ids.map((id) => assertSafeId(textOf(id), 'deployment id'))
  const cfId = account.row.cf_account_id ?? ''
  const results = await Promise.all(ids.map(async (id) => {
    try {
      await cfFetch(
        account.auth,
        `/accounts/${encodeURIComponent(cfId)}/pages/projects/${encodeURIComponent(name)}/deployments/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
      )
      return { id, success: true }
    } catch (error) {
      return { id, success: false, error: errorText(error) }
    }
  }))
  const succeeded = results.filter((result) => result.success).length
  await createAuditLog(
    c.env,
    c.get('userId'),
    account.row.id,
    'delete_pages_deployments',
    name,
    `deleted ${succeeded}/${ids.length}`,
    succeeded > 0 ? 'success' : 'error',
  )
  return c.json({ total: ids.length, succeeded, failed: ids.length - succeeded, results })
})

workersRouter.get('/:accountId/pages/:name/config', async (c) => {
  const { account, name } = await pagesTarget(c)
  return c.json(await readPagesProject(account, name))
})

workersRouter.put('/:accountId/pages/:name/bindings', async (c) => {
  const { account, name } = await pagesTarget(c)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const body = await readBody(c)
  const deploymentConfigs = asRecord(body.deployment_configs)
  if (!deploymentConfigs.production && !deploymentConfigs.preview) {
    throw ApiError.badRequest('deployment_configs is required')
  }
  const result = await audited(c, account, 'update_pages_bindings', name, async () => {
    const cfId = account.row.cf_account_id ?? ''
    const answer = await cfFetch<{ result?: Record<string, unknown> | unknown[] }>(
      account.auth,
      `/accounts/${encodeURIComponent(cfId)}/pages/projects/${encodeURIComponent(name)}`,
      { method: 'PATCH', body: { deployment_configs: deploymentConfigs } },
    )
    return answer.result ?? answer
  }, `sections=${Object.keys(deploymentConfigs).join(',')}`)
  return c.json(result)
})
