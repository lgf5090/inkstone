/** Chat assistant tool call, todo draft, and approval card components. */
import { useEffect, useMemo, useState } from 'react'
import { approvalOffersAlways } from './approval-policy'
import { AlertTriangle, Check, ChevronDown, CheckCheck, Copy, Download, FileText, Loader2, PanelRight, Play, ShieldAlert, Sparkles, SquareCheck, Wrench, XCircle } from 'lucide-react'
import type { ToolActivity } from '@shared/assistant'
import { ASSISTANT_TOOL_BY_NAME, mcpToolOrigin } from '@shared/assistant'
import { cn } from '../../lib/cn'
import { COPY_RESET_MS } from '../../lib/motion'
import { t, translateAssistantMessage, type MessageKey } from '../../lib/i18n'
import { copyText } from '../../lib/clipboard'
import { downloadTextFile } from '../../lib/export-note'
import { useLocale } from '../../lib/i18n'
import { Button, IconButton } from '../../components/primitives'
import { Tooltip } from '../../components/overlay'
import { useAssistant } from './assistant-store'
import { useUi } from '../../store/ui'
import { useNotes } from '../../store/notes'
import { CHAT_NOTE_LINKS } from './note-links'
import { noteRefsFromToolResult } from './note-refs'
import { taskRefsFromToolResult } from './task-refs'
import { openTaskInTodo } from "@/features/todos/open-task"
import { todoDraftFromToolResult, type TodoToolDraft } from './todo-drafts'
import { useTodos } from "@/features/todos/store"
import { applyAcceptedHunks, buildWriteDiff, diffHunks, WriteDiffSummary, WriteDiffView } from './editor-ai-diff'
import { api } from '../../lib/api'
/**
 * What the reply did, as one fold rather than a row of pills per call.
 *
 * A turn that searched, read two notes and called a third party used to open as four chips in a row, and
 * a long thread read as a wall of them. The group is the answer to "what did it do" and the rows inside
 * are the answer to "what exactly" — which is what a reader wants when the answer looks wrong.
 *
 * It opens by itself while a call is in flight, because that is the half of a turn worth watching, and
 * folds once the turn settles; from then on it is whatever the reader last chose.
 */
