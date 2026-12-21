/** Draft list, presets and lightweight controls for the canvas panel. */
import { Plus } from 'lucide-react'
import type { AssistantArtifact } from '@shared/assistant'
import { t, type MessageKey } from '../../lib/i18n'
import { relativeTime } from '../../lib/time'
import { Button, Spinner } from '../../components/primitives'
import { useAssistant } from './assistant-store'
export function ArtifactList({ artifacts, ready, onSelect }: {
  artifacts: AssistantArtifact[]
  ready: boolean
  onSelect: (id: string) => void
}) {
  if (!ready) {
    return <div className="flex flex-1 items-center justify-center"><Spinner /></div>
  }
  if (!artifacts.length) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-5 py-10 text-center">
        <p className="text-[length:var(--text-12)] leading-relaxed text-[var(--text-quaternary)]">
          {t('assistant.canvas.empty')}
        </p>
        <NewDraftButton />
      </div>
    )
  }
  return (
    <nav aria-label={t('assistant.canvas.drafts')} className="min-h-0 flex-1 overflow-y-auto p-1.5">
      <ul className="flex flex-col gap-px">
        {artifacts.map((entry) => (
          <li key={entry.id}>
            <button
              type="button"
              onClick={() => onSelect(entry.id)}
              className="flex w-full min-w-0 flex-col items-start gap-0.5 rounded-[var(--r-sm)] px-2 py-1.5 text-left transition-colors duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:bg-[var(--bg-hover)]"
            >
              <span className="w-full min-w-0 truncate text-[length:var(--text-12-5)] text-[var(--text-primary)]">
                {entry.title || t('assistant.canvas.untitled')}
              </span>
              <span className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{relativeTime(entry.updatedAt)}</span>
            </button>
          </li>
        ))}
      </ul>
    </nav>
  )
}

export type SaveState = 'idle' | 'saving' | 'saved' | 'error'

export type SyncState = 'synced' | 'syncing' | 'diverged' | 'failed'

/** The one-click writing actions; each is an instruction the generic canvas prompt wraps. */
export const QUICK_PRESETS: ReadonlyArray<{ id: string, labelKey: MessageKey, hintKey: MessageKey, insert?: boolean }> = [
  { id: 'shorten', labelKey: 'assistant.canvas.quick_shorten', hintKey: 'assistant.canvas.quick_shorten_hint' },
  { id: 'expand', labelKey: 'assistant.canvas.quick_expand', hintKey: 'assistant.canvas.quick_expand_hint' },
  { id: 'polish', labelKey: 'assistant.canvas.quick_polish', hintKey: 'assistant.canvas.quick_polish_hint' },
  { id: 'translate', labelKey: 'assistant.canvas.quick_translate', hintKey: 'assistant.canvas.quick_translate_hint' },
  { id: 'outline', labelKey: 'assistant.canvas.quick_outline', hintKey: 'assistant.canvas.quick_outline_hint' },
  { id: 'summarize', labelKey: 'assistant.canvas.quick_summarize', hintKey: 'assistant.canvas.quick_summarize_hint' },
  { id: 'continue', labelKey: 'assistant.canvas.quick_continue', hintKey: 'assistant.canvas.quick_continue_hint', insert: true },
]

/** The one control an empty panel offers: start a document rather than explaining why there is none. */
export function NewDraftButton() {
  const createDraft = useAssistant((state) => state.createDraft)
  return (
    <Button size="sm" variant="secondary" icon={<Plus size={12} />} onClick={() => void createDraft()}>
      {t('assistant.canvas.new')}
    </Button>
  )
}
