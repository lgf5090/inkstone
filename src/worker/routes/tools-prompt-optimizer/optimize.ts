/** Optimize, analyze, iterate, test and evaluation routes. */
import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { newId } from '../../lib/id'
import { AnalyzeRequestSchema, ConversationTestRequestSchema, EvaluateRequestSchema, IterateRequestSchema, OptimizeFeedbackRequestSchema, OptimizeRequestSchema, RewriteRequestSchema, TestRequestSchema } from '@shared/tools/prompt-optimizer/schemas'
import { evaluateDeterministicMetric, summarizeMetrics } from '@shared/tools/prompt-optimizer/evaluation-metrics'
import type { MetricResult, Workspace } from '@shared/tools/prompt-optimizer/types'
import { failureOf } from '../../tools/prompt-optimizer/ai-core'
import { analyzePrompt, iteratePrompt, testConversation, testPrompt } from '../../tools/prompt-optimizer/ai-evaluation'
import { evaluatePrompt, evaluateRubricMetric, optimizeFromFeedback, rewriteFromEvaluation } from '../../tools/prompt-optimizer/ai-evaluate'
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
      source: 'optimize',
      label: request.label ?? '',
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
                source: 'optimize',
                label: request.label ?? '',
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
      source: 'iterate',
      label: request.label ?? '',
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
  const request = await parseBody(c, EvaluateRequestSchema)
  const store = getStore(c)
  const metrics = request.metrics ?? []
  const pureMetrics = request.metricsOnly === true && metrics.every((metric) => metric.type !== 'llm_rubric')
  if (!pureMetrics) aiBudget(getUserId(c))
  try {
    if (request.metricsOnly) {
      if (metrics.some((metric) => metric.type === 'llm_rubric')) {
        throw new ApiError(400, 'bad_request', 'llm_rubric metrics require a model call and cannot run in metrics-only mode')
      }
      const results: MetricResult[] = metrics.map((metric) => evaluateDeterministicMetric(metric, request.testOutput))
      const summary = summarizeMetrics(results)
      const metricsPayload = { results, passed: summary.passed, weightedScore: summary.weightedScore, metricsOnly: true }
      const verdict = summary.passed ? 'metrics passed' : 'metrics failed'
      const evaluation = await store.insertEvaluation({
        workspace: request.workspace,
        evaluationType: request.type === 'structured' ? 'structured' : request.type,
        score: Math.round(summary.weightedScore * 100),
        verdict,
        payload: metricsPayload,
      })
      return c.json({
        data: {
          score: Math.round(summary.weightedScore * 100),
          verdict,
          feedback: '',
          strengths: results.filter((item) => item.passed).map((item) => item.name),
          weaknesses: results.filter((item) => !item.passed).map((item) => item.name),
          suggestions: [],
          raw: '',
          timing: { durationMs: 0, modelLabel: 'deterministic', inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheMissTokens: 0 },
          metrics: metricsPayload,
          evaluation,
        },
      })
    }
    const config = await settings(c)
    const result = await evaluatePrompt({
      env: c.env,
      userId: getUserId(c),
      store,
      settings: config,
      request: { ...request, workspace: request.workspace as Workspace, signal: c.req.raw.signal },
    })
    let metricsPayload: { results: MetricResult[]; passed: boolean; weightedScore: number } | undefined
    let timing = result.timing
    if (metrics.length) {
      const results: MetricResult[] = []
      for (const metric of metrics) {
        if (metric.type === 'llm_rubric') {
          const judged = await evaluateRubricMetric({
            env: c.env,
            userId: getUserId(c),
            settings: config,
            modelId: request.modelId,
            metric,
            prompt: request.optimizedPrompt || request.originalPrompt,
            output: request.testOutput,
            signal: c.req.raw.signal,
          })
          results.push(judged.result)
          timing = {
            ...timing,
            inputTokens: timing.inputTokens + judged.usage.inputTokens,
            outputTokens: timing.outputTokens + judged.usage.outputTokens,
            cachedInputTokens: timing.cachedInputTokens + judged.usage.cachedInputTokens,
            cacheMissTokens: timing.cacheMissTokens + judged.usage.cacheMissTokens,
          }
        } else {
          results.push(evaluateDeterministicMetric(metric, request.testOutput))
        }
      }
      const summary = summarizeMetrics(results)
      metricsPayload = { results, passed: summary.passed, weightedScore: summary.weightedScore }
    }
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
        timing,
        metrics: metricsPayload,
      },
    })
    return c.json({ data: { ...result, timing, evaluation, metrics: metricsPayload } })
  } catch (error) {
    mapAiError(error)
  }
})

optimizeRoutes.post('/evaluate/optimize', async (c) => {
  aiBudget(getUserId(c))
  const request = await parseBody(c, OptimizeFeedbackRequestSchema)
  const store = getStore(c)
  try {
    const result = await optimizeFromFeedback({
      env: c.env,
      userId: getUserId(c),
      settings: await settings(c),
      request: { ...request, workspace: request.workspace as Workspace, signal: c.req.raw.signal },
    })
    const record = await store.createRecord({
      chainId: request.chainId || newId(),
      recordType: 'iterate',
      workspace: request.workspace as Workspace,
      originalPrompt: request.prompt,
      optimizedPrompt: result.report.rewrittenPrompt,
      reasoning: result.report.summary,
      modelId: result.modelId,
      modelLabel: result.modelLabel,
      templateId: result.templateId,
      iterationNote: 'optimize from feedback',
      metadata: { source: 'optimize-from-feedback', usage: result.usage, mode: request.mode },
      source: 'optimize-from-feedback',
      label: request.mode === 'cost' ? 'feedback-cost' : 'feedback-quality',
    })
    const evaluation = await store.insertEvaluation({
      workspace: request.workspace,
      evaluationType: 'optimize',
      score: null,
      verdict: result.report.summary.slice(0, 2000),
      payload: {
        ...result.report,
        badcases: request.badcases,
        referenceAnswer: request.referenceAnswer,
        knowledge: request.knowledge,
        timing: { durationMs: 0, modelLabel: result.modelLabel, ...result.usage },
      },
      recordId: record.id,
    })
    return c.json({ data: { ...result, record, evaluation } })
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
      source: 'evaluation-rewrite',
      label: 'evaluation rewrite',
    })
    return c.json({ data: { ...result, record } })
  } catch (error) {
    mapAiError(error)
  }
})

