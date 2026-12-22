/** Chat view helpers: export formatting, quick skill constants, and message transcript components. */
import { Fragment, memo } from 'react'
import type { AssistantMessage } from '@shared/assistant'
import { t } from '../../lib/i18n'
import { dayKey, formatDay } from './time-format'
import { prompt } from '../../components/overlay'
import { api } from '../../lib/api'
import { useUi } from '../../store/ui'
import { useAssistant } from './assistant-store'
import { AssistantBubble } from './MessageParts'
import { downloadTranscript } from './transcript'
import { downloadTextFile, safeFileName } from '../../lib/export-note'
import { fetchWholeConversation } from './thread-fetch'
import { MessageRow, UserBubble, canAskNextAnswer, canContinueAnswer } from './ChatMessageRow'
/** The composer's "common requests" list: the same openers the empty thread offers, by key. */
/**
 * Writes one conversation out as a Markdown file.
 *
 * Fetched on the press rather than carried in the list: a conversation's rows are only in the store for
 * the thread that is open, and the reader may export one they are not reading.
 */
export async function exportConversation(conversationId: string, title: string): Promise<void> {
  const toast = useUi.getState().toast
  try {
    // The whole thread, walked page by page: the export is a document, and a document that stops at
    // the first page of a long conversation is a file the reader cannot tell is incomplete.
    const detail = await fetchWholeConversation(conversationId)
    const settings = useAssistant.getState().settings
    downloadTranscript(detail.messages, title, {
      reasoning: settings?.exportReasoning === true,
      toolCalls: settings?.exportToolCalls === true,
    })
    toast({ title: t('assistant.chat.exported', { title }), tone: 'success' })
  } catch (error) {
    toast({ title: error instanceof Error ? error.message : t('assistant.toast.failed'), tone: 'danger' })
  }
}

/**
 * The same conversation as JSON: the record rather than the document.
 *
 * Everything stored is in it, including the answers the thread can page back to, which the Markdown
 * export leaves out — it is the file a reader keeps when they want the conversation, not a readable
 * copy of it.
 */
export async function exportConversationJson(conversationId: string, title: string): Promise<void> {
  const toast = useUi.getState().toast
  try {
    const payload = await api.assistant.conversationExport(conversationId)
    downloadTextFile(`${safeFileName(title || t('assistant.chat.untitled'))}.json`, JSON.stringify(payload, null, 2), 'application/json')
    toast({ title: t('assistant.chat.exported', { title }), tone: 'success' })
  } catch (error) {
    toast({ title: error instanceof Error ? error.message : t('assistant.toast.failed'), tone: 'danger' })
  }
}

/**
 * Fills the `{{name}}` slots a saved skill leaves for the turn it is used in.
 *
 * A skill is a standing arrangement — "summarise {{topic}} in five bullets" — so the slots are the part
 * that changes each time. Asking here rather than sending the braces to the model keeps the template
 * readable as a template and the question readable as a question. A cancelled dialog returns null, and
 * the skill is not inserted at all: a half-filled template is worse than none.
 */
export async function fillSkillVariables(text: string): Promise<string | null> {
  const names = [...new Set([...text.matchAll(/\{\{\s*([\p{L}\p{N}_-]{1,40})\s*\}\}/gu)].map((match) => match[1]!))]
  if (!names.length) return text
  let filled = text
  for (const name of names) {
    const value = await prompt({
      title: t('assistant.skills.fill_variable', { name }),
      placeholder: name,
    })
    if (value === null) return null
    const pattern = new RegExp(`\\{\\{\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\}\\}`, 'g')
    filled = filled.replace(pattern, value.trim())
  }
  return filled
}

export const QUICK_SKILL_KEYS = ['assistant.chat.ask_1', 'assistant.chat.ask_2', 'assistant.chat.ask_3', 'assistant.chat.ask_4'] as const

export const SUGGESTION_KEYS = [
  'assistant.chat.ask_1',
  'assistant.chat.ask_2',
  'assistant.chat.ask_3',
  'assistant.chat.ask_4',
] as const

/**
 * Nothing is off-limits when a conversation is filed.
 *
 * The picker takes an exclusion set because moving a folder under its own descendant would delete a
 * subtree; a conversation is one row that goes where it is told, so every branch is a destination.
 */
export const NOTHING_EXCLUDED: ReadonlySet<string> = new Set<string>()

/** The `lg` breakpoint asked as a question, so one surface can decide where the conversation list lives. */
export const CHAT_RAIL_QUERY = '(min-width: 1024px)'

export type ChatTurn = NonNullable<ReturnType<typeof useAssistant.getState>['turn']>

export const MessageTranscript = memo(function MessageTranscript({
  messages,
  timezone,
  streaming,
  selected,
  lastAnswerId,
  onTogglePicked,
  onRetry,
  onRerunWithModel,
  onStartPicking,
  onShare,
}: {
  messages: AssistantMessage[]
  timezone: string | undefined
  streaming: boolean
  selected: ReadonlySet<string> | null
  lastAnswerId: string | null
  onTogglePicked: (id: string) => void
  onRetry?: (messageId: string) => void
  onRerunWithModel?: (messageId: string, modelId: string) => void
  onStartPicking?: (messageId: string) => void
  onShare?: (messageId: string) => void
}) {
  return (
    <>
      {messages.map((message, index) => {
        const previous = messages[index - 1]
        const startsDay = !previous || dayKey(previous.createdAt, timezone) !== dayKey(message.createdAt, timezone)
        return (
          <Fragment key={message.id}>
            {startsDay && (
              <div className="flex items-center gap-2 py-1">
                <span aria-hidden className="h-px flex-1 bg-[var(--border-subtle)]" />
                <time
                  dateTime={new Date(message.createdAt).toISOString()}
                  className="shrink-0 text-[length:var(--text-10-5)] uppercase tracking-wide text-[var(--text-quaternary)]"
                >
                  {formatDay(message.createdAt, timezone)}
                </time>
                <span aria-hidden className="h-px flex-1 bg-[var(--border-subtle)]" />
              </div>
            )}
            <div className="ink-chat-row">
              <MessageRow
                message={message}
                busy={streaming}
                onRetry={message.role === 'assistant' && !streaming ? onRetry : undefined}
                onRerunWithModel={message.role === 'assistant' && !streaming ? onRerunWithModel : undefined}
                canContinue={canContinueAnswer(message, streaming, lastAnswerId)}
                canAskNext={canAskNextAnswer(message, streaming, lastAnswerId)}
                onStartPicking={onStartPicking}
                onShare={onShare}
                selection={selected ? { active: true, checked: selected.has(message.id), onToggle: () => onTogglePicked(message.id) } : undefined}
              />
            </div>
          </Fragment>
        )
      })}
    </>
  )
})

export const LiveTurnBubble = memo(function LiveTurnBubble({
  turn,
  fileIndex,
  error,
  errorCode,
}: {
  turn: ChatTurn
  fileIndex: ReturnType<typeof useAssistant.getState>['fileIndex']
  error: string | null
  errorCode: string | null
}) {
  return (
    <>
      {turn.userText && <UserBubble text={turn.userText} attachments={turn.attachments} fileIndex={fileIndex} />}
      <AssistantBubble
        text={turn.text}
        reasoning={turn.reasoning}
        tools={turn.tools}
        error={error}
        errorCode={errorCode}
        streaming={!turn.done}
        stage={turn.stage}
        sources={turn.sources}
        ttftMs={turn.ttftMs ?? null}
        usage={turn.usage ?? null}
        durationMs={turn.startedAt ? Date.now() - turn.startedAt : 0}
      />
    </>
  )
})

