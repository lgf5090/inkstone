/** Settings, model catalogue, workspace sessions and arena routes. */
import { Hono } from 'hono'
import { AssistantStore } from '../../assistant/store'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { ArenaSaveSchema, SessionSaveSchema, SettingsPatchSchema } from '@shared/tools/prompt-optimizer/schemas'
import { PromptOptimizerStore, SessionConflictError } from '../../tools/prompt-optimizer/store'
import { getStore, getUserId, parseBody, readBudget, settings, settingsBudget, workspaceParam, writeBudget } from '../tools-prompt-optimizer-support'

export const workspaceRoutes = new Hono<AppBindings>()

workspaceRoutes.get('/settings', async (c) => {
  readBudget(getUserId(c))
  return c.json({ data: await settings(c) })
})

workspaceRoutes.put('/settings', async (c) => {
  settingsBudget(getUserId(c))
  const patch = await parseBody(c, SettingsPatchSchema)
  return c.json({ data: await getStore(c).saveSettings(patch) })
})

workspaceRoutes.get('/models', async (c) => {
  readBudget(getUserId(c))
  const store = new AssistantStore(c.env.DB, getUserId(c), c.env)
  const assistant = await store.getSettings()
  const models = (await store.listModels()).filter((model) => model.enabled)
  return c.json({
    data: {
      text: models.filter((model) => model.purpose === 'chat' && model.kind === 'text'),
      image: models.filter((model) => model.purpose === 'image_generate'),
      activeModelId: assistant.activeModelId ?? '',
    },
  })
})


workspaceRoutes.get('/sessions/:workspace', async (c) => {
  readBudget(getUserId(c))
  const workspace = workspaceParam(c.req.param('workspace'))
  const session = await getStore(c).getSession(workspace)
  return c.json({ data: session })
})

workspaceRoutes.put('/sessions/:workspace', async (c) => {
  writeBudget(getUserId(c))
  const workspace = workspaceParam(c.req.param('workspace'))
  const input = await parseBody(c, SessionSaveSchema)
  try {
    const session = await getStore(c).saveSession(workspace, input.rev, input.state)
    return c.json({ data: session })
  } catch (error) {
    if (error instanceof SessionConflictError) {
      // The shared request helper only surfaces `error.details`, so the conflict payload rides there
      // rather than under `data` where the client can never read a 409 body.
      return c.json({
        error: {
          code: 'conflict',
          message: 'This workspace was changed in another tab.',
          details: { conflict: true, current: error.current },
        },
      }, 409)
    }
    throw error
  }
})

workspaceRoutes.get('/arena', async (c) => {
  readBudget(getUserId(c))
  return c.json({ data: await getStore(c).getArena() })
})

workspaceRoutes.put('/arena', async (c) => {
  writeBudget(getUserId(c))
  const input = await parseBody(c, ArenaSaveSchema)
  await getStore(c).saveArena(input)
  return c.json({ data: { saved: true } })
})

