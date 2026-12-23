/** Optimize, analyze, iterate, test and evaluation routes. */
import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { newId } from '../../lib/id'
import { AnalyzeRequestSchema, ConversationTestRequestSchema, EvaluateRequestSchema, IterateRequestSchema, OptimizeRequestSchema, RewriteRequestSchema, TestRequestSchema } from '@shared/tools/prompt-optimizer/schemas'
import type { Workspace } from '@shared/tools/prompt-optimizer/types'
import { failureOf } from '../../tools/prompt-optimizer/ai-core'
import { analyzePrompt, iteratePrompt, testConversation, testPrompt } from '../../tools/prompt-optimizer/ai-evaluation'
import { evaluatePrompt, rewriteFromEvaluation } from '../../tools/prompt-optimizer/ai-evaluate'
import { optimizePrompt } from '../../tools/prompt-optimizer/ai-optimize'
import { streamOptimize, streamResolvedCall } from '../../tools/prompt-optimizer/ai-wire'
import { aiBudget, getStore, getUserId, loader, mapAiError, parseBody, recordTypeFor, resolveVariables, settings } from '../tools-prompt-optimizer-support'

export const optimizeRoutes = new Hono<AppBindings>()

optimizeRoutes.post('/optimize', async (c) => {
  aiBudget(getUserId(c))
  const request = await parseBody(c, OptimizeRequestSchema)
  const store = getStore(c)
  const config = await settings(c)
  const variables = await resolveVariables(store, request.variables)
  const started = Date.now()
  try {
    const result = await optimizePrompt({
      env: c.env,
      userId: getUserId(c),
      store,
      settings: config,
      request,
      variables,
      loadAsset: loader(c, store),
    })
    const record = await store.createRecord({
      chainId: newId(),
      recordType: recordTypeFor(request.workspace),
      workspace: request.workspace as Workspace,
      originalPrompt: request.prompt,
      optimizedPrompt: result.text,
      reasoning: result.reasoning,
      modelId: result.modelId,
      modelLabel: result.modelLabel,
      templateId: result.templateId,
      metadata: { variables: Object.keys(variables), messageId: request.selectedMessageId ?? '', usage: result.usage },
    })
    return c.json({ data: { ...result, record }, timing: { durationMs: Date.now() - started, ...result.usage } })
  } catch (error) {
    mapAiError(error)
  }
})

optimizeRoutes.post('/optimize/stream', async (c) => {
  aiBudget(getUserId(c))
  const request = await parseBody(c, OptimizeRequestSchema)
  const store = getStore(c)
  const config = await settings(c)
  const variables = await resolveVariables(store, request.variables)
  const abortController = new AbortController()
  const started = Date.now()
  let prepared: Awaited<ReturnType<typeof streamOptimize>>
  try {
    prepared = await streamOptimize({
      env: c.env,
      userId: getUserId(c),
      store,
      settings: config,
      request,
      variables,
      signal: abortController.signal,
      loadAsset: loader(c, store),
    })
  } catch (error) {
    mapAiError(error)
  }
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      const send = (payload: unknown) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))
        } catch {
          abortController.abort()
        }
      }
      void (async () => {
        try {
          let text = ''
          let reasoning = ''
          let usage = { inputTokens: 0, outputTokens: 0 }
          for await (const event of streamResolvedCall(prepared.call, {
            system: prepared.system,
            turns: prepared.turns,
            timeoutMs: 120_000,
            signal: abortController.signal,
          })) {
            if (event.type === 'text') {
              text += event.delta
              send({ type: 'text', delta: event.delta })
            } else if (event.type === 'reasoning') {
              reasoning += event.delta
              send({ type: 'reasoning', delta: event.delta })
            } else if (event.type === 'done') {
              usage = event.usage
              const record = await store.createRecord({
                chainId: newId(),
                recordType: recordTypeFor(request.workspace),
                workspace: request.workspace as Workspace,
                originalPrompt: request.prompt,
                optimizedPrompt: event.text,
                reasoning: reasoning.trim(),
                modelId: prepared.modelId,
                modelLabel: prepared.call.modelLabel,
                templateId: prepared.templateId,
                metadata: { variables: Object.keys(variables), messageId: request.selectedMessageId ?? '', usage },
              })
              send({ type: 'done', text: event.text, record, usage, durationMs: Date.now() - started })
            }
          }
        } catch (error) {
          const failure = failureOf(error)
          const code = failure.kind === 'no_model' ? 'conflict' : failure.kind === 'quota' ? 'too_many_attempts' : 'internal'
          send({ type: 'error', code, message: failure.message })
        } finally {
          try {
            controller.close()
          } catch {
            // The reader disconnected first.
          }
        }
      })()
    },
    cancel() {
      abortController.abort()
    },
  })
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
    },
  })
})

