import { useState } from 'react'
import { BarChart3, ImagePlus, Play, Plus, Sparkles, Trash2, Wand2, X } from 'lucide-react'
import { Button, Badge, IconButton } from '../../../../components/primitives'
import { Input, Textarea } from '../../../../components/form'
import { SelectMenu } from '../../../../components/select-menu'
import { Tooltip, confirm } from '../../../../components/overlay'

import { t } from '../../../../lib/i18n'

import type { Workspace } from '@shared/tools/prompt-optimizer/types'

import { usePromptOptimizerStore, isConversationWorkspace, type TestGroup } from '../store'
import { useUiStore } from '../../../../lib/ui-store'

export function toastCopy(): void {
  useUiStore.getState().toast(t('tools.prompt_optimizer.workspace.copied'), 'success')
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error('Could not read the image'))
    reader.readAsDataURL(file)
  })
}

export function TestPanel({ onRun, busy, workspace }: { onRun: (ids?: string[]) => void; busy: boolean; workspace: Workspace }) {
  const draft = usePromptOptimizerStore((s) => s.drafts[workspace])
  const models = usePromptOptimizerStore((s) => s.models)
  const updateDraft = usePromptOptimizerStore((s) => s.updateDraft)
  const isConversation = isConversationWorkspace(workspace)
  const modelOptions = [
    { value: '', label: t('tools.prompt_optimizer.workspace.model_default') },
    ...models.text.map((model) => ({ value: model.id, label: model.label || model.model })),
  ]
  const variants = ['baseline', 'candidate'] as const
  const groupsOf = (variant: TestGroup['variant']) => draft.testGroups.filter((group) => group.variant === variant)
  return (
    <div aria-label={t('tools.prompt_optimizer.workspace.test')} className="flex flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
          {t('tools.prompt_optimizer.workspace.test_groups')}
        </h2>
        <Button variant="secondary" size="sm" loading={busy} disabled={!draft.optimized || busy} onClick={() => onRun()}>
          <Play size={13} />
          {busy ? t('tools.prompt_optimizer.workspace.testing') : t('tools.prompt_optimizer.workspace.run_test')}
        </Button>
      </div>
      {isConversation ? (
        <div className="flex flex-col gap-2">
          <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {t('tools.prompt_optimizer.test.conversation_hint')}
          </p>
          {variants.map((variant) => {
            const group = groupsOf(variant)[0]
            return (
              <div key={variant} className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2">
                <div className="mb-1 flex flex-wrap items-center gap-2">
                  <Badge tone={variant === 'baseline' ? 'neutral' : 'accent'}>
                    {t(variant === 'baseline' ? 'tools.prompt_optimizer.workspace.baseline' : 'tools.prompt_optimizer.workspace.candidate')}
                  </Badge>
                  {group?.status === 'done' && <Badge tone="success">{t('tools.prompt_optimizer.test.done')}</Badge>}
                </div>
                {group?.output ? (
                  <pre aria-label={t('tools.prompt_optimizer.workspace.test_output')} className="max-h-48 overflow-auto whitespace-pre-wrap rounded-[var(--r-sm)] bg-[var(--bg-sunken)] p-2 text-[length:var(--text-12)] text-[var(--text-secondary)]">
                    {group.output}
                  </pre>
                ) : (
                  <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('tools.prompt_optimizer.test.no_output')}</p>
                )}
                {group?.reasoning ? (
                  <div className="mt-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                    {t('tools.prompt_optimizer.test.reasoning')}: {group.reasoning.slice(0, 400)}
                  </div>
                ) : null}
                {group?.toolCalls.length ? (
                  <ul className="mt-1 flex flex-col gap-1" aria-label={t('tools.prompt_optimizer.test.tool_calls')}>
                    {group.toolCalls.map((call, index) => (
                      <li key={`${call.name}-${index}`} className="rounded-[var(--r-sm)] bg-[var(--bg-sunken)] p-1.5 font-mono text-[length:var(--text-11)] text-[var(--text-secondary)]">
                        <span className="font-semibold text-[var(--text-primary)]">{call.name}</span>
                        <span className="ml-1 break-all">{call.arguments.slice(0, 300)}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            )
          })}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {variants.map((variant) => {
            const groups = groupsOf(variant)
            return (
              <div key={variant} className="flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <Badge tone={variant === 'baseline' ? 'neutral' : 'accent'}>
                    {t(variant === 'baseline' ? 'tools.prompt_optimizer.workspace.baseline' : 'tools.prompt_optimizer.workspace.candidate')}
                  </Badge>
                  <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{groups.length}</span>
                </div>
                {groups.length === 0 ? (
                  <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                    {t('tools.prompt_optimizer.workspace.no_variant_groups')}
                  </p>
                ) : groups.map((group) => {
                  const index = draft.testGroups.findIndex((entry) => entry.id === group.id)
                  return (
                    <div key={group.id} className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2">
                      <div className="mb-1 flex flex-wrap items-center gap-2">
                        <Badge tone="neutral">{index + 1}</Badge>
                        <SelectMenu
                          label={t('tools.prompt_optimizer.workspace.variant')}
                          value={group.variant}
                          options={[
                            { value: 'baseline', label: t('tools.prompt_optimizer.workspace.baseline') },
                            { value: 'candidate', label: t('tools.prompt_optimizer.workspace.candidate') },
                          ]}
                          onChange={(value) => updateDraft({
                            testGroups: draft.testGroups.map((entry) => entry.id === group.id ? { ...entry, variant: value === 'candidate' ? 'candidate' : 'baseline' } : entry),
                          })}
                          width={130}
                          size="sm"
                        />
                        <SelectMenu
                          label={t('tools.prompt_optimizer.workspace.group_model')}
                          value={group.modelId}
                          options={modelOptions}
                          onChange={(value) => updateDraft({
                            testGroups: draft.testGroups.map((entry) => entry.id === group.id ? { ...entry, modelId: value } : entry),
                          })}
                          width={190}
                          size="sm"
                        />
                        <div className="ml-auto flex items-center gap-1">
                          <IconButton
                            label={t('tools.prompt_optimizer.workspace.run_all_groups')}
                            size="xs"
                            disabled={busy || !draft.optimized}
                            onClick={() => onRun([group.id])}
                          >
                            <Play size={12} />
                          </IconButton>
                          <IconButton
                            label={t('tools.prompt_optimizer.workspace.remove_group')}
                            size="xs"
                            disabled={draft.testGroups.length <= 1}
                            onClick={() => updateDraft({ testGroups: draft.testGroups.filter((entry) => entry.id !== group.id) })}
                          >
                            <Trash2 size={12} />
                          </IconButton>
                        </div>
                      </div>
                      <Textarea
                        aria-label={`${t('tools.prompt_optimizer.workspace.test_input')} ${index + 1}`}
                        value={group.input}
                        rows={2}
                        onChange={(event) => updateDraft({
                          testGroups: draft.testGroups.map((entry) => entry.id === group.id ? { ...entry, input: event.target.value } : entry),
                        })}
                        placeholder={t('tools.prompt_optimizer.workspace.test_input')}
                        className="w-full text-[length:var(--text-12)]"
                      />
                      {group.output && (
                        <pre aria-label={t('tools.prompt_optimizer.workspace.test_output')} className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded-[var(--r-sm)] bg-[var(--bg-sunken)] p-2 text-[length:var(--text-12)] text-[var(--text-secondary)]">
                          {group.output}
                        </pre>
                      )}
                      {group.toolCalls.length > 0 && (
                        <div className="mt-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                          {t('tools.prompt_optimizer.test.tool_calls')}: {group.toolCalls.map((call) => call.name).join(', ')}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )
          })}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => updateDraft({
              testGroups: [...draft.testGroups, { id: `g${Date.now().toString(36)}`, input: '', output: '', reasoning: '', toolCalls: [], status: 'idle', variant: 'candidate', modelId: '' }],
            })}
          >
            <Plus size={13} />
            {t('tools.prompt_optimizer.workspace.add_group')}
          </Button>
        </div>
      )}
      {draft.testReasoning && (
        <div className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {t('tools.prompt_optimizer.test.reasoning')}: {draft.testReasoning.slice(0, 400)}
        </div>
      )}
    </div>
  )
}

export function EvaluationPanel({ evaluation, busy, onEvaluate, onRewrite, focus, onFocus, hasCompare }: {
  evaluation: import('../prompt-optimizer-store-support').WorkspaceDraft['evaluation']
  busy: boolean
  onEvaluate: (type: 'result' | 'compare' | 'structured' | 'prompt-only') => void
  onRewrite: () => void
  focus: string
  onFocus: (focus: string) => void
  hasCompare: boolean
}) {
  const [showRaw, setShowRaw] = useState(false)
  return (
    <div role="region" aria-label={t('tools.prompt_optimizer.workspace.evaluate')} className="flex flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
          {t('tools.prompt_optimizer.workspace.evaluate')}
        </h2>
        {evaluation?.score !== null && evaluation?.score !== undefined && (
          <Badge tone="success">{t('tools.prompt_optimizer.evaluation.score')} {evaluation.score}</Badge>
        )}
      </div>
      <Input
        aria-label={t('tools.prompt_optimizer.workspace.focus')}
        value={focus}
        onChange={(event) => onFocus(event.target.value)}
        placeholder={t('tools.prompt_optimizer.workspace.focus_placeholder')}
      />
      <div className="flex flex-wrap gap-1">
        <Button variant="secondary" size="sm" loading={busy} onClick={() => onEvaluate('result')}>
          <BarChart3 size={13} />
          {busy ? t('tools.prompt_optimizer.workspace.evaluating') : t('tools.prompt_optimizer.workspace.evaluate')}
        </Button>
        <Tooltip label={hasCompare ? t('tools.prompt_optimizer.workspace.compare') : t('tools.prompt_optimizer.evaluation.compare_hint')}>
          <Button variant="ghost" size="sm" loading={busy} disabled={!hasCompare} onClick={() => onEvaluate('compare')}>
            {t('tools.prompt_optimizer.workspace.compare')}
          </Button>
        </Tooltip>
        <Button variant="ghost" size="sm" loading={busy} disabled={!hasCompare} onClick={() => onEvaluate('structured')}>
          {t('tools.prompt_optimizer.evaluation.structured')}
        </Button>
        <Button variant="ghost" size="sm" loading={busy} disabled={!evaluation} onClick={onRewrite}>
          <Wand2 size={13} />
          {busy ? t('tools.prompt_optimizer.workspace.rewriting') : t('tools.prompt_optimizer.workspace.rewrite')}
        </Button>
      </div>
      {!evaluation ? (
        <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('tools.prompt_optimizer.evaluation.none')}</p>
      ) : (
        <div className="flex flex-col gap-2 text-[length:var(--text-12)] text-[var(--text-secondary)]">
          {evaluation.comparison?.winner && (
            <p className="font-medium text-[var(--text-primary)]">
              {t('tools.prompt_optimizer.evaluation.winner').replace('{label}', evaluation.comparison.winner)}
            </p>
          )}
          {evaluation.verdict && (
            <div>
              <span className="font-medium text-[var(--text-primary)]">{t('tools.prompt_optimizer.evaluation.verdict')}: </span>
              {evaluation.verdict}
            </div>
          )}
          {evaluation.strengths.length > 0 && (
            <div>
              <span className="font-medium text-[var(--text-primary)]">{t('tools.prompt_optimizer.evaluation.strengths')}: </span>
              {evaluation.strengths.join(' · ')}
            </div>
          )}
          {evaluation.weaknesses.length > 0 && (
            <div>
              <span className="font-medium text-[var(--text-primary)]">{t('tools.prompt_optimizer.evaluation.weaknesses')}: </span>
              {evaluation.weaknesses.join(' · ')}
            </div>
          )}
          {evaluation.suggestions.length > 0 && (
            <p className="font-medium text-[var(--text-primary)]">{t('tools.prompt_optimizer.evaluation.suggestions')}</p>
          )}
          {evaluation.suggestions.length > 0 && (
            <ul className="list-disc pl-4">
              {evaluation.suggestions.map((item, index) => <li key={index}>{item}</li>)}
            </ul>
          )}
          <button
            type="button"
            className="self-start text-[length:var(--text-11)] text-[var(--text-tertiary)] underline"
            onClick={() => setShowRaw((current) => !current)}
            aria-expanded={showRaw}
          >
            {t('tools.prompt_optimizer.evaluation.raw')}
          </button>
          {showRaw && (
            <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded-[var(--r-sm)] bg-[var(--bg-base)] p-2 font-mono text-[length:var(--text-11)]">
              {evaluation.raw}
            </pre>
          )}
        </div>
      )}
    </div>
  )
}

export function ImageReferences({ assets, onPick, onGenerate, onRemove, onUnderstand, disabled, hasImageModel, supportsGeneration, gallery, onUseImage, onDeleteImage }: {
  assets: ({ id: string; mime: string } | undefined)[]
  onPick: () => void
  onGenerate: () => void
  onRemove: (id: string) => void
  onUnderstand: (id: string) => void
  disabled: boolean
  hasImageModel: boolean
  supportsGeneration: boolean
  gallery: { id: string; mime: string }[]
  onUseImage: (id: string) => void
  onDeleteImage: (id: string) => void
}) {
  const generateDisabled = disabled || !hasImageModel || !supportsGeneration
  return (
    <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] p-2">
      <div className="mb-2 flex items-center gap-2">
        <ImagePlus size={13} className="text-[var(--text-tertiary)]" aria-hidden="true" />
        <span className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
          {t('tools.prompt_optimizer.workspace.references')}
        </span>
        <Button variant="ghost" size="sm" onClick={onPick} disabled={disabled}>
          {t('tools.prompt_optimizer.workspace.add_reference')}
        </Button>
      </div>
      {assets.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-2">
          {assets.map((asset) => asset && (
            <div key={asset.id} className="relative h-16 w-16 overflow-hidden rounded-[var(--r-sm)] border border-[var(--border-subtle)]">
              <img src={`/api/tools/prompt-optimizer/assets/${asset.id}`} alt={t('tools.prompt_optimizer.workspace.reference_image')} className="h-full w-full object-cover" />
              <IconButton
                label={t('tools.prompt_optimizer.workspace.extract_from_image')}
                size="xs"
                className="absolute left-0 top-0"
                onClick={() => onUnderstand(asset.id)}
              >
                <Sparkles size={11} />
              </IconButton>
              <IconButton
                label={t('tools.prompt_optimizer.workspace.remove_message')}
                size="xs"
                className="absolute right-0 top-0"
                onClick={() => onRemove(asset.id)}
              >
                <X size={11} />
              </IconButton>
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <Button variant="secondary" size="sm" onClick={onGenerate} disabled={generateDisabled}>
          {disabled ? t('tools.prompt_optimizer.workspace.generating_image') : t('tools.prompt_optimizer.workspace.generate_image')}
        </Button>
        <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {t('tools.prompt_optimizer.image.generate_hint')}
        </span>
      </div>
      {!hasImageModel && (
        <p className="mt-1 text-[length:var(--text-11)] text-[var(--warning)]">
          {t('tools.prompt_optimizer.workspace.image_model_missing')}
        </p>
      )}
      {!supportsGeneration && (
        <p className="mt-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {t('tools.prompt_optimizer.workspace.image_edit_unavailable')}
        </p>
      )}
      <div className="mt-2 border-t border-[var(--border-subtle)] pt-2">
        <div className="mb-1 text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">
          {t('tools.prompt_optimizer.image.title')} · {t('tools.prompt_optimizer.image.gallery')}
        </div>
        {gallery.length === 0 ? (
          <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('tools.prompt_optimizer.image.empty')}</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {gallery.slice(0, 12).map((asset) => (
              <div key={asset.id} className="group relative h-14 w-14 overflow-hidden rounded-[var(--r-sm)] border border-[var(--border-subtle)]">
                <button
                  type="button"
                  aria-label={t('tools.prompt_optimizer.workspace.add_reference')}
                  onClick={() => onUseImage(asset.id)}
                  className="h-full w-full"
                >
                  <img src={`/api/tools/prompt-optimizer/assets/${asset.id}`} alt={t('tools.prompt_optimizer.workspace.reference_image')} className="h-full w-full object-cover" />
                </button>
                <IconButton
                  label={t('tools.prompt_optimizer.image.delete_confirm')}
                  size="xs"
                  className="absolute right-0 top-0"
                  onClick={() => {
                    void confirm({ title: t('tools.prompt_optimizer.image.delete_confirm'), tone: 'danger' })
                      .then((ok) => { if (ok) onDeleteImage(asset.id) })
                  }}
                >
                  <X size={10} />
                </IconButton>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

