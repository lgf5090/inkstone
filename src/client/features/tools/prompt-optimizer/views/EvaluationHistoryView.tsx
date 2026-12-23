/**
 * Evaluation history and feedback-driven optimization. Evaluations can be inspected, deleted and
 * compared side by side; the feedback tab builds a structured report from bad cases and applies
 * the rewritten prompt to its workspace as a new version.
 */
import { useEffect, useMemo, useState } from 'react'
import { GitCompare, RefreshCw, Sparkles, Trash2 } from 'lucide-react'
import { Badge, Button, IconButton } from '../../../../components/primitives'
import { Field, Input, Textarea } from '../../../../components/form'
import { SelectMenu } from '../../../../components/select-menu'
import { Modal, confirm } from '../../../../components/overlay'
import { t } from '../../../../lib/i18n'
import { useUiStore } from '../../../../lib/ui-store'
import { WORKSPACES, type EvaluationRecord, type OptimizationReport, type PromptRecord, type Workspace } from '@shared/tools/prompt-optimizer/types'
import { diffWords, diffStats } from '@shared/tools/prompt-optimizer/prompt-diff'
import { promptOptimizerApi } from '../api'
import { navViewLabel, usePromptOptimizerStore } from '../store'

interface BadcaseRow { input: string; output: string; feedback: string; expected: string }

const PAGE_SIZE = 20

function payloadText(record: EvaluationRecord): string {
  const payload = record.payload as Record<string, unknown>
  if (typeof payload.rewrittenPrompt === 'string') return payload.rewrittenPrompt
  if (typeof payload.feedback === 'string') return payload.feedback
  return record.verdict
}

