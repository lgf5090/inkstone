/**
 * The pieces of one assistant reply.
 *
 * Three things the reference project got wrong in ways only a reader notices:
 *  - it reused the note prose class, so a one-line answer filled a screen;
 *  - it stored the tool chip's words in English inside the message row, so a Chinese interface showed
 *    English pills that no translation could reach;
 *  - it kept the Approve button live after the reply was saved, because it read the approval out of the
 *    message rather than out of the pending-action table.
 *
 * So the chip's words come from the locale catalog by tool name, the prose is its own class, and the
 * approval card is driven by the action's current status.
 */
import { useRef, useState } from 'react'
import { AssistantErrorCard } from './AssistantErrorCard'
import { Check, ChevronDown, Copy, ExternalLink, FileText, List, MoreHorizontal, NotebookPen, Play, RotateCcw, Sparkles, Star, ThumbsDown, ThumbsUp } from 'lucide-react'
import type { AssistantAnswerVersion, AssistantSource, MessageFeedback, ToolActivity } from '@shared/assistant'
import { cn } from '../../lib/cn'
import { COPY_RESET_MS } from '../../lib/motion'
import { t } from '../../lib/i18n'
import { formatInZone } from './time-format'
import { copyText } from '../../lib/clipboard'
import { IconButton } from '../../components/primitives'
import { Tooltip } from '../../components/overlay'
import { MarkdownBody } from "@/features/preview/MarkdownBody"
import { useAssistant } from './assistant-store'
import { useUi } from '../../store/ui'
import { MessageAttachments } from './ChatAttachments'
import { SourcePanel } from './SourcePanel'
import { CHAT_NOTE_LINKS, openCitedNote } from './note-links'
import { MessageMenu, useMessageMenu } from './MessageMenu'
import { SelectionTick, type MessageSelection } from './SelectionBar'
import { noteMentionLinks } from './note-refs'
import { saveMessageAsTask } from './save-as-task'
import { LoadFailure } from './assistant-settings-shared'
import { AnswerSelectionBar } from './answer-selection'
import { FeedbackReasonPanel } from './feedback-reason'
import { embedConversationInNote, insertReplyIntoNote, saveConversationAsNote, saveReplyAsNote } from './save-to-note'
import { AnswerFootline, AnswerSuggestions, AnswerVersionPager, MessageBranches } from './message-answer-parts'
import { ReadAloudButton } from './message-speech'
import { ApprovalCard, ToolCallList } from './message-tool-parts'
export { ApprovalCard, ToolCallList } from './message-tool-parts'
export { answerStats, MessageBranches } from './message-answer-parts'
export { ReadAloudButton, splitForSpeech } from './message-speech'
/**
 * The link handlers every reply and question in the container is drawn with.
 *
 * One object, built once at module scope, because a fresh literal per message would be a new identity on
 * every render of the row. It is `CHAT_NOTE_LINKS` with one addition: a mention the composer wrote as
 * `[[<id>|Title]]` is followed by its id, not by a request to make a note named after it.
 */
export const CHAT_MENTION_LINKS = noteMentionLinks(CHAT_NOTE_LINKS)

const STAGE_KEYS = {
  waiting: 'assistant.chat.stage_waiting',
  reading: 'assistant.chat.stage_reading',
  searching: 'assistant.chat.stage_searching',
  generating: 'assistant.chat.stage_generating',
} as const

export function MarkdownReply({ source }: { source: string }) {
  // The reply is read by the same renderer a note's preview is, so a formula is drawn, a diagram is
  // drawn, and a `[[note]]` is a door into the notebook rather than a word that looks like a link.
  //
  // `embeds` is the same promise for a `![[note]]`: the renderer draws that box as work in progress, and
  // only the embed pass — which needs a document to resolve against — ever fills it in or says it cannot.
  // Without it every embed in an answer sat at "Loading" for the life of the thread, which reads as a
  // reply still arriving rather than as a surface that never asked the notebook. An answer is not a note
  // and has no title of its own, so `''` is what makes `![[#a heading]]` mean this reply's own heading
  // while a named target still goes to the vault — and a target the vault cannot answer is named by the
  // renderer's own error state, not left blank.
  return (
    <MarkdownBody
      source={source}
      className="ink-chat-prose min-w-0"
      links={CHAT_MENTION_LINKS}
      // A thread is a list of these, and the reader is at its newest turn: a reply four screens up is
      // not worth a prism run and a katex pass before anybody scrolls to it. The markup itself is
      // rendered either way — see the contract on the flag.
      deferOffscreen
      embeds={{ content: source, title: '' }}
      remoteImages="click"
    />
  )
}

