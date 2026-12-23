/** Datasets, batch experiments, evaluation history, and usage analytics routes. */
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { DatasetInputSchema, ExperimentCompareSchema, ExperimentInputSchema, type ExperimentInput } from '@shared/tools/prompt-optimizer/schemas'
import { evaluateDeterministicMetric } from '@shared/tools/prompt-optimizer/evaluation-metrics'
import type { DatasetItem, ExperimentRun, MetricResult } from '@shared/tools/prompt-optimizer/types'
import { evaluateRubricMetric, runPool } from '../../tools/prompt-optimizer/ai-evaluate'
import { testPrompt } from '../../tools/prompt-optimizer/ai-evaluation'
import { aiBudget, getStore, getUserId, loader, mapAiError, parseBody, settings } from '../tools-prompt-optimizer-support'

export const experimentRoutes = new Hono<AppBindings>()

const UsageQuerySchema = z.object({
  from: z.coerce.number().int().nonnegative().optional(),
  to: z.coerce.number().int().nonnegative().optional(),
})

experimentRoutes.get('/datasets', async (c) => {
  const store = getStore(c)
  return c.json({ data: await store.listDatasets() })
})

experimentRoutes.get('/datasets/:id', async (c) => {
  const store = getStore(c)
  const dataset = await store.getDataset(c.req.param('id'))
  if (!dataset) throw new ApiError(404, 'not_found', 'Dataset not found')
  return c.json({ data: dataset })
})

experimentRoutes.post('/datasets', async (c) => {
  const input = await parseBody(c, DatasetInputSchema)
  return c.json({ data: await getStore(c).saveDataset(input) }, 201)
})

experimentRoutes.put('/datasets/:id', async (c) => {
  const input = await parseBody(c, DatasetInputSchema)
  return c.json({ data: await getStore(c).saveDataset(input, c.req.param('id')) })
})

experimentRoutes.delete('/datasets/:id', async (c) => {
  const ok = await getStore(c).deleteDataset(c.req.param('id'))
  if (!ok) throw new ApiError(404, 'not_found', 'Dataset not found')
  return c.json({ data: { deleted: true } })
})

experimentRoutes.get('/experiments', async (c) => {
  return c.json({ data: await getStore(c).listExperiments() })
})

experimentRoutes.get('/experiments/:id', async (c) => {
  const experiment = await getStore(c).getExperiment(c.req.param('id'))
  if (!experiment) throw new ApiError(404, 'not_found', 'Experiment not found')
  return c.json({ data: experiment })
})

experimentRoutes.post('/experiments/:id/compare', async (c) => {
  const body = await parseBody(c, ExperimentCompareSchema)
  const store = getStore(c)
  const candidate = await store.getExperiment(c.req.param('id'))
  if (!candidate) throw new ApiError(404, 'not_found', 'Experiment not found')
  const baselineId = body.baselineExperimentId || candidate.baselineExperimentId
  if (!baselineId) throw new ApiError(400, 'bad_request', 'Select a baseline experiment to compare against')
  const compare = await store.compareExperiments(candidate.id, baselineId)
  if (!compare) throw new ApiError(404, 'not_found', 'Baseline experiment not found')
  return c.json({ data: compare })
})

experimentRoutes.get('/experiments/:id/export', async (c) => {
  const experiment = await getStore(c).getExperiment(c.req.param('id'))
  if (!experiment) throw new ApiError(404, 'not_found', 'Experiment not found')
  return c.json({
    data: {
      format: 'prompt-optimizer-experiment',
      version: 1,
      config: {
        name: experiment.name,
        datasetId: experiment.datasetId,
        workspace: experiment.workspace,
        prompt: experiment.prompt,
        systemPrompt: experiment.systemPrompt,
        modelId: experiment.modelId,
        baselineExperimentId: experiment.baselineExperimentId,
        metrics: experiment.metrics ?? [],
        runAll: true,
      },
      runs: experiment.runs,
    },
  })
})

function renderTemplate(template: string, item: DatasetItem): string {
  let rendered = template
  for (const [key, value] of Object.entries(item.variables ?? {})) {
    rendered = rendered.split(`{{${key}}}`).join(value)
  }
  if (rendered.includes('{{input}}')) return rendered.split('{{input}}').join(item.input)
  return `${rendered}\n\n${item.input}`
}

interface RunContext {
  env: AppBindings['Bindings']
  userId: string
  store: ReturnType<typeof getStore>
  config: Awaited<ReturnType<typeof settings>>
  loadAsset: ReturnType<typeof loader>
  input: ExperimentInput
  modelId?: string
  signal: AbortSignal
}

