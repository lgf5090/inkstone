/** Context window, verdict, naming and failure-handling helpers for AssistantRunner. */
import { MAX_MESSAGE_CHARS } from '@shared/assistant'
import type { AssistantMessage, ToolActivity } from '@shared/assistant'
import { MAX_CONVERSATION_TITLE_CHARS, clipSuggestionList, estimateTokens } from '@shared/assistant'
import { type AttachmentPayload } from './attachments'
import { ApiError } from '../lib/errors'
import { ToolError } from './tool-contract'
import { UpstreamError } from './upstream'
import { MAX_HISTORY_TOOL_RESULT_CHARS, VERDICT_RELATIONSHIPS } from './assistant-runner-config'
import type { HistoryEntry } from './assistant-runner-types'
/**
 * The draft a tool wrote, if it wrote one.
 *
 * Only the two artifact tools can produce this receipt, and an update that changed nothing is not a
 * change to send: the panel would flash a version that does not exist. The full row is read by the
 * caller after this, because the tool's answer to the model is deliberately just the receipt.
 */
export function artifactChangeFromTool(name: string, result: unknown): { id: string, change: 'created' | 'updated' } | null {
  if (name !== 'create_artifact' && name !== 'update_artifact') return null
  if (!result || typeof result !== 'object') return null
  const record = result as { artifact?: unknown, changed?: unknown }
  if (record.changed === false) return null
  if (!record.artifact || typeof record.artifact !== 'object') return null
  const id = (record.artifact as { id?: unknown }).id
  if (typeof id !== 'string') return null
  const created = (record.artifact as { created?: unknown }).created === true
  return { id, change: created ? 'created' : 'updated' }
}

/** The fragment a tool acted on, taken from its own arguments rather than invented. */
export function detailFor(args: unknown): string | undefined {
  const record = (args ?? {}) as Record<string, unknown>
  const candidate = record.title ?? record.task ?? record.query ?? record.message ?? record.name ?? record.ref ?? record.content
  if (typeof candidate !== 'string') return undefined
  return candidate.replace(/\s+/g, ' ').trim().slice(0, 90) || undefined
}

/**
 * What a call from an earlier turn answers with when the model is shown its own past again.
 *
 * A stored `{"ok":true}` told the model it had retrieved nothing, so it called the same tool for the same
 * answer — and inside one turn the executor refuses a repeated call outright, which left the reader
 * watching a loop spend its steps and still not answer. So the real result travels, shortened to what a
 * later turn needs to remember rather than to what the turn that made it wanted to say. A failure keeps
 * naming itself, because that is the part the model has to know.
 */
export function historyToolResult(tool: ToolActivity): string {
  if (tool.pruned) return '[pruned from the model context by the reader]'
  if (tool.error) return JSON.stringify({ error: tool.error })
  if (!tool.result) return '[the result of this call was not kept]'
  if (tool.result.length <= MAX_HISTORY_TOOL_RESULT_CHARS) return tool.result
  return `${tool.result.slice(0, MAX_HISTORY_TOOL_RESULT_CHARS)}\n… [${tool.result.length - MAX_HISTORY_TOOL_RESULT_CHARS} more characters]`
}

export const APPROVAL_OUTCOME: Record<string, string> = {
  pending: 'waiting for the reader to approve it',
  approved: 'approved by the reader and done',
  cancelled: 'declined by the reader',
  expired: 'expired without an answer',
  failed: 'approved but failed',
}

/** Lets the model see what happened to the actions it proposed in an earlier turn. */
export function withApprovalOutcomes(message: AssistantMessage, actions: Map<string, { status: string }>): string {
  const notes = message.tools.flatMap((tool) => {
    const approval = tool.approval ? actions.get(tool.approval.id) : undefined
    if (!approval) return []
    return [`[${tool.name} ${tool.approval?.targetLabel ?? ''}: ${APPROVAL_OUTCOME[approval.status] ?? approval.status}]`]
  })
  return notes.length ? `${message.content}\n\n${notes.join('\n')}`.trim() : message.content
}

export interface ContextWindow {
  messages: HistoryEntry[]
  overflow: HistoryEntry[]
}

/**
 * Whether a row is already inside the roll-up and must not be sent again.
 *
 * The mark is a millisecond, and two turns written inside one millisecond are indistinguishable to `>`:
 * the row that came last — often the reader's newest question — used to be discarded along with the history
 * being condensed away from it. So the cutoff row is excluded by name when the caller can name it, which it
 * can on the turn that wrote the summary and not on a later one reading the mark out of the conversation.
 * There the older, coarser rule stands: everything sharing that millisecond goes with it, since one of them
 * is the row the summary was cut at and nothing here says which.
 */
