/** Chat message row, user bubble, and message edit dialog components. */
import { memo, useState } from 'react'
import { Check, Copy, MoreHorizontal, Pencil, Trash2 } from 'lucide-react'
import type { AssistantMessage, AssistantTurnScope, ChatAttachment } from '@shared/assistant'
import { t, translateAssistantMessage } from '../../lib/i18n'
import { formatInZone } from './time-format'
import { COPY_RESET_MS } from '../../lib/motion'
import { SaveFailure, refusalFor } from './assistant-settings-shared'
import { Button, IconButton } from '../../components/primitives'
import { Textarea } from '../../components/form'
import { Modal, confirm } from '../../components/overlay'
import { MessageAttachments } from './ChatAttachments'
import { AnswerScopeProvenance } from './ComposerControls'
import { useUi } from '../../store/ui'
import { copyText } from '../../lib/clipboard'
import { MarkdownBody } from "@/features/preview/MarkdownBody"
import { useAssistant, type WriteFailure } from './assistant-store'
import { MessageMenu, useMessageMenu } from './MessageMenu'
import { saveMessageAsTask } from './save-as-task'
import { AssistantBubble, CHAT_MENTION_LINKS, MessageBranches } from './MessageParts'
import { SelectionTick, type MessageSelection } from './SelectionBar'
/**
 * Whether the reader can pick this answer up where it stopped.
 *
 * The status alone was the rule, and it hid the control on exactly the answer that needs it: a reply cut
 * off at the output cap is filed as an error, but the half-sentence above that notice is the thing worth
 * finishing. So the question is asked of the row's own words instead — an answer with nothing written in
 * it has nothing to carry on from, whichever flag it carries. The worker applies the same test, and a
 * reader who somehow asks for the other kind is told so rather than left watching an empty turn.
 *
 * This is also the only reading of the row that a failure sentence may use: the broken stream's line is
 * chosen with this same call, so the words cannot promise a control the transcript did not draw.
 */
export function canContinueAnswer(message: AssistantMessage, streaming: boolean, lastAnswerId: string | null): boolean {
  return message.role === 'assistant'
    && !streaming
    && message.id === lastAnswerId
    && message.content.trim().length > 0
}

/**
 * Whether this answer is the one a follow-up question can be asked from.
 *
 * The three questions a naming pass volunteers are written onto the answer that produced them, and only the
 * newest settled answer has a next turn for them to be asked into: pressing one under an older answer would
 * send the words to a thread that has already moved past it, while looking like it continued that turn. A
 * reply still being written is not an answer yet, and one the model stopped or failed to finish holds
 * nothing the reader is being invited to follow up on.
 */
export function canAskNextAnswer(message: AssistantMessage, streaming: boolean, lastAnswerId: string | null): boolean {
  return message.role === 'assistant'
    && !streaming
    && message.status === 'complete'
    && message.id === lastAnswerId
}

/**
 * Which transcript the find panel's marks are sitting on, told as the one number it takes.
 *
 * Summed magnitudes could not answer that: one new message and one typed character move
 * `messages.length + text.length` by the same amount, and a late attachment moves it by nothing, so the
 * marks went stale under a reader who had no way to ask for them back. Identity answers instead — how many
 * rows, which row is last and what is on it, and whether a turn is still being written — folded into a
 * number because the panel wants one and this runs beside a streaming answer.
 */
export function transcriptRevision(messages: readonly AssistantMessage[], turn: { done: boolean, text: string } | null): number {
  const last = messages.at(-1)
  const key = [
    messages.length,
    last?.id ?? '',
    last?.content.length ?? 0,
    last?.attachments?.length ?? 0,
    last?.tools.length ?? 0,
    // A reply still arriving is deliberately not counted: the marks are DOM edits inside the subtree
    // React is writing into, so they are remade when it settles rather than on every token.
    turn ? (turn.done ? `settled:${turn.text.length}` : 'streaming') : 'idle',
  ].join('|')
  let hash = 0
  for (const character of key) hash = (hash * 31 + character.charCodeAt(0)) | 0
  return hash
}

/**
 * One stored turn.
 *
 * Memoised because a streaming answer lives beside this list: every token re-renders the view that owns
 * the composer, and without this every historical Markdown bubble in a long thread was parsed and laid
 * out again for each one. The props that can actually change a row are the row itself and the few
 * states that show on it. The callbacks are compared because the row passes one through to its own
 * controls — which is why the view hands them over with a single identity rather than a closure per row.
 */
