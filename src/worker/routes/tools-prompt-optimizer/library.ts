/** Template, history, variable, favorite, category and context library routes. */
import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { builtinTemplateSummaries, findBuiltinTemplate } from '@shared/tools/prompt-optimizer/builtin'
import { CategoryInputSchema, ContextInputSchema, ExtractVariablesRequestSchema, FavoriteInputSchema, GenerateVariablesRequestSchema, PromptTemplateSchema, TemplateImportSchema, VariableInputSchema } from '@shared/tools/prompt-optimizer/schemas'
import { PROMPT_OPTIMIZER_LIMITS, type TemplateType } from '@shared/tools/prompt-optimizer/types'
import { extractVariables, generateVariableValues } from '../../tools/prompt-optimizer/ai-evaluate'
import { aiBudget, getStore, getUserId, mapAiError, parseBody, readBudget, settings, writeBudget } from '../tools-prompt-optimizer-support'

export const libraryRoutes = new Hono<AppBindings>()

libraryRoutes.get('/templates', async (c) => {
  readBudget(getUserId(c))
  const type = c.req.query('type')
  const store = getStore(c)
  const config = await settings(c)
  const userTemplates = await store.listTemplates()
  return c.json({
    data: {
      builtin: builtinTemplateSummaries(config.builtinTemplateLanguage, type as TemplateType | undefined),
      user: userTemplates.filter((template) => !type || template.metadata.templateType === type),
    },
  })
})

libraryRoutes.get('/templates/:id', async (c) => {
  readBudget(getUserId(c))
  const store = getStore(c)
  const template = await store.getTemplate(c.req.param('id'))
  if (template) return c.json({ data: template })
  const config = await settings(c)
  const builtin = findBuiltinTemplate(c.req.param('id'), config.builtinTemplateLanguage)
  if (!builtin) throw ApiError.notFound('Template not found')
  return c.json({ data: builtin })
})

libraryRoutes.post('/templates', async (c) => {
  writeBudget(getUserId(c))
  const template = await parseBody(c, PromptTemplateSchema)
  const saved = await getStore(c).saveTemplate(template)
  return c.json({ data: saved }, 201)
})

libraryRoutes.put('/templates/:id', async (c) => {
  writeBudget(getUserId(c))
  const template = await parseBody(c, PromptTemplateSchema)
  if (template.id !== c.req.param('id')) throw ApiError.badRequest('Template id does not match the address')
  return c.json({ data: await getStore(c).saveTemplate(template) })
})

libraryRoutes.delete('/templates/:id', async (c) => {
  writeBudget(getUserId(c))
  const deleted = await getStore(c).deleteTemplate(c.req.param('id'))
  if (!deleted) throw ApiError.notFound('Template not found')
  return c.json({ data: { deleted: true } })
})

libraryRoutes.post('/templates/import', async (c) => {
  writeBudget(getUserId(c))
  const body = await parseBody(c, TemplateImportSchema)
  const store = getStore(c)
  const saved = []
  for (const template of body.templates) saved.push(await store.saveTemplate(template))
  return c.json({ data: { imported: saved.length, templates: saved } })
})

libraryRoutes.get('/templates/:id/export', async (c) => {
  readBudget(getUserId(c))
  const template = await getStore(c).getTemplate(c.req.param('id'))
  if (!template) throw ApiError.notFound('Template not found')
  return c.json({ data: { filename: `${template.id}.json`, document: template } })
})

libraryRoutes.get('/history', async (c) => {
  readBudget(getUserId(c))
  const store = getStore(c)
  const chains = await store.listChains({
    search: c.req.query('search') ?? '',
    workspace: c.req.query('workspace') ?? '',
    limit: PROMPT_OPTIMIZER_LIMITS.historyMaxChains,
    offset: Math.max(0, Number(c.req.query('offset') ?? 0) || 0),
  })
  return c.json({ data: { chains } })
})

libraryRoutes.post('/history/prune', async (c) => {
  writeBudget(getUserId(c))
  const config = await settings(c)
  if (config.historyRetentionDays <= 0) return c.json({ data: { pruned: false } })
  await getStore(c).pruneHistory(Date.now() - config.historyRetentionDays * 86_400_000)
  return c.json({ data: { pruned: true } })
})

libraryRoutes.delete('/history/:chainId', async (c) => {
  writeBudget(getUserId(c))
  await getStore(c).deleteChain(c.req.param('chainId'))
  return c.json({ data: { deleted: true } })
})

libraryRoutes.post('/history/clear', async (c) => {
  writeBudget(getUserId(c))
  await getStore(c).clearHistory()
  return c.json({ data: { cleared: true } })
})

libraryRoutes.get('/variables', async (c) => {
  readBudget(getUserId(c))
  return c.json({ data: await getStore(c).listVariables() })
})

libraryRoutes.post('/variables', async (c) => {
  writeBudget(getUserId(c))
  const input = await parseBody(c, VariableInputSchema)
  return c.json({ data: await getStore(c).saveVariable(input) }, 201)
})