export function foldedIntoSummary(entry: HistoryEntry, summaryUpto: number | null, summaryUptoId?: string | null): boolean {
  if (summaryUpto === null) return false
  if (entry.createdAt !== summaryUpto) return entry.createdAt < summaryUpto
  return summaryUptoId ? entry.id === summaryUptoId : true
}

/**
 * Fits the newest turns into `maxTokens`.
 *
 * The newest turn is always kept even when it does not fit: dropping the question the reader just
 * asked would produce an answer to nothing, which is worse than one oversized prompt.
 */
/**
 * What one turn costs the window.
 *
 * The reader's words are most of it, but an assistant turn also carries the answers its calls brought back,
 * and every later prompt sends them again. Counting only the text under-priced exactly the turns that read
 * the most — which is how a window could fit its own budget and the request still go over the model's.
 */
export function entryCost(entry: HistoryEntry): number {
  const results = (entry.calls ?? []).reduce((total, call) => total + estimateTokens(call.result), 0)
  return estimateTokens(entry.content) + results + 4
}

export function buildContextWindow(
  history: HistoryEntry[],
  maxTokens: number,
  summaryUpto: number | null,
  summaryUptoId?: string | null,
): ContextWindow {
  const eligible = history.filter((entry) => entry.content.trim().length > 0 && !foldedIntoSummary(entry, summaryUpto, summaryUptoId))
  const kept: HistoryEntry[] = []
  let used = 0
  for (let index = eligible.length - 1; index >= 0; index--) {
    const entry = eligible[index]!
    const cost = entryCost(entry)
    if (kept.length > 0 && used + cost > maxTokens) break
    kept.unshift(entry)
    used += cost
  }
  // A conversation is expected to open with the reader's turn.
  while (kept.length > 1 && kept[0]!.role !== 'user') kept.shift()
  return {
    messages: kept.map((entry) => ({
      ...entry,
      content: entry.role === 'assistant' ? entry.content : entry.content.slice(0, MAX_MESSAGE_CHARS),
    })),
    overflow: eligible.slice(0, Math.max(0, eligible.length - kept.length)),
  }
}

/** A user turn is the reader's text plus whatever their attachments contribute to this particular model. */
export function withEntryAttachments(content: string, role: 'user' | 'assistant', payload: AttachmentPayload | undefined): string {
  if (role !== 'user' || !payload?.block) return content
  return `${content}\n\n${payload.block}`
}

/**
 * The same budget check, on content that is already final.
 *
 * `buildContextWindow` decides the window from placeholder text; once the surviving turns have had
 * their files read, the real cost is larger than the estimate. This trims the front until what is about
 * to be sent fits, and returns what it dropped so the summariser can account for it.
 */
export function fitToBudget(entries: HistoryEntry[], maxTokens: number): { kept: HistoryEntry[], dropped: HistoryEntry[] } {
  const kept: HistoryEntry[] = []
  let used = 0
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]!
    const cost = entryCost(entry)
    if (kept.length > 0 && used + cost > maxTokens) break
    kept.unshift(entry)
    used += cost
  }
  while (kept.length > 1 && kept[0]!.role !== 'user') kept.shift()
  return { kept, dropped: entries.slice(0, Math.max(0, entries.length - kept.length)) }
}

/**
 * The judgement object, taken out of whatever the model answered with.
 *
 * The request asks the wire for JSON (see `structured`), and a provider that honours it answers with a bare
 * object the brace below finds on its first character. A relay that ignored the field answers with prose
 * around it, which is what the same brace is for: the channel moves the odds and does not carry a promise,
 * since nothing sent from here can make a vendor obey it. So the read stays exactly as wide as it was
 * before the field existed, and a turn is no different when the field is ignored.
 */
export function parseVerdict(text: string): { relationship: string, confidence: number, reason: string } | null {
  const match = text.match(/\{[\s\S]*\}/)
  if (!match) return null
  try {
    const parsed: unknown = JSON.parse(match[0])
    if (!parsed || typeof parsed !== 'object') return null
    const record = parsed as Record<string, unknown>
    const relationship = typeof record.relationship === 'string' ? record.relationship : ''
    if (!VERDICT_RELATIONSHIPS.includes(relationship)) return null
    const confidence = typeof record.confidence === 'number' ? record.confidence : 0
    return { relationship, confidence, reason: typeof record.reason === 'string' ? record.reason : '' }
  } catch {
    return null
  }
}

