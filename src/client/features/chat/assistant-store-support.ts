/** 聊天助手状态存储的共享常量、草稿队列、流式接管与附件辅助。 */
import type { AssistantConversationOrigin, AssistantMessage, AssistantModel, AssistantProvider } from '@shared/assistant'
import { DEBOUNCE } from '@shared/constants'
import { formatBytes } from '@shared/byte-format'
import { AUDIO_SEND_MAX_BYTES, MESSAGE_PAGE_SIZE, CONVERSATION_ORIGINS, attachmentModality, audioFormatFor, modelWire, protocolCarriesAudio, type AssistantModelModality, type AttachmentSense } from '@shared/assistant'
import { api, ApiError } from '../../lib/api'
import { t } from '../../lib/i18n'
import { IS_DEMO_MODE } from '../../lib/runtime'
import { extractPdfText } from './pdf-text'
import { extractOfficeText, isOfficeDocument } from './office-text'
import { useUi } from '../../store/ui'
import { CONVERSATION_LIST_TABS, chatModels, isPdfFile, modelLabelOf } from './assistant-store-types'
import type { WriteFailure, ReportFailure, AssistantState, ComposerDraft, ConversationListTab, LiveTurn, PendingAttachment, QueuedTurn } from './assistant-store-types'
import { assistantStore } from './assistant-store-ref'

export const inflight = new Map<number, AbortController>()
export const uploadAborts = new Map<string, AbortController>()
export const inflightConversations = new Map<number, string | null>()
export const composerDrafts = new Map<string | null, ComposerDraft>()
export const conversationQueues = new Map<string | null, QueuedTurn[]>()
let turnSeq = 0
const conversationRequestState = { value: 0 }
export function nextTurnToken(): number { return ++turnSeq }
export function nextConversationRequest(): number { return ++conversationRequestState.value }
export function currentConversationRequest(): number { return conversationRequestState.value }

export function draftOf(state: AssistantState): ComposerDraft {
  return { pending: state.pending, turnTools: state.turnTools, turnScopes: state.turnScopes }
}

export function draftFor(conversationId: string | null): ComposerDraft {
  return composerDrafts.get(conversationId) ?? { pending: [], turnTools: [], turnScopes: [] }
}

export function replaceDraft(conversationId: string | null, patch: Partial<ComposerDraft>): void {
  const state = assistantStore().getState()
  const next = { ...(state.activeId === conversationId ? draftOf(state) : draftFor(conversationId)), ...patch }
  composerDrafts.set(conversationId, next)
  if (state.activeId === conversationId) assistantStore().setState(next)
}

export function updatePending(conversationId: string | null, update: (pending: PendingAttachment[]) => PendingAttachment[]): void {
  const state = assistantStore().getState()
  replaceDraft(conversationId, { pending: update(state.activeId === conversationId ? state.pending : draftFor(conversationId).pending) })
}

export function queueFor(conversationId: string | null): QueuedTurn[] {
  return conversationQueues.get(conversationId) ?? []
}

export function replaceQueue(conversationId: string | null, queued: QueuedTurn[]): void {
  conversationQueues.set(conversationId, queued)
  if (assistantStore().getState().activeId === conversationId) assistantStore().setState({ queued })
}

export function switchConversationScope(conversationId: string | null): ComposerDraft & { queued: QueuedTurn[] } {
  const state = assistantStore().getState()
  if (state.activeId === conversationId) return { ...draftOf(state), queued: state.queued }
  composerDrafts.set(state.activeId, draftOf(state))
  conversationQueues.set(state.activeId, state.queued.filter((entry) => entry.conversationId === state.activeId))
  return { ...draftFor(conversationId), queued: queueFor(conversationId) }
}

export function moveConversationScope(from: string | null, to: string | null): void {
  if (from === to) return
  const draft = composerDrafts.get(from)
  if (draft) {
    composerDrafts.delete(from)
    composerDrafts.set(to, draft)
  }
  const queued = queueFor(from).map((entry) => ({ ...entry, conversationId: to }))
  conversationQueues.delete(from)
  replaceQueue(to, queued)
  const state = assistantStore().getState()
  if (state.activeId === from || state.activeId === to) assistantStore().setState({ activeId: to, queued })
}

export async function drainQueue(conversationId: string | null): Promise<void> {
  const state = assistantStore().getState()
  if (state.activeId !== conversationId) return
  const turn = state.turn
  if (turn && (!turn.done || turn.streamClosed === false) && (turn.conversationId ?? state.activeId) === conversationId) return
  if ([...inflightConversations.values()].includes(conversationId)) return
  const next = state.queued.find((entry) => entry.conversationId === conversationId)
  if (!next) return
  replaceQueue(conversationId, state.queued.filter((entry) => entry.id !== next.id))
  const accepted = await assistantStore().getState().send(next.text, next.modelId ? { modelId: next.modelId } : undefined)
  if (!accepted) {
    if (assistantStore().getState().activeId === conversationId) assistantStore().getState().seedComposer(next.text)
    else replaceQueue(conversationId, [next, ...queueFor(conversationId)])
  }
}