optimizeRoutes.post('/analyze', async (c) => {
  aiBudget(getUserId(c))
  const request = await parseBody(c, AnalyzeRequestSchema)
  try {
    return c.json({
      data: await analyzePrompt({
        env: c.env,
        userId: getUserId(c),
        store: getStore(c),
        settings: await settings(c),
        workspace: request.workspace as Workspace,
        prompt: request.prompt,
        modelId: request.modelId,
        templateId: request.templateId,
      }),
    })
  } catch (error) {
    mapAiError(error)
  }
})

optimizeRoutes.post('/iterate', async (c) => {
  aiBudget(getUserId(c))
  const request = await parseBody(c, IterateRequestSchema)
  const store = getStore(c)
  try {
    const result = await iteratePrompt({
      env: c.env,
      userId: getUserId(c),
      store,
      settings: await settings(c),
      request: {
        chainId: request.chainId,
        lastOptimizedPrompt: request.lastOptimizedPrompt,
        iterateInput: request.iterateInput,
        workspace: request.workspace as Workspace,
        templateId: request.templateId,
        modelId: request.modelId,
        metadata: request.metadata,
      },
    })
    const record = await store.createRecord({
      chainId: request.chainId,
      recordType: 'iterate',
      workspace: request.workspace as Workspace,
      originalPrompt: request.lastOptimizedPrompt,
      optimizedPrompt: result.text,
      reasoning: result.reasoning,
      modelId: result.modelId,
      modelLabel: result.modelLabel,
      templateId: result.templateId,
      iterationNote: request.iterateInput,
      metadata: { ...(request.metadata ?? {}), usage: result.usage },
    })
    return c.json({ data: { ...result, record } })
  } catch (error) {
    mapAiError(error)
  }
})

optimizeRoutes.post('/test', async (c) => {
  aiBudget(getUserId(c))
  const request = await parseBody(c, TestRequestSchema)
  const store = getStore(c)
  try {
    const result = await testPrompt({
      env: c.env,
      userId: getUserId(c),
      settings: await settings(c),
      request,
      loadAsset: loader(c, store),
      signal: c.req.raw.signal,
    })
    return c.json({ data: result })
  } catch (error) {
    mapAiError(error)
  }
})

optimizeRoutes.post('/test/conversation', async (c) => {
  aiBudget(getUserId(c))
  const request = await parseBody(c, ConversationTestRequestSchema)
  const store = getStore(c)
  try {
    const variables = await resolveVariables(store, request.variables)
    const result = await testConversation({
      env: c.env,
      userId: getUserId(c),
      settings: await settings(c),
      modelId: request.modelId,
      messages: request.messages,
      variables,
      tools: request.tools,
      signal: c.req.raw.signal,
    })
    return c.json({ data: result })
  } catch (error) {
    mapAiError(error)
  }
})

optimizeRoutes.post('/evaluate', async (c) => {
  aiBudget(getUserId(c))
  const request = await parseBody(c, EvaluateRequestSchema)
  const store = getStore(c)
  try {
    const result = await evaluatePrompt({
      env: c.env,
      userId: getUserId(c),
      store,
      settings: await settings(c),
      request: { ...request, workspace: request.workspace as Workspace, signal: c.req.raw.signal },
    })
    const evaluation = await store.insertEvaluation({
      workspace: request.workspace,
      evaluationType: request.type === 'structured' ? 'structured' : request.type,
      score: result.score,
      verdict: result.verdict,
      payload: {
        feedback: result.feedback,
        comparison: result.comparison,
        strengths: result.strengths,
        weaknesses: result.weaknesses,
        suggestions: result.suggestions,
        raw: result.raw,
        timing: result.timing,
      },
    })
    return c.json({ data: { ...result, evaluation } })
  } catch (error) {
    mapAiError(error)
  }
})

optimizeRoutes.post('/evaluate/rewrite', async (c) => {
  aiBudget(getUserId(c))
  const request = await parseBody(c, RewriteRequestSchema)
  const store = getStore(c)
  try {
    const result = await rewriteFromEvaluation({
      env: c.env,
      userId: getUserId(c),
      store,
      settings: await settings(c),
      request: { ...request, workspace: request.workspace as Workspace, signal: c.req.raw.signal },
    })
    const record = await store.createRecord({
      chainId: request.chainId || newId(),
      recordType: 'iterate',
      workspace: request.workspace as Workspace,
      originalPrompt: request.optimizedPrompt || request.originalPrompt,
      optimizedPrompt: result.text,
      modelId: result.modelId,
      modelLabel: result.modelLabel,
      templateId: result.templateId,
      iterationNote: 'evaluation rewrite',
      metadata: { source: 'evaluation-rewrite', usage: result.usage },
    })
    return c.json({ data: { ...result, record } })
  } catch (error) {
    mapAiError(error)
  }
})

