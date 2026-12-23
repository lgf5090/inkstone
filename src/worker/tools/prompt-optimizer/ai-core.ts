/** Prompt optimizer AI timeout, error, failure mapping and resolved call contracts. */
import { type AssistantModel, type AssistantSettings } from '@shared/assistant'
import { type PromptOptimizerSettings } from '@shared/tools/prompt-optimizer/types'
import { loadModelAndProvider } from '../../assistant/model-config'
import { OneShotError } from '../../assistant/one-shot'
import { AssistantStore } from '../../assistant/store'
import type { Env } from '../../env'
import { ApiError } from '../../lib/errors'
export const PROMPT_OPTIMIZER_TIMEOUT_MS = 120_000

export type AiFailure = 'no_model' | 'quota' | 'timeout' | 'aborted' | 'upstream'

export class PromptOptimizerAiError extends Error {
  constructor(readonly kind: AiFailure, message: string) {
    super(message)
    this.name = 'PromptOptimizerAiError'
  }
}

export function failureOf(error: unknown): PromptOptimizerAiError {
  if (error instanceof OneShotError) return new PromptOptimizerAiError(error.kind, error.message)
  if (error instanceof PromptOptimizerAiError) return error
  console.error('[inkstone] prompt-optimizer upstream failure', error instanceof Error ? error.name : 'unknown')
  return new PromptOptimizerAiError('upstream', 'The model call failed')
}

export function failureStatus(kind: AiFailure): 400 | 409 | 429 | 502 | 503 {
  if (kind === 'no_model') return 409
  if (kind === 'quota') return 429
  if (kind === 'timeout') return 503
  return 502
}

export function aiErrorResponse(error: unknown): never {
  const failure = failureOf(error)
  throw new ApiError(failureStatus(failure.kind), 'internal', failure.message)
}

export interface ResolvedCall {
  store: AssistantStore
  settings: AssistantSettings
  model: AssistantModel
  provider: NonNullable<Awaited<ReturnType<typeof loadModelAndProvider>>['provider']>
  modelLabel: string
  displayLabel: string
}

export async function resolveCall(
  env: Env,
  userId: string,
  settings: PromptOptimizerSettings,
  override: string | undefined,
  purpose: 'text' | 'evaluation' | 'vision',
): Promise<ResolvedCall> {
  const store = new AssistantStore(env.DB, userId, env)
  const assistantSettings = await store.getSettings()
  const preferred =
    override ||
    (purpose === 'evaluation' ? settings.evaluationModelId : purpose === 'vision' ? settings.imageRecognitionModelId : settings.defaultTextModelId) ||
    assistantSettings.activeModelId ||
    ''
  const resolved = await loadModelAndProvider(store, assistantSettings, preferred || null)
  if (!resolved.model || !resolved.provider) {
    throw new PromptOptimizerAiError(
      'no_model',
      resolved.reason === 'no_provider'
        ? 'The selected model\'s provider no longer exists. Open the assistant model settings and pick another model.'
        : 'No model is configured. Add a text model in the assistant model settings first.',
    )
  }
  return {
    store,
    settings: assistantSettings,
    model: resolved.model,
    provider: resolved.provider,
    modelLabel: resolved.model.label || resolved.model.model,
    displayLabel: resolved.model.label || resolved.model.model,
  }
}
