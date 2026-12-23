/**
 * Result pane of the prompt workspace: the editable optimized prompt, provenance metadata,
 * version history controls and the iterate row.
 */
import { Copy, GitCompare, RefreshCw } from 'lucide-react'
import { Badge, Button, IconButton } from '../../../../../components/primitives'
import { Field, Input, Textarea } from '../../../../../components/form'
import { Tooltip } from '../../../../../components/overlay'
import { t } from '../../../../../lib/i18n'
import { copyText } from '../../../../../lib/clipboard'
import type { PromptRecord } from '@shared/tools/prompt-optimizer/types'
import type { PromptOptimizerState, WorkspaceDraft } from '../../store'
import { toastCopy } from '../workspace-view-panels'

export function WorkspaceResultPane({ draft, busy, onOptimizedChange, onLabelChange, onIterateInputChange, onRestore, onCompare, onIterate }: {
  draft: WorkspaceDraft
  busy: PromptOptimizerState['busy']
  onOptimizedChange: (value: string) => void
  onLabelChange: (value: string) => void
  onIterateInputChange: (value: string) => void
  onRestore: (record: PromptRecord) => void
  onCompare: (record: PromptRecord) => void
  onIterate: () => void
}) {
  return (
    <div className="mt-1 flex min-h-[220px] flex-1 flex-col">
      <span role="log" aria-live="polite" className="sr-only">
        {busy === 'optimize' ? t('tools.prompt_optimizer.workspace.optimizing') : draft.optimized ? t('tools.prompt_optimizer.workspace.result_ready') : ''}
      </span>
      <div className="mb-2 flex items-center gap-2">
        <h2 className="text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
          {t('tools.prompt_optimizer.workspace.result')}
        </h2>
        {draft.versions.length > 0 && <Badge tone="accent">{t('tools.prompt_optimizer.workspace.version').replace('{version}', String(draft.versions.length))}</Badge>}
        <Input
          aria-label={t('tools.prompt_optimizer.workspace.version_label')}
          value={draft.label ?? ''}
          onChange={(event) => onLabelChange(event.target.value)}
          placeholder={t('tools.prompt_optimizer.workspace.version_label')}
          className="ml-2 max-w-[180px]"
        />
        <div className="ml-auto flex items-center gap-1">
          {draft.optimized && (
            <Tooltip label={t('tools.prompt_optimizer.workspace.copy')}>
              <IconButton
                label={t('tools.prompt_optimizer.workspace.copy')}
                size="xs"
                onClick={() => void copyText(draft.optimized).then((ok) => {
                  if (ok) toastCopy()
                })}
              >
                <Copy size={13} />
              </IconButton>
            </Tooltip>
          )}
        </div>
      </div>
      <Textarea
        aria-label={t('tools.prompt_optimizer.workspace.result')}
        value={draft.optimized}
        onChange={(event) => onOptimizedChange(event.target.value)}
        placeholder={t('tools.prompt_optimizer.workspace.result_placeholder')}
        className="min-h-[180px] w-full flex-1 font-mono text-[length:var(--text-13)]"
      />
      {draft.reasoning && (
        <details className="mt-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] p-2">
          <summary className="cursor-pointer text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {t('tools.prompt_optimizer.test.reasoning')}
          </summary>
          <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {draft.reasoning}
          </pre>
        </details>
      )}
      {draft.usage && (
        <div className="mt-2 flex flex-wrap items-center gap-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          <Badge tone={draft.usage.cachedInputTokens > 0 ? 'success' : 'neutral'}>
            {t('tools.prompt_optimizer.usage.cache')}
          </Badge>
          <span>
            {t('tools.prompt_optimizer.usage.cache_stats')
              .replace('{hit}', String(draft.usage.cachedInputTokens))
              .replace('{miss}', String(draft.usage.cacheMissTokens))
              .replace('{pct}', String(draft.usage.inputTokens ? Math.round((draft.usage.cachedInputTokens / draft.usage.inputTokens) * 100) : 0))}
          </span>
          <span>
            {t('tools.prompt_optimizer.usage.tokens')
              .replace('{input}', String(draft.usage.inputTokens))
              .replace('{output}', String(draft.usage.outputTokens))}
          </span>
        </div>
      )}
      {draft.versions.length > 1 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {draft.versions.map((record) => (
            <div key={record.id} className="flex items-center gap-0.5">
              <Tooltip label={record.label || record.source || t('tools.prompt_optimizer.workspace.restore_version')}>
                <Button
                  variant={record.id === draft.currentVersionId || record.optimizedPrompt === draft.optimized ? 'primary' : 'ghost'}
                  size="sm"
                  onClick={() => onRestore(record)}
                >
                  {t('tools.prompt_optimizer.workspace.version').replace('{version}', String(record.version))}
                  {(record.label || record.source) ? ` · ${record.label || record.source}` : ''}
                </Button>
              </Tooltip>
              <IconButton label={t('tools.prompt_optimizer.workspace.compare_versions')} size="xs" onClick={() => onCompare(record)}>
                <GitCompare size={12} />
              </IconButton>
            </div>
          ))}
        </div>
      )}
      {draft.chainId && (
        <div className="mt-2 flex items-end gap-2">
          <Field label={t('tools.prompt_optimizer.workspace.iterate')} hint={t('tools.prompt_optimizer.workspace.iterate_placeholder')}>
            <Input
              value={draft.iterateInput}
              onChange={(event) => onIterateInputChange(event.target.value)}
              placeholder={t('tools.prompt_optimizer.workspace.iterate_placeholder')}
            />
          </Field>
          <Button
            variant="secondary"
            loading={busy === 'iterate'}
            disabled={busy !== null || !draft.iterateInput.trim()}
            onClick={onIterate}
          >
            <RefreshCw size={13} />
            {t('tools.prompt_optimizer.workspace.iterate')}
          </Button>
        </div>
      )}
    </div>
  )
}