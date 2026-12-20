/**
 * `/api/cloudflare/v1` — the OpenAI-compatible face of Cloudflare Workers AI.
 *
 * The shapes are OpenAI's on purpose so the app's own screens speak one request format across the
 * streaming and JSON paths. This route is not a public OpenAI endpoint: it sits under the same
 * session-only `/api/cloudflare` mount, so callers need a signed-in session (`requireAuth`), the
 * client-header CSRF guard (`CLIENT_HEADER`), and stay inside the per-reader `/v1` rate limit. A bare
 * API key copied from an external tool is refused. Account selection therefore travels in the body
 * (`accountId`) rather than a header, because the streaming and JSON paths share one request shape.
 *
 * Cloudflare's free allowance is per account and per UTC day. A refusal that means "today is used up"
 * marks the account exhausted and moves to the next one, so a reader with several accounts never sees
 * a limit before every account has one. The upstream's own words are kept, truncated, for the account
 * owner to read; they are never turned into a status Cloudflare did not send.
 */
import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import {
  extractTtsAdvancedParams,
  extractTtsSpeakerMeta,
  getAvailableModels,
  getModelInputSchema,
} from '../../cloudflare/ai-models'
import { aiV1ChatRouter } from './ai-v1-chat'
import { aiV1MediaRouter } from './ai-v1-media'
import {
  hasAiAccount,
  loadRequestedAccount,
  notConfiguredError,
  quotaExceededError,
  readAccountId,
  selectAiAccount,
} from './ai-v1-shared'

export const aiV1Router = new Hono<AppBindings>()

aiV1Router.route('/', aiV1ChatRouter)
aiV1Router.route('/', aiV1MediaRouter)

// ---------------------------------------------------------------------------------------------
// GET /v1/models
// ---------------------------------------------------------------------------------------------

interface AiModelView {
  id: string
  task?: string
  speakers?: string[]
  default_speaker?: string
  advanced_params?: Record<string, unknown>
}

function normalizeTaskName(value: string): string {
  return value.toLowerCase().replace(/-/g, ' ')
}

aiV1Router.get('/models', async (c) => {
  const userId = c.get('userId')
  const task = c.req.query('task')?.trim() || undefined
  const requested = readAccountId(c.req.query('accountId'))
  const account = requested
    ? await loadRequestedAccount(c.env, userId, requested)
    : await selectAiAccount(c.env, userId, new Set())
  if (!account) {
    const exhausted = await hasAiAccount(c.env, userId)
    throw exhausted ? quotaExceededError() : notConfiguredError()
  }

  const models = await getAvailableModels(account, task)
  const wantsSpeech = task ? normalizeTaskName(task).includes('text to speech') : false
  const metadata = new Map<string, {
    speakers?: string[]
    defaultSpeaker?: string
    advancedParams?: Record<string, unknown>
  }>()

  if (wantsSpeech) {
    await Promise.all(models.map(async (model) => {
      const schema = await getModelInputSchema(account, model.id)
      if (!schema) return
      const speaker = extractTtsSpeakerMeta(schema)
      const advancedParams = extractTtsAdvancedParams(schema)
      metadata.set(model.id, {
        ...(speaker.speakers.length ? { speakers: speaker.speakers } : {}),
        ...(speaker.defaultSpeaker ? { defaultSpeaker: speaker.defaultSpeaker } : {}),
        ...(advancedParams ? { advancedParams } : {}),
      })
    }))
  }

  const data: AiModelView[] = models.map((model) => {
    const meta = metadata.get(model.id)
    return {
      id: model.id,
      ...(model.task ? { task: model.task } : {}),
      ...(meta?.speakers ? { speakers: meta.speakers } : {}),
      ...(meta?.defaultSpeaker ? { default_speaker: meta.defaultSpeaker } : {}),
      ...(meta?.advancedParams ? { advanced_params: meta.advancedParams } : {}),
    }
  })

  return c.json({ object: 'list', data })
})
