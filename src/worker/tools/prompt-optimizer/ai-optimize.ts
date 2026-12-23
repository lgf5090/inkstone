/** Prompt optimizer asset collection, optimization entry and image prompt extraction. */
import type { OptimizeRequest } from '@shared/tools/prompt-optimizer/schemas'
import { type PromptOptimizerSettings, type ToolDefinition } from '@shared/tools/prompt-optimizer/types'
import type { Env } from '../../env'
import { ApiError } from '../../lib/errors'
import type { PromptOptimizerStore } from './store'
import { PROMPT_OPTIMIZER_TIMEOUT_MS, aiErrorResponse, resolveCall } from './ai-core'
import { normalizeImagePromptPreview } from './ai-image-prompt'
import { buildMessages, buildOptimizeContext, selectTemplate, typeForWorkspace } from './ai-messages'
import { IMAGE_UNDERSTANDING_VOCABULARY, streamResolvedCall } from './ai-wire'
import type { ResolvedCall } from './ai-core'
export interface AssetLoader {
  (id: string): Promise<{ mime: string; dataUrl: string } | null>
}

export async function collectCall(input: {
  call: ResolvedCall
  system: string
  turns: { role: 'user' | 'assistant'; content: string; images?: { mime: string; dataUrl: string }[] }[]
  tools?: ToolDefinition[]
  maxOutputTokens?: number
  temperature?: number
  timeoutMs?: number
  structured?: boolean
  signal?: AbortSignal
}): Promise<{ text: string; reasoning: string; usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number; cacheMissTokens: number }; toolCalls: { name: string; arguments: string }[] }> {
  const controller = new AbortController()
  const signal = input.signal ?? controller.signal
  let text = ''
  let reasoning = ''
  let usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheMissTokens: 0 }
  const toolCalls: { name: string; arguments: string }[] = []
  for await (const event of streamResolvedCall(input.call, {
    system: input.system,
    turns: input.turns,
    tools: input.tools,
    maxOutputTokens: input.maxOutputTokens,
    temperature: input.temperature,
    ...(input.structured ? { structured: true } : {}),
    timeoutMs: input.timeoutMs ?? PROMPT_OPTIMIZER_TIMEOUT_MS,
    signal,
  })) {
    if (event.type === 'text') text += event.delta
    else if (event.type === 'reasoning') reasoning += event.delta
    else if (event.type === 'tool') toolCalls.push({ name: event.name, arguments: event.arguments })
    else if (event.type === 'done') usage = event.usage
  }
  return { text: text.trim(), reasoning: reasoning.trim(), usage, toolCalls }
}

export async function optimizePrompt(input: {
  env: Env
  userId: string
  store: PromptOptimizerStore
  settings: PromptOptimizerSettings
  request: OptimizeRequest
  variables: Record<string, string>
  loadAsset: AssetLoader
}): Promise<{ text: string; analysis: string; reasoning: string; modelLabel: string; modelId: string; templateId: string; usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number; cacheMissTokens: number } }> {
  const { env, userId, store, settings, request } = input
  const template = await selectTemplate(store, settings, typeForWorkspace(request.workspace), request.templateId)
  const context = buildOptimizeContext(request, settings, input.variables)
  const images: { mime: string; dataUrl: string }[] = []
  for (const asset of request.images ?? []) {
    const loaded = await input.loadAsset(asset.id)
    if (loaded) images.push(loaded)
  }
  const assembled = buildMessages(template, context, request.prompt, images)
  if (!assembled.system && !assembled.turns.length) throw ApiError.badRequest('The template produced no messages')
  const visionModel = images.length ? settings.imageRecognitionModelId || request.modelId : request.modelId
  const call = await resolveCall(env, userId, settings, visionModel, images.length && settings.imageRecognitionModelId ? 'vision' : 'text')
  try {
    if (images.length) {
      const controller = new AbortController()
      let text = ''
      let reasoning = ''
      let usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheMissTokens: 0 }
      for await (const event of streamResolvedCall(call, {
        system: assembled.system || 'You improve prompts. Reply with the improved prompt only.',
        turns: assembled.turns,
        timeoutMs: PROMPT_OPTIMIZER_TIMEOUT_MS,
        signal: controller.signal,
      })) {
        if (event.type === 'text') text += event.delta
        else if (event.type === 'reasoning') reasoning += event.delta
        else if (event.type === 'done') usage = event.usage
      }
      return {
        text: text.trim(),
        analysis: '',
        reasoning: reasoning.trim(),
        modelLabel: call.modelLabel,
        modelId: call.model.id,
        templateId: template.id,
        usage,
      }
    }
    const result = await collectCall({
      call,
      system: assembled.system || 'You improve prompts. Reply with the improved prompt only.',
      turns: assembled.turns.length ? assembled.turns : [{ role: 'user', content: request.prompt }],
      maxOutputTokens: Math.min(call.model.maxOutputTokens ?? 4096, 8192),
      temperature: 0.4,
    })
    return {
      text: result.text,
      analysis: '',
      reasoning: result.reasoning,
      modelLabel: call.modelLabel,
      modelId: call.model.id,
      templateId: template.id,
      usage: result.usage,
    }
  } catch (error) {
    aiErrorResponse(error)
  }
}

/**
 * Reads a reference image and turns it into a structured image prompt.
 *
 * The reference project calls this `ImageStyleExtractor`; it is a vision call over the
 * `image-prompt-composition` / `image-prompt-migration` templates, not a text optimization.
 */
export async function extractImagePrompt(input: {
  env: Env
  userId: string
  store: PromptOptimizerStore
  settings: PromptOptimizerSettings
  imageId: string
  mode: 'text2image' | 'image2image'
  originalPrompt: string
  modelId?: string
  loadAsset: AssetLoader
}): Promise<{
  text: string
  prompt: string
  variableDefaults: Record<string, string>
  rawText: string
  modelLabel: string
  usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number; cacheMissTokens: number }
}> {
  const image = await input.loadAsset(input.imageId)
  if (!image) throw ApiError.notFound('Reference image not found')
  const migrate = input.mode === 'image2image' && Boolean(input.originalPrompt.trim())
  const template = await selectTemplate(
    input.store,
    input.settings,
    migrate ? 'image-prompt-migration' : 'image-prompt-composition',
    undefined,
  )
  const language = template.metadata.language === 'en' ? 'en' : 'zh'
  const vocabulary = IMAGE_UNDERSTANDING_VOCABULARY
  const context = {
    referenceMode: input.mode,
    originalPrompt: input.originalPrompt.trim(),
    generationGoal: vocabulary.goals[input.mode][language],
    promptRequirement: input.originalPrompt.trim() || vocabulary.defaultRequirement[language],
  }
  const assembled = buildMessages(template, context, '', [image])
  const call = await resolveCall(input.env, input.userId, input.settings, input.modelId || input.settings.imageRecognitionModelId, 'vision')
  try {
    const result = await collectCall({
      call,
      system: assembled.system,
      turns: assembled.turns,
      maxOutputTokens: Math.min(call.model.maxOutputTokens ?? 4096, 8192),
      temperature: 0.2,
      structured: true,
    })
    const rawText = result.text.trim()
    if (!rawText) throw new ApiError(502, 'internal', 'The vision model returned an empty prompt')
    const preview = normalizeImagePromptPreview(rawText)
    return { text: preview.prompt || rawText, ...preview, modelLabel: call.modelLabel, usage: result.usage }
  } catch (error) {
    aiErrorResponse(error)
  }
}