/**
 * The one list read in flight, so a header that carries a bell and a bootstrap behind it asks once.
 *
 * A failed read leaves nothing held: the count stays where it was, and the next mount asks again rather
 * than treating a list it never read as an empty account.
 */

export function describeFailure(error: unknown, fallback = t('assistant.toast.failed')): WriteFailure {
  const headline = error instanceof ApiError || error instanceof Error ? error.message : fallback
  // The route's sentence repeats the headline whenever the code has no mapping of its own, and a line the
  // reader has just read above it is not a second fact about the same mistake.
  const said = error instanceof ApiError ? error.serverMessage : undefined
  return { headline, detail: said && said !== headline ? said : null }
}

export function toast(error: unknown): void {
  const failure = describeFailure(error)
  useUi.getState().toast({
    title: failure.headline,
    // The route's line goes where a toast has a place for it. Added only when there is one, so a failure
    // with no field reason stays the single-line notice it has always been rather than gaining an empty row
    // under the headline — and a write the reader cannot retry in place is exactly the case that line was
    // written for, because nothing else about the refusal reaches them.
    ...(failure.detail ? { description: failure.detail } : {}),
    tone: 'danger',
  })
}

/**
 * One write per picked row, and one answer for the whole batch.
 *
 * A sequence of awaits used to stop at the first refusal: the rows before it had already changed on the
 * server, but neither list was re-read and the whole selection stayed on the screen, so the reader saw
 * old data and pressed the button again. Every row is attempted, both lists are refreshed whatever
 * happened, and only the rows that refused stay picked.
 */
export async function settlePicked(
  picks: ReadonlySet<string>,
  work: (id: string) => Promise<unknown>,
  activeId: string | null,
): Promise<void> {
  const ids = [...picks]
  const results = await Promise.allSettled(ids.map(work))
  const failed = ids.filter((_id, index) => results[index]?.status === 'rejected')
  assistantStore().setState({ conversationPicks: failed.length ? new Set(failed) : null })
  // Leaving the thread is only right when its own row really went; a refused delete must not empty a
  // conversation that is still there.
  if (activeId && picks.has(activeId) && results[ids.indexOf(activeId)]?.status === 'fulfilled') {
    assistantStore().getState().newConversation()
  }
  try {
    await assistantStore().getState().loadConversations()
    await assistantStore().getState().loadFlagged()
  } catch (error) {
    toast(error)
  }
  if (failed.length) {
    useUi.getState().toast({ title: t('assistant.chat.batch_partial', { count: failed.length }), tone: 'danger' })
  }
}

/**
 * The two lines of a failure as one, for the places that hold a single string instead of a headline and a
 * description: a stopped turn's bubble, a tool row's reason, a vendor listing that never arrived.
 *
 * These surfaces print one line and cannot be given two without changing what they are, so the route's
 * reason is joined to the app's headline rather than dropped — the same loss the toast had, in a place where
 * a reader is more likely to be stuck: a turn that was refused for the name of a model, or a call that will
 * not run again. What is joined here is text the deployment wrote, and every surface that shows it renders
 * it as a child node, so it arrives already bounded and plain from `routeApiError()`.
 */
export function failureLine(error: unknown, fallback?: string): string {
  const failure = fallback === undefined ? describeFailure(error) : describeFailure(error, fallback)
  return failure.detail ? `${failure.headline} — ${failure.detail}` : failure.headline
}

/** The `name` `StreamDisconnectedError` in `./stream` sets on itself; kept as text for the reason below. */
export const STREAM_DISCONNECTED_NAME = 'StreamDisconnectedError'

/**
 * Whether a failure is the reading loop's own news that the bytes stopped arriving.
 *
 * The test is on the error's `name` rather than `instanceof StreamDisconnectedError`, and that is not a
 * shortcut: `./stream` is mocked in eight test files whose factories hand back only the one function they
 * replace, and a mocked module answers a missing export by throwing. A value import of the class would have
 * failed those tests on their own unrelated assertions. `name` is what the class sets in its constructor for
 * exactly this, and it is the same test `lib/api` applies to a browser abort.
 */
export function isStreamDisconnected(error: unknown): boolean {
  return error instanceof Error && error.name === STREAM_DISCONNECTED_NAME
}

/**
 * The line for an answer whose bytes stopped arriving, decided by the one fact that draws the control.
 *
 * A refusal has a reason: the route wrote one, and `failureLine` carries it. A stream whose bytes stopped
 * arriving has nothing — the browser hands over "Failed to fetch" or its own wording of a network error,
 * which names no part of this app, translates to no language, and reads as a bug report rather than as news
 * about the answer. So that case is answered from the catalog, and the catalog holds two answers, because
 * the two states a reader is ever left in differ in exactly one thing:
 *
 *  - the half answer is on the screen as the thread's newest stored row, which draws
 *    `assistant.chat.continue`: the sentence may tell the reader to press it;
 *  - it is not — the row has not been filed yet, nothing arrived, or the reader has stepped the row back to
 *    an older version, any of which leaves no control to press: the line says only that the connection
 *    dropped and this reply did not finish, and names no control and no kept part.
 *
 * `canContinue` is therefore not a copy preference but the render's own gate, and it is handed in by the
 * surface that draws the control, computed with the same `canContinueAnswer` the control is drawn with. The
 * two lines used to be chosen from different facts, which is how the sentence came to point at a button the
 * transcript had not drawn — the fourth instance of that class in this repo.
 */
