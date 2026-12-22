/** Answer version pager, usage footnote, follow-up suggestions, and branch switcher components. */
import { useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, GitBranch } from 'lucide-react'
import { t } from '../../lib/i18n'
import { full as fullTokenCount } from './usage-format'
import { IconButton } from '../../components/primitives'
import { Menu } from '../../components/overlay'
import { useAssistant } from './assistant-store'
import { openConversationInChat } from './start-chat'
/**
 * The answers one turn has already displaced, walked with two arrows.
 *
 * The live answer is the last page; anything before it is a read-only look, and the reader has to press
 * "use this one" before it becomes the turn's answer again. That is the notes app's version history in
 * miniature, and for the same reason: looking must never overwrite.
 */
export function AnswerVersionPager({ total, page, onStep, onRestore, busy }: {
  total: number
  page: number
  onStep: (delta: 1 | -1) => void
  onRestore: () => void
  busy: boolean
}) {
  const viewingOld = page < total - 1
  return (
    <span role="group" aria-label={t('assistant.chat.answer_history')} className="inline-flex items-center gap-0.5">
      <button
        type="button"
        onClick={() => onStep(-1)}
        disabled={busy || page <= 0}
        aria-label={t('assistant.chat.previous')}
        className="ink-tap-pad relative inline-flex size-5 items-center justify-center rounded-[var(--r-sm)] text-[var(--text-quaternary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)] disabled:pointer-events-none disabled:opacity-40"
      >
        <ChevronLeft size={12} />
      </button>
      <span aria-live="polite" className="min-w-[34px] text-center text-[length:var(--text-11)] tabular-nums text-[var(--text-quaternary)]">
        {page + 1}/{total}
      </span>
      <button
        type="button"
        onClick={() => onStep(1)}
        disabled={busy || page >= total - 1}
        aria-label={t('assistant.chat.next')}
        className="ink-tap-pad relative inline-flex size-5 items-center justify-center rounded-[var(--r-sm)] text-[var(--text-quaternary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)] disabled:pointer-events-none disabled:opacity-40"
      >
        <ChevronRight size={12} />
      </button>
      {viewingOld && (
        <button
          type="button"
          onClick={onRestore}
          disabled={busy}
          className="ml-0.5 inline-flex items-center gap-1 rounded-[var(--r-sm)] px-1 py-0.5 text-[length:var(--text-11)] font-medium text-[var(--accent-on-soft)] hover:bg-[var(--accent-soft)] disabled:opacity-50"
        >
          {t('assistant.chat.use_this')}
        </button>
      )}
    </span>
  )
}

/** The cost of the answer and the speed it arrived at: total tokens, then output tokens per second. */
export function answerStats(
  usage: { inputTokens: number, outputTokens: number } | null | undefined,
  durationMs: number,
  ttftMs?: number | null,
): string | null {
  const first = ttftMs != null && ttftMs >= 0
    ? t('assistant.chat.ttft', { seconds: (ttftMs / 1000).toFixed(1) }) : ''
  if (!usage || (!usage.inputTokens && !usage.outputTokens)) return first || null
  const total = usage.inputTokens + usage.outputTokens
  const seconds = durationMs / 1000
  const stats = !usage.outputTokens || seconds <= 0
    ? `${fullTokenCount(total)} ${t('assistant.chat.tokens')}`
    : `${fullTokenCount(total)} ${t('assistant.chat.tokens')} · ${(usage.outputTokens / seconds).toFixed(1)} ${t('assistant.chat.tokens_per_second')}`
  return first ? `${first} · ${stats}` : stats
}

/**
 * What wrote the answer, and what it cost.
 *
 * The model's name is the one fact about an answer that is always known, so it is drawn on its own: a
 * provider that reports no tokens makes `answerStats` answer nothing, and a line built out of the stats
 * alone took the name down with them, leaving the reader unable to say which model answered.
 */
export function AnswerFootline({ usage, durationMs, modelLabel, ttftMs = null }: {
  usage?: { inputTokens: number, outputTokens: number, cachedInputTokens?: number } | null
  durationMs: number
  modelLabel: string
  ttftMs?: number | null
}) {
  const stats = answerStats(usage, durationMs, ttftMs)
  if (!stats && !modelLabel) return null
  return (
    <span
      className="shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)]"
      {...(stats && usage ? { title: usage.cachedInputTokens ? t('assistant.chat.usage_cached', { input: usage.inputTokens, output: usage.outputTokens, cached: usage.cachedInputTokens }) : t('assistant.chat.usage', { input: usage.inputTokens, output: usage.outputTokens }) } : {})}
    >
      {stats}
      {modelLabel && (stats ? ` · ${modelLabel}` : modelLabel)}
    </span>
  )
}

/**
 * The questions the model offered as what to ask next.
 *
 * They come out of the same cheap call that names a fresh thread and are stored on the answer they follow,
 * so a thread reopened a week later — or read on another device — offers the same ones. Pressing a chip asks
 * it the way the composer would, through the store's own `send`: the turn then carries this thread's scope,
 * its model and the guards that refuse a second turn while one is being written, none of which a line of
 * text dropped into the box would do.
 *
 * A chip holds the whole question, so a long one is folded onto two lines and cut with an ellipsis rather
 * than pushing the row apart — the stored value is allowed to be far longer than a chip wants to show.
 */
export function AnswerSuggestions({ items }: { items: string[] }) {
  return (
    <div
      role="group"
      aria-label={t('assistant.chat.ask_next')}
      className="flex max-w-[72ch] flex-wrap gap-1 pt-0.5"
    >
      {items.map((question) => (
        <button
          key={question}
          type="button"
          onClick={() => void useAssistant.getState().send(question)}
          className="ink-tap-pad relative inline-flex max-w-full items-center rounded-[var(--r-full)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-left text-[length:var(--text-11)] text-[var(--text-tertiary)] transition-colors duration-[var(--dur-fast)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
        >
          <span className="line-clamp-2 min-w-0 break-words">{question}</span>
        </button>
      ))}
    </div>
  )
}

export function MessageBranches({ branches = [] }: { branches?: Array<{ id: string, title: string, targetMessageId: string }> }) {
  const anchorRef = useRef<HTMLSpanElement>(null)
  const [open, setOpen] = useState(false)
  if (!branches.length) return null
  return (
    <>
      <span ref={anchorRef}>
        <IconButton
          size="xs"
          label={t('assistant.branch.label')}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen(true)}
        >
          <GitBranch size={11} />
        </IconButton>
      </span>
      <Menu
        anchor={anchorRef}
        open={open}
        onClose={() => setOpen(false)}
        align="end"
        width={220}
        items={branches.map((branch) => ({
          id: branch.id,
          label: branch.title || t('assistant.chat.untitled'),
          onSelect: () => openConversationInChat(branch.id, branch.targetMessageId),
        }))}
      />
    </>
  )
}