libraryRoutes.delete('/variables/:name', async (c) => {
  writeBudget(getUserId(c))
  const deleted = await getStore(c).deleteVariable(c.req.param('name'))
  if (!deleted) throw ApiError.notFound('Variable not found')
  return c.json({ data: { deleted: true } })
})

libraryRoutes.post('/variables/extract', async (c) => {
  aiBudget(getUserId(c))
  const request = await parseBody(c, ExtractVariablesRequestSchema)
  try {
    return c.json({ data: await extractVariables({ env: c.env, userId: getUserId(c), settings: await settings(c), request }) })
  } catch (error) {
    mapAiError(error)
  }
})

libraryRoutes.post('/variables/generate', async (c) => {
  aiBudget(getUserId(c))
  const request = await parseBody(c, GenerateVariablesRequestSchema)
  try {
    return c.json({ data: await generateVariableValues({ env: c.env, userId: getUserId(c), settings: await settings(c), request }) })
  } catch (error) {
    mapAiError(error)
  }
})

libraryRoutes.get('/favorites', async (c) => {
  readBudget(getUserId(c))
  const store = getStore(c)
  const limit = Number(c.req.query('limit') ?? '')
  const favorites = await store.listFavorites({
    search: c.req.query('search') ?? '',
    categoryId: c.req.query('category') ?? '',
    tag: c.req.query('tag') ?? '',
    limit: Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), PROMPT_OPTIMIZER_LIMITS.favoritesMax) : undefined,
    offset: Math.max(0, Number(c.req.query('offset') ?? 0) || 0),
  })
  return c.json({ data: favorites })
})

libraryRoutes.get('/favorites/stats', async (c) => {
  readBudget(getUserId(c))
  return c.json({ data: await getStore(c).favoriteStats() })
})

libraryRoutes.get('/favorites/:id', async (c) => {
  readBudget(getUserId(c))
  const store = getStore(c)
  const favorite = await store.getFavorite(c.req.param('id'))
  if (!favorite) throw ApiError.notFound('Favorite not found')
  return c.json({ data: { favorite, versions: await store.listFavoriteVersions(favorite.id) } })
})

libraryRoutes.post('/favorites', async (c) => {
  writeBudget(getUserId(c))
  const input = await parseBody(c, FavoriteInputSchema)
  return c.json({ data: await getStore(c).saveFavorite(input) }, 201)
})

libraryRoutes.put('/favorites/:id', async (c) => {
  writeBudget(getUserId(c))
  const input = await parseBody(c, FavoriteInputSchema)
  return c.json({ data: await getStore(c).saveFavorite(input, c.req.param('id')) })
})

libraryRoutes.delete('/favorites/:id', async (c) => {
  writeBudget(getUserId(c))
  const deleted = await getStore(c).deleteFavorite(c.req.param('id'))
  if (!deleted) throw ApiError.notFound('Favorite not found')
  return c.json({ data: { deleted: true } })
})

libraryRoutes.post('/favorites/:id/use', async (c) => {
  writeBudget(getUserId(c))
  const used = await getStore(c).touchFavorite(c.req.param('id'))
  if (!used) throw ApiError.notFound('Favorite not found')
  return c.json({ data: { used: true } })
})

libraryRoutes.get('/categories', async (c) => {
  readBudget(getUserId(c))
  return c.json({ data: await getStore(c).listCategories() })
})

libraryRoutes.post('/categories', async (c) => {
  writeBudget(getUserId(c))
  const input = await parseBody(c, CategoryInputSchema)
  return c.json({ data: await getStore(c).saveCategory(input) }, 201)
})

libraryRoutes.put('/categories/:id', async (c) => {
  writeBudget(getUserId(c))
  const input = await parseBody(c, CategoryInputSchema)
  return c.json({ data: await getStore(c).saveCategory(input, c.req.param('id')) })
})

libraryRoutes.delete('/categories/:id', async (c) => {
  writeBudget(getUserId(c))
  const deleted = await getStore(c).deleteCategory(c.req.param('id'))
  if (!deleted) throw ApiError.notFound('Category not found')
  return c.json({ data: { deleted: true } })
})

libraryRoutes.get('/contexts', async (c) => {
  readBudget(getUserId(c))
  return c.json({ data: await getStore(c).listContexts() })
})

libraryRoutes.post('/contexts', async (c) => {
  writeBudget(getUserId(c))
  const input = await parseBody(c, ContextInputSchema)
  return c.json({ data: await getStore(c).saveContext(input) }, 201)
})

libraryRoutes.put('/contexts/:id', async (c) => {
  writeBudget(getUserId(c))
  const input = await parseBody(c, ContextInputSchema)
  return c.json({ data: await getStore(c).saveContext(input, c.req.param('id')) })
})

libraryRoutes.delete('/contexts/:id', async (c) => {
  writeBudget(getUserId(c))
  const deleted = await getStore(c).deleteContext(c.req.param('id'))
  if (!deleted) throw ApiError.notFound('Context not found')
  return c.json({ data: { deleted: true } })
})