export function streamInterruptedLine(canContinue: boolean): string {
  return canContinue ? t('assistant.chat.stream_disconnected') : t('assistant.chat.stream_interrupted')
}

/**
 * What a turn that ended with no further words says in its bubble.
 *
 * The neutral line, because this is the string that also reaches the surfaces that print `turn.error`
 * without knowing what the transcript is drawing — the editor's AI run and the assistant dock. The thread
 * itself asks for the line that matches its controls, from the fact recorded beside this: see
 * `streamInterruptedLine` and `LiveTurn.streamInterrupted`.
 */
export function turnFailureLine(error: unknown): string {
  return isStreamDisconnected(error) ? t('assistant.chat.stream_interrupted') : failureLine(error)
}

/** One failure, one surface: the form that was handed the refusal is the one that says it. */
export function reportFailure(error: unknown, report?: ReportFailure): void {
  if (report) report(describeFailure(error))
  else toast(error)
}

/**
 * How long a live turn holds text frames before handing them to the store. Short enough that the answer
 * still reads as arriving word by word; long enough that a fast vendor does not repaint the whole thread
 * once per token.
 */
export const STREAM_TEXT_BATCH_MS = 64

/** How often a popup is asked whether the reader has finished logging in, and how long to keep asking. */
export const POPUP_POLL_MS = 700

export const POPUP_WAIT_MS = 5 * 60 * 1000

/**
 * Resolves when the reader's provider has handed them back, or when they have plainly given up.
 *
 * The worker learns the outcome from the callback, so the popup itself carries no message back — and a page
 * on somebody else's origin is not allowed to post into this one anyway. What can be watched from here is
 * whether the tab is still open: closed means the reader saw an answer, either way, and the list is worth
 * reading again. The deadline is for the case where they never come back at all.
 */
export function followedPopup(tab: Window): Promise<void> {
  return new Promise((resolve) => {
    const startedAt = Date.now()
    const timer = window.setInterval(() => {
      if (tab.closed || Date.now() - startedAt > POPUP_WAIT_MS) {
        window.clearInterval(timer)
        resolve()
      }
    }, POPUP_POLL_MS)
  })
}

/**
 * The budget for the chase `adoptThread` describes below: how often it reads, and how many reads it is
 * allowed before the answer is left as it is. The interval is what one read costs the network, so the
 * pair is chosen together — patient enough to span the worker filing the turn, cheap enough to sit
 * unnoticed behind a reader who has already moved on.
 */
export const ADOPT_ATTEMPTS = 6

export const ADOPT_POLL_MS = 400

/**
 * How long filing a conversation under a brand-new tag waits for the tag itself — see `attachNewTag`.
 * The pair is chosen with the same arithmetic as `ADOPT_*`: one read per wait, long enough to span the
 * POST the tag came from, short enough that a reader who moved on is not left with a pending write.
 */
export const TAG_ROW_ATTEMPTS = 6

export const TAG_ROW_POLL_MS = 200

/**
 * The words the reader watched arrive, put back into a stopped turn's stored row.
 *
 * The stored row is what a reopened thread reads, and the worker files it a moment after the reader
 * aborts the stream. A worker that files the cancelled answer from its last completed step writes an
 * empty row while the screen still shows a fragment, and adopting that row verbatim would erase words
 * the reader chose to keep. The fragment is filled into the row this device was watching — matched by
 * the turn's own message id — and only where the row arrived blank, so a worker that already saved the
 * half answer is still the one the thread trusts.
 */
export function fillStoppedAnswer(messages: AssistantMessage[], turn: LiveTurn | null): AssistantMessage[] {
  const text = turn?.text
  const assistantId = turn?.assistantId
  if (!text || !assistantId) return messages
  const index = messages.findIndex((message) => message.id === assistantId)
  if (index < 0) return messages
  const row = messages[index]
  if (!row || row.role !== 'assistant' || row.content) return messages
  return messages.map((message, position) => (position === index ? { ...message, content: text } : message))
}

/** Drops a finished turn, and only the one the caller finished: a later send owns the screen now. */
export function releaseTurn(token?: number): void {
  if (token === undefined) return
  assistantStore().setState((current) => (current.turn?.done && current.turn.token === token ? { turn: null } : current))
}

/**
 * The stored page, without throwing away the older turns the reader had already scrolled back to.
 *
 * A background read always asks for the newest page. Replacing the transcript with it would make every
 * "load earlier" the reader had done vanish the moment a reply was filed, and the thread would jump. So
 * anything on screen at or before the page's own first timestamp is kept, and rows the page carries are
 * the ones that win — they are the server's current copy of those turns. The timestamp is inclusive because
 * imported turns can share a millisecond while still sitting on opposite sides of the server's rowid cursor.
 */
