/** Version comparison modal: line and word diffs between two prompt versions. */
import { useMemo, useState } from 'react'
import { Modal } from '../../../../../components/overlay'
import { Button } from '../../../../../components/primitives'
import { t } from '../../../../../lib/i18n'
import { diffLines, diffStats, diffWords, type DiffPart } from '@shared/tools/prompt-optimizer/prompt-diff'

function DiffView({ parts }: { parts: DiffPart[] }) {
  return (
    <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap rounded-[var(--r-sm)] bg-[var(--bg-sunken)] p-2 font-mono text-[length:var(--text-12)]">
      {parts.map((part, index) => (
        <span
          key={index}
          className={
            part.type === 'add'
              ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
              : part.type === 'remove'
                ? 'text-[var(--text-danger)] line-through'
                : ''
          }
        >
          {part.value}
          {part.type !== 'same' && '\n'}
        </span>
      ))}
    </pre>
  )
}

export function VersionCompareModal({ open, onClose, before, after, beforeLabel, afterLabel }: {
  open: boolean
  onClose: () => void
  before: string
  after: string
  beforeLabel: string
  afterLabel: string
}) {
  const [mode, setMode] = useState<'line' | 'word'>('line')
  const parts = useMemo(() => (mode === 'line' ? diffLines(before, after) : diffWords(before, after)), [before, after, mode])
  const stats = useMemo(() => diffStats(parts), [parts])
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('tools.prompt_optimizer.workspace.compare_versions')}
      width={900}
      footer={<Button onClick={onClose}>{t('tools.prompt_optimizer.common.close')}</Button>}
    >
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2 text-[length:var(--text-12)] text-[var(--text-secondary)]">
          <span>{beforeLabel} → {afterLabel}</span>
          <span>{t('tools.prompt_optimizer.workspace.diff_stats').replace('{added}', String(stats.added)).replace('{removed}', String(stats.removed))}</span>
          <div className="ml-auto flex gap-1">
            <Button variant={mode === 'line' ? 'primary' : 'ghost'} size="sm" onClick={() => setMode('line')}>
              {t('tools.prompt_optimizer.workspace.diff_lines')}
            </Button>
            <Button variant={mode === 'word' ? 'primary' : 'ghost'} size="sm" onClick={() => setMode('word')}>
              {t('tools.prompt_optimizer.workspace.diff_words')}
            </Button>
          </div>
        </div>
        <DiffView parts={parts} />
      </div>
    </Modal>
  )
}