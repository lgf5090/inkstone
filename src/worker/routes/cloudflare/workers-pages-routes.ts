/** Pages project, domain and deployment routes for the Cloudflare Workers API. */
import type { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { assertNotDemo } from '../../cloudflare/accounts'
import { createAuditLog } from '../../cloudflare/audit'
import { cfFetch } from '../../cloudflare/cf-api'
import { assertHostname, assertSafeId, errorText } from '../../cloudflare/workers'
import { MAX_DELETE_IDS, asArray, asRecord, audited, pagesTarget, readBody, readPagesProject, requiredText, textOf } from './workers-support'

export function registerWorkersPagesRoutes(router: Hono<AppBindings>): void {
  router.get('/:accountId/pages/:name/project', async (c) => {
    const { account, name } = await pagesTarget(c)
    return c.json(await readPagesProject(account, name))
  })

  router.patch('/:accountId/pages/:name/project', async (c) => {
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

  router.delete('/:accountId/pages/:name', async (c) => {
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

  router.get('/:accountId/pages/:name/domains', async (c) => {
    const { account, name } = await pagesTarget(c)
    const cfId = account.row.cf_account_id ?? ''
    const body = await cfFetch<{ result?: unknown[] }>(
      account.auth,
      `/accounts/${encodeURIComponent(cfId)}/pages/projects/${encodeURIComponent(name)}/domains`,
    )
    return c.json(body.result ?? [])
  })

  router.post('/:accountId/pages/:name/domains', async (c) => {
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

  router.delete('/:accountId/pages/:name/domains/:hostname', async (c) => {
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

  router.get('/:accountId/pages/:name/deployments', async (c) => {
    const { account, name } = await pagesTarget(c)
    const cfId = account.row.cf_account_id ?? ''
    const body = await cfFetch<{ result?: Record<string, unknown> | unknown[] }>(
      account.auth,
      `/accounts/${encodeURIComponent(cfId)}/pages/projects/${encodeURIComponent(name)}/deployments`,
    )
    return c.json(body.result ?? [])
  })

  router.post('/:accountId/pages/:name/deployments', async (c) => {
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

  router.get('/:accountId/pages/:name/deployments/:id/logs', async (c) => {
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

  router.post('/:accountId/pages/:name/deployments/:id/retry', async (c) => {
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

  router.post('/:accountId/pages/:name/deployments/:id/rollback', async (c) => {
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

  router.delete('/:accountId/pages/:name/deployments', async (c) => {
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

  router.get('/:accountId/pages/:name/config', async (c) => {
    const { account, name } = await pagesTarget(c)
    return c.json(await readPagesProject(account, name))
  })

  router.put('/:accountId/pages/:name/bindings', async (c) => {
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
}