export const MessageRow = memo(function MessageRow({ message, onRetry, onRerunWithModel, canContinue = false, canAskNext = false, busy = false, selection, onStartPicking, onShare }: {
  message: AssistantMessage
  /** The row answers for its own id, so one callback serves the whole list. */
  onRetry?: (messageId: string) => void
  onRerunWithModel?: (messageId: string, modelId: string) => void
  /** Only the newest settled answer: continuing anything else would append to a turn already read past. */
  canContinue?: boolean
  /** Only the newest settled answer: a follow-up asked under an older one would be answered by the whole thread. */
  canAskNext?: boolean
  busy?: boolean
  selection?: MessageSelection
  onStartPicking?: (messageId: string) => void
  onShare?: (messageId: string) => void
}) {
  // A finished answer can be asked again; a half one is only ever resumed by its own retry.
  const retryLabel = message.status === 'complete' ? 'assistant.chat.regenerate' : 'assistant.chat.retry'
  const fileIndex = useAssistant((state) => state.fileIndex)
  if (message.role === 'user') {
    // The id is also the outline's anchor: a stored turn is a fixed point in the thread, while the live
    // turn below — which the server has not named yet — is not.
    return (
      <UserBubble
        text={message.content}
        attachments={message.attachments ?? []}
        fileIndex={fileIndex}
        messageId={message.id}
        busy={busy}
        createdAt={message.createdAt}
        anchorId={message.id}
        scopes={message.scopes ?? []}
        branches={message.branches}
        selection={selection}
        onStartPicking={onStartPicking}
        onShare={onShare}
      />
    )
  }
  return (
    <AssistantBubble
      text={message.content}
      // A trace restored from the row is the one this answer was written by: the fold is skipped only
      // when the model never reported any.
      reasoning={message.reasoning ?? ''}
      tools={message.tools}
      error={message.status === 'error' ? translateAssistantMessage(message.error) : null}
      cancelled={message.status === 'cancelled'}
      streaming={false}
      stage={undefined}
      messageId={message.id}
      createdAt={message.createdAt}
      onRetry={onRetry ? () => onRetry(message.id) : undefined}
      canContinue={canContinue}
      // The questions the model volunteered for this answer, and whether this is the answer they can be
      // asked from — which only the thread can say, not the row.
      suggestions={message.suggestions ?? []}
      branches={message.branches}
      canAskNext={canAskNext}
      retryLabel={retryLabel}
      usage={message.usage}
      sources={message.sources}
      attachments={message.attachments ?? []}
      feedback={message.feedback}
      // The reader's own keep, read off the row: the star has to be pressed on the device that did not
      // press it, and the mark is only ever stored in the turn.
      savedAt={message.savedAt ?? null}
      onRate={message.role === 'assistant' ? (verdict) => void useAssistant.getState().rateAnswer(message.id, verdict) : undefined}
      selection={selection}
      onStartPicking={onStartPicking}
      onShare={onShare}
      durationMs={message.durationMs ?? 0}
      ttftMs={message.ttftMs ?? null}
      onRerunWithModel={onRerunWithModel ? (modelId) => onRerunWithModel(message.id, modelId) : undefined}
      modelLabel={message.modelLabel ?? ''}
      versionCount={message.versionCount ?? 0}
      loadVersions={() => useAssistant.getState().loadAnswerVersions(message.id)}
      onActivate={(versionId) => void useAssistant.getState().activateAnswerVersion(message.id, versionId)}
    />
  )
}, (previous, next) => previous.message === next.message
  && previous.busy === next.busy
  && previous.canContinue === next.canContinue
  && previous.canAskNext === next.canAskNext
  && previous.onRetry === next.onRetry
  && previous.onRerunWithModel === next.onRerunWithModel
  && previous.onStartPicking === next.onStartPicking
  && previous.onShare === next.onShare
  // The selection object is rebuilt by the list on every render; what a row draws from it is these two.
  && (previous.selection?.active ?? false) === (next.selection?.active ?? false)
  && (previous.selection?.checked ?? false) === (next.selection?.checked ?? false))

/**
 * One of the reader's own messages, and what they may do with it.
 *
 * The row is theirs alone — copy it back out, retype it and let the answer be written again from the new
 * words, or take the turn back — so the three controls hang under the bubble rather than beside the
 * answer's footer. They are drawn only for a message that is stored: the live turn's copy of the same
 * words has no row to edit and no answer to displace yet, and `busy` is the turn that is still being
 * written, which the server refuses to have re-taken under it.
 */