export function mergeThreadPage(current: AssistantMessage[], page: AssistantMessage[]): AssistantMessage[] {
  if (!page.length) return current
  const oldest = page[0]!
  const pageIds = new Set(page.map((entry) => entry.id))
  const keep = current.filter((message) => message.createdAt <= oldest.createdAt && !pageIds.has(message.id))
  return [...keep, ...page]
}

/** One read of one thread, as the conversation route answers it. */
export type ConversationRead = Awaited<ReturnType<typeof api.assistant.conversation>>

/**
 * The half answer a read leaves on the screen, in the one state this store holds it in.
 *
 * Every read of a thread answers for the thread it read, so this is called from each of them rather than
 * from one place that could go stale: opening a thread, the chase after a stream this tab broke, and the
 * watch that waits on a writer somewhere else. A turn the server still claims contributes nothing — the
 * words on that lease are arriving rather than lost, and the placeholder says so. Three call sites, one
 * rule about what may be shown as an interrupted answer.
 */
export function interruptedDraft(read: ConversationRead): Pick<AssistantState, 'remotePartial' | 'remotePartialTruncated'> {
  if (read.streaming || !read.partialText) return { remotePartial: null, remotePartialTruncated: false }
  return { remotePartial: read.partialText, remotePartialTruncated: read.partialTruncated === true }
}

/**
 * Brings the saved thread on screen.
 *
 * A stopped turn is filed by the worker a moment after the reader aborts the stream, so the first read
 * can still show the answer as running; the bubble is dropped only once the stored copy is visible, or
 * the reply blinks out and reappears on the next open. `turn` is the live turn the caller is adopting,
 * and is the only turn this read is allowed to settle — every write below is either about that turn or
 * about the thread, never about whatever turn happens to be on screen now.
 *
 * A budget is a promise about how long the worker takes, and a broken connection is the case that breaks
 * it: the read may fail outright, or the run may still be going when the attempts run out. Neither is an
 * answer that has settled, so both leave the thread to `watchRemoteStream` below rather than ending here.
 */
export async function adoptThread(conversationId: string, turn: LiveTurn | null): Promise<void> {
  for (let attempt = 0; attempt < ADOPT_ATTEMPTS; attempt++) {
    let detail
    try {
      detail = await api.assistant.conversation(conversationId)
    } catch {
      // The read went out over the same connection that just broke the turn, so this is the ordinary
      // failure rather than the surprising one. Returning here used to leave the bubble on screen with
      // nothing coming back for the row the worker is still going to file.
      handOffToRemoteWatch(conversationId, turn)
      return
    }
    // Another thread is on screen. This read is only worth anything to the thread the reader can see,
    // and the next open of this one reads it again for itself.
    if (assistantStore().getState().activeId !== conversationId) return
    assistantStore().setState({
      // TTFT is a fact about the stream this tab watched, so it is attached to the row it just
      // adopted rather than asked of the server, which would only know when the whole turn finished.
      messages: fillStoppedAnswer(mergeThreadPage(assistantStore().getState().messages, detail.messages), turn)
        .map((message) => turn?.ttftMs != null && message.id === turn.assistantId
          ? { ...message, ttftMs: turn.ttftMs } : message),
      messagesReady: true,
      messagesError: null,
      // Merged rather than replaced: the rows this turn already had are still the reader's, and a
      // picture the assistant drew is a row the thread has never seen before this read.
      fileIndex: { ...assistantStore().getState().fileIndex, ...Object.fromEntries((detail.attachments ?? []).map((entry) => [entry.id, entry])) },
    })
    if (!detail.streaming) {
      assistantStore().setState({ remoteStreaming: false, ...interruptedDraft(detail) })
      releaseTurn(turn?.token)
      return
    }
    await new Promise((resolve) => setTimeout(resolve, ADOPT_POLL_MS))
  }
  // The worker still claims the run after every attempt this side was willing to spend. Dropping the
  // turn here is what deleted the reader's half answer, on the chance that its row would be there the
  // next time they opened the thread.
  handOffToRemoteWatch(conversationId, turn)
}

/**
 * Leaves a thread the chase could not settle to the conversation's own watch.
 *
 * This is not a second mechanism: `watchRemoteStream` is what already asks an open thread whether a run
 * is going, on the same read, until the server says it is not. The point of routing both give-ups through
 * it is what they used to do — decide the answer is finished — without the evidence. The turn goes with
 * the watch so that the one read which finds its row is also the one that takes the bubble down.
 */
export function handOffToRemoteWatch(conversationId: string, turn: LiveTurn | null): void {
  // A thread the reader has left is read again by the next open of it, the same rule the chase follows
  // above: nothing here may write into whatever is on screen now.
  if (assistantStore().getState().activeId !== conversationId) return
  assistantStore().setState({ remoteStreaming: true })
  watchRemoteStream(conversationId, turn)
}