export function AssistantBubble({
  text,
  reasoning,
  tools,
  error,
  errorCode = null,
  streaming,
  cancelled,
  stage,
  messageId,
  onRetry,
  retryLabel = 'assistant.chat.retry',
  usage,
  durationMs = 0,
  ttftMs = null,
  onRerunWithModel,
  modelLabel = '',
  versionCount = 0,
  sources = [],
  attachments = [],
  feedback,
  savedAt = null,
  onRate,
  canContinue,
  createdAt,
  selection,
  suggestions = [],
  branches = [],
  canAskNext = false,
  onStartPicking,
  onShare,
  loadVersions,
  onActivate,
}: {
  text: string
  reasoning: string
  tools: ToolActivity[]
  error: string | null
  /** The worker's code for that error, so the card can name a cause instead of echoing the provider. */
  errorCode?: string | null
  streaming: boolean
  cancelled?: boolean
  stage?: 'reading' | 'searching' | 'generating' | 'waiting'
  /** The row this reply is stored on, which is what a third-party call is run again from. */
  messageId?: string
  onRetry?: () => void
  retryLabel?: 'assistant.chat.retry' | 'assistant.chat.regenerate'
  usage?: { inputTokens: number, outputTokens: number } | null
  durationMs?: number
  ttftMs?: number | null
  /** Re-answer this stored message under a model the reader picks from the menu. */
  onRerunWithModel?: (modelId: string) => void
  modelLabel?: string
  /** How many earlier answers this turn still holds. The pager appears at two or more pages. */
  versionCount?: number
  /** The pages a web search consulted on this turn. Empty for an answer that did not search. */
  sources?: AssistantSource[]
  /** The files this answer made, by attachment id: a picture the assistant drew for the reader. */
  attachments?: string[]
  /** The verdict already left on this answer, so the thumb that is down stays down. */
  feedback?: MessageFeedback
  /**
   * When the reader kept this answer, or null for one nobody kept.
   *
   * Read off the row rather than guessed from the press: a thread opened on a second device has to show the
   * star it showed on the first, and the mark is only in the stored turn.
   */
  savedAt?: number | null
  /** Absent on a live turn: a verdict needs a row to be stored on. */
  onRate?: (feedback: MessageFeedback) => void
  /**
   * Whether this answer can be picked up where it stopped.
   *
   * Only the newest answer, and only once it has settled: continuing a turn in the middle of a thread
   * would append words to an answer the reader has already read past.
   */
  canContinue?: boolean
  /** When the answer was written; absent on a live turn, which has no row yet. */
  createdAt?: number
  /**
   * The follow-up questions the model volunteered for this answer.
   *
   * Empty on every answer that was never given a naming pass, and on one whose pass offered nothing — the
   * row simply carries none.
   */
  suggestions?: string[]
  branches?: Array<{ id: string, title: string, targetMessageId: string }>
  /**
   * Whether this is the answer the reader can ask the next question from.
   *
   * The thread decides it, not the row: the newest settled answer is the only one a follow-up continues
   * from, and a question aimed at an older turn would be answered against everything below it.
   */
  canAskNext?: boolean
  /** Present while the reader is picking turns out of the thread. */
  selection?: MessageSelection
  /** Turns the thread into a picker, starting from this answer. */
  onStartPicking?: (messageId: string) => void
  /** Publishes this one answer behind a link. Absent on a turn still arriving, which has no row yet. */
  onShare?: (messageId: string) => void
  loadVersions?: () => Promise<AssistantAnswerVersion[]>
  onActivate?: (versionId: string) => void
}) {
  const [copied, setCopied] = useState(false)
  const [showReasoning, setShowReasoning] = useState(false)
  const [versions, setVersions] = useState<AssistantAnswerVersion[] | null>(null)
  const menu = useMessageMenu()
  // The prose is the only part of the bubble a reader reads *at*, so it is the only part a highlighted
  // selection is acted on inside: the action row, the sources and the citations are outside it, and a
  // selection that reaches past this container reaches into another message — which the bar declines.
  const answerBodyRef = useRef<HTMLDivElement>(null)
  const rateDownRef = useRef<HTMLButtonElement>(null)
  // Three states rather than a boolean: a card that unmounts when dismissed takes the reader's half-typed
  // grounds with it, so once it has been opened it stays mounted and only stops drawing.
  const [reasonPanel, setReasonPanel] = useState<'none' | 'open' | 'dismissed'>('none')
  // The rows behind the ids this answer carries, so a picture it drew can be drawn here rather than
  // named by an id nobody can resolve.
  const fileIndex = useAssistant((state) => state.fileIndex)
  // The assistant's own zone, not the browser's: a thread written in one place and read in another
  // should still say when it was written where the assistant lives.
  const timezone = useAssistant((state) => state.settings?.timezone)
  // Whether the reader has a note open to write into. Subscribed, not read with `getState()` during
  // render: the two rows below appear the moment a note is opened beside the thread, and a snapshot taken
  // on the row's last render would keep them away until something unrelated redrew the row. Only the
  // yes/no is watched, so moving from one open note to another redraws nothing.
  const noteIsOpen = useUi((state) => state.activeNoteId !== null)
  const [page, setPage] = useState<number | null>(null)
  const [swapping, setSwapping] = useState(false)
  // The history is fetched once, on the first step back. The guard is a ref rather than state because two
  // presses inside one tick would both read the `false` of the render they came from and send the same
  // request twice; the flag the arrows are disabled by is the state beside it.
  const fetchingHistory = useRef(false)
  const [awaitingHistory, setAwaitingHistory] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [sourcesOpen, setSourcesOpen] = useState(false)
  const pages = (versions?.length ?? versionCount) + 1
  // The last page is the live answer; anything before it is one of the displaced ones, whose body has to
  // have arrived — and it has, because the list is fetched on the first arrow press.
  const index = page === null ? pages - 1 : Math.min(page, pages - 1)
  const viewing = index === pages - 1 ? null : versions?.[index] ?? null
  const body = viewing ? viewing.content : text
  // Looking at an earlier answer means looking at the thinking that answer was written by; falling back to
  // the live trace would show the reader the wrong model's reasoning.
  const shownReasoning = viewing ? viewing.reasoning : reasoning
  const keepLabel = t(savedAt != null ? 'assistant.chat.unkeep' : 'assistant.chat.keep')
  const rateUpLabel = t('assistant.chat.rate_up')
  const rateDownLabel = t('assistant.chat.rate_down')
  const rateUpTip = feedback === 'up' ? t('assistant.chat.rate_up_undo') : rateUpLabel
  const rateDownTip = feedback === 'down' ? t('assistant.chat.rate_down_undo') : rateDownLabel
  const messageActionsLabel = t('assistant.chat.message_actions')
  const step = (delta: 1 | -1) => {
    const advance = (list: AssistantAnswerVersion[]) => {
      const total = list.length + 1
      setPage((current) => Math.min(Math.max((current === null ? total - 1 : current) + delta, 0), total - 1))
    }
    if (versions) {
      advance(versions)
      return
    }
    // One fetch at a time, and a press after a failure asks again: an arrow that remembered it had
    // failed would leave the reader pressing a control that does nothing.
    if (!loadVersions || fetchingHistory.current) return
    fetchingHistory.current = true
    setAwaitingHistory(true)
    setHistoryError(null)
    void loadVersions().then((list) => {
      setVersions(list)
      advance(list)
    }).catch((error: unknown) => {
      // The route's own words, which are the only thing that says what was refused.
      setHistoryError(error instanceof Error ? error.message : String(error))
    }).finally(() => {
      fetchingHistory.current = false
      setAwaitingHistory(false)
    })
  }
  return (
    <div className="group flex items-start gap-2.5" onContextMenu={body ? menu.onContextMenu : undefined} data-chat-anchor={messageId}>
      {selection?.active && messageId && (
        <SelectionTick
          label={t('assistant.chat.select_messages')}
          checked={selection.checked}
          onToggle={selection.onToggle}
        />
      )}
      <div className="min-w-0 flex-1 space-y-2">
        {tools.length > 0 && <ToolCallList tools={tools} messageId={messageId} />}
        {tools.map((tool) => tool.approval && <ApprovalCard key={tool.approval.id} action={tool.approval} />)}
        {shownReasoning && (
          <div className="min-w-0">
            {/* The trace is named by what it is rather than by what pressing does: the header is the one
                line of a turn that says the model thought before answering, and a reader skimming a long
                thread reads it instead of the reasoning itself. */}
            <button
              type="button"
              onClick={() => setShowReasoning((open) => !open)}
              aria-expanded={showReasoning}
              className="inline-flex items-center gap-1.5 text-[length:var(--text-11)] font-medium text-[var(--text-tertiary)] transition-colors duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:text-[var(--text-secondary)]"
            >
              <Sparkles size={11} className="shrink-0 text-[var(--text-quaternary)]" />
              {streaming ? t('assistant.chat.thinking') : t('assistant.chat.thought')}
              <ChevronDown size={11} className={cn('shrink-0 transition-transform duration-[var(--dur-fast)]', showReasoning && 'rotate-180')} />
            </button>
            {showReasoning && (
              <div className="mt-1 border-l border-[var(--border-subtle)] pl-2.5">
                <p className="whitespace-pre-wrap text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">
                  {shownReasoning}
                </p>
              </div>
            )}
          </div>
        )}
        {body
          ? (
            // The answer itself is not a live region. A settled one used to carry its own `role="log"`
            // + `aria-live="polite"`, which did two wrong things at once: a long thread became dozens of
            // competing regions, and — because this row is created only when the streaming turn is saved,
            // after the content has already changed — it announced the finished answer never. Completion
            // is announced once, from a single region at the conversation list level (see ChatView).
            <div className="max-w-[72ch]" ref={answerBodyRef} data-answer-body="" tabIndex={-1}>
              <MarkdownReply source={body} />
            </div>
          )
          : streaming && tools.every((tool) => tool.status !== 'running')
            ? (
                <div role="status" aria-label={t('assistant.chat.thinking')} className="flex h-6 items-center gap-1.5">
                  <span className="flex items-center gap-1">
                    <i className="ink-chat-thinking size-1 rounded-full bg-[var(--text-quaternary)]" />
                    <i className="ink-chat-thinking size-1 rounded-full bg-[var(--text-quaternary)]" />
                    <i className="ink-chat-thinking size-1 rounded-full bg-[var(--text-quaternary)]" />
                  </span>
                  {stage && <span className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t(STAGE_KEYS[stage])}</span>}
                </div>
              )
            : null}
        {/* The files this answer made — a picture it drew — shown with it, the same way the reader's own
            attachments are shown on their message. The body above may say anything about them; the
            picture itself is what the reader came for. */}
        {attachments.length > 0 && <MessageAttachments ids={attachments} index={fileIndex} />}
        {cancelled && <p className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('assistant.chat.stopped')}</p>}
        {error && (
          <AssistantErrorCard error={error} code={errorCode} onRetry={onRetry} retryLabel={retryLabel} />
        )}
        {/* The history the pager could not read, said outside the hover row: a failure the reader has to
            hover into view is a failure they will only find by accident, and retry is the point. */}
        {historyError && !versions && (
          <div className="max-w-[72ch]">
            <LoadFailure messageKey="assistant.memory.history_failed" detail={historyError} onRetry={() => step(-1)} />
          </div>
        )}
        {/* Sources are the answer's own, so they are only shown beside it: an earlier answer paged back
            to was built on pages this turn never saw, and listing them would credit it with a search it
            did not do. */}
        {!streaming && !viewing && sources.length > 0 && (
          <div className="flex max-w-[72ch] flex-wrap items-center gap-1 pt-0.5">
            <ul
              aria-label={t('assistant.chat.sources')}
              className="flex min-w-0 flex-wrap gap-1"
            >
            {sources.map((source, index) => (
              <li key={source.id ?? source.url}>
                {/* A citation's hint is its excerpt, up to three hundred characters of it, and the app's own
                    tooltip is one unwrapped line — the browser's is the only one that wraps. Every other hint
                    on this row was moved to `Tooltip`; this one stays because the text it carries cannot fit
                    there, and a hint that paints past the viewport is worse than two systems of hint. */}
                {source.kind === 'note' && source.id
                  ? <NoteCitation index={index} source={source} noteId={source.id} />
                  : (
                      <a
                        href={source.url}
                        target="_blank"
                        rel="noreferrer noopener"
                        title={source.cited ?? source.url}
                        className="inline-flex max-w-[280px] items-center gap-1 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)] transition-colors duration-[var(--dur-fast)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                      >
                        <span className="shrink-0 tabular text-[var(--text-quaternary)]">{index + 1}</span>
                        <span className="min-w-0 truncate">{source.title}</span>
                        <ExternalLink size={10} className="shrink-0 opacity-70" />
                      </a>
                    )}
              </li>
            ))}
            </ul>
            <button
              type="button"
              onClick={() => setSourcesOpen(true)}
              className="ink-tap-pad relative inline-flex shrink-0 items-center gap-1 rounded-[var(--r-sm)] px-1.5 py-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
            >
              <List size={10} />
              {t('assistant.chat.sources_all')}
            </button>
          </div>
        )}
        {sourcesOpen && <SourcePanel sources={sources} onClose={() => setSourcesOpen(false)} />}
        {(!streaming || ttftMs != null) && (body || pages > 1) && (
          <div className={cn(
            'flex flex-wrap items-center gap-x-2 gap-y-1 transition-opacity duration-[var(--dur-fast)]',
            // Quiet until the pointer arrives — but only where a pointer exists. A touch screen has no
            // hover, and a reader looking at an older answer must be able to see how to leave it.
            !viewing && 'opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100',
          )}>
            {body && (
              <Tooltip label={copied ? t('assistant.chat.copied') : t('assistant.chat.copy')}>
                <button
                  type="button"
                  onClick={() => {
                    void copyText(body).then((ok) => {
                      if (!ok) {
                        useUi.getState().toast({ title: t('preview.could_not_copy'), tone: 'danger' })
                        return
                      }
                      setCopied(true)
                      window.setTimeout(() => setCopied(false), COPY_RESET_MS)
                    })
                  }}
                  aria-label={copied ? t('assistant.chat.copied') : t('assistant.chat.copy')}
                  className="ink-tap-pad relative inline-flex items-center rounded-[var(--r-sm)] px-1 py-0.5 text-[length:var(--text-11)] text-[var(--text-quaternary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
                >
                  {copied ? <Check size={11} /> : <Copy size={11} />}
                </button>
              </Tooltip>
            )}
            {/* Hearing it belongs beside copying it: a reader who wants the answer read out should not have to
                find it in a context menu, and a switch that can be put back down is the part a menu row
                cannot be. */}
            {body && <ReadAloudButton text={body} />}
            {/* A finished answer can be asked again from the same footer; the error card above carries
                its own retry, so the two never appear on one message. */}
            {!error && body && onRetry && !viewing && (
              <Tooltip label={t(retryLabel)}>
                <button
                  type="button"
                  onClick={onRetry}
                  aria-label={t(retryLabel)}
                  className="ink-tap-pad relative inline-flex shrink-0 items-center rounded-[var(--r-sm)] px-1 py-0.5 text-[length:var(--text-11)] text-[var(--text-quaternary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
                >
                  <RotateCcw size={11} />
                </button>
              </Tooltip>
            )}
            {/* The way back from a cut-off answer: a stopped or truncated reply is finished here rather
                than asked for again, which would spend the same tokens twice and lose what was written.
                `canContinue` already admits a truncated row — whose notice lives in `error`, not in
                `body` — so this one affordance is deliberately not gated on `!error` the way the
                copy/save actions below are: there is something to carry on from. */}
            {body && !streaming && !viewing && canContinue && (
              <Tooltip label={t('assistant.chat.continue')}>
                <button
                  type="button"
                  onClick={() => void useAssistant.getState().send('', { continue: true })}
                  aria-label={t('assistant.chat.continue')}
                  className="ink-tap-pad relative inline-flex shrink-0 items-center rounded-[var(--r-sm)] px-1 py-0.5 text-[length:var(--text-11)] text-[var(--text-quaternary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
                >
                  <Play size={11} />
                </button>
              </Tooltip>
            )}
            {/* Only a settled answer is offered: a half-written reply saved twice is two notes, and the
                one worth keeping is the one the model finished. */}
            {!error && body && !streaming && !viewing && (
              <Tooltip label={t('assistant.chat.save_to_note')}>
                <button
                  type="button"
                  onClick={() => saveReplyAsNote(body)}
                  aria-label={t('assistant.chat.save_to_note')}
                  className="ink-tap-pad relative inline-flex shrink-0 items-center rounded-[var(--r-sm)] px-1 py-0.5 text-[length:var(--text-11)] text-[var(--text-quaternary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
                >
                  <NotebookPen size={11} />
                </button>
              </Tooltip>
            )}
            {/* The keep is a row on the server, so it is offered only where there is a row: not while the
                answer is still arriving, and not over an older version paged back, whose text is not what
                the shelf would open. Pressed state comes from the stored `saved_at`, which is what makes it
                the same mark on another device. */}
            {messageId && !streaming && !viewing && (
              <Tooltip label={keepLabel}>
                <IconButton
                  size="xs"
                  active={savedAt != null}
                  label={keepLabel}
                  onClick={() => void useAssistant.getState().toggleMessageSaved(messageId)}
                >
                  <Star size={11} fill={savedAt != null ? 'currentColor' : 'none'} />
                </IconButton>
              </Tooltip>
            )}
            {onRate && (
              <>
                <Tooltip label={rateUpTip}>
                  <button
                    type="button"
                    onClick={() => {
                      onRate('up')
                      // An upvote takes the grounds card away — the reader has changed their mind about this
                      // answer — but a card never opened is not mounted to be closed.
                      setReasonPanel((current) => (current === 'none' ? 'none' : 'dismissed'))
                    }}
                    aria-pressed={feedback === 'up'}
                    aria-label={rateUpLabel}
                    className={cn(
                      'ink-tap-pad relative inline-flex shrink-0 items-center rounded-[var(--r-sm)] px-1 py-0.5 text-[var(--text-quaternary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]',
                      feedback === 'up' && 'text-[var(--accent)]',
                    )}
                  >
                    <ThumbsUp size={11} />
                  </button>
                </Tooltip>
                <Tooltip label={rateDownTip}>
                  <button
                    type="button"
                    ref={rateDownRef}
                    onClick={() => {
                      onRate('down')
                      // The store toggles, so a second press on a down thumb is the reader taking the verdict
                      // back — and the card closes on that press rather than opening again.
                      setReasonPanel(feedback === 'down' ? 'dismissed' : 'open')
                    }}
                    aria-pressed={feedback === 'down'}
                    aria-label={rateDownLabel}
                    className={cn(
                      'ink-tap-pad relative inline-flex shrink-0 items-center rounded-[var(--r-sm)] px-1 py-0.5 text-[var(--text-quaternary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]',
                      feedback === 'down' && 'text-[var(--danger)]',
                    )}
                  >
                    <ThumbsDown size={11} />
                  </button>
                </Tooltip>
              </>
            )}
            {body && (
              <span ref={menu.buttonRef}>
                <Tooltip label={messageActionsLabel}>
                  <button
                    type="button"
                    onClick={menu.openFromButton}
                    aria-label={messageActionsLabel}
                    // The panel is a disclosure, so the button says so and says whether it is down; without
                    // these a screen reader announces a control that changes nothing it can hear.
                    aria-haspopup="menu"
                    aria-expanded={menu.open}
                    className="ink-tap-pad relative inline-flex items-center rounded-[var(--r-sm)] px-1 py-0.5 text-[var(--text-quaternary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
                  >
                    <MoreHorizontal size={11} />
                  </button>
                </Tooltip>
              </span>
            )}
            <MessageBranches branches={branches} />
            {pages > 1 && (
              <AnswerVersionPager
                total={pages}
                page={index}
                busy={swapping || awaitingHistory}
                onStep={step}
                onRestore={() => {
                  if (!viewing || !onActivate) return
                  setSwapping(true)
                  void Promise.resolve(onActivate(viewing.id)).finally(() => {
                    setSwapping(false)
                    // The turn's history changed shape: the answer just filed is no longer one of the pages.
                    setVersions(null)
                    setPage(null)
                  })
                }}
              />
            )}
            {createdAt && !viewing && (
              <time
                dateTime={new Date(createdAt).toISOString()}
                className="shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)]"
              >
                {formatInZone(createdAt, timezone)}
              </time>
            )}
            {viewing ? (
              <span className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                {t('assistant.chat.viewing_history')}
                {viewing.modelLabel && ` · ${viewing.modelLabel}`}
                {/* The same clock as the live row's: an older answer read in the browser's zone while the
                    thread is set to another would date the version the reader is comparing at. */}
                {` · ${formatInZone(viewing.createdAt, timezone)}`}
              </span>
            ) : (
              <AnswerFootline usage={usage} durationMs={durationMs} ttftMs={ttftMs} modelLabel={modelLabel} />
            )}
          </div>
        )}
        {/* The questions the answer earned, in the row it belongs to and nowhere else: an older answer in
            the thread keeps its own chips, but only the newest one has a next turn to be asked into. */}
        {canAskNext && !streaming && !viewing && !error && suggestions.length > 0 && (
          <AnswerSuggestions items={suggestions} />
        )}
        {/* Why the down thumb is down, asked in the row it belongs to rather than in a dialog: the grounds
            are about this answer, and a modal would move the reader off it. */}
        {onRate && messageId && reasonPanel !== 'none' && (
          <FeedbackReasonPanel
            messageId={messageId}
            open={reasonPanel === 'open'}
            triggerRef={rateDownRef}
            onClose={() => setReasonPanel('dismissed')}
          />
        )}
      </div>
      {/* A half of the reply the reader stopped on: the bar over a selection inside the answer's own prose.
          It draws nothing until the selection is there, and it is a portal, so the thread's scroll never
          clips it. */}
      {!streaming && <AnswerSelectionBar root={answerBodyRef} />}
      {/* `body` is what the reader can see — an earlier answer paged back to included — so the menu
          acts on that text rather than on whichever version happens to be newest. */}
      <MessageMenu
        menu={menu}
        target={{
          role: 'assistant',
          text: body,
          ...(onRetry && !viewing ? { onRetry, onRetryLabel: retryLabel } : {}),
          ...(onRerunWithModel && !viewing ? { onRerunWithModel } : {}),
          ...(canContinue && !streaming && !viewing ? { onContinue: () => void useAssistant.getState().send('', { continue: true }) } : {}),
          ...(feedback ? { feedback } : {}),
          // The same keep the star under the answer is, reached from the menu instead: one action, two
          // entries, and neither painted over a turn the server has no row for yet.
          ...(messageId && !streaming && !viewing
            ? { saved: savedAt != null, onToggleSaved: () => void useAssistant.getState().toggleMessageSaved(messageId) }
            : {}),
          ...(onRate && !streaming && !viewing ? { onRate } : {}),
          ...(messageId && !streaming ? { onFork: () => void useAssistant.getState().forkFrom(messageId) } : {}),
          ...(messageId && !streaming ? { onOpenCanvas: () => void useAssistant.getState().createArtifactFromReply(body) } : {}),
          // The thread is the record and the note is the copy: the menu can keep the whole thing, or
          // write this one answer into the note already open beside it.
          ...(messageId && !streaming ? { onSaveConversation: () => void saveConversationAsNote() } : {}),
          ...(messageId && !streaming
            ? { onSaveAsTask: () => saveMessageAsTask(body, useAssistant.getState().activeId) }
            : {}),
          // Only while a note is open: the rows write into that note, and one that cannot is a row the
          // reader has to try to find out about.
          ...(messageId && !streaming && noteIsOpen ? { onInsertIntoNote: () => insertReplyIntoNote(body) } : {}),
          ...(messageId && !streaming && noteIsOpen ? { onEmbedInNote: () => embedConversationInNote() } : {}),
          ...(messageId && onStartPicking ? { onSelect: () => onStartPicking(messageId) } : {}),
          ...(messageId && onShare && !streaming ? { onShare: () => onShare(messageId) } : {}),
        }}
      />
    </div>
  )
}

/**
 * One note the answer was built from.
 *
 * A card rather than a link: the target is a note in this vault, so a new tab would be a second copy of
 * the notebook — and the note is already loaded, so the press is a switch of screens rather than a fetch.
 * The excerpt the search matched stays in the tooltip, which is what lets a reader check the citation
 * without leaving the answer they are reading.
 */
function NoteCitation({ index, source, noteId }: { index: number, source: AssistantSource, noteId: string }) {
  return (
    <button
      type="button"
      title={source.cited ?? source.title}
      onClick={() => openCitedNote(noteId)}
      className="inline-flex max-w-[280px] items-center gap-1 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)] transition-colors duration-[var(--dur-fast)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
    >
      <span className="shrink-0 tabular text-[var(--text-quaternary)]">{index + 1}</span>
      <FileText size={10} className="shrink-0 opacity-70" />
      <span className="min-w-0 truncate">{source.title}</span>
    </button>
  )
}
