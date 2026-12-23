/**
 * Datasets and batch experiments: manage evaluation inputs, run a prompt over the set, compare
 * against a baseline, rerun failed cases, and export or replay experiment configurations.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, FileUp, Play, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Badge, Button, IconButton } from '../../../../components/primitives'
import { Field, Input, Textarea } from '../../../../components/form'
import { SelectMenu } from '../../../../components/select-menu'
import { confirm } from '../../../../components/overlay'
import { t } from '../../../../lib/i18n'
import { useUiStore } from '../../../../lib/ui-store'
import { WORKSPACES, type Dataset, type Experiment, type ExperimentCompare, type MetricDefinition, type Workspace } from '@shared/tools/prompt-optimizer/types'
import { escapeCsvField } from '@shared/lib/csv'
import { promptOptimizerApi } from '../api'
import { navViewLabel, usePromptOptimizerStore } from '../store'

function downloadText(filename: string, text: string, mime = 'text/plain;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type: mime }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

function parseDatasetLines(text: string): { input: string; expected: string; variables?: Record<string, string> }[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const [input, expected = ''] = line.split('|||')
    return { input: input!.trim(), expected: expected.trim() }
  }).filter((item) => item.input)
}

export function DatasetView() {
  const toast = useUiStore.getState().toast
  const models = usePromptOptimizerStore((state) => state.models)
  const workspace = usePromptOptimizerStore((state) => state.workspace)
  const draft = usePromptOptimizerStore((state) => state.drafts[state.workspace])
  const [datasets, setDatasets] = useState<Dataset[]>([])
  const [experiments, setExperiments] = useState<Experiment[]>([])
  const [selectedDataset, setSelectedDataset] = useState<Dataset | null>(null)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [itemsText, setItemsText] = useState('')
  const [loading, setLoading] = useState(false)
  const [running, setRunning] = useState(false)
  const [expName, setExpName] = useState('')
  const [expWorkspace, setExpWorkspace] = useState<Workspace>(workspace)
  const [expPrompt, setExpPrompt] = useState(draft.prompt)
  const [expSystem, setExpSystem] = useState('')
  const [expModel, setExpModel] = useState('')
  const [baselineId, setBaselineId] = useState('')
  const [metricsText, setMetricsText] = useState('[]')
  const [compare, setCompare] = useState<ExperimentCompare | null>(null)
  const [compareCandidate, setCompareCandidate] = useState('')
  const [expandedId, setExpandedId] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const load = async () => {
    setLoading(true)
    try {
      const [nextDatasets, nextExperiments] = await Promise.all([promptOptimizerApi.datasets(), promptOptimizerApi.experiments()])
      setDatasets(nextDatasets)
      setExperiments(nextExperiments)
    } catch (error) {
      toast(error instanceof Error ? error.message : t('tools.prompt_optimizer.datasets.load_failed'), 'error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load() }, [])

  const modelOptions = useMemo(() => [
    { value: '', label: t('tools.prompt_optimizer.settings.default_model') },
    ...models.text.map((model) => ({ value: model.id, label: model.label || model.model })),
  ], [models.text])

  const openDataset = async (id: string) => {
    try {
      const dataset = await promptOptimizerApi.dataset(id)
      setSelectedDataset(dataset)
      setName(dataset.name)
      setDescription(dataset.description)
      setItemsText((dataset.items ?? []).map((item) => `${item.input}${item.expected ? ` ||| ${item.expected}` : ''}`).join('\n'))
    } catch (error) {
      toast(error instanceof Error ? error.message : t('tools.prompt_optimizer.datasets.load_failed'), 'error')
    }
  }

  const saveDataset = async () => {
    if (!name.trim()) return
    const items = parseDatasetLines(itemsText)
    if (!items.length) {
      toast(t('tools.prompt_optimizer.datasets.empty_items'), 'warning')
      return
    }
    try {
      const saved = selectedDataset
        ? await promptOptimizerApi.updateDataset(selectedDataset.id, { name: name.trim(), description, items })
        : await promptOptimizerApi.createDataset({ name: name.trim(), description, items })
      toast(t('tools.prompt_optimizer.datasets.saved'), 'success')
      setSelectedDataset(saved)
      await load()
    } catch (error) {
      toast(error instanceof Error ? error.message : t('tools.prompt_optimizer.datasets.save_failed'), 'error')
    }
  }

  const removeDataset = async (id: string) => {
    const ok = await confirm({ title: t('tools.prompt_optimizer.datasets.delete_confirm') })
    if (!ok) return
    try {
      await promptOptimizerApi.deleteDataset(id)
      if (selectedDataset?.id === id) {
        setSelectedDataset(null)
        setName('')
        setDescription('')
        setItemsText('')
      }
      toast(t('tools.prompt_optimizer.datasets.deleted'), 'success')
      await load()
    } catch (error) {
      toast(error instanceof Error ? error.message : t('tools.prompt_optimizer.datasets.save_failed'), 'error')
    }
  }

  const runExperiment = async () => {
    if (!selectedDataset || !expPrompt.trim()) {
      toast(t('tools.prompt_optimizer.experiments.need_input'), 'warning')
      return
    }
    let metrics: MetricDefinition[] = []
    try {
      const parsed = JSON.parse(metricsText || '[]') as unknown
      if (!Array.isArray(parsed)) throw new Error('metrics')
      metrics = parsed as MetricDefinition[]
    } catch {
      toast(t('tools.prompt_optimizer.metrics.invalid_json'), 'error')
      return
    }
    setRunning(true)
    try {
      const experiment = await promptOptimizerApi.createExperiment({
        name: expName.trim() || `${selectedDataset.name} · ${new Date().toLocaleString()}`,
        datasetId: selectedDataset.id,
        workspace: expWorkspace,
        prompt: expPrompt,
        systemPrompt: expSystem,
        ...(expModel ? { modelId: expModel } : {}),
        ...(baselineId ? { baselineExperimentId: baselineId } : {}),
        metrics,
      })
      toast(t('tools.prompt_optimizer.experiments.done'), 'success')
      setExpandedId(experiment.id)
      await load()
    } catch (error) {
      toast(error instanceof Error ? error.message : t('tools.prompt_optimizer.experiments.failed'), 'error')
    } finally {
      setRunning(false)
    }
  }

  const rerun = async (id: string) => {
    setRunning(true)
    try {
      await promptOptimizerApi.rerunExperiment(id)
      toast(t('tools.prompt_optimizer.experiments.done'), 'success')
      await load()
    } catch (error) {
      toast(error instanceof Error ? error.message : t('tools.prompt_optimizer.experiments.failed'), 'error')
    } finally {
      setRunning(false)
    }
  }

  const runCompare = async (candidateId: string, baseId: string) => {
    try {
      setCompareCandidate(candidateId)
      setCompare(await promptOptimizerApi.compareExperiment(candidateId, baseId || undefined))
    } catch (error) {
      toast(error instanceof Error ? error.message : t('tools.prompt_optimizer.experiments.compare_failed'), 'error')
    }
  }

  const exportExperiment = async (id: string, asCsv: boolean) => {
    const experiment = experiments.find((item) => item.id === id)
    if (!experiment) return
    if (asCsv) {
      const header = ['index', 'input', 'output', 'status', 'error', 'inputTokens', 'outputTokens']
      const lines = [header.join(','), ...experiment.runs.map((run) => [
        String(run.itemIndex),
        escapeCsvField(run.input),
        escapeCsvField(run.output),
        run.status,
        escapeCsvField(run.error),
        String(run.usage.inputTokens),
        String(run.usage.outputTokens),
      ].join(','))]
      downloadText(`${experiment.name}.csv`, lines.join('\n'), 'text/csv;charset=utf-8')
      return
    }
    const exported = await promptOptimizerApi.exportExperiment(id)
    downloadText(`${experiment.name}.json`, JSON.stringify(exported, null, 2), 'application/json')
  }

  const importConfig = async (file: File) => {
    if (file.size > 512 * 1024) {
      toast(t('tools.prompt_optimizer.experiments.config_too_large'), 'error')
      return
    }
    try {
      const parsed = JSON.parse(await file.text()) as { config?: Record<string, unknown> } | Record<string, unknown>
      const config = ('config' in parsed && parsed.config ? parsed.config : parsed) as {
        name?: string
        datasetId?: string
        workspace?: Workspace
        prompt?: string
        systemPrompt?: string
        modelId?: string
        baselineExperimentId?: string
        metrics?: MetricDefinition[]
      }
      if (!config.datasetId || !config.prompt) throw new Error('config')
      const replay = await promptOptimizerApi.replayExperiment({
        name: config.name || 'replay',
        datasetId: config.datasetId,
        workspace: config.workspace || 'basic_user',
        prompt: config.prompt,
        systemPrompt: config.systemPrompt || '',
        ...(config.modelId ? { modelId: config.modelId } : {}),
        ...(config.baselineExperimentId ? { baselineExperimentId: config.baselineExperimentId } : {}),
        metrics: config.metrics || [],
      })
      toast(t('tools.prompt_optimizer.experiments.done'), 'success')
      setExpandedId(replay.id)
      await load()
    } catch (error) {
      toast(error instanceof Error ? error.message : t('tools.prompt_optimizer.experiments.config_invalid'), 'error')
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto p-3">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h1 className="text-[length:var(--text-15)] font-semibold text-[var(--text-primary)]">
          {t('tools.prompt_optimizer.datasets.title')}
        </h1>
        <Badge tone="neutral">{datasets.length}</Badge>
        <div className="ml-auto flex gap-1">
          <Button variant="ghost" size="sm" loading={loading} onClick={() => void load()}>
            <RefreshCw size={13} />
            {t('tools.prompt_optimizer.common.reload')}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()}>
            <FileUp size={13} />
            {t('tools.prompt_optimizer.experiments.import_config')}
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept=".json"
            className="hidden"
            aria-label={t('tools.prompt_optimizer.experiments.import_config')}
            onChange={(event) => {
              const file = event.target.files?.[0]
              if (file) void importConfig(file)
              event.target.value = ''
            }}
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[320px_minmax(0,1fr)]">
        <section className="flex flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
          <h2 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
            {t('tools.prompt_optimizer.datasets.list')}
          </h2>
          {datasets.length === 0 ? (
            <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('tools.prompt_optimizer.datasets.empty')}</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {datasets.map((dataset) => (
                <li key={dataset.id} className="flex items-center gap-1 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] px-2 py-1.5">
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left text-[length:var(--text-12)] text-[var(--text-primary)]"
                    onClick={() => void openDataset(dataset.id)}
                  >
                    <span className="block truncate font-medium">{dataset.name}</span>
                    <span className="block text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                      {t('tools.prompt_optimizer.datasets.item_count').replace('{count}', String(dataset.itemCount))}
                    </span>
                  </button>
                  <IconButton label={t('tools.prompt_optimizer.common.delete')} size="xs" onClick={() => void removeDataset(dataset.id)}>
                    <Trash2 size={12} />
                  </IconButton>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="flex flex-col gap-3">
          <div className="flex flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
            <h2 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
              {selectedDataset ? t('tools.prompt_optimizer.datasets.edit') : t('tools.prompt_optimizer.datasets.create')}
            </h2>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Field label={t('tools.prompt_optimizer.datasets.name')}>
                <Input value={name} onChange={(event) => setName(event.target.value)} />
              </Field>
              <Field label={t('tools.prompt_optimizer.datasets.description')}>
                <Input value={description} onChange={(event) => setDescription(event.target.value)} />
              </Field>
            </div>
            <Field label={t('tools.prompt_optimizer.datasets.items')} hint={t('tools.prompt_optimizer.datasets.items_hint')}>
              <Textarea value={itemsText} rows={5} onChange={(event) => setItemsText(event.target.value)} className="font-mono text-[length:var(--text-12)]" />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" size="sm" disabled={!name.trim()} onClick={() => void saveDataset()}>
                <Plus size={13} />
                {t('tools.prompt_optimizer.common.save')}
              </Button>
              {selectedDataset && (
                <Button variant="ghost" size="sm" onClick={() => { setSelectedDataset(null); setName(''); setDescription(''); setItemsText('') }}>
                  {t('tools.prompt_optimizer.datasets.new')}
                </Button>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
            <h2 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
              {t('tools.prompt_optimizer.experiments.run_title')}
            </h2>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Field label={t('tools.prompt_optimizer.experiments.name')}>
                <Input value={expName} onChange={(event) => setExpName(event.target.value)} />
              </Field>
              <Field label={t('tools.prompt_optimizer.workspace.mode')}>
                <SelectMenu
                  label={t('tools.prompt_optimizer.workspace.mode')}
                  value={expWorkspace}
                  options={WORKSPACES.map((value) => ({ value, label: navViewLabel(value) }))}
                  onChange={(value) => setExpWorkspace(value as Workspace)}
                  width={230}
                />
              </Field>
              <Field label={t('tools.prompt_optimizer.workspace.model')}>
                <SelectMenu label={t('tools.prompt_optimizer.workspace.model')} value={expModel} options={modelOptions} onChange={setExpModel} width={240} />
              </Field>
              <Field label={t('tools.prompt_optimizer.experiments.baseline')}>
                <SelectMenu
                  label={t('tools.prompt_optimizer.experiments.baseline')}
                  value={baselineId}
                  options={[{ value: '', label: t('tools.prompt_optimizer.experiments.no_baseline') }, ...experiments.map((item) => ({ value: item.id, label: item.name }))]}
                  onChange={setBaselineId}
                  width={240}
                />
              </Field>
            </div>
            <Field label={t('tools.prompt_optimizer.experiments.prompt')} hint={t('tools.prompt_optimizer.experiments.prompt_hint')}>
              <Textarea value={expPrompt} rows={4} onChange={(event) => setExpPrompt(event.target.value)} className="font-mono text-[length:var(--text-12)]" />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button variant="ghost" size="sm" onClick={() => { setExpWorkspace(workspace); setExpPrompt(draft.prompt); setExpSystem('') }}>
                {t('tools.prompt_optimizer.experiments.use_current')}
              </Button>
              <Button variant="ghost" size="sm" disabled={!draft.optimized} onClick={() => setExpPrompt(draft.optimized)}>
                {t('tools.prompt_optimizer.experiments.use_optimized')}
              </Button>
            </div>
            {expWorkspace === 'basic_system' ? (
              <Field label={t('tools.prompt_optimizer.experiments.user_input')} hint={t('tools.prompt_optimizer.experiments.user_input_hint')}>
                <Input value={expSystem} onChange={(event) => setExpSystem(event.target.value)} placeholder={t('tools.prompt_optimizer.experiments.input_placeholder')} />
              </Field>
            ) : (
              <Field label={t('tools.prompt_optimizer.experiments.system_prompt')}>
                <Textarea value={expSystem} rows={2} onChange={(event) => setExpSystem(event.target.value)} className="font-mono text-[length:var(--text-12)]" />
              </Field>
            )}
            <Field label={t('tools.prompt_optimizer.metrics.json_label')} hint={t('tools.prompt_optimizer.metrics.json_hint')}>
              <Textarea value={metricsText} rows={3} onChange={(event) => setMetricsText(event.target.value)} className="font-mono text-[length:var(--text-11)]" />
            </Field>
            <div className="flex items-center gap-2">
              <Button variant="primary" size="sm" loading={running} disabled={!selectedDataset} onClick={() => void runExperiment()}>
                <Play size={13} />
                {t('tools.prompt_optimizer.experiments.run')}
              </Button>
              {!selectedDataset && <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('tools.prompt_optimizer.experiments.select_dataset')}</span>}
            </div>
          </div>

          <div className="flex flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
            <h2 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
              {t('tools.prompt_optimizer.experiments.list')}
            </h2>
            {experiments.length === 0 ? (
              <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('tools.prompt_optimizer.experiments.empty')}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {experiments.map((experiment) => (
                  <li key={experiment.id} className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] p-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" className="text-left text-[length:var(--text-12)] font-medium text-[var(--text-primary)]" onClick={() => setExpandedId(expandedId === experiment.id ? '' : experiment.id)}>
                        {experiment.name}
                      </button>
                      <Badge tone={experiment.failed ? 'warning' : 'accent'}>{experiment.status}</Badge>
                      <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                        {t('tools.prompt_optimizer.experiments.summary')
                          .replace('{completed}', String(experiment.completed))
                          .replace('{failed}', String(experiment.failed))
                          .replace('{total}', String(experiment.total))}
                      </span>
                      <div className="ml-auto flex items-center gap-1">
                        {experiment.failed > 0 && (
                          <Button variant="ghost" size="sm" loading={running} onClick={() => void rerun(experiment.id)}>
                            <RefreshCw size={12} />
                            {t('tools.prompt_optimizer.experiments.rerun_failed')}
                          </Button>
                        )}
                        {baselineId && baselineId !== experiment.id && (
                          <Button variant="ghost" size="sm" onClick={() => void runCompare(experiment.id, baselineId)}>
                            {t('tools.prompt_optimizer.experiments.compare')}
                          </Button>
                        )}
                        <IconButton label={t('tools.prompt_optimizer.experiments.export_json')} size="xs" onClick={() => void exportExperiment(experiment.id, false)}>
                          <Download size={12} />
                        </IconButton>
                        <Button variant="ghost" size="sm" onClick={() => void exportExperiment(experiment.id, true)}>
                          {t('tools.prompt_optimizer.usage.export')}
                        </Button>
                      </div>
                    </div>
                    {compare && compareCandidate === experiment.id && (
                      <div className="mt-2 flex flex-col gap-1 border-t border-[var(--border-subtle)] pt-2">
                        <div className="flex items-center gap-2 text-[length:var(--text-11)] text-[var(--text-secondary)]">
                          <Badge tone="accent">+{compare.improved}</Badge>
                          <Badge tone="warning">-{compare.regressed}</Badge>
                          <span>{t('tools.prompt_optimizer.experiments.compare_summary')}</span>
                        </div>
                        <ul className="flex flex-col gap-1">
                          {compare.rows.map((row) => (
                            <li key={row.itemIndex} className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-1.5 text-[length:var(--text-11)]">
                              <div className="flex items-center gap-2">
                                <Badge tone={row.changed ? 'accent' : 'neutral'}>{`#${row.itemIndex + 1}${row.changed ? ' · changed' : ''}`}</Badge>
                                <span className="truncate text-[var(--text-tertiary)]">{row.input.slice(0, 120)}</span>
                              </div>
                              <div className="mt-1 grid grid-cols-1 gap-1 sm:grid-cols-2">
                                <pre className="overflow-auto whitespace-pre-wrap rounded bg-[var(--bg-base)] p-1 font-mono">{row.baselineOutput || '-'}</pre>
                                <pre className="overflow-auto whitespace-pre-wrap rounded bg-[var(--bg-base)] p-1 font-mono">{row.candidateOutput || '-'}</pre>
                              </div>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {expandedId === experiment.id && (
                      <ul className="mt-2 flex flex-col gap-1 border-t border-[var(--border-subtle)] pt-2">
                        {experiment.runs.map((run) => (
                          <li key={run.id} className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-1.5 text-[length:var(--text-11)]">
                            <div className="flex items-center gap-2">
                              <Badge tone={run.status === 'failed' ? 'warning' : 'neutral'}>#{run.itemIndex + 1}</Badge>
                              <span className="truncate text-[var(--text-secondary)]">{run.input.slice(0, 120)}</span>
                              <span className="ml-auto text-[var(--text-tertiary)]">{t('tools.prompt_optimizer.experiments.duration').replace('{ms}', String(run.durationMs))}</span>
                            </div>
                            {run.status === 'failed' ? (
                              <p role="alert" className="mt-1 text-[var(--danger)]">{run.error}</p>
                            ) : (
                              <>
                                <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-[var(--bg-base)] p-1 font-mono text-[var(--text-secondary)]">{run.output}</pre>
                                {run.metrics && run.metrics.length > 0 && (
                                  <div className="mt-1 flex flex-wrap gap-1">
                                    {run.metrics.map((metric) => (
                                      <Badge key={metric.id} tone={metric.passed ? 'accent' : 'warning'}>{metric.name}: {metric.passed ? '✓' : '✗'}</Badge>
                                    ))}
                                  </div>
                                )}
                              </>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}