async function runItems(
  rc: RunContext,
  entries: { item: DatasetItem; itemIndex: number }[],
): Promise<Omit<ExperimentRun, 'id' | 'experimentId' | 'createdAt'>[]> {
  const metrics = rc.input.metrics ?? []
  const modelId = rc.modelId ?? rc.input.modelId
  const settled = await runPool(entries, 3, async ({ item, itemIndex }) => {
    const startedAt = Date.now()
    const isSystemWorkspace = rc.input.workspace === 'basic_system'
    const userPrompt = renderTemplate(rc.input.prompt, item)
    const systemPrompt = rc.input.systemPrompt ? renderTemplate(rc.input.systemPrompt, item) : ''
    const system = isSystemWorkspace ? userPrompt : systemPrompt
    const user = isSystemWorkspace ? item.input : userPrompt
    try {
      const response = await testPrompt({
        env: rc.env,
        userId: rc.userId,
        settings: rc.config,
        request: {
          workspace: rc.input.workspace,
          system,
          user,
          modelId,
          visionModelId: modelId,
          images: item.images,
        },
        loadAsset: rc.loadAsset,
        signal: rc.signal,
      })
      const results: MetricResult[] = []
      for (const metric of metrics) {
        if (metric.type === 'llm_rubric') {
          const judged = await evaluateRubricMetric({
            env: rc.env,
            userId: rc.userId,
            settings: rc.config,
            modelId,
            metric,
            prompt: `${system}\n\n${user}`,
            output: response.text,
            signal: rc.signal,
          })
          results.push(judged.result)
        } else {
          results.push(evaluateDeterministicMetric(metric, response.text))
        }
      }
      return {
        datasetItemId: item.id,
        itemIndex,
        input: item.input,
        renderedPrompt: `${system ? `${system}\n\n` : ''}${user}`,
        output: response.text,
        status: 'done' as const,
        error: '',
        usage: response.usage,
        metrics: results,
        durationMs: Date.now() - startedAt,
      }
    } catch (error) {
      return {
        datasetItemId: item.id,
        itemIndex,
        input: item.input,
        renderedPrompt: user,
        output: '',
        status: 'failed' as const,
        error: error instanceof Error ? error.message.slice(0, 500) : 'run failed',
        usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheMissTokens: 0 },
        metrics: [],
        durationMs: Date.now() - startedAt,
      }
    }
  })
  return settled.map((result, index) => {
    if (result.status === 'fulfilled') return result.value
    const entry = entries[index]!
    return {
      datasetItemId: entry.item.id,
      itemIndex: entry.itemIndex,
      input: entry.item.input,
      renderedPrompt: '',
      output: '',
      status: 'failed' as const,
      error: 'run failed',
      usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheMissTokens: 0 },
      metrics: [],
      durationMs: 0,
    }
  })
}

async function createAndRunExperiment(c: Context<AppBindings>, input: ExperimentInput) {
  const store = getStore(c)
  const dataset = await store.getDataset(input.datasetId)
  if (!dataset) throw new ApiError(404, 'not_found', 'Dataset not found')
  const items = dataset.items ?? []
  if (!items.length) throw new ApiError(400, 'bad_request', 'The dataset has no items to run')
  if (items.length > 50) throw new ApiError(400, 'bad_request', 'An experiment can run at most 50 dataset items')
  const rubricCount = (input.metrics ?? []).filter((metric) => metric.type === 'llm_rubric').length
  const budgetCalls = items.length * (1 + rubricCount)
  if (budgetCalls > 100) throw new ApiError(400, 'bad_request', 'The estimated call budget exceeds the experiment limit; reduce items or metrics')
  aiBudget(getUserId(c))
  const config = await settings(c)
  const experiment = await store.insertExperiment(input, { metrics: input.metrics })
  const controller = new AbortController()
  const abort = () => controller.abort()
  c.req.raw.signal.addEventListener('abort', abort)
  try {
    const runs = await runItems({
      env: c.env,
      userId: getUserId(c),
      store,
      config,
      loadAsset: loader(c, store),
      input,
      signal: controller.signal,
    }, items.map((item, index) => ({ item, itemIndex: index })))
    const failed = runs.filter((run) => run.status === 'failed').length
    const status = c.req.raw.signal.aborted ? 'cancelled' : failed === runs.length ? 'failed' : 'done'
    await store.saveExperimentRuns(experiment.id, runs, {
      status,
      total: runs.length,
      completed: runs.length,
      failed,
      budgetCalls,
      error: status === 'failed' ? 'Every dataset item failed' : '',
    })
    const saved = await store.getExperiment(experiment.id)
    if (!saved) throw new ApiError(500, 'internal', 'Failed to load experiment')
    return saved
  } catch (error) {
    await store.saveExperimentRuns(experiment.id, [], { status: 'failed', total: items.length, completed: 0, failed: items.length, error: 'Experiment aborted', budgetCalls })
    throw error
  } finally {
    c.req.raw.signal.removeEventListener('abort', abort)
  }
}