export function EvaluationHistoryView() {
  const toast = useUiStore.getState().toast
  const workspace = usePromptOptimizerStore((state) => state.workspace)
  const draft = usePromptOptimizerStore((state) => state.drafts[state.workspace])
  const models = usePromptOptimizerStore((state) => state.models)
  const setWorkspace = usePromptOptimizerStore((state) => state.setWorkspace)
  const [tab, setTab] = useState<'history' | 'feedback'>('history')
  const [records, setRecords] = useState<EvaluationRecord[]>([])
  const [filterWorkspace, setFilterWorkspace] = useState<string>('')
  const [offset, setOffset] = useState(0)
  const [loading, setLoading] = useState(false)
  const [detail, setDetail] = useState<EvaluationRecord | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [compare, setCompare] = useState<[EvaluationRecord, EvaluationRecord] | null>(null)
  const [badcases, setBadcases] = useState<BadcaseRow[]>([{ input: '', output: '', feedback: '', expected: '' }])
  const [feedbackPrompt, setFeedbackPrompt] = useState(draft.prompt)
  const [referenceAnswer, setReferenceAnswer] = useState('')
  const [knowledge, setKnowledge] = useState('')
  const [mode, setMode] = useState<'quality' | 'cost'>('quality')
  const [budgetHint, setBudgetHint] = useState('')
  const [feedbackWorkspace, setFeedbackWorkspace] = useState<Workspace>(workspace)
  const [modelId, setModelId] = useState('')
  const [running, setRunning] = useState(false)
  const [report, setReport] = useState<{ report: OptimizationReport; record: PromptRecord } | null>(null)

  const load = async (nextOffset = offset) => {
    setLoading(true)
    try {
      const next = await promptOptimizerApi.evaluations({ workspace: filterWorkspace || undefined, limit: PAGE_SIZE, offset: nextOffset })
      setRecords(next)
      setOffset(nextOffset)
    } catch (error) {
      toast(error instanceof Error ? error.message : t('tools.prompt_optimizer.evaluations.load_failed'), 'error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load(0) }, [filterWorkspace])

  const workspaceOptions = useMemo(() => [
    { value: '', label: t('tools.prompt_optimizer.evaluations.all_workspaces') },
    ...WORKSPACES.map((value) => ({ value, label: navViewLabel(value) })),
  ], [])

  const toggleSelect = (id: string) => {
    setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : current.length >= 2 ? [current[1]!, id] : [...current, id])
  }

  const openCompare = () => {
    const [first, second] = selected.map((id) => records.find((item) => item.id === id)).filter((item): item is EvaluationRecord => Boolean(item))
    if (first && second) setCompare([first, second])
  }

  const remove = async (id: string) => {
    const ok = await confirm({ title: t('tools.prompt_optimizer.evaluations.delete_confirm'), tone: 'danger' })
    if (!ok) return
    try {
      await promptOptimizerApi.deleteEvaluation(id)
      setSelected((current) => current.filter((item) => item !== id))
      if (detail?.id === id) setDetail(null)
      toast(t('tools.prompt_optimizer.evaluations.deleted'), 'success')
      await load(offset)
    } catch (error) {
      toast(error instanceof Error ? error.message : t('tools.prompt_optimizer.evaluations.delete_failed'), 'error')
    }
  }

  const submitFeedback = async () => {
    const valid = badcases.filter((row) => row.input.trim() || row.output.trim() || row.feedback.trim())
    if (!feedbackPrompt.trim() || !valid.length) {
      toast(t('tools.prompt_optimizer.feedback.need_input'), 'warning')
      return
    }
    setRunning(true)
    try {
      const result = await promptOptimizerApi.optimizeFromFeedback({
        workspace: feedbackWorkspace,
        prompt: feedbackPrompt,
        badcases: valid,
        referenceAnswer,
        knowledge,
        mode,
        budgetHint,
        ...(modelId ? { modelId } : {}),
        ...(feedbackWorkspace === workspace && draft.chainId ? { chainId: draft.chainId } : {}),
        ...(feedbackWorkspace === workspace && draft.currentVersionId ? { sourceRecordId: draft.currentVersionId } : {}),
      })
      setReport({ report: result.report, record: result.record })
      toast(t('tools.prompt_optimizer.feedback.done'), 'success')
      await load(0)
    } catch (error) {
      toast(error instanceof Error ? error.message : t('tools.prompt_optimizer.feedback.failed'), 'error')
    } finally {
      setRunning(false)
    }
  }

  const applyReport = async () => {
    if (!report) return
    try {
      const record = report.record
      await setWorkspace(record.workspace, {
        prompt: record.originalPrompt,
        optimized: record.optimizedPrompt,
        reasoning: record.reasoning,
        chainId: record.chainId,
        versions: [record],
        currentVersionId: record.id,
        evaluation: null,
        label: record.label ?? '',
      })
      toast(t('tools.prompt_optimizer.feedback.applied'), 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : t('tools.prompt_optimizer.feedback.failed'), 'error')
    }
  }

  const compareDiff = useMemo(() => {
    if (!compare) return null
    const parts = diffWords(payloadText(compare[0]), payloadText(compare[1]))
    return { parts, stats: diffStats(parts) }
  }, [compare])

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto p-3">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h1 className="text-[length:var(--text-15)] font-semibold text-[var(--text-primary)]">
          {t('tools.prompt_optimizer.evaluations.title')}
        </h1>
        <div className="flex gap-1">
          <Button variant={tab === 'history' ? 'primary' : 'ghost'} size="sm" onClick={() => setTab('history')}>
            {t('tools.prompt_optimizer.evaluations.tab_history')}
          </Button>
          <Button variant={tab === 'feedback' ? 'primary' : 'ghost'} size="sm" onClick={() => setTab('feedback')}>
            <Sparkles size={13} />
            {t('tools.prompt_optimizer.feedback.title')}
          </Button>
        </div>
        {tab === 'history' && (
          <div className="ml-auto flex items-center gap-1">
            <SelectMenu label={t('tools.prompt_optimizer.evaluations.filter_workspace')} value={filterWorkspace} options={workspaceOptions} onChange={setFilterWorkspace} width={200} />
            <Button variant="secondary" size="sm" disabled={selected.length !== 2} onClick={openCompare}>
              <GitCompare size={13} />
              {t('tools.prompt_optimizer.evaluations.compare')}
            </Button>
            <Button variant="ghost" size="sm" loading={loading} onClick={() => void load(offset)}>
              <RefreshCw size={13} />
              {t('tools.prompt_optimizer.common.reload')}
            </Button>
          </div>
        )}
      </div>

      {tab === 'history' ? (
        <>
          {records.length === 0 ? (
            <p className="p-4 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
              {loading ? t('tools.prompt_optimizer.common.loading') : t('tools.prompt_optimizer.evaluations.empty')}
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {records.map((record) => (
                <li key={record.id} className="flex items-start gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-2">
                  <input
                    type="checkbox"
                    aria-label={t('tools.prompt_optimizer.evaluations.select')}
                    checked={selected.includes(record.id)}
                    onChange={() => toggleSelect(record.id)}
                    className="mt-1"
                  />
                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setDetail(record)}>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="accent">{record.evaluationType}</Badge>
                      {record.score !== null && <Badge tone="neutral">{record.score}</Badge>}
                      <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{navViewLabel(record.workspace as Workspace)}</span>
                      <span className="ml-auto text-[length:var(--text-11)] text-[var(--text-tertiary)]">{new Date(record.createdAt).toLocaleString()}</span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[length:var(--text-12)] text-[var(--text-tertiary)]">{record.verdict}</p>
                  </button>
                  <IconButton label={t('tools.prompt_optimizer.common.delete')} size="xs" onClick={() => void remove(record.id)}>
                    <Trash2 size={12} />
                  </IconButton>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-3 flex items-center justify-center gap-2">
            <Button variant="ghost" size="sm" disabled={offset === 0 || loading} onClick={() => void load(Math.max(0, offset - PAGE_SIZE))}>
              {t('tools.prompt_optimizer.evaluations.prev_page')}
            </Button>
            <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{(offset / PAGE_SIZE) + 1}</span>
            <Button variant="ghost" size="sm" disabled={records.length < PAGE_SIZE || loading} onClick={() => void load(offset + PAGE_SIZE)}>
              {t('tools.prompt_optimizer.evaluations.next_page')}
            </Button>
          </div>
        </>
      ) : (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <section className="flex flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
            <h2 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('tools.prompt_optimizer.feedback.form_title')}</h2>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Field label={t('tools.prompt_optimizer.workspace.mode')}>
                <SelectMenu
                  label={t('tools.prompt_optimizer.workspace.mode')}
                  value={feedbackWorkspace}
                  options={WORKSPACES.map((value) => ({ value, label: navViewLabel(value) }))}
                  onChange={(value) => setFeedbackWorkspace(value as Workspace)}
                  width={230}
                />
              </Field>
              <Field label={t('tools.prompt_optimizer.workspace.model')}>
                <SelectMenu
                  label={t('tools.prompt_optimizer.workspace.model')}
                  value={modelId}
                  options={[{ value: '', label: t('tools.prompt_optimizer.settings.default_model') }, ...models.text.map((model) => ({ value: model.id, label: model.label || model.model }))]}
                  onChange={setModelId}
                  width={230}
                />
              </Field>
            </div>
            <Field label={t('tools.prompt_optimizer.feedback.prompt')}>
              <Textarea value={feedbackPrompt} rows={5} onChange={(event) => setFeedbackPrompt(event.target.value)} className="font-mono text-[length:var(--text-12)]" />
            </Field>
            <div className="flex flex-col gap-2">
              {badcases.map((row, index) => (
                <div key={index} className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] p-2">
                  <div className="mb-1 flex items-center justify-between">
                    <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">#{index + 1}</span>
                    {badcases.length > 1 && (
                      <IconButton label={t('tools.prompt_optimizer.common.delete')} size="xs" onClick={() => setBadcases((rows) => rows.filter((_, i) => i !== index))}>
                        <Trash2 size={11} />
                      </IconButton>
                    )}
                  </div>
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    <Textarea aria-label={`${t('tools.prompt_optimizer.feedback.badcase_input')} ${index + 1}`} placeholder={t('tools.prompt_optimizer.feedback.badcase_input')} rows={2} value={row.input} onChange={(event) => setBadcases((rows) => rows.map((item, i) => i === index ? { ...item, input: event.target.value } : item))} />
                    <Textarea aria-label={`${t('tools.prompt_optimizer.feedback.badcase_output')} ${index + 1}`} placeholder={t('tools.prompt_optimizer.feedback.badcase_output')} rows={2} value={row.output} onChange={(event) => setBadcases((rows) => rows.map((item, i) => i === index ? { ...item, output: event.target.value } : item))} />
                    <Textarea aria-label={`${t('tools.prompt_optimizer.feedback.badcase_feedback')} ${index + 1}`} placeholder={t('tools.prompt_optimizer.feedback.badcase_feedback')} rows={2} value={row.feedback} onChange={(event) => setBadcases((rows) => rows.map((item, i) => i === index ? { ...item, feedback: event.target.value } : item))} />
                    <Textarea aria-label={`${t('tools.prompt_optimizer.feedback.badcase_expected')} ${index + 1}`} placeholder={t('tools.prompt_optimizer.feedback.badcase_expected')} rows={2} value={row.expected} onChange={(event) => setBadcases((rows) => rows.map((item, i) => i === index ? { ...item, expected: event.target.value } : item))} />
                  </div>
                </div>
              ))}
              <Button variant="ghost" size="sm" disabled={badcases.length >= 20} onClick={() => setBadcases((rows) => [...rows, { input: '', output: '', feedback: '', expected: '' }])}>
                {t('tools.prompt_optimizer.feedback.add_badcase')}
              </Button>
            </div>
            <Field label={t('tools.prompt_optimizer.feedback.reference_answer')}>
              <Textarea value={referenceAnswer} rows={2} onChange={(event) => setReferenceAnswer(event.target.value)} />
            </Field>
            <Field label={t('tools.prompt_optimizer.feedback.knowledge')}>
              <Textarea value={knowledge} rows={2} onChange={(event) => setKnowledge(event.target.value)} />
            </Field>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Field label={t('tools.prompt_optimizer.feedback.mode')}>
                <SelectMenu
                  label={t('tools.prompt_optimizer.feedback.mode')}
                  value={mode}
                  options={[
                    { value: 'quality', label: t('tools.prompt_optimizer.feedback.mode_quality') },
                    { value: 'cost', label: t('tools.prompt_optimizer.feedback.mode_cost') },
                  ]}
                  onChange={(value) => setMode(value as 'quality' | 'cost')}
                  width={200}
                />
              </Field>
              <Field label={t('tools.prompt_optimizer.feedback.budget_hint')}>
                <Input value={budgetHint} onChange={(event) => setBudgetHint(event.target.value)} placeholder={t('tools.prompt_optimizer.feedback.budget_hint_placeholder')} />
              </Field>
            </div>
            <Button variant="primary" size="sm" loading={running} onClick={() => void submitFeedback()}>
              <Sparkles size={13} />
              {t('tools.prompt_optimizer.feedback.submit')}
            </Button>
          </section>

          <section className="flex flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
            <h2 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('tools.prompt_optimizer.feedback.report_title')}</h2>
            {!report ? (
              <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('tools.prompt_optimizer.feedback.report_empty')}</p>
            ) : (
              <>
                <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{report.report.summary}</p>
                <div className="flex flex-wrap gap-2 text-[length:var(--text-11)]">
                  <Badge tone="neutral">{t('tools.prompt_optimizer.feedback.estimated_calls').replace('{count}', String(report.report.estimatedCalls))}</Badge>
                  <Badge tone="accent">{t('tools.prompt_optimizer.feedback.budget_calls').replace('{count}', String(report.report.budgetCalls))}</Badge>
                  <Badge tone="neutral">{report.report.mode === 'cost' ? t('tools.prompt_optimizer.feedback.mode_cost') : t('tools.prompt_optimizer.feedback.mode_quality')}</Badge>
                </div>
                <div>
                  <h3 className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">{t('tools.prompt_optimizer.feedback.root_causes')}</h3>
                  <ul className="list-disc pl-5 text-[length:var(--text-12)] text-[var(--text-secondary)]">
                    {report.report.rootCauses.map((item, index) => <li key={index}>{item}</li>)}
                  </ul>
                </div>
                <div>
                  <h3 className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">{t('tools.prompt_optimizer.feedback.suggestions')}</h3>
                  <ul className="list-disc pl-5 text-[length:var(--text-12)] text-[var(--text-secondary)]">
                    {report.report.suggestions.map((item, index) => <li key={index}>{item}</li>)}
                  </ul>
                </div>
                <div>
                  <h3 className="mb-1 text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">{t('tools.prompt_optimizer.feedback.rewritten')}</h3>
                  <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2 font-mono text-[length:var(--text-12)] text-[var(--text-secondary)]">{report.report.rewrittenPrompt}</pre>
                </div>
                <Button variant="primary" size="sm" onClick={() => void applyReport()}>
                  {t('tools.prompt_optimizer.feedback.apply')}
                </Button>
              </>
            )}
          </section>
        </div>
      )}

      <Modal open={detail !== null} onClose={() => setDetail(null)} title={t('tools.prompt_optimizer.evaluations.detail_title')} width={720}>
        {detail && (
          <div className="flex flex-col gap-2 text-[length:var(--text-12)]">
            <div className="flex flex-wrap gap-2">
              <Badge tone="accent">{detail.evaluationType}</Badge>
              {detail.score !== null && <Badge tone="neutral">{detail.score}</Badge>}
              <span className="text-[var(--text-tertiary)]">{new Date(detail.createdAt).toLocaleString()}</span>
            </div>
            <p className="text-[var(--text-secondary)]">{detail.verdict}</p>
            <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-2 font-mono text-[length:var(--text-11)] text-[var(--text-secondary)]">{JSON.stringify(detail.payload, null, 2)}</pre>
          </div>
        )}
      </Modal>

      <Modal open={compare !== null} onClose={() => setCompare(null)} title={t('tools.prompt_optimizer.evaluations.compare_title')} width={860}>
        {compare && compareDiff && (
          <div className="flex flex-col gap-3 text-[length:var(--text-12)]">
            <div className="grid grid-cols-2 gap-2">
              {[compare[0], compare[1]].map((item, index) => (
                <div key={item.id} className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-2">
                  <div className="flex items-center gap-2">
                    <Badge tone="accent">{index === 0 ? 'A' : 'B'}</Badge>
                    <span className="text-[var(--text-tertiary)]">{item.evaluationType}</span>
                    {item.score !== null && <Badge tone="neutral">{item.score}</Badge>}
                  </div>
                  <p className="mt-1 text-[var(--text-secondary)]">{item.verdict}</p>
                </div>
              ))}
            </div>
            <div className="flex gap-2 text-[length:var(--text-11)]">
              <Badge tone="accent">+{compareDiff.stats.added}</Badge>
              <Badge tone="warning">-{compareDiff.stats.removed}</Badge>
            </div>
            <pre className="max-h-[50vh] overflow-auto whitespace-pre-wrap rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2 font-mono text-[length:var(--text-12)]">
              {compareDiff.parts.map((part, index) => (
                <span
                  key={index}
                  className={part.type === 'add' ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]' : part.type === 'remove' ? 'bg-[var(--warning-soft)] text-[var(--warning)] line-through' : 'text-[var(--text-secondary)]'}
                >
                  {part.value}
                </span>
              ))}
            </pre>
          </div>
        )}
      </Modal>
    </div>
  )
}