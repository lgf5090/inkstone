/** Datasets, batch experiments, evaluation history, and usage aggregation. */
import { PROMPT_OPTIMIZER_LIMITS, type Dataset, type DatasetItem, type EvaluationRecord, type Experiment, type ExperimentCompare, type ExperimentRun, type UsageStatRow, type UsageStats, type Workspace } from '@shared/tools/prompt-optimizer/types'
import type { DatasetInput, ExperimentInput, MetricInput } from '@shared/tools/prompt-optimizer/schemas'
import { ApiError } from '../../lib/errors'
import { newId } from '../../lib/id'
import { parseJson, type EvaluationRow } from './prompt-optimizer-store-support'
import { PromptOptimizerStoreTransfer } from './prompt-optimizer-store-transfer'

interface DatasetRow {
  id: string
  name: string
  description: string
  created_at: number
  updated_at: number
  item_count?: number
}

interface DatasetItemRow {
  id: string
  dataset_id: string
  name: string
  input: string
  variables: string
  expected: string
  images: string
  created_at: number
}

interface ExperimentRow {
  id: string
  name: string
  dataset_id: string
  workspace: string
  prompt: string
  system_prompt: string
  model_id: string
  baseline_experiment_id: string
  metrics: string
  status: string
  total: number
  completed: number
  failed: number
  error: string
  budget_calls: number
  created_at: number
  completed_at: number
}

interface ExperimentRunRow {
  id: string
  experiment_id: string
  dataset_item_id: string
  item_index: number
  input: string
  rendered_prompt: string
  output: string
  error: string
  status: string
  metrics: string
  usage: string
  duration_ms: number
  created_at: number
}

export interface UsageBucketInput {
  calls: number
  inputTokens?: number
  outputTokens?: number
  cachedInputTokens?: number
  cacheMissTokens?: number
}

const emptyUsage = (key: string, label: string): UsageStatRow => ({
  key,
  label,
  calls: 0,
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  cacheMissTokens: 0,
})

function addUsage(target: UsageStatRow, input: UsageBucketInput): void {
  target.calls += input.calls
  target.inputTokens += input.inputTokens ?? 0
  target.outputTokens += input.outputTokens ?? 0
  target.cachedInputTokens += input.cachedInputTokens ?? 0
  target.cacheMissTokens += input.cacheMissTokens ?? 0
}

