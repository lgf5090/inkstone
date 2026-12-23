/** Image upload, generation, inspection and asset routes. */
import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { ImageGenerateSchema, ImageUnderstandSchema, ImageUploadSchema } from '@shared/tools/prompt-optimizer/schemas'
import { PROMPT_OPTIMIZER_LIMITS } from '@shared/tools/prompt-optimizer/types'
import { extractImagePrompt } from '../../tools/prompt-optimizer/ai-optimize'
import { assetDataUrl, deleteAsset, generateImageAsset, readAsset, uploadAsset } from '../../tools/prompt-optimizer/assets'
import { aiBudget, getStore, getUserId, parseBody, readBudget, settings, writeBudget } from '../tools-prompt-optimizer-support'

export const mediaRoutes = new Hono<AppBindings>()

mediaRoutes.post('/images', async (c) => {
  writeBudget(getUserId(c))
  const input = await parseBody(c, ImageUploadSchema)
  const store = getStore(c)
  return c.json({ data: await uploadAsset({ env: c.env, store, userId: getUserId(c), dataUrl: input.dataUrl, kind: input.kind, prompt: input.prompt }) }, 201)
})

mediaRoutes.get('/images', async (c) => {
  readBudget(getUserId(c))
  const limit = Math.min(Math.max(1, Math.floor(Number(c.req.query('limit') ?? 200) || 200)), PROMPT_OPTIMIZER_LIMITS.assetsPerUser)
  const offset = Math.max(0, Math.floor(Number(c.req.query('offset') ?? 0) || 0))
  return c.json({ data: await getStore(c).listAssets(limit, offset) })
})

mediaRoutes.delete('/images/:id', async (c) => {
  writeBudget(getUserId(c))
  const deleted = await deleteAsset({ env: c.env, store: getStore(c), id: c.req.param('id') })
  if (!deleted) throw ApiError.notFound('Image not found')
  return c.json({ data: { deleted: true } })
})

mediaRoutes.post('/images/generate', async (c) => {
  aiBudget(getUserId(c))
  const input = await parseBody(c, ImageGenerateSchema)
  const config = await settings(c)
  return c.json({
    data: await generateImageAsset({
      env: c.env,
      store: getStore(c),
      userId: getUserId(c),
      prompt: input.prompt,
      modelId: input.modelId || config.imageModelId,
      size: input.size,
      kind: input.kind,
    }),
  }, 201)
})

mediaRoutes.post('/images/understand', async (c) => {
  aiBudget(getUserId(c))
  const input = await parseBody(c, ImageUnderstandSchema)
  const store = getStore(c)
  const userId = getUserId(c)
  const config = await settings(c)
  return c.json({
    data: await extractImagePrompt({
      env: c.env,
      store,
      userId,
      settings: config,
      imageId: input.imageId,
      mode: input.mode,
      originalPrompt: input.originalPrompt,
      modelId: input.modelId,
      loadAsset: (id) => assetDataUrl({ env: c.env, store, userId, id }),
    }),
  })
})

mediaRoutes.get('/assets/:id', async (c) => {
  readBudget(getUserId(c))
  return readAsset({ env: c.env, store: getStore(c), userId: getUserId(c), id: c.req.param('id') })
})