export function UserBubble({
  text,
  attachments = [],
  fileIndex = {},
  messageId,
  busy = false,
  createdAt,
  anchorId,
  scopes = [],
  branches = [],
  selection,
  onStartPicking,
  onShare,
}: {
  text: string
  attachments?: string[]
  fileIndex?: Record<string, ChatAttachment>
  messageId?: string
  busy?: boolean
  /** When the reader wrote it; absent on the live turn, which has no row yet. */
  createdAt?: number
  anchorId?: string
  /** What this turn was allowed to read, as it was stored with the question. */
  scopes?: AssistantTurnScope[]
  branches?: Array<{ id: string, title: string, targetMessageId: string }>
  selection?: MessageSelection
  onStartPicking?: (messageId: string) => void
  onShare?: (messageId: string) => void
}) {
  const [copied, setCopied] = useState(false)
  const [draft, setDraft] = useState<string | null>(null)
  const timezone = useAssistant((state) => state.settings?.timezone)
  // Whether this is the newest stored turn, subscribed rather than read out of the store during render:
  // the dialog offers a branch as soon as something exists below the message to keep, and a `getState()`
  // here would be a snapshot that only an unrelated re-render of the row ever refreshed. Selected as one
  // boolean per row, so the row that stops being the newest is the only one that redraws and the memo
  // above keeps its win.
  const isLatestMessage = useAssistant((state) => state.messages.at(-1)?.id === messageId)
  const toast = useUi((state) => state.toast)
  const menu = useMessageMenu()
  const removable = !!messageId && !!text
  // The pair goes together, so the question the reader is about to lose is spelled out in the dialog
  // rather than deleted on a single press. Both the hover row and the menu reach it through here.
  const askToDelete = () => {
    if (!messageId) return
    void confirm({
      title: t('assistant.chat.delete_message_title'),
      description: t('assistant.chat.delete_message_hint'),
      confirmLabel: t('common.delete'),
      tone: 'danger',
    }).then((agreed) => {
      if (agreed) void useAssistant.getState().removeMessage(messageId)
    })
  }
  return (
    <div
      data-chat-anchor={anchorId}
      onContextMenu={text ? menu.onContextMenu : undefined}
      className="flex animate-[ink-fade-in_var(--dur-base)_var(--ease-out)] items-start justify-end gap-2"
    >
      {selection?.active && messageId && (
        <SelectionTick
          label={t('assistant.chat.select_messages')}
          checked={selection.checked}
          onToggle={selection.onToggle}
        />
      )}
      <div className="group flex max-w-[85%] flex-col items-end gap-1">
        {/* The pins were a choice about this one question, and they outlive the composer chips that made
            them: a reader coming back to an answer that only knew one note should be able to see why. */}
        <AnswerScopeProvenance scopes={scopes} />
        {attachments.length > 0 && <MessageAttachments ids={attachments} index={fileIndex} />}
        {text && (
          <div className="break-words rounded-[var(--r-lg)] rounded-br-[var(--r-xs)] bg-[var(--accent-soft)] px-3 py-2 text-[length:var(--text-13-5)] leading-relaxed text-[var(--text-primary)]">
            {/* The reader's own words are Markdown too: a `[[note]]` the composer inserted, a fenced
                block pasted in, a list typed out — all of them mean what they say. Formulas, diagrams
                and charts are declined because a chat bubble is a sentence, not a document, and the
                three of them are the only channels that would pull a library in to draw one.
                An embed is not one of those: the composer writes `![[note]]` for the same reason it
                writes `[[note]]`, and the box it draws is only ever filled by the pass that resolves it.
                Left out, the question keeps saying "Loading" at the top of a thread the reader has since
                answered — so the bubble's own words are the document it resolves against, unnamed, and a
                note that is not in the vault is named by the renderer's own error state. */}
            <MarkdownBody
              source={text}
              className="ink-chat-prose ink-chat-authored"
              math={false}
              mermaid={false}
              chart={false}
              // The same rule as an answer's: this is one body per turn in a list the reader opens at its
              // end, and the markup stays on the page whether or not it has been drawn yet.
              deferOffscreen
              links={CHAT_MENTION_LINKS}
              embeds={{ content: text, title: '' }}
            />
          </div>
        )}
        {text && (
          <div className="flex items-center gap-0.5 transition-opacity duration-[var(--dur-fast)] md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
            {createdAt && (
              <time
                dateTime={new Date(createdAt).toISOString()}
                className="mr-1 shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)]"
              >
                {formatInZone(createdAt, timezone)}
              </time>
            )}
            <IconButton
              size="sm"
              label={copied ? t('assistant.chat.copied') : t('assistant.chat.copy')}
              onClick={() => {
                void copyText(text).then((ok) => {
                  if (!ok) {
                    toast({ title: t('preview.could_not_copy'), tone: 'danger' })
                    return
                  }
                  setCopied(true)
                  window.setTimeout(() => setCopied(false), COPY_RESET_MS)
                })
              }}
            >
              {copied ? <Check size={14} /> : <Copy size={14} />}
            </IconButton>
            <MessageBranches branches={branches} />
            {removable && (
              <>
                <IconButton size="sm" label={t('assistant.chat.edit_message')} disabled={busy} onClick={() => setDraft(text)}>
                  <Pencil size={14} />
                </IconButton>
                <IconButton size="sm" label={t('assistant.chat.delete_message')} disabled={busy} onClick={askToDelete}>
                  <Trash2 size={14} />
                </IconButton>
              </>
            )}
            <span ref={menu.buttonRef}>
              <IconButton size="sm" label={t('assistant.chat.message_actions')} onClick={menu.openFromButton}>
                <MoreHorizontal size={14} />
              </IconButton>
            </span>
          </div>
        )}
      </div>
      <MessageMenu
        menu={menu}
        target={{
          role: 'user',
          text,
          ...(removable ? { onEdit: () => setDraft(text), onDelete: askToDelete } : {}),
          ...(messageId ? { onFork: () => void useAssistant.getState().forkFrom(messageId) } : {}),
          ...(messageId ? { onSaveAsTask: () => saveMessageAsTask(text, useAssistant.getState().activeId) } : {}),
          ...(messageId && onStartPicking ? { onSelect: () => onStartPicking(messageId) } : {}),
          ...(messageId && onShare ? { onShare: () => onShare(messageId) } : {}),
        }}
      />
      {draft !== null && messageId && (
        <EditMessageDialog
          text={draft}
          // A branch is only worth offering when there is something below this turn to keep, which the
          // subscribed row above answers without waiting for an unrelated render.
          canBranch={!isLatestMessage}
          onClose={() => setDraft(null)}
          onSave={async (content, keepBranch) => {
            const edit = useAssistant.getState().editMessage
            if (keepBranch) await edit(messageId, content, { keepBranch: true })
            else await edit(messageId, content)
            return useAssistant.getState().messages.find((message) => message.id === messageId)?.content === content
          }}
        />
      )}
    </div>
  )
}