/**
 * How often the open conversation asks whether another device is still writing into it.
 *
 * The server tells the client that a run is live, but not when it ends — there is no SSE reconnect or
 * subscription — so the one honest way to notice the other tab finishing is to ask again. The interval
 * is a read of a thread the reader is already looking at, which is cheap; a reader who is not looking
 * at it has no poll running at all.
 */
export const REMOTE_WATCH_POLL_MS = 2500

/**
 * How long that question is asked before the marker is treated as stale.
 *
 * `streaming` comes from the worker's run lease, which outlives a crashed tab by one lease and is
 * renewed only while a turn is really going. A marker still set after this long is either a very long
 * answer or a lease nobody is renewing; either way the reader has waited long enough that losing the
 * composer is the worse outcome, so the placeholder is cleared and the server's own claim is left to
 * refuse a second turn if one is genuinely running.
 */
export const REMOTE_WATCH_MAX_MS = 3 * 60 * 1000

export interface RemoteWatch {
  conversationId: string
  startedAt: number
  timer: number
  runId: number | null
  lastSeq: number
  partial: string
  /**
   * A turn this tab was watching when the watch began, if any.
   *
   * Only a stream that broke under its own turn hands one over: the ordinary watch is started by opening
   * a thread somebody else is writing, where there is no bubble of this tab's to settle. When there is
   * one, this read is the only thing that will ever say it is finished, so it is carried here.
   */
  turn: LiveTurn | null
}

export let remoteWatch: RemoteWatch | null = null

/** Exported so a test can take the timer down with it, the way the persistence key is. */
export function stopRemoteStreamWatch(): void {
  if (!remoteWatch) return
  window.clearTimeout(remoteWatch.timer)
  remoteWatch = null
}

export function scheduleRemotePoll(watch: RemoteWatch): void {
  watch.timer = window.setTimeout(() => void pollRemoteStream(watch), REMOTE_WATCH_POLL_MS)
}

/**
 * Reads a conversation until the turn another device started is over.
 *
 * The answer itself is never assembled here: the worker writes it, and this only swaps in the stored
 * rows once `streaming` turns false, which is the same read that opening the conversation would do.
 * When the read fails it is retried inside the same budget, because a poll that gives up on one bad
 * round trip would leave the placeholder exactly as stuck as it was before the poll existed.
 */
export async function pollRemoteStream(watch: RemoteWatch): Promise<void> {
  if (remoteWatch !== watch) return
  if (assistantStore().getState().activeId !== watch.conversationId) {
    stopRemoteStreamWatch()
    return
  }
  let detail
  try {
    detail = await api.assistant.conversation(watch.conversationId)
  } catch {
    if (remoteWatch !== watch) return
    if (Date.now() - watch.startedAt >= REMOTE_WATCH_MAX_MS) {
      giveUpRemoteStream(watch)
      return
    }
    scheduleRemotePoll(watch)
    return
  }
  if (remoteWatch !== watch) return
  if (assistantStore().getState().activeId !== watch.conversationId) {
    stopRemoteStreamWatch()
    return
  }
  if (!detail.streaming) {
    stopRemoteStreamWatch()
    assistantStore().setState((current) => ({
      // The same two rules the chase applies: rows the reader had scrolled back to stay, and the words
      // this tab watched arrive are filled into a row the worker filed blank. Then, and not before, the
      // bubble goes — which is what keeps a turn that broke mid-stream from losing its own answer.
      messages: fillStoppedAnswer(mergeThreadPage(current.messages, detail.messages), watch.turn),
      messagesReady: true,
      messagesError: null,
      remoteStreaming: false,
      // The draft a claim is still carrying, if this read found one. A turn that finished filed its row and
      // let go of the claim, so this is null for the ordinary end of a watch; a writer that was killed
      // leaves the claim standing with the words it had written, and those are what the thread has to show
      // until the next turn takes them over into a row of their own.
      ...interruptedDraft(detail),
      fileIndex: { ...current.fileIndex, ...Object.fromEntries((detail.attachments ?? []).map((entry) => [entry.id, entry])) },
    }))
    // The bubble goes only once its own row is actually on screen. A thread that stops claiming a run
    // without ever filing this turn's row keeps the fragment the reader watched instead of taking it
    // down with the marker — and an ordinary watch, which carries no turn, matches nothing here and
    // leaves whatever is on screen alone, exactly as it did before.
    const assistantId = watch.turn?.assistantId
    if (assistantId && assistantStore().getState().messages.some((message) => message.id === assistantId)) {
      releaseTurn(watch.turn?.token)
    }
    void assistantStore().getState().loadConversations()
    return
  }
  if (detail.runId !== null && detail.runId !== undefined) watch.runId = detail.runId
  if (watch.runId !== null) {
    try {
      const replay = await api.assistant.runEvents(watch.conversationId, watch.runId, watch.lastSeq)
      for (const entry of replay.events) {
        if (entry.seq <= watch.lastSeq) continue
        watch.lastSeq = entry.seq
        if (entry.event.type === 'text') watch.partial += entry.event.delta ?? ''
      }
      if (watch.partial) assistantStore().setState({ remotePartial: watch.partial, remotePartialTruncated: false })
    } catch {
      if (Date.now() - watch.startedAt >= REMOTE_WATCH_MAX_MS) {
        giveUpRemoteStream(watch)
        return
      }
      scheduleRemotePoll(watch)
      return
    }
  }
  if (Date.now() - watch.startedAt >= REMOTE_WATCH_MAX_MS) {
    giveUpRemoteStream(watch)
    return
  }
  scheduleRemotePoll(watch)
}

