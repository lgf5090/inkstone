/**
 * Prompt Optimizer API (`/api/tools/prompt-optimizer/*`).
 *
 * The route adapts HTTP, validates with the shared schemas, and hands the work to the store or the AI
 * service. It never talks to a provider directly and never trusts an id without binding `user_id`.
 */

import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { requireAuth } from '../middleware/auth'
import { libraryRoutes } from './tools-prompt-optimizer/library'
import { experimentRoutes } from './tools-prompt-optimizer/experiments'
import { mediaRoutes } from './tools-prompt-optimizer/media'
import { optimizeRoutes } from './tools-prompt-optimizer/optimize'
import { transferRoutes } from './tools-prompt-optimizer/transfer'
import { workspaceRoutes } from './tools-prompt-optimizer/workspace'

export type { AiFailure } from '../tools/prompt-optimizer/ai-core'

export const toolsPromptOptimizerRoutes = new Hono<AppBindings>()

toolsPromptOptimizerRoutes.use('*', requireAuth)
toolsPromptOptimizerRoutes.route('/', workspaceRoutes)
toolsPromptOptimizerRoutes.route('/', libraryRoutes)
toolsPromptOptimizerRoutes.route('/', optimizeRoutes)
toolsPromptOptimizerRoutes.route('/', mediaRoutes)
toolsPromptOptimizerRoutes.route('/', experimentRoutes)
toolsPromptOptimizerRoutes.route('/', transferRoutes)