/**
 * Retyping one of the reader's own messages.
 *
 * The words are the only thing being edited, so this is a box and nothing else — but the answer that hung
 * below them was written from the old text and the thread is asked again from here, which the note under
 * the box says out loud: saving is not a silent rewrite of a transcript.
 */
export function EditMessageDialog({ text, canBranch = false, onClose, onSave }: {
  text: string
  /** Whether the turns below this one can be kept as a branch. False for the newest turn. */
  canBranch?: boolean
  onClose: () => void
  onSave: (content: string, keepBranch: boolean) => Promise<boolean>
}) {
  const [value, setValue] = useState(text)
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<WriteFailure | null>(null)
  const trimmed = value.trim()
  const unchanged = !trimmed || trimmed === text.trim()
  const save = async (keepBranch: boolean) => {
    if (saving || unchanged) return
    setSaving(true)
    setFailure(null)
    try {
      if (await onSave(trimmed, keepBranch)) onClose()
      else setFailure(refusalFor(null))
    } catch (error) {
      setFailure({ headline: t('assistant.toast.failed'), detail: error instanceof Error ? error.message : null })
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal
      open
      onClose={() => { if (!saving) onClose() }}
      title={t('assistant.chat.edit_message_title')}
      description={t('assistant.chat.edit_message_hint')}
      width={480}
      footer={(
        <>
          <Button variant="secondary" disabled={saving} onClick={onClose}>{t('common.cancel')}</Button>
          {canBranch && (
            <Button variant="ghost" disabled={unchanged || saving} onClick={() => void save(true)}>
              {t('assistant.chat.edit_keep_branch')}
            </Button>
          )}
          <Button variant="primary" disabled={unchanged || saving} onClick={() => void save(false)}>
            {t('assistant.chat.edit_message_save')}
          </Button>
        </>
      )}
    >
      <div className="space-y-2">
        {failure && <SaveFailure failure={failure} />}
        <Textarea
          autoFocus
          rows={6}
          aria-label={t('assistant.chat.edit_message_title')}
          aria-invalid={failure ? true : undefined}
          value={value}
          disabled={saving}
          onChange={(event) => setValue(event.target.value)}
        />
      </div>
    </Modal>
  )
}