experimentRoutes.post('/experiments', async (c) => {
  const input = await parseBody(c, ExperimentInputSchema)
  try {
    return c.json({ data: await createAndRunExperiment(c, input) }, 201)
  } catch (error) {
    if (error instanceof ApiError) throw error
    mapAiError(error)
  }
})

experimentRoutes.post('/experiments/:id/rerun', async (c) => {
  const store = getStore(c)
  const existing = await store.getExperiment(c.req.param('id'))
  if (!existing) throw new ApiError(404, 'not_found', 'Experiment not found')
  const dataset = await store.getDataset(existing.datasetId)
  if (!dataset?.items?.length) throw new ApiError(404, 'not_found', 'Dataset items are no longer available')
  const failedIndexes = new Set(existing.runs.filter((run) => run.status === 'failed').map((run) => run.itemIndex))
  if (!failedIndexes.size && existing.runs.length >= dataset.items.length) {
    return c.json({ data: existing })
  }
  aiBudget(getUserId(c))
  const config = await settings(c)
  const input: ExperimentInput = {
    name: existing.name,
    datasetId: existing.datasetId,
    workspace: existing.workspace,
    prompt: existing.prompt,
    systemPrompt: existing.systemPrompt,
    modelId: existing.modelId,
    baselineExperimentId: existing.baselineExperimentId,
    metrics: existing.metrics ?? [],
    runAll: true,
  }
  const runMap = new Map<number, Omit<ExperimentRun, 'id' | 'experimentId' | 'createdAt'>>()
  for (const run of existing.runs) runMap.set(run.itemIndex, run)
  const entries = dataset.items
    .map((item, index) => ({ item, itemIndex: index }))
    .filter(({ itemIndex }) => !runMap.has(itemIndex) || failedIndexes.has(itemIndex))
  const rerun = await runItems({
    env: c.env,
    userId: getUserId(c),
    store,
    config,
    loadAsset: loader(c, store),
    input,
    signal: c.req.raw.signal,
  }, entries)
  for (const run of rerun) runMap.set(run.itemIndex, run)
  const merged = [...runMap.values()].sort((a, b) => a.itemIndex - b.itemIndex)
  const failed = merged.filter((run) => run.status === 'failed').length
  await store.saveExperimentRuns(existing.id, merged, {
    status: failed === merged.length ? 'failed' : 'done',
    total: dataset.items.length,
    completed: merged.length,
    failed,
    budgetCalls: existing.budgetCalls,
    error: failed === merged.length ? 'Every dataset item failed' : '',
  })
  const saved = await store.getExperiment(existing.id)
  return c.json({ data: saved })
})

experimentRoutes.post('/experiments/replay', async (c) => {
  const input = await parseBody(c, ExperimentInputSchema)
  try {
    return c.json({ data: await createAndRunExperiment(c, input) }, 201)
  } catch (error) {
    if (error instanceof ApiError) throw error
    mapAiError(error)
  }
})

experimentRoutes.get('/evaluations', async (c) => {
  const limit = Number(c.req.query('limit') ?? 20)
  const offset = Number(c.req.query('offset') ?? 0)
  const workspace = c.req.query('workspace')
  return c.json({
    data: await getStore(c).listEvaluations({
      workspace: workspace || undefined,
      limit: Number.isFinite(limit) ? limit : 20,
      offset: Number.isFinite(offset) ? offset : 0,
    }),
  })
})

experimentRoutes.get('/evaluations/:id', async (c) => {
  const evaluation = await getStore(c).getEvaluation(c.req.param('id'))
  if (!evaluation) throw new ApiError(404, 'not_found', 'Evaluation not found')
  return c.json({ data: evaluation })
})

experimentRoutes.delete('/evaluations/:id', async (c) => {
  const ok = await getStore(c).deleteEvaluation(c.req.param('id'))
  if (!ok) throw new ApiError(404, 'not_found', 'Evaluation not found')
  return c.json({ data: { deleted: true } })
})

experimentRoutes.get('/usage/stats', async (c) => {
  const parsed = UsageQuerySchema.safeParse({ from: c.req.query('from'), to: c.req.query('to') })
  if (!parsed.success) throw new ApiError(400, 'bad_request', 'Invalid usage date range')
  const to = parsed.data.to ?? Date.now()
  const from = parsed.data.from ?? to - 30 * 24 * 60 * 60 * 1000
  if (from > to) throw new ApiError(400, 'bad_request', 'The start date must be before the end date')
  if (to - from > 366 * 24 * 60 * 60 * 1000) throw new ApiError(400, 'bad_request', 'Usage range is limited to one year')
  return c.json({ data: await getStore(c).usageStats(from, to) })
})