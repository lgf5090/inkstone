/** Backup, restore, export, import, clear and statistics routes. */
import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { ImportDocumentSchema } from '@shared/tools/prompt-optimizer/schemas'
import { PROMPT_OPTIMIZER_LIMITS } from '@shared/tools/prompt-optimizer/types'
import { deleteBackup, exportText, readBackup } from '../../tools/prompt-optimizer/export'
import { deleteAsset } from '../../tools/prompt-optimizer/assets'
import { createBackupWithRetention, getStore, getUserId, readBudget, writeBudget } from '../tools-prompt-optimizer-support'

export const transferRoutes = new Hono<AppBindings>()

transferRoutes.get('/backups', async (c) => {
  readBudget(getUserId(c))
  return c.json({ data: await getStore(c).listBackups() })
})

transferRoutes.post('/backups', async (c) => {
  writeBudget(getUserId(c))
  return c.json({ data: await createBackupWithRetention({ env: c.env, store: getStore(c), userId: getUserId(c), kind: 'manual' }) }, 201)
})

transferRoutes.post('/backups/:id/restore', async (c) => {
  writeBudget(getUserId(c))
  const store = getStore(c)
  const { payload } = await readBackup({ env: c.env, store, id: c.req.param('id') })
  const parsed = ImportDocumentSchema.safeParse(payload)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new ApiError(422, 'bad_request', `Backup document failed validation: ${issue ? `${issue.path.join('.') || 'shape'} — ${issue.message}` : 'shape'}`)
  }
  if (c.env.FILES) {
    try {
      await createBackupWithRetention({ env: c.env, store, userId: getUserId(c), kind: 'pre_restore' })
    } catch (error) {
      console.error('[prompt-optimizer] pre-restore backup failed', error)
    }
  }
  return c.json({ data: await store.importAll(parsed.data as unknown as Record<string, unknown>) })
})

transferRoutes.delete('/backups/:id', async (c) => {
  writeBudget(getUserId(c))
  const deleted = await deleteBackup({ env: c.env, store: getStore(c), id: c.req.param('id') })
  if (!deleted) throw ApiError.notFound('Backup not found')
  return c.json({ data: { deleted: true } })
})

transferRoutes.post('/export', async (c) => {
  readBudget(getUserId(c))
  const store = getStore(c)
  const format = c.req.query('format') === 'txt' ? 'txt' : 'json'
  const scopeParam = c.req.query('scope')
  const scope = scopeParam === 'history' || scopeParam === 'favorites' ? scopeParam : 'all'
  const document = await store.exportScope(scope, {
    search: c.req.query('search') ?? '',
    workspace: c.req.query('workspace') ?? '',
  })
  const file = exportText({ format, document })
  return c.json({ data: { filename: file.filename, contentType: file.contentType, text: file.body } })
})

transferRoutes.post('/import', async (c) => {
  writeBudget(getUserId(c))
  const rawText = await c.req.text()
  if (new TextEncoder().encode(rawText).length > PROMPT_OPTIMIZER_LIMITS.importMaxBytes) {
    throw new ApiError(413, 'payload_too_large', 'The import document is too large')
  }
  let raw: unknown
  try {
    raw = JSON.parse(rawText)
  } catch {
    throw ApiError.badRequest('Invalid JSON body')
  }
  const payload = (raw as { document?: unknown } | null)?.document ?? raw
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw ApiError.badRequest('Import must be a JSON object')
  const parsed = ImportDocumentSchema.safeParse(payload)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw ApiError.badRequest(`Import document failed validation: ${issue ? `${issue.path.join('.') || 'shape'} — ${issue.message}` : 'shape'}`)
  }
  return c.json({ data: await getStore(c).importAll(parsed.data as unknown as Record<string, unknown>) })
})

transferRoutes.post('/clear', async (c) => {
  writeBudget(getUserId(c))
  const store = getStore(c)
  for (;;) {
    const assets = await store.listAssets(200)
    if (!assets.length) break
    for (const asset of assets) {
      await deleteAsset({ env: c.env, store, id: asset.id })
    }
  }
  for (const backup of await store.listBackups()) {
    await deleteBackup({ env: c.env, store, id: backup.id })
  }
  await store.clearContent()
  return c.json({ data: { cleared: true } })
})

transferRoutes.get('/stats', async (c) => {
  readBudget(getUserId(c))
  return c.json({ data: await getStore(c).stats() })
})