/**
 * The title and follow-ups, taken out of whatever the naming call answered with.
 *
 * Same brace-extraction discipline as `parseVerdict`: the request asked the wire for JSON (see `structured`),
 * a provider that honoured it answers with a bare object, a relay that ignored it answers with an object
 * wrapped in prose, and the brace finds the object either way. What comes back is then validated rather than
 * trusted: the title is a single trimmed line bounded by `MAX_CONVERSATION_TITLE_CHARS`, the follow-ups run
 * through `clipSuggestionList` (at most three, each length-bounded, empties and repeats dropped) — so a model
 * that volunteered five, or a run-on paragraph where a name belongs, is trimmed to something safe rather than
 * rejected whole or stored as-is. `null` means the answer held no usable object at all, which leaves the
 * derived title standing and no suggestions shown; a valid object that named only follow-ups (empty title) is
 * not `null` — it returns with the suggestions and an empty title, and the caller renames nothing.
 */
export function parseNaming(text: string): { title: string, suggestions: string[] } | null {
  const match = text.match(/\{[\s\S]*\}/)
  if (!match) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(match[0])
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  const title = typeof record.title === 'string'
    ? record.title.replace(/\s+/g, ' ').trim().slice(0, MAX_CONVERSATION_TITLE_CHARS)
    : ''
  const suggestions = clipSuggestionList(record.suggestions)
  if (!title && !suggestions.length) return null
  return { title, suggestions }
}

export function errorCode(error: unknown): string {
  const status = (error as { status?: number })?.status
  if (status === 401 || status === 403) return 'forbidden'
  if (status === 429) return 'rate_limited'
  if ((error as UpstreamError)?.kind === 'quota' || (error as UpstreamError)?.kind === 'rate') return 'rate_limited'
  return 'internal'
}

/**
 * Whether a failure says something about one model's door rather than about the request.
 *
 * A model the vendor has retired, a service that is down, a key that is out of quota or was refused: all
 * four are answered by trying the reader's spare. A request the provider rejected on its own terms is not,
 * because the next model would reject it too and the reader would only have waited longer to be told.
 * Anything that is not an upstream failure at all — a stop, a bug — is the turn's own to report.
 */
export function worthAnotherModel(error: unknown): boolean {
  return error instanceof UpstreamError && error.kind !== 'bad-request'
}

export function describeUpstreamFailure(error: unknown): string {
  if (error instanceof ToolError) return error.message
  if (error instanceof ApiError) return error.message
  if (error instanceof Error && (error as UpstreamError).kind) return error.message
  // A plain Error here is the platform, not the provider: a socket that would not open, an object
  // store that refused a read. Naming the key sends the reader to change a setting that was never the
  // problem, so the reason that actually happened is printed instead.
  const reason = error instanceof Error ? error.message.trim() : ''
  if (reason) return `The assistant could not finish this turn: ${reason.slice(0, 200)}`
  return 'The assistant could not answer. Check the model and key in Assistant settings.'
}

/**
 * A stand-in for the request's execution context when a turn runs outside one.
 *
 * The note tools hand background work to the platform; with no request to attach it to, running it
 * immediately is the only honest option, and it keeps a scheduled routine from dropping an index
 * update because nobody passed the context through.
 */
export function syntheticContext(): ExecutionContext {
  return {
    waitUntil: (task: Promise<unknown>) => {
      void task.catch((error: unknown) => {
        console.warn('[inkstone] assistant background task failed:', error instanceof Error ? error.message : error)
      })
    },
    passThroughOnException: () => {},
  } as unknown as ExecutionContext
}

/**
 * How long one key stays away from one model it could not serve.
 *
 * Longer than a key's own rest and independent of it: the cause is an entitlement — a plan that does not
 * include the model, a region that does not carry it — and that changes on a vendor's schedule rather than
 * in seconds. Cooling only the pair keeps the key answering every other model in the meantime.
 */
export const MODEL_COOLDOWN_MS = 30 * 60_000

/** How much of a request body the log keeps, as characters. */
export const LOG_BODY_LIMIT = 8_000

/**
 * How long one refusal keeps a key out of the rotation.
 *
 * The vendor's own `Retry-After` wins when it gave one: it is the only party that knows when its window
 * reopens. Failing that the kind decides — a rate limit is a moment, a refusal that names the key is worth
 * a longer rest, and a quota is an allowance that refills on the vendor's schedule rather than in seconds.
 *
 * These are bases only. `recordProviderKeyError` doubles the window per consecutive failure, so a key that
 * keeps failing is retried less and less insistently without ever being switched off for good; one answer
 * from that key resets it.
 */
export function cooldownFor(error: UpstreamError): number {
  const after = error.retryAfterMs
  if (after !== undefined && after > 0) return Math.min(after, 60 * 60_000)
  if (error.kind === 'quota') return 60 * 60_000
  if (error.kind === 'auth') return 5 * 60_000
  return 60_000
}
