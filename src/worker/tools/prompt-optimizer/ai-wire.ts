/** Prompt optimizer streaming, wire turns and OpenAI-compatible payload helpers. */
import { estimateTokens } from '@shared/assistant'
import type { OptimizeRequest } from '@shared/tools/prompt-optimizer/schemas'
import { type PromptOptimizerSettings, type ToolDefinition } from '@shared/tools/prompt-optimizer/types'
import { modelEndpoint } from '../../assistant/model-config'
import { streamUpstream, type ToolCallRecord } from '../../assistant/upstream'
import type { Env } from '../../env'
import type { PromptOptimizerStore } from './store'
import { PromptOptimizerAiError, resolveCall } from './ai-core'
import { SYSTEM_BOUNDARY, buildMessages, buildOptimizeContext, selectTemplate, typeForWorkspace } from './ai-messages'
import type { ResolvedCall } from './ai-core'
import type { AssetLoader } from './ai-optimize'
export async function streamOptimize(input: {
  env: Env
  userId: string
  store: PromptOptimizerStore
  settings: PromptOptimizerSettings
  request: OptimizeRequest
  variables: Record<string, string>
  signal: AbortSignal
  loadAsset: AssetLoader
}): Promise<{
  system: string
  turns: { role: 'user' | 'assistant'; content: string; images?: { mime: string; dataUrl: string }[] }[]
  call: ResolvedCall
  templateId: string
  modelId: string
}> {
  const template = await selectTemplate(input.store, input.settings, typeForWorkspace(input.request.workspace), input.request.templateId)
  const context = buildOptimizeContext(input.request, input.settings, input.variables)
  const images: { mime: string; dataUrl: string }[] = []
  for (const asset of input.request.images ?? []) {
    const loaded = await input.loadAsset(asset.id)
    if (loaded) images.push(loaded)
  }
  const assembled = buildMessages(template, context, input.request.prompt, images)
  const visionModel = images.length ? input.settings.imageRecognitionModelId || input.request.modelId : input.request.modelId
  const call = await resolveCall(input.env, input.userId, input.settings, visionModel, images.length && input.settings.imageRecognitionModelId ? 'vision' : 'text')
  return {
    system: assembled.system || 'You improve prompts. Reply with the improved prompt only.',
    turns: assembled.turns.length ? assembled.turns : [{ role: 'user', content: input.request.prompt }],
    call,
    templateId: template.id,
    modelId: call.model.id,
  }
}

export const IMAGE_UNDERSTANDING_VOCABULARY = {
  goals: {
    text2image: { en: 'text-to-image reference generation', zh: '文生图参考生成' },
    image2image: { en: 'image-to-image reference editing', zh: '图生图参考编辑' },
  },
  defaultRequirement: {
    en: 'No original prompt is provided. Infer a reusable structured image prompt directly from the reference image.',
    zh: '当前没有原始提示词，请直接根据参考图反推一份可复用的结构化生图提示词。',
  },
}

export interface WireTurn {
  role: 'user' | 'assistant'
  content: string
  calls?: ToolCallRecord[]
  images?: { mime: string; dataUrl: string }[]
}

export function openAiEndpoint(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '')
  if (base.endsWith('/chat/completions')) return base
  const afterHost = base.replace(/^[a-z]+:\/\//i, '')
  return afterHost.includes('/') ? `${base}/chat/completions` : `${base}/v1/chat/completions`
}

export function openAiContent(turn: WireTurn): unknown {
  if (!turn.images?.length) return turn.content
  return [
    { type: 'text', text: turn.content },
    ...turn.images.map((image) => ({ type: 'image_url', image_url: { url: image.dataUrl } })),
  ]
}