function dayKey(timestamp: number): string {
  const date = new Date(timestamp)
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${date.getUTCFullYear()}-${month}-${day}`
}

const bucket = <T extends { key: string; label: string }>(list: T[], row: T): T => {
  const found = list.find((item) => item.key === row.key)
  if (found) return found
  list.push(row)
  return row
}

export abstract class PromptOptimizerStoreExperiments extends PromptOptimizerStoreTransfer {
  async listDatasets(): Promise<Dataset[]> {
    const rows = await this.db
      .prepare(
        `SELECT d.*, (SELECT COUNT(*) FROM tools_PromptOptimizer_dataset_items i
           WHERE i.user_id = d.user_id AND i.dataset_id = d.id) AS item_count
           FROM tools_PromptOptimizer_datasets d
          WHERE d.user_id = ? ORDER BY d.updated_at DESC LIMIT ?`,
      )
      .bind(this.userId, PROMPT_OPTIMIZER_LIMITS.datasetsMax)
      .all<DatasetRow>()
    return (rows.results ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      itemCount: row.item_count ?? 0,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
  }

  async getDataset(id: string): Promise<Dataset | null> {
    const row = await this.db
      .prepare(`SELECT * FROM tools_PromptOptimizer_datasets WHERE user_id = ? AND id = ?`)
      .bind(this.userId, id)
      .first<DatasetRow>()
    if (!row) return null
    const items = await this.db
      .prepare(`SELECT * FROM tools_PromptOptimizer_dataset_items WHERE user_id = ? AND dataset_id = ? ORDER BY created_at ASC LIMIT ?`)
      .bind(this.userId, id, PROMPT_OPTIMIZER_LIMITS.datasetItemsMax)
      .all<DatasetItemRow>()
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      itemCount: (items.results ?? []).length,
      items: (items.results ?? []).map((item) => this.datasetItemOf(item)),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }

  private datasetItemOf(row: DatasetItemRow): DatasetItem {
    return {
      id: row.id,
      datasetId: row.dataset_id,
      name: row.name,
      input: row.input,
      variables: parseJson<Record<string, string>>(row.variables, {}),
      expected: row.expected,
      images: parseJson<DatasetItem['images']>(row.images, []),
      createdAt: row.created_at,
    }
  }

  async saveDataset(input: DatasetInput, id?: string): Promise<Dataset> {
    const existing = id ? await this.db
      .prepare(`SELECT id, created_at FROM tools_PromptOptimizer_datasets WHERE user_id = ? AND id = ?`)
      .bind(this.userId, id)
      .first<{ id: string; created_at: number }>() : null
    if (id && !existing) throw new ApiError(404, 'not_found', 'Dataset not found')
    if (!id) {
      const count = await this.count('tools_PromptOptimizer_datasets')
      if (count >= PROMPT_OPTIMIZER_LIMITS.datasetsMax) throw new ApiError(409, 'conflict', 'Dataset limit reached')
    }
    const datasetId = existing?.id ?? newId()
    const now = Date.now()
    const statements: D1PreparedStatement[] = []
    if (existing) {
      statements.push(this.db.prepare(
        `UPDATE tools_PromptOptimizer_datasets SET name = ?, description = ?, updated_at = ? WHERE user_id = ? AND id = ?`,
      ).bind(input.name, input.description, now, this.userId, datasetId))
      statements.push(this.db.prepare(
        `DELETE FROM tools_PromptOptimizer_dataset_items WHERE user_id = ? AND dataset_id = ?`,
      ).bind(this.userId, datasetId))
    } else {
      statements.push(this.db.prepare(
        `INSERT INTO tools_PromptOptimizer_datasets (id, user_id, name, description, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).bind(datasetId, this.userId, input.name, input.description, now, now))
    }
    const seen = new Set<string>()
    for (const item of input.items) {
      const itemId = item.id && !seen.has(item.id) ? item.id : newId()
      seen.add(itemId)
      statements.push(this.db.prepare(
        `INSERT INTO tools_PromptOptimizer_dataset_items
           (id, user_id, dataset_id, name, input, variables, expected, images, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(itemId, this.userId, datasetId, item.name, item.input, JSON.stringify(item.variables), item.expected, JSON.stringify(item.images), now))
    }
    await this.db.batch(statements)
    const saved = await this.getDataset(datasetId)
    if (!saved) throw new ApiError(500, 'internal', 'Failed to load saved dataset')
    return saved
  }

  async deleteDataset(id: string): Promise<boolean> {
    const result = await this.db
      .prepare(`DELETE FROM tools_PromptOptimizer_datasets WHERE user_id = ? AND id = ?`)
      .bind(this.userId, id)
      .run()
    if ((result.meta?.changes ?? 0) === 0) return false
    await this.db.prepare(`DELETE FROM tools_PromptOptimizer_dataset_items WHERE user_id = ? AND dataset_id = ?`).bind(this.userId, id).run()
    return true
  }

  async listExperiments(limit = PROMPT_OPTIMIZER_LIMITS.experimentsMax): Promise<Experiment[]> {
    const rows = await this.db
      .prepare(`SELECT * FROM tools_PromptOptimizer_experiments WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`)
      .bind(this.userId, limit)
      .all<ExperimentRow>()
    return Promise.all((rows.results ?? []).map((row) => this.experimentOf(row)))
  }

  async getExperiment(id: string): Promise<Experiment | null> {
    const row = await this.db
      .prepare(`SELECT * FROM tools_PromptOptimizer_experiments WHERE user_id = ? AND id = ?`)
      .bind(this.userId, id)
      .first<ExperimentRow>()
    if (!row) return null
    return this.experimentOf(row)
  }

  private async experimentOf(row: ExperimentRow): Promise<Experiment> {
    const runs = await this.db
      .prepare(`SELECT * FROM tools_PromptOptimizer_experiment_runs WHERE user_id = ? AND experiment_id = ? ORDER BY item_index ASC`)
      .bind(this.userId, row.id)
      .all<ExperimentRunRow>()
    return {
      id: row.id,
      name: row.name,
      datasetId: row.dataset_id,
      workspace: row.workspace as Workspace,
      prompt: row.prompt,
      systemPrompt: row.system_prompt,
      modelId: row.model_id,
      baselineExperimentId: row.baseline_experiment_id,
      status: row.status === 'failed' || row.status === 'cancelled' ? row.status : 'done',
      total: row.total,
      completed: row.completed,
      failed: row.failed,
      error: row.error,
      budgetCalls: row.budget_calls,
      metrics: parseJson<Experiment['metrics']>(row.metrics, []),
      runs: (runs.results ?? []).map((run) => ({
        id: run.id,
        experimentId: run.experiment_id,
        datasetItemId: run.dataset_item_id,
        itemIndex: run.item_index,
        input: run.input,
        renderedPrompt: run.rendered_prompt,
        output: run.output,
        status: run.status === 'failed' ? 'failed' : 'done',
        error: run.error,
        usage: parseJson<ExperimentRun['usage']>(run.usage, { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheMissTokens: 0 }),
        metrics: parseJson<ExperimentRun['metrics']>(run.metrics, []),
        durationMs: run.duration_ms,
        createdAt: run.created_at,
      })) as ExperimentRun[],
      createdAt: row.created_at,
      completedAt: row.completed_at,
    }
  }

  async insertExperiment(
    input: ExperimentInput,
    meta: { modelId?: string; metrics?: MetricInput[] } = {},
  ): Promise<Experiment> {
    const id = newId()
    const now = Date.now()
    const metrics = meta.metrics ?? input.metrics ?? []
    await this.db.prepare(
      `INSERT INTO tools_PromptOptimizer_experiments
         (id, user_id, name, dataset_id, workspace, prompt, system_prompt, model_id, baseline_experiment_id, metrics,
          status, total, completed, failed, error, budget_calls, created_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'done', 0, 0, 0, '', ?, ?, 0)`,
    ).bind(
      id, this.userId, input.name, input.datasetId, input.workspace, input.prompt, input.systemPrompt,
      meta.modelId ?? input.modelId ?? '', input.baselineExperimentId, JSON.stringify(metrics), 0, now,
    ).run()
    const experiment = await this.getExperiment(id)
    if (!experiment) throw new ApiError(500, 'internal', 'Failed to create experiment')
    return experiment
  }

  async saveExperimentRuns(
    experimentId: string,
    runs: Array<Omit<ExperimentRun, 'id' | 'experimentId' | 'createdAt'> | ExperimentRun>,
    summary: { status: Experiment['status']; total: number; completed: number; failed: number; error?: string; budgetCalls?: number },
  ): Promise<void> {
    const now = Date.now()
    const statements: D1PreparedStatement[] = [this.db.prepare(
      `DELETE FROM tools_PromptOptimizer_experiment_runs WHERE user_id = ? AND experiment_id = ?`,
    ).bind(this.userId, experimentId)]
    for (const run of runs) {
      statements.push(this.db.prepare(
        `INSERT INTO tools_PromptOptimizer_experiment_runs
           (id, user_id, experiment_id, dataset_item_id, item_index, input, rendered_prompt, output, error, status,
            metrics, usage, duration_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        newId(), this.userId, experimentId, run.datasetItemId, run.itemIndex, run.input, run.renderedPrompt,
        run.output, run.error, run.status, JSON.stringify(run.metrics ?? []),
        JSON.stringify(run.usage), run.durationMs, now,
      ))
    }
    statements.push(this.db.prepare(
      `UPDATE tools_PromptOptimizer_experiments
          SET status = ?, total = ?, completed = ?, failed = ?, error = ?, budget_calls = ?, completed_at = ?
        WHERE user_id = ? AND id = ?`,
    ).bind(summary.status, summary.total, summary.completed, summary.failed, summary.error ?? '', summary.budgetCalls ?? 0, now, this.userId, experimentId))
    await this.db.batch(statements)
  }

  async compareExperiments(candidateId: string, baselineId: string): Promise<ExperimentCompare | null> {
    const candidate = await this.getExperiment(candidateId)
    const baseline = await this.getExperiment(baselineId)
    if (!candidate || !baseline) return null
    const baselineByIndex = new Map(baseline.runs.map((run) => [run.itemIndex, run]))
    const rows = candidate.runs.map((run) => {
      const base = baselineByIndex.get(run.itemIndex)
      const baselineOutput = base?.output ?? ''
      const changed = baselineOutput.trim() !== run.output.trim()
      const baselineHappy = base?.status === 'done' && baselineOutput.length > 0
      const candidateHappy = run.status === 'done' && run.output.length > 0
      return {
        datasetItemId: run.datasetItemId,
        itemIndex: run.itemIndex,
        input: run.input,
        baselineOutput,
        candidateOutput: run.output,
        baselineStatus: base?.status ?? 'missing',
        candidateStatus: run.status,
        changed,
        improved: changed && candidateHappy && !baselineHappy,
        regressed: changed && baselineHappy && !candidateHappy,
      }
    })
    return {
      baselineExperimentId: baselineId,
      candidateExperimentId: candidateId,
      rows: rows.map(({ improved: _improved, regressed: _regressed, ...row }) => row),
      improved: rows.filter((row) => row.improved).length,
      regressed: rows.filter((row) => row.regressed).length,
    }
  }

  async listEvaluations(options: { workspace?: string; limit?: number; offset?: number } = {}): Promise<EvaluationRecord[]> {
    const limit = Math.min(Math.max(1, options.limit ?? 20), 100)
    const offset = Math.max(0, options.offset ?? 0)
    const params: (string | number)[] = [this.userId]
    let where = 'user_id = ?'
    if (options.workspace) {
      where += ' AND workspace = ?'
      params.push(options.workspace)
    }
    const rows = await this.db
      .prepare(`SELECT * FROM tools_PromptOptimizer_evaluations WHERE ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
      .bind(...params, limit, offset)
      .all<EvaluationRow>()
    return (rows.results ?? []).map((row) => this.evaluationOf(row))
  }

  async getEvaluation(id: string): Promise<EvaluationRecord | null> {
    const row = await this.db
      .prepare(`SELECT * FROM tools_PromptOptimizer_evaluations WHERE user_id = ? AND id = ?`)
      .bind(this.userId, id)
      .first<EvaluationRow>()
    return row ? this.evaluationOf(row) : null
  }

  private evaluationOf(row: EvaluationRow): EvaluationRecord {
    const type = row.evaluation_type
    return {
      id: row.id,
      workspace: row.workspace,
      evaluationType: type === 'compare' || type === 'structured' || type === 'prompt-only' || type === 'rewrite' || type === 'optimize' ? type : 'result',
      score: row.score,
      verdict: row.verdict,
      payload: parseJson<Record<string, unknown>>(row.payload, {}),
      recordId: row.record_id,
      createdAt: row.created_at,
    }
  }

  async deleteEvaluation(id: string): Promise<boolean> {
    const result = await this.db
      .prepare(`DELETE FROM tools_PromptOptimizer_evaluations WHERE user_id = ? AND id = ?`)
      .bind(this.userId, id)
      .run()
    return (result.meta?.changes ?? 0) > 0
  }

  async usageStats(from: number, to: number): Promise<UsageStats> {
    const totals = emptyUsage('total', 'total')
    const byModel: UsageStatRow[] = []
    const byWorkspace: UsageStatRow[] = []
    const byDay: UsageStatRow[] = []
    const recordRows = await this.db
      .prepare(`SELECT workspace, model_id, model_label, metadata, created_at FROM tools_PromptOptimizer_records
        WHERE user_id = ? AND created_at >= ? AND created_at <= ? ORDER BY created_at DESC LIMIT 50000`)
      .bind(this.userId, from, to)
      .all<{ workspace: string; model_id: string; model_label: string; metadata: string; created_at: number }>()
    for (const row of recordRows.results ?? []) {
      const metadata = parseJson<Record<string, unknown>>(row.metadata, {})
      const usage = (metadata.usage ?? {}) as Record<string, number | undefined>
      const input: UsageBucketInput = {
        calls: 1,
        inputTokens: Number(usage.inputTokens ?? 0),
        outputTokens: Number(usage.outputTokens ?? 0),
        cachedInputTokens: Number(usage.cachedInputTokens ?? 0),
        cacheMissTokens: Number(usage.cacheMissTokens ?? 0),
      }
      addUsage(totals, input)
      addUsage(bucket(byModel, emptyUsage(row.model_id || 'unknown', row.model_label || row.model_id || 'unknown')), input)
      addUsage(bucket(byWorkspace, emptyUsage(row.workspace, row.workspace)), input)
      addUsage(bucket(byDay, emptyUsage(dayKey(row.created_at), dayKey(row.created_at))), input)
    }
    const evaluationRows = await this.db
      .prepare(`SELECT workspace, payload, created_at FROM tools_PromptOptimizer_evaluations
        WHERE user_id = ? AND created_at >= ? AND created_at <= ? ORDER BY created_at DESC LIMIT 50000`)
      .bind(this.userId, from, to)
      .all<{ workspace: string; payload: string; created_at: number }>()
    for (const row of evaluationRows.results ?? []) {
      const payload = parseJson<Record<string, unknown>>(row.payload, {})
      const timing = (payload.timing ?? {}) as Record<string, unknown>
      const modelLabel = typeof timing.modelLabel === 'string' ? timing.modelLabel : 'evaluation'
      const input: UsageBucketInput = {
        calls: 1,
        inputTokens: Number(timing.inputTokens ?? 0),
        outputTokens: Number(timing.outputTokens ?? 0),
        cachedInputTokens: Number(timing.cachedInputTokens ?? 0),
        cacheMissTokens: Number(timing.cacheMissTokens ?? 0),
      }
      addUsage(totals, input)
      addUsage(bucket(byModel, emptyUsage(modelLabel, modelLabel)), input)
      addUsage(bucket(byWorkspace, emptyUsage(row.workspace, row.workspace)), input)
      addUsage(bucket(byDay, emptyUsage(dayKey(row.created_at), dayKey(row.created_at))), input)
    }
    const sortRows = (rows: UsageStatRow[]) => rows.sort((a, b) => (b.inputTokens + b.outputTokens) - (a.inputTokens + a.outputTokens))
    return { from, to, totals, byModel: sortRows(byModel), byWorkspace: sortRows(byWorkspace), byDay: sortRows(byDay).sort((a, b) => b.key.localeCompare(a.key)) }
  }
}