export function ToolCallList({ tools, messageId }: { tools: ToolActivity[], messageId?: string }) {
  const [open, setOpen] = useState<boolean | null>(null)
  const [rows, setRows] = useState<Record<string, boolean>>({})
  const running = tools.some((tool) => tool.status === 'running')
  const expanded = open ?? running
  const counts = tools.reduce<Record<string, number>>((total, tool) => {
    const permission = ASSISTANT_TOOL_BY_NAME.get(tool.name)?.permission ?? 'read'
    total[permission] = (total[permission] ?? 0) + 1
    return total
  }, {})
  const summary = [
    counts.read ? t('assistant.chat.tool_summary_read', { count: counts.read }) : '',
    counts.write ? t('assistant.chat.tool_summary_write', { count: counts.write }) : '',
    counts.destructive ? t('assistant.chat.tool_summary_destructive', { count: counts.destructive }) : '',
  ].filter(Boolean).join(' · ')
  return (
    <div className="min-w-0 max-w-full" role="group" aria-label={t('assistant.chat.tools_group')}>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setOpen(!expanded)}
        className="inline-flex max-w-full items-center gap-1.5 rounded-[var(--r-sm)] px-1 py-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)] transition-colors duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
      >
        <Wrench size={11} className="shrink-0 text-[var(--text-quaternary)]" />
        <span className="min-w-0 truncate">{t('assistant.chat.tools_group')}</span>
        <span className="shrink-0 tabular-nums text-[var(--text-quaternary)]">{t('assistant.chat.tool_calls', { count: tools.length })}</span>
        {summary && <span className="shrink-0 truncate text-[var(--text-quaternary)]">· {summary}</span>}
        <ChevronDown size={11} className={cn('shrink-0 transition-transform duration-[var(--dur-fast)]', expanded && 'rotate-180')} />
      </button>
      {expanded && (
        <ul className="mt-1 flex max-w-full flex-col gap-1">
          {tools.map((tool) => (
            <li key={tool.id} className="min-w-0 max-w-full">
              <ToolCallRow
                tool={tool}
                messageId={messageId}
                open={Boolean(rows[tool.id])}
                onToggle={() => setRows((current) => ({ ...current, [tool.id]: !current[tool.id] }))}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export const TOOL_STATUS_KEYS: Partial<Record<string, MessageKey>> = {
  running: 'assistant.chat.tool_running',
  success: 'assistant.chat.tool_done',
  error: 'assistant.chat.tool_failed',
}

/**
 * What a call whose status this app does not recognise says.
 *
 * Borrowing "Completed" was the old reading, and it lied: a stored row can carry a status the client has
 * never seen — a call the worker skipped, a row written by an older build — and a chip that calls that a
 * success is the one answer a reader cannot check any other way.
 */
export const TOOL_STATUS_UNKNOWN_KEY: MessageKey = 'assistant.chat.tool_unknown'

/**
 * The press that writes what a to-do draft proposed.
 *
 * A draft is the one tool answer that is not a report: `plan_today` proposes rows for today and
 * `decompose_task` proposes the steps of a task, and until now the reader had to retype both. Every
 * button here goes through the same doors the screens use — the plan endpoint, the task panel — and
 * the row leaves the card only once the server said it landed, so a failed press stays visible.
 */
export function TodoDraftCard({ draft }: { draft: TodoToolDraft }) {
  const planTask = useTodos((state) => state.planTask)
  const openTask = useTodos((state) => state.openTask)
  const [pending, setPending] = useState<string | null>(null)
  const [done, setDone] = useState<string[]>([])
  const toast = useUi((state) => state.toast)

  const accept = async (id: string): Promise<void> => {
    if (pending || done.includes(id)) return
    setPending(id)
    try {
      if (draft.kind === 'plan') {
        const landed = await planTask(id, draft.today)
        if (!landed) return
      } else {
        await openTask(draft.taskId)
        return
      }
      setDone((current) => [...current, id])
    } catch (error) {
      toast({
        title: t('todo.toast.failed'),
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      })
    } finally {
      setPending(null)
    }
  }

  if (draft.kind === 'steps') {
    return (
      <div className="flex flex-wrap items-center gap-1.5 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <span className="min-w-0 flex-1 truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {t('todo.draft.steps_ready', { count: draft.steps.length, title: draft.taskTitle })}
        </span>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => { void openTask(draft.taskId) }}
        >
          <Sparkles size={12} />{t('todo.draft.open_task')}
        </Button>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-1 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
      {draft.rows.map((row) => {
        const landed = done.includes(row.id)
        return (
          <div key={row.id} className="flex items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate text-[length:var(--text-11)] text-[var(--text-primary)]">{row.title}</span>
            <span className="shrink-0 text-[length:var(--text-10)] text-[var(--text-quaternary)]">
              {t(`todo.today.plan_reason.${row.reason}` as MessageKey)}
            </span>
            <Button
              size="sm"
              variant="ghost"
              disabled={landed || pending !== null}
              onClick={() => { void accept(row.id) }}
            >
              {landed ? <Check size={12} /> : null}
              {landed ? t('todo.today.added') : t('todo.today.add')}
            </Button>
          </div>
        )
      })}
    </div>
  )
}

export function toolStatusKey(status: string): MessageKey {
  return TOOL_STATUS_KEYS[status] ?? TOOL_STATUS_UNKNOWN_KEY
}

/** Whether the row has a status this app can account for, which is what the neutral mark is drawn for. */
export function isKnownToolStatus(status: string): boolean {
  return status === 'running' || status === 'success' || status === 'error'
}

/**
 * The name a stored call wears on its row.
 *
 * A third party's function arrives namespaced (`mcp_rzmbk9_query-docs`), which says nothing to a reader.
 * The configured servers are already in the store, so the row says `Context7 · query-docs` where that
 * list has landed and keeps the raw name when it has not — a chip is never worth a failed read.
 */
export function useToolLabel(name: string) {
  const servers = useAssistant((state) => state.mcpServers)
  const locale = useLocale()
  return useMemo(() => {
    if (!name.startsWith('mcp_')) {
      const spec = ASSISTANT_TOOL_BY_NAME.get(name)
      return { label: spec ? t(spec.labelKey) : name, external: false }
    }
    const origin = mcpToolOrigin(name, servers)
    return {
      label: origin ? `${origin.serverLabel} · ${origin.remoteName}` : name,
      external: true,
    }
  }, [name, servers, locale])
}

export function ToolCallRow({ tool, messageId, open, onToggle }: {
  tool: ToolActivity
  messageId?: string
  open: boolean
  onToggle: () => void
}) {
  const { label, external } = useToolLabel(tool.name)
  const artifactId = tool.artifactId
  const replay = useAssistant((state) => state.replayMcpTool)
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [again, setAgain] = useState<{ ok: boolean, error: string, result: string } | null>(null)
  // Why a run was not started at all — nothing to run it in, or a request that never answered. Said here
  // rather than as a toast, because the reason belongs to the row the reader is looking at.
  const [refused, setRefused] = useState<string | null>(null)
  const refs = useMemo(() => noteRefsFromToolResult(tool.name, tool.result), [tool.name, tool.result])
  const taskRefs = useMemo(() => taskRefsFromToolResult(tool.name, tool.result), [tool.name, tool.result])
  // The two drafts the to-do tools answer with, offered as the press that writes them.
  const draft = useMemo(() => todoDraftFromToolResult(tool.name, tool.result), [tool.name, tool.result])
  const body = [
    tool.args ? { key: 'assistant.chat.tool_args' as const, text: tool.args } : null,
    tool.result ? { key: 'assistant.chat.tool_result' as const, text: tool.result } : null,
  ].filter((entry): entry is { key: 'assistant.chat.tool_args' | 'assistant.chat.tool_result', text: string } => entry !== null)
  return (
    <div
      className={cn(
        'max-w-full min-w-0 overflow-hidden rounded-[var(--r-md)] border',
        tool.status === 'error'
          ? 'border-[color-mix(in_oklab,var(--danger)_35%,transparent)] bg-[var(--danger-soft)]'
          : 'border-[var(--border-subtle)] bg-[var(--bg-inset)]',
      )}
    >
      <div className="flex items-center">
        <button
          type="button"
          data-tool-chip={tool.name}
          aria-expanded={open}
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left transition-colors duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:bg-[var(--bg-hover)]"
        >
          {tool.status === 'running'
            ? <Loader2 size={12} className="ink-chat-spin shrink-0 text-[var(--text-quaternary)]" />
            : tool.status === 'error'
              ? <XCircle size={12} className="shrink-0 text-[var(--danger)]" />
              : isKnownToolStatus(tool.status)
                ? <Check size={12} className="shrink-0 text-[var(--success)]" />
                : <AlertTriangle size={12} className="shrink-0 text-[var(--warning)]" />}
          <span className="min-w-0 flex-1 truncate text-[length:var(--text-11-5)] text-[var(--text-secondary)]">
            {label}
            {tool.detail ? <span className="text-[var(--text-quaternary)]"> · {tool.detail}</span> : null}
          </span>
          <span
            className={cn(
              'shrink-0 text-[length:var(--text-10-5)]',
              tool.status === 'error' ? 'text-[var(--danger)]'
                : isKnownToolStatus(tool.status) ? 'text-[var(--text-quaternary)]'
                  : 'text-[var(--warning)]',
            )}
          >
            {t(toolStatusKey(tool.status))}
          </span>
          <ChevronDown size={11} className={cn('shrink-0 text-[var(--text-quaternary)] transition-transform duration-[var(--dur-fast)]', open && 'rotate-180')} />
        </button>
        {artifactId && (
          <Tooltip label={t('assistant.canvas.open')}>
            <IconButton
              label={t('assistant.canvas.open')}
              size="sm"
              className="mr-1 shrink-0"
              onClick={() => {
                useAssistant.getState().selectArtifact(artifactId)
                useAssistant.getState().setCanvasOpen(true)
              }}
            >
              <PanelRight size={13} />
            </IconButton>
          </Tooltip>
        )}
      </div>
      {/* Why a call failed, written on the row instead of parked in a `title`: a tooltip is only ever read
          with a hovering pointer, so the one fact a reader needs about a failed call was invisible to a
          keyboard and to a thumb. It stays out of the fold, because closing the fold does not take the
          failure back. */}
      {tool.error && (
        <p
          data-tool-error={tool.name}
          className="min-w-0 break-words border-t border-[var(--border-subtle)] px-2 py-1.5 text-[length:var(--text-11)] text-[var(--danger)]"
        >
          {translateAssistantMessage(tool.error)}
        </p>
      )}
      {open && (
        <div className="flex max-w-full min-w-0 flex-col gap-1.5 border-t border-[var(--border-subtle)] px-2 py-1.5">
          {draft && <TodoDraftCard draft={draft} />}
          {tool.pruned && (
            <p className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{t('assistant.chat.tool_pruned')}</p>
          )}
          {body.length === 0 && (
            <p className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('assistant.chat.tool_no_data')}</p>
          )}
          {body.map((entry) => (
            <div key={entry.key} className="min-w-0">
              <p className="text-[length:var(--text-10-5)] uppercase tracking-[var(--tracking-label)] text-[var(--text-quaternary)]">{t(entry.key)}</p>
              {/* A tool answers with whatever it likes, so this is text as it arrived — never markdown and
                  never HTML, or a remote server's own output would render as this app's interface. */}
              <pre
                aria-label={t(entry.key)}
                className="mt-0.5 max-h-[280px] max-w-full overflow-auto whitespace-pre-wrap break-words rounded-[var(--r-sm)] border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 font-mono text-[length:var(--text-10-5)] leading-relaxed text-[var(--text-tertiary)]"
              >{entry.text}</pre>
            </div>
          ))}
          {refs.length > 0 && (
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t('assistant.chat.notes_in_result')}>
              {refs.map((ref) => (
                <button
                  key={ref.id}
                  type="button"
                  onClick={() => CHAT_NOTE_LINKS.openNote(ref.id)}
                  className="inline-flex max-w-[220px] items-center gap-1 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[length:var(--text-11)] text-[var(--text-secondary)] transition-colors duration-[var(--dur-fast)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                >
                  <FileText size={11} className="shrink-0 text-[var(--text-quaternary)]" />
                  <span className="min-w-0 truncate">{ref.title}</span>
                </button>
              ))}
            </div>
          )}
          {taskRefs.length > 0 && (
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t('assistant.chat.tasks_in_result')}>
              {taskRefs.map((ref) => (
                <button
                  key={ref.id}
                  type="button"
                  onClick={() => { void openTaskInTodo(ref.id) }}
                  className="inline-flex max-w-[220px] items-center gap-1 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[length:var(--text-11)] text-[var(--text-secondary)] transition-colors duration-[var(--dur-fast)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                >
                  <SquareCheck size={11} className="shrink-0 text-[var(--text-quaternary)]" />
                  <span className="min-w-0 truncate">{ref.title}</span>
                </button>
              ))}
            </div>
          )}
          {draft && <TodoDraftCard draft={draft} />}
          <div className="flex flex-wrap items-center gap-1">
            {tool.result && (
              <button
                type="button"
                onClick={() => {
                  void copyText(tool.result ?? '').then((ok) => {
                    if (!ok) {
                      useUi.getState().toast({ title: t('preview.could_not_copy'), tone: 'danger' })
                      return
                    }
                    setCopied(true)
                    window.setTimeout(() => setCopied(false), COPY_RESET_MS)
                  })
                }}
                className="ink-tap-pad relative inline-flex items-center gap-1 rounded-[var(--r-sm)] px-1 py-0.5 text-[length:var(--text-11)] text-[var(--text-quaternary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
              >
                {copied ? <Check size={11} /> : <Copy size={11} />}
                {copied ? t('assistant.chat.copied') : t('assistant.chat.copy')}
              </button>
            )}
            {tool.name === 'code_execute' && tool.result && (
              <button
                type="button"
                onClick={() => downloadTextFile('inkstone-code-result.txt', tool.result ?? '', 'text/plain;charset=utf-8')}
                className="ink-tap-pad relative inline-flex items-center gap-1 rounded-[var(--r-sm)] px-1 py-0.5 text-[length:var(--text-11)] text-[var(--text-quaternary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
              >
                <Download size={11} />
                {t('assistant.chat.download_result')}
              </button>
            )}
            {external && messageId && tool.args && tool.status !== 'running' && (
              <Tooltip label={t('assistant.chat.replay_hint')} side="top">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  // Read on the press, not at render: the id belongs to this action, and a turn with no
                  // conversation to run in is refused here rather than sent as an empty one, which the
                  // route would answer with an error about a conversation the reader never had.
                  const conversationId = useAssistant.getState().activeId
                  if (!conversationId) {
                    setRefused(t('assistant.toast.failed'))
                    return
                  }
                  setBusy(true)
                  setRefused(null)
                  void replay(conversationId, messageId, tool.id)
                    .then(setAgain)
                    // The store's own replay answers a refusal with a reason instead of throwing, so this
                    // is only the half it cannot report: a promise that never settled into an answer.
                    .catch((error: unknown) => setRefused(error instanceof Error ? error.message : String(error)))
                    .finally(() => setBusy(false))
                }}
                className="ink-tap-pad relative inline-flex items-center gap-1 rounded-[var(--r-sm)] px-1 py-0.5 text-[length:var(--text-11)] font-medium text-[var(--accent-on-soft)] hover:bg-[var(--accent-soft)] disabled:opacity-50"
              >
                {busy ? <Loader2 size={11} className="ink-chat-spin" /> : <Play size={11} />}
                {busy ? t('assistant.chat.replaying') : t('assistant.chat.replay')}
              </button>
              </Tooltip>
            )}
          </div>
          {refused && (
            <p role="alert" className="min-w-0 break-words text-[length:var(--text-11)] text-[var(--danger)]">{refused}</p>
          )}
          {again && (
            <div className="min-w-0 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
              <p className="text-[length:var(--text-10-5)] uppercase tracking-[var(--tracking-label)] text-[var(--text-quaternary)]">{t('assistant.chat.replay_result')}</p>
              {again.ok
                ? <pre aria-label={t('assistant.chat.replay_result')} className="mt-0.5 max-h-[280px] max-w-full overflow-auto whitespace-pre-wrap break-words font-mono text-[length:var(--text-10-5)] leading-relaxed text-[var(--text-tertiary)]">{again.result}</pre>
                : <p className="mt-0.5 break-words text-[length:var(--text-11)] text-[var(--danger)]">{again.error}</p>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export const OUTCOME_KEYS = {
  approved: 'assistant.approval.done',
  cancelled: 'assistant.approval.declined',
  expired: 'assistant.approval.expired',
  failed: 'assistant.approval.failed',
} as const

/**
 * What an agent's note write would change, shown before the approval rather than after it.
 *
 * The write itself still happens through the ordinary approved-tool path; this preview is the reader's
 * chance to see the words leaving and arriving first. A failed read leaves the card as it was.
 */
export function ApprovalWritePreview({ action, onOverride }: { action: NonNullable<ToolActivity['approval']>, onOverride?: (args: Record<string, unknown> | null) => void }) {
  const [state, setState] = useState<{ before: string, after: string } | null>(null)
  const [failed, setFailed] = useState(false)
  const [accepted, setAccepted] = useState<ReadonlySet<number>>(new Set())
  // A write is held as the call itself, so the card has no resolved `targetId` (that lookup is the
  // destructive path's). The note it would change is the one the call names.
  const noteId = typeof action.args?.id === 'string' ? action.args.id : action.targetId
  useEffect(() => {
    if (action.tool !== 'update_note') return
    const args = action.args ?? {}
    const replacement = typeof args.content === 'string' ? args.content : null
    const append = typeof args.append === 'string' ? args.append : null
    if (replacement === null && append === null) return
    let wanted = true
    void api.notes.get(noteId)
      .then((note) => {
        if (!wanted) return
        const next = {
          before: note.content,
          after: replacement !== null ? replacement : `${note.content}\n\n${append ?? ''}`,
        }
        setState(next)
        setAccepted(new Set(diffHunks(next.before, next.after).map((_, index) => index)))
      })
      .catch(() => { if (wanted) setFailed(true) })
    return () => { wanted = false }
  }, [action, noteId])
  const replacement = typeof action.args?.content === 'string' ? action.args.content : null
  useEffect(() => {
    if (!state || !onOverride || replacement === null) return
    onOverride({ ...(action.args ?? {}), content: applyAcceptedHunks(state.before, state.after, accepted) })
  }, [state, accepted, onOverride, action.args, replacement])
  if (action.tool !== 'update_note') return null
  if (failed) {
    return <p className="mt-1.5 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('assistant.approval.diff_unreadable')}</p>
  }
  if (!state) return null
  const diff = buildWriteDiff(state.before, state.after)
  return (
    <div className="mt-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-2">
      <p className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">{t('assistant.approval.diff')}</p>
      <p className="mt-0.5 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]"><WriteDiffSummary diff={diff} /></p>
      <div className="mt-1 max-h-52 overflow-y-auto">
        {diff.changed
          ? (
            <WriteDiffView
              diff={diff}
              {...(replacement !== null && onOverride
                ? {
                    accepted,
                    onToggle: (hunk: number) => setAccepted((current) => {
                      const next = new Set(current)
                      if (next.has(hunk)) next.delete(hunk)
                      else next.add(hunk)
                      return next
                    }),
                  }
                : {})}
            />
          )
          : <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('assistant.edit.diff_none')}</p>}
      </div>
    </div>
  )
}

export function ApprovalCard({ action }: { action: ToolActivity['approval'] }) {
  const decide = useAssistant((state) => state.decideAction)
  const [busy, setBusy] = useState<'approve' | 'always' | 'cancel' | null>(null)
  const [override, setOverride] = useState<Record<string, unknown> | null>(null)
  const [undoing, setUndoing] = useState(false)
  // A press that never landed. The store's own `decideAction` reports a refusal it can see — it toasts and
  // leaves the card pending — so this is not a second notice of the same fact: it is the half a toast
  // cannot leave behind, the words saying this card is still waiting because the request failed.
  const [failed, setFailed] = useState<string | null>(null)
  if (!action) return null
  const settle = (approve: boolean, always = false) => {
    setBusy(always ? 'always' : approve ? 'approve' : 'cancel')
    setFailed(null)
    void decide(action.id, approve, always, approve ? override ?? undefined : undefined)
      .catch((error: unknown) => setFailed(error instanceof Error ? error.message : String(error)))
      .finally(() => setBusy(null))
  }
  /**
   * Takes an approved note write back out.
   *
   * The write went through the notebook's own store, so it filed a version first; restoring the newest
   * one is the same undo the note's history panel offers, not a second copy kept by the chat.
   */
  const undoWrite = () => {
    setUndoing(true)
    // The write's own call names the note: a non-destructive approval keeps the call whole rather than a
    // resolved target, so the id lives beside `content`, not in `targetId`.
    const noteId = typeof action.args?.id === 'string' ? action.args.id : action.targetId
    void api.notes.versions(noteId)
      .then(async ({ versions }) => {
        const latest = versions[0]
        if (!latest) throw new Error(t('assistant.approval.undo_missing'))
        const full = await api.notes.version(noteId, latest.id)
        const restored = await useNotes.getState().restoreVersion(noteId, latest.id, full.content, full.title)
        if (!restored) throw new Error(t('assistant.approval.undo_failed'))
        useUi.getState().toast({ title: t('assistant.approval.undone'), tone: 'success' })
      })
      .catch((error: unknown) => useUi.getState().toast({ title: error instanceof Error ? error.message : t('assistant.approval.undo_failed'), tone: 'danger' }))
      .finally(() => setUndoing(false))
  }
  const spec = action.tool ? ASSISTANT_TOOL_BY_NAME.get(action.tool) : undefined
  // A deletion has a sentence of its own, because what it would remove is the thing worth reading.
  // Everything else is held for approval as the call itself, so the tool's own name is the question.
  const question = spec?.approvalKey
    ? t(spec.approvalKey, { title: action.targetLabel })
    : spec ? t(spec.labelKey) : action.targetLabel

  if (action.status !== 'pending') {
    return (
      <div
        data-approval-outcome={action.status}
        className="flex items-start gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-2.5 py-1.5 text-[length:var(--text-12)] text-[var(--text-tertiary)]"
      >
        {action.status === 'approved'
          ? <Check size={13} className="mt-0.5 shrink-0 text-[var(--success)]" />
          : <XCircle size={13} className={cn('mt-0.5 shrink-0', action.status === 'failed' && 'text-[var(--danger)]')} />}
        <span className="min-w-0 break-words">
          <span className="text-[var(--text-secondary)]">{question}</span>
          {' · '}
          {t(OUTCOME_KEYS[action.status] ?? OUTCOME_KEYS.expired)}
          {action.status === 'failed' && action.error ? `: ${action.error}` : ''}
        </span>
        {action.status === 'approved' && action.tool === 'update_note' && (
          <Button size="sm" variant="ghost" loading={undoing} onClick={undoWrite}>
            {t('assistant.approval.undo_write')}
          </Button>
        )}
      </div>
    )
  }

  return (
    <div
      data-approval-card={action.id}
      role="group"
      aria-label={t('assistant.approval.title')}
      className="rounded-[var(--r-md)] border border-[color-mix(in_oklab,var(--warning)_45%,transparent)] bg-[var(--bg-surface)] px-3 py-2 shadow-[var(--shadow-sm)]"
    >
      <div className="flex items-start gap-2 text-[length:var(--text-12-5)]">
        <ShieldAlert size={14} className="mt-0.5 shrink-0 text-[var(--warning)]" />
        <div className="min-w-0">
          <p className="break-words font-medium text-[var(--text-primary)]">{question}</p>
          <p className="mt-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('assistant.approval.hint')}</p>
        </div>
      </div>
      {failed && (
        <p role="alert" className="mt-1.5 break-words text-[length:var(--text-11)] text-[var(--danger)]">{failed}</p>
      )}
      <ApprovalWritePreview action={action} onOverride={setOverride} />
      <div className="mt-2 flex justify-end gap-1.5">
        <Button
          size="sm"
          variant="ghost"
          disabled={busy !== null}
          onClick={() => settle(false)}
        >
          {t('assistant.approval.decline')}
        </Button>
        {approvalOffersAlways(action.tool, spec?.permission) && (
          <Button
            size="sm"
            variant="ghost"
            icon={<CheckCheck size={12} />}
            loading={busy === 'always'}
            disabled={busy !== null}
            onClick={() => settle(true, true)}
          >
            {t('assistant.approval.always')}
          </Button>
        )}
        <Button
          size="sm"
          variant="danger"
          loading={busy === 'approve'}
          disabled={busy !== null}
          onClick={() => settle(true)}
        >
          {t('assistant.approval.approve_once')}
        </Button>
      </div>
    </div>
  )
}