export async function* openAiWire(input: {
  endpoint: { protocol: string; baseUrl: string }
  apiKey: string
  model: string
  system: string
  turns: WireTurn[]
  tools: ToolDefinition[]
  maxOutputTokens: number
  temperature: number
  reasoning: string
  structured: boolean
  signal: AbortSignal
}): AsyncGenerator<
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'tool'; name: string; arguments: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number; cachedInputTokens: number }
> {
  const url = openAiEndpoint(input.endpoint.baseUrl)
  const messages: Record<string, unknown>[] = [
    ...(input.system
      ? input.system.split(SYSTEM_BOUNDARY).filter(Boolean).map((part) => ({ role: 'system', content: part }))
      : []),
  ]
  for (const turn of input.turns) {
    if (turn.role === 'user') {
      messages.push({ role: 'user', content: openAiContent(turn) })
      continue
    }
    const calls = turn.calls ?? []
    if (!calls.length) {
      messages.push({ role: 'assistant', content: turn.content })
      continue
    }
    // OpenAI's wire needs the assistant turn's calls followed by one tool message per call id; the
    // result's text belongs to the tool message, not to a user turn.
    messages.push({
      role: 'assistant',
      content: turn.content || null,
      tool_calls: calls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) },
      })),
    })
    for (const call of calls) messages.push({ role: 'tool', tool_call_id: call.id, content: call.result })
  }
  const body = JSON.stringify({
    model: input.model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    temperature: input.temperature,
    max_tokens: input.maxOutputTokens,
    ...(input.structured ? { response_format: { type: 'json_object' } } : {}),
    ...(input.tools.length
      ? {
          tools: input.tools.map((tool) => ({
            type: 'function',
            function: { name: tool.function.name, description: tool.function.description ?? '', parameters: tool.function.parameters ?? { type: 'object', properties: {} } },
          })),
        }
      : {}),
  })
  const headers = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    ...(input.apiKey ? { authorization: `Bearer ${input.apiKey}` } : {}),
  }
  const dev = Boolean((import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV)
  const response = dev
    ? await fetch('http://localhost:7712/api/ai/proxy', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint: url, headers, body: JSON.parse(body) as unknown }),
        redirect: 'manual',
        signal: input.signal,
      })
    : await fetch(url, {
        method: 'POST',
        headers,
        body,
        redirect: 'manual',
        signal: input.signal,
      })
  if (response.status >= 300 && response.status < 400) throw new PromptOptimizerAiError('upstream', 'The provider answered with a redirect, which is refused.')
  if (!response.ok || !response.body) {
    const detail = (await response.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300)
    if (detail) console.error('[inkstone] prompt-optimizer upstream refusal', response.status, detail)
    throw new PromptOptimizerAiError('upstream', `The provider refused the request (${response.status}).`)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const pending = new Map<number, { name: string; args: string }>()
  const flush = function* (): Generator<{ type: 'tool'; name: string; arguments: string }> {
    for (const [, entry] of [...pending.entries()].sort((a, b) => a[0] - b[0])) {
      if (entry.name) yield { type: 'tool', name: entry.name, arguments: entry.args || '{}' }
    }
    pending.clear()
  }
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let boundary = buffer.indexOf('\n\n')
    while (boundary !== -1) {
      const frame = buffer.slice(0, boundary)
      buffer = buffer.slice(boundary + 2)
      boundary = buffer.indexOf('\n\n')
      for (const line of frame.split('\n')) {
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (!data || data === '[DONE]') continue
        let parsed: Record<string, unknown>
        try {
          parsed = JSON.parse(data) as Record<string, unknown>
        } catch {
          continue
        }
        const usage = parsed.usage as Record<string, unknown> | undefined
        if (usage) {
          const inputTokens = typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : 0
          const details = usage.prompt_tokens_details as Record<string, unknown> | undefined
          const hit = typeof usage.prompt_cache_hit_tokens === 'number'
            ? usage.prompt_cache_hit_tokens
            : typeof details?.cached_tokens === 'number'
              ? details.cached_tokens
              : 0
          yield {
            type: 'usage',
            inputTokens,
            outputTokens: typeof usage.completion_tokens === 'number' ? usage.completion_tokens : 0,
            cachedInputTokens: Math.max(0, hit),
          }
        }
        const choice = Array.isArray(parsed.choices) ? parsed.choices[0] as Record<string, unknown> | undefined : undefined
        if (!choice) continue
        const delta = (choice.delta ?? {}) as Record<string, unknown>
        if (typeof delta.content === 'string' && delta.content) yield { type: 'text', delta: delta.content }
        if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) yield { type: 'reasoning', delta: delta.reasoning_content }
        if (typeof delta.reasoning === 'string' && delta.reasoning) yield { type: 'reasoning', delta: delta.reasoning }
        const calls = Array.isArray(delta.tool_calls) ? delta.tool_calls as Record<string, unknown>[] : []
        for (const call of calls) {
          const slot = typeof call.index === 'number' ? call.index : 0
          const fn = (call.function ?? {}) as Record<string, unknown>
          const entry = pending.get(slot) ?? { name: '', args: '' }
          if (typeof fn.name === 'string') entry.name += fn.name
          if (typeof fn.arguments === 'string') entry.args += fn.arguments
          pending.set(slot, entry)
        }
        if (typeof choice.finish_reason === 'string') yield* flush()
      }
    }
  }
  yield* flush()
}

