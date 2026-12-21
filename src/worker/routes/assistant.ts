/**
 * The assistant's HTTP API.
 *
 * Everything lives under `/api/assistant` and behind the app's own session, so the assistant inherits
 * the sign-in, the CSRF posture and the per-account scoping instead of inventing a second one — the
 * reference project had to build all of that itself because it was a standalone deployment.
 *
 * Two things never leave this file: the provider API key, which is decrypted only inside the worker to
 * sign one upstream call, and the model's instructions, which are assembled server-side so a reader's
 * own client cannot edit the rules about what the assistant may touch.
 */
import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { requireAuth } from '../middleware/auth'
import { store } from './assistant-route-support'
import { conversationRoutes } from './assistant-conversation-routes'
import { mcpRoutes } from './assistant-mcp-routes'
import { chatRoutes } from './assistant-chat-routes'
import { memoryRoutes } from './assistant-memory-routes'
import { projectRoutes } from './assistant-project-routes'
import { documentRoutes } from './assistant-document-routes'
import { automationRoutes } from './assistant-automation-routes'
import { pushRoutes } from './assistant-push-routes'
import { settingsRoutes } from './assistant-settings-routes'
import { fileRoutes } from './assistant-file-routes'
import { skillRoutes } from './assistant-skill-routes'
import { semanticRoutes } from './assistant-semantic-routes'
import { providerRoutes } from './assistant-provider-routes'
import { logRoutes } from './assistant-log-routes'
import { modelRoutes } from './assistant-model-routes'
import { realtimeRoutes } from './assistant-realtime-routes'
import { usageRoutes } from './assistant-usage-routes'
import { backupRoutes } from './assistant-backup-routes'
export { conversationShareInfo } from './assistant-conversation-routes'
export { parseSkillMarkdown } from './assistant-skill-routes'
export const assistantRoutes = new Hono<AppBindings>()

assistantRoutes.use('*', requireAuth)

// A deployment-wide ceiling on writes: one account cannot flood the worker with key probes, reveals,
// imports or turns from a single browser tab. Reads are deliberately not counted.
assistantRoutes.use('*', async (c, next) => {
  if (c.req.method !== 'GET'
    && !(await store(c).consumeRateLimit('assistant.write', 600, 60_000))) {
    throw new ApiError(429, 'too_many_attempts', 'Too many requests. Please wait a moment.')
  }
  await next()
})

assistantRoutes.route('/', conversationRoutes)
assistantRoutes.route('/', mcpRoutes)
assistantRoutes.route('/', chatRoutes)
assistantRoutes.route('/', memoryRoutes)
assistantRoutes.route('/', projectRoutes)
assistantRoutes.route('/', documentRoutes)
assistantRoutes.route('/', automationRoutes)
assistantRoutes.route('/', pushRoutes)
assistantRoutes.route('/', settingsRoutes)
assistantRoutes.route('/', fileRoutes)
assistantRoutes.route('/', skillRoutes)
assistantRoutes.route('/', semanticRoutes)
assistantRoutes.route('/', providerRoutes)
assistantRoutes.route('/', logRoutes)
assistantRoutes.route('/', modelRoutes)
assistantRoutes.route('/', realtimeRoutes)
assistantRoutes.route('/', usageRoutes)
assistantRoutes.route('/', backupRoutes)