export function giveUpRemoteStream(watch: RemoteWatch): void {
  if (remoteWatch !== watch) return
  stopRemoteStreamWatch()
  // The composer comes back rather than staying disabled on a marker nobody can confirm. Sending is
  // still safe: the worker refuses a second turn on a conversation it is really running.
  assistantStore().setState({ remoteStreaming: false })
  useUi.getState().toast({ title: t('assistant.chat.remote_streaming_lost'), tone: 'warning' })
}

/**
 * Starts asking an open thread whether its run is over.
 *
 * `turn` is only ever given by `handOffToRemoteWatch`: a stream that broke under a turn this tab was
 * watching has the watch settle that turn as well as the thread, so nothing that is on screen depends on
 * a chase that already ran out. Opening a conversation somebody else is writing carries nothing, because
 * the bubble on that screen belongs to a different turn.
 */
export function watchRemoteStream(conversationId: string, turn: LiveTurn | null = null, runId: number | null = null): void {
  stopRemoteStreamWatch()
  const watch: RemoteWatch = { conversationId, startedAt: Date.now(), timer: 0, turn, runId, lastSeq: 0, partial: '' }
  remoteWatch = watch
  scheduleRemotePoll(watch)
}

/**
 * The three choices that decide which conversations the list shows.
 *
 * They are this device's view of rows that live on the server, which is exactly what the notebook's own
 * panel state is, so they are kept the same way `../../store/ui.ts` keeps its `expandedFolders`: read
 * once when the store is built, validated per key, and written back by a debounced subscriber that
 * compares the serialised slice first. Without them a reload dropped the reader back to "All chats" with
 * the tab strip, the folder and the tag all reset — three things they had just set by hand.
 */
/** Exported so a test can read and clear exactly the entry this store owns. */
export const ASSISTANT_UI_STORAGE_KEY = IS_DEMO_MODE ? 'inkstone.demo.assistantUi' : 'inkstone.assistant.ui'

export const PERSISTED_KEYS = ['listTab', 'folderFilter', 'projectFilter', 'tagFilter', 'originFilter'] as const

/** An id is 26 characters today; the ceiling is what stops a hand-edited entry from growing the store. */
export const MAX_FILTER_ID_CHARS = 128

export type PersistedKey = typeof PERSISTED_KEYS[number]

export const PERSISTED_DEFAULTS: Pick<AssistantState, PersistedKey> = {
  listTab: 'folders',
  folderFilter: 'all',
  projectFilter: 'all',
  tagFilter: null,
  originFilter: 'all',
}

export function persistedSlice(state: AssistantState): string {
  const out: Record<string, unknown> = {}
  for (const key of PERSISTED_KEYS) out[key] = state[key]
  return JSON.stringify(out)
}

/** A stored id, or null when the entry is not one: the shape is all that can be checked before the tree loads. */
export function readFilterId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, MAX_FILTER_ID_CHARS) : null
}