export async function* streamResolvedCall(
  call: ResolvedCall,
  request: { system: string; turns: { role: 'user' | 'assistant'; content: string; calls?: ToolCallRecord[]; images?: { mime: string; dataUrl: string }[] }[]; tools?: ToolDefinition[]; maxOutputTokens?: number; temperature?: number; structured?: boolean; timeoutMs: number; signal: AbortSignal },
): AsyncGenerator<
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'tool'; name: string; arguments: string }
  | { type: 'done'; text: string; reasoning: string; usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number; cacheMissTokens: number } }
> {
  const endpoint = modelEndpoint(call.model, call.provider)
  const picked = await call.store.pickProviderKey(call.provider)
  const apiKey = picked?.key ?? ''
  if (picked) await call.store.markProviderKeyUsed(call.provider.id, picked.keyId)
  const keyRef = {
    providerId: call.provider.id,
    providerLabel: call.provider.label,
    ...(picked ? { keyId: picked.keyId } : {}),
  }
  if (!(await call.store.reserveRequests(1, call.settings.limits.maxRequestsPerDay, call.modelLabel, keyRef))) {
    throw new PromptOptimizerAiError('quota', 'The daily assistant request ceiling is spent.')
  }
  const controller = new AbortController()
  let timedOut = false
  const onAbort = () => controller.abort(request.signal.reason)
  if (request.signal.aborted) onAbort()
  else request.signal.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, Math.max(1, request.timeoutMs))
  let text = ''
  let reasoning = ''
  const spent = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 }
  try {
    const wire = endpoint.protocol === 'openai'
      ? openAiWire({
          endpoint,
          apiKey,
          model: call.model.model,
          system: request.system,
          turns: request.turns,
          tools: request.tools ?? [],
          maxOutputTokens: request.maxOutputTokens ?? Math.min(call.model.maxOutputTokens ?? 4096, 8192),
          temperature: request.temperature ?? 0.4,
          reasoning: call.model.reasoning,
          structured: Boolean(request.structured),
          signal: controller.signal,
        })
      : streamUpstream(endpoint.protocol, {
          baseUrl: endpoint.baseUrl,
          apiKey,
          model: call.model.model,
          system: request.system,
          turns: request.turns.map((turn) => ({
            role: turn.role,
            content: turn.content,
            ...(turn.calls?.length ? { calls: turn.calls } : {}),
            ...(turn.images?.length ? { images: turn.images } : {}),
          })),
          tools: (request.tools ?? []).map((tool) => ({
            name: tool.function.name,
            description: tool.function.description ?? '',
            parameters: tool.function.parameters ?? { type: 'object', properties: {} },
          })),
          maxOutputTokens: request.maxOutputTokens ?? Math.min(call.model.maxOutputTokens ?? 4096, 8192),
          temperature: request.temperature ?? 0.4,
          reasoning: call.model.reasoning,
          reasoningDialect: endpoint.reasoningDialect,
          ...(request.structured ? { structured: true } : {}),
          signal: controller.signal,
        })
    for await (const event of wire) {
      if (event.type === 'text') {
        text += event.delta
        yield { type: 'text', delta: event.delta }
      } else if (event.type === 'reasoning') {
        reasoning += event.delta
        yield { type: 'reasoning', delta: event.delta }
      } else if (event.type === 'tool-call') {
        yield { type: 'tool', name: event.name, arguments: JSON.stringify(event.args ?? {}) }
      } else if (event.type === 'usage') {
        spent.inputTokens = Math.max(spent.inputTokens, event.inputTokens)
        spent.outputTokens = Math.max(spent.outputTokens, event.outputTokens)
        spent.cachedInputTokens = Math.max(spent.cachedInputTokens, event.cachedInputTokens ?? 0)
      }
    }
  } catch (error) {
    await call.store.incrementUsage({ errors: 1 }, undefined, call.modelLabel, keyRef)
    if (timedOut) throw new PromptOptimizerAiError('timeout', 'The model call ran past its deadline.')
    if (request.signal.aborted) throw new PromptOptimizerAiError('aborted', 'The model call was cancelled.')
    throw new PromptOptimizerAiError('upstream', error instanceof Error ? error.message : 'The model call failed.')
  } finally {
    clearTimeout(timer)
    request.signal.removeEventListener('abort', onAbort)
  }
  const usage = spent.inputTokens || spent.outputTokens
    ? { ...spent, cacheMissTokens: Math.max(0, spent.inputTokens - spent.cachedInputTokens) }
    : { inputTokens: estimateTokens(`${request.system}\n${request.turns.map((turn) => turn.content).join('\n')}`), outputTokens: estimateTokens(text), cachedInputTokens: 0, cacheMissTokens: 0 }
  await call.store.incrementUsage({ inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cachedInputTokens: usage.cachedInputTokens }, undefined, call.modelLabel, keyRef)
  yield { type: 'done', text: text.trim(), reasoning: reasoning.trim(), usage }
}
