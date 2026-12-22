/** Inline panel in the to-do editor that asks the assistant and shows the answer. */
import { Sparkles, X } from 'lucide-react'
import { t } from '../../lib/i18n'
import { Button } from '../../components/primitives'
import { Input } from '../../components/form'
import { EditorIconButton } from './task-editor-support'
import type { TaskAskState } from './task-editor-support'

interface TaskEditorAskPanelProps {
  existing: boolean
  askQuestion: string
  setAskQuestion: (value: string) => void
  askState: TaskAskState
  setAskState: (value: TaskAskState) => void
  ask: () => Promise<void>
}

export function TaskEditorAskPanel({
  existing,
  askQuestion,
  setAskQuestion,
  askState,
  setAskState,
  ask,
}: TaskEditorAskPanelProps) {
  if (!existing) return null
  return (
          <section
            aria-label={t('todo.task.ai_title')}
            className="flex flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2.5 py-2"
          >
            <div className="flex items-center gap-1.5">
              <Sparkles size={13} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">
                {t('todo.task.ai_title')}
              </span>
              {askState.status !== 'idle' && (
                <EditorIconButton
                  label={t('todo.task.ai_clear')}
                  size="sm"
                  onClick={() => { setAskState({ status: 'idle' }); setAskQuestion('') }}
                >
                  <X size={12} />
                </EditorIconButton>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <Input
                value={askQuestion}
                placeholder={t('todo.task.ai_placeholder')}
                aria-label={t('todo.task.ai_placeholder')}
                onChange={(event) => setAskQuestion(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); void ask() }
                }}
                className="flex-1"
              />
              <Button
                size="sm"
                aria-label={t('todo.task.ai_send')}
                loading={askState.status === 'loading'}
                disabled={!askQuestion.trim()}
                onClick={() => { void ask() }}
              >
                {t('todo.task.ai_send')}
              </Button>
            </div>
            {askState.status === 'loading' && (
              <p role="status" className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
                {t('todo.task.ai_thinking')}
              </p>
            )}
            {askState.status === 'failed' && (
              <p role="alert" className="break-words text-[length:var(--text-11-5)] text-[var(--danger)]">
                {askState.message}
              </p>
            )}
            {askState.status === 'empty' && (
              <p role="status" className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
                {t('todo.task.ai_empty')}
              </p>
            )}
            {askState.status === 'answer' && (
              <div
                role="region"
                aria-label={t('todo.task.ai_answer')}
                aria-live="polite"
                className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[length:var(--text-12-5)] leading-[1.65] text-[var(--text-primary)]"
              >
                {askState.text}
              </div>
            )}
          </section>
  )
}