export function loadPersisted(): Partial<AssistantState> {
  try {
    const raw = localStorage.getItem(ASSISTANT_UI_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const value = parsed as Record<string, unknown>
    const out: Partial<AssistantState> = {}
    if (typeof value.listTab === 'string'
      && (CONVERSATION_LIST_TABS as readonly string[]).includes(value.listTab)) {
      out.listTab = value.listTab as ConversationListTab
    }
    // 'all' and 'none' are the two built-in picks and a folder id is an id: one read covers all three.
    const folder = readFilterId(value.folderFilter)
    if (folder) out.folderFilter = folder
    const project = readFilterId(value.projectFilter)
    if (project) out.projectFilter = project
    const tag = readFilterId(value.tagFilter)
    if (tag) out.tagFilter = tag
    if (typeof value.originFilter === 'string' && CONVERSATION_ORIGINS.includes(value.originFilter as AssistantConversationOrigin)) {
      out.originFilter = value.originFilter as AssistantConversationOrigin
    }
    return out
  }
  catch {
    // Best-effort: this is one device's view of a list, and the defaults are a working state, so a
    // unreadable or malformed entry costs the reader one click rather than the panel.
    return {}
  }
}

export let persistTimer: number | undefined

let lastPersisted = ''
export function syncPersistedBaseline(state: AssistantState): void { lastPersisted = persistedSlice(state) }

export function schedulePersist(): void {
  window.clearTimeout(persistTimer)
  persistTimer = window.setTimeout(() => {
    const serialized = persistedSlice(assistantStore().getState())
    if (serialized === lastPersisted) return
    try {
      localStorage.setItem(ASSISTANT_UI_STORAGE_KEY, serialized)
      lastPersisted = serialized
    }
    catch {
      // Best-effort again: a quota or a private-mode rejection leaves the in-memory filter working, and
      // the next change retries. The reader's own choice is not lost, only not remembered.
    }
  }, DEBOUNCE.persist)
}

/** The two senses a file can ask of a model, as the reader's own language names them. */
export const SENSE_LABEL_KEYS: Record<AttachmentSense, Parameters<typeof t>[0]> = {
  audio: 'assistant.model.modality.audio',
  video: 'assistant.model.modality.video',
}

/**
 * Say which sense a model would have to be handed these bytes for.
 *
 * One function rather than a map each surface indexes by hand, because the queue now writes this sentence
 * into a row before the strip is asked to draw it: two surfaces, one wording, and no place for the two to
 * drift apart.
 *
 * It reads `AttachmentSense`, not `AssistantModelModality`: the sentence is about what the *file* asks for,
 * and a clip asks for a thing no model can be ticked for here any more.
 */
export function attachmentSenseLabel(sense: AttachmentSense): string {
  return t(SENSE_LABEL_KEYS[sense])
}

/**
 * The model these bytes would be handed to, in the two facts the attachment rules read off it.
 *
 * What the reader ticked, and which wire the model is actually called on. Both are needed and neither is
 * the same question: a tick on a model whose request format has no field for a recording is a promise
 * nobody keeps, and a wire with the field means nothing until the reader marks the model for it.
 */
export interface AttachmentTarget {
  /** What the reader calls this model, for the sentence that has to name it. */
  label: string
  modalities: readonly AssistantModelModality[]
  audioWire: boolean
}

/**
 * Which model the next turn would answer with, as an `AttachmentTarget`.
 *
 * Read off `activeModelId` because that is the one the composer sends with, and the provider is consulted
 * through `modelWire` — the same rule the worker builds its request from — so a model that follows its
 * provider's wire is judged on that wire here rather than on a guess.
 *
 * Filtered through `chatModels` for the same reason the worker's `loadModelAndProvider` answers `no_model`
 * for a disabled row: the question is which model *would* pick these bytes up, and one that is switched off
 * answers nothing.
 *
 * The gate judges the model that answers the main pane. Side panes are asked with the same attachment ids
 * and the worker decides what each side model can actually be shown, so one composer never promises a file
 * to a model it has not checked.
 */
export function attachmentTargetOf(
  models: readonly AssistantModel[],
  providers: readonly AssistantProvider[],
  activeModelId: string | null,
): AttachmentTarget | null {
  const model = chatModels(models).find((entry) => entry.id === activeModelId)
  if (!model) return null
  const provider = providers.find((entry) => entry.id === model.providerId) ?? null
  const protocol = provider ? modelWire(model, provider).protocol : model.protocol
  return {
    label: modelLabelOf(model),
    modalities: model.modalities,
    audioWire: protocol !== null && protocolCarriesAudio(protocol),
  }
}

/** The same question asked of the store as it stands, for the two actions that only ever have the store. */
export function attachmentTarget(): AttachmentTarget | null {
  const state = assistantStore().getState()
  return attachmentTargetOf(state.models, state.providers, state.settings?.activeModelId ?? null)
}

/**
 * Why these bytes cannot be read into a turn, or null when this model can.
 *
 * `attachmentModality` says what the file asks for; the target says whether the model the reader is
 * standing on can answer it. The answer is asked before anything is sent rather than after: knowing once
 * the file is already stored only explains the waste — the upload costs the reader storage, the wait costs
 * them a round trip, and nothing about the answer changes. So the queue refuses the file here, no byte
 * leaves the browser, and `send()`, which carries only `ready` attachments, never pays for a turn that
 * could not have read it. The row still says why in the same words, and still keeps its cross, because a
 * file the reader picked has to be takeable back out of the box.
 *
 * A clip is one refusal and a recording is four, and each of the four names the one fact that fails:
 * no model to answer (`activeModelId` unset or switched off), a wire with no field for the bytes, a model
 * nobody ticked, a container no provider decodes. Telling a reader "not supported" teaches them nothing,
 * and the file is not the thing they have to change in three of the four cases.
 *
 * The wire is asked before the tick, because the model editor draws the audio switch only on a wire that
 * honours it. A tick-first answer of "go tick the model" sent the reader to a control that is not there;
 * on a dead wire the wire is the only fact they can act on, whatever the stored tick says. The worker names
 * these same facts in its own lines for a file that arrives anyway (`attachments.ts`), off the same two
 * shared predicates — `protocolCarriesAudio` and `audioFormatFor` — not a second copy of this rule, and it
 * adds the two that are only known once the bytes are in front of it: the size ceiling and the window.
 */
export function unreadableAttachmentReason(mime: string, filename: string, target: AttachmentTarget | null): string | null {
  const sense = attachmentModality(mime, filename)
  if (!sense) return null
  if (sense === 'video') return t('assistant.attach.unreadable', { kind: attachmentSenseLabel(sense), name: filename })
  if (!target) return t('assistant.attach.no_audio_target', { name: filename })
  if (!target.audioWire) return t('assistant.attach.no_audio_wire', { model: target.label, name: filename })
  if (!target.modalities.includes('audio')) {
    return t('assistant.attach.no_audio_switch', { model: target.label, name: filename })
  }
  if (!audioFormatFor(mime, filename)) return t('assistant.attach.no_audio_format', { name: filename })
  return null
}

/**
 * Whether these bytes are worth uploading at all — the model's four reasons, then the size ceiling.
 *
 * A recording bigger than `AUDIO_SEND_MAX_BYTES` reaches the worker and is named there with a line saying it
 * was not sent, which is honest but late: the reader waited for a five-megabyte upload and paid to store a
 * file no turn would read, and the answer was always going to be the same. So the queue asks the ceiling it
 * asks the model, off the constant the request builder itself compares against — `@shared/assistant`, one
 * copy of the number, never a client-side second opinion of it.
 *
 * Only a recording is weighed. A text file's bytes are read out of storage into the prompt and a picture has
 * its own ceiling that the composer does not pre-check, so pointing this one at either would refuse files the
 * turn really does read.
 *
 * The model is asked first: on a wire with no field for audio the reason the reader can act on is the wire,
 * and shrinking the file would not have helped.
 */
export function attachmentUploadRefusal(
  mime: string,
  filename: string,
  size: number,
  target: AttachmentTarget | null,
): string | null {
  const reason = unreadableAttachmentReason(mime, filename, target)
  if (reason) return reason
  if (attachmentModality(mime, filename) === 'audio' && size > AUDIO_SEND_MAX_BYTES) {
    return t('assistant.attach.audio_too_large', {
      name: filename,
      size: formatBytes(size),
      max: formatBytes(AUDIO_SEND_MAX_BYTES),
    })
  }
  return null
}

/**
 * Send one pending file, and record where it got to.
 *
 * Shared by the first attempt and by the retry: a second code path for "upload again" is how the two
 * drift, and the failure branch here is the one that already knows how to say what went wrong.
 */
export async function uploadAttachment(conversationId: string | null, localId: string, file: File, signal: AbortSignal): Promise<void> {
  try {
    // A PDF's words are read here, in the browser, because the worker has no parser: the text rides
    // along with the bytes so the model is shown the contents on every later turn too.
    const extractedText = isPdfFile(file)
      ? await extractPdfText(file)
      : isOfficeDocument(file.type, file.name)
        ? await extractOfficeText(file)
        : ''
    const stored = await api.assistant.uploadChatFile(file, (sent, total) => {
      const progress = total > 0 ? sent / total : 0
      updatePending(conversationId, (current) => current.map((entry) => (entry.localId === localId ? { ...entry, progress } : entry)))
    }, extractedText || undefined, signal)
    updatePending(conversationId, (current) => current.map((entry) => (
      entry.localId === localId
        ? { ...entry, id: stored.id, progress: 1, status: 'ready' as const, filename: stored.filename, mime: stored.mime, kind: stored.kind, error: undefined }
        : entry
    )))
    assistantStore().setState((current) => ({ fileIndex: { ...current.fileIndex, [stored.id]: stored } }))
  } catch (error) {
    if (signal.aborted) return
    const reason = failureLine(error, String(error))
    updatePending(conversationId, (current) => current.map((entry) => (
      entry.localId === localId ? { ...entry, status: 'error' as const, error: reason } : entry
    )))
    useUi.getState().toast({ title: t('assistant.attach.failed'), description: reason, tone: 'danger' })
  } finally {
    uploadAborts.delete(localId)
  }
}

/**
 * How many turns of one thread the transcript on screen is allowed to hold.
 *
 * The arithmetic, in the two numbers this app already states: a page is `MESSAGE_PAGE_SIZE` (60,
 * `@shared/assistant`) and the conversation route clamps `limit` to 500 (`src/worker/routes/assistant.ts`
 * `pageSize(..., MESSAGE_PAGE_SIZE, 500)`). 8 × 60 = 480 is the largest whole number of pages that fits
 * under that ceiling, so a page the reader asks for is never trimmed by the route and the count never
 * drifts past a limit that lives in another layer. Opening a thread is one page and every press of
 * "load earlier" adds exactly one more — the dedupe can only take rows out, never widen a page — so 480
 * is reached and not overshot. Eight presses is a screenful of scrolling many times over, while a list
 * with no ceiling let twenty presses put 1,200 rendered bubbles in the DOM for a reader who arrived at
 * the thread from its newest turn.
 *
 * Stopping is not the same as the thread stopping: `messagesHasMore` keeps whatever the server answered,
 * so the transcript goes on naming the older turns it does not hold, and the control that cannot fetch
 * them says why instead of disappearing.
 */
export const MAX_LOADED_MESSAGES = MESSAGE_PAGE_SIZE * 8


