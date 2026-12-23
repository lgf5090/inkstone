/**
 * Reading the assistant's streamed reply.
 *
 * The API helper in `lib/api` parses a JSON body, which is exactly the wrong shape for a turn: the
 * reader should watch the answer arrive. So this is the one place in the app that consumes a
 * `ReadableStream` by hand, and it carries the same three headers every other write does — without
 * `X-Inkstone-Client` the worker refuses the request before it reaches the assistant.
 */

import { CLIENT_HEADER } from '@shared/constants'
import type { AssistantPageContext, AssistantTurnScope, ChatStreamEvent } from '@shared/assistant'
import type { TodoAssistantContext } from '@shared/todos/assistant-context'
import type { EmailAssistantContext } from '@shared/email/assistant-context'
import type { MusicAssistantContext } from '@shared/music/assistant-context'
import type { InknoteAssistantContext } from '@shared/inknote/assistant-context'
import { ApiError, CLIENT_ID, routeApiError } from '../../lib/api'
import { getLocale, t } from '../../lib/i18n'

export interface StreamTurnInput {
  conversationId?: string
  message: string
  /** Attachment ids the reader hung on this turn. */
  attachments?: string[]
  /** Tools the reader asked for with `/`, by name. */
  tools?: string[]
  /** Note tags and folders the reader pinned with `#`. */
  scopes?: AssistantTurnScope[]
  /** The note the reader had open, so "this note" has a referent. */
  contextNoteId?: string
  /** The folder the notebook was filtered to, as a hint about what they were looking at. */
  contextFolderId?: string
  /** The draft open in the canvas, so the model can read and rewrite it. */
  activeArtifactId?: string
  contextTodo?: TodoAssistantContext
  contextEmail?: EmailAssistantContext
  /** The music screen open beside the dock, so "play this" has a referent. */
  contextMusic?: MusicAssistantContext
  /** The hand-written note open beside the dock; the worker re-reads it against the caller. */
  contextInknote?: InknoteAssistantContext
  /** The generic page the dock sits beside, for surfaces without a bespoke context. */
  contextPage?: AssistantPageContext
  /** The note this thread is being started from, recorded on the conversation the first time. */
  noteId?: string
  retry?: boolean
  /** Which answer to ask again. Absent means the newest turn, which is what the bubble's own button means. */
  messageId?: string
  /** Resume the last answer where it stopped instead of asking anything new. */
  continueTurn?: boolean
  /** The web-search switch: ask this model for a live search this turn. */
  webSearch?: boolean
  /**
   * Which model answers this turn, by id.
   *
   * The worker checks it against this account's own enabled chat models and refuses the request rather
   * than answering on the reader's standing pick, so an id the caller does not own is an error, not a
   * silently different answer.
   */
  modelId?: string
  /** Answer this turn without tools: nothing is offered to the model, and nothing it invents runs. */
  noTools?: boolean
  /** Only these assistant tools may be offered this turn; empty is refused by the caller as `noTools`. */
  allowedTools?: readonly string[]
  /** Start the conversation as a temporary one, when this turn is the one that makes it. */
  ephemeral?: boolean
}

/**
 * The bytes under a turn stopped arriving, and nothing said why.
 *
 * A turn ends without an answer in two quite different ways, and the reader has to be told about them
 * differently. A refusal arrives as an `error` frame carrying the worker's own sentence, written to be
 * printed; a connection that gives out mid-sentence carries only whatever the browser felt like — today
 * "Failed to fetch", in another engine a network error in a language of its own, and never a translation
 * of anything. So the reading loop names its own failure with this type and keeps the browser's text as
 * `cause`: for the console of whoever has to debug it, never for a bubble.
 *
 * `name` is set here and read as text by the store, not by `instanceof`: a test that mocks this module
 * usually replaces only the one function it needs, and then answers a missing export by throwing — the
 * class would be the thing under test for the wrong reason. Rename it and `assistant-store.ts` is the
 * file that stops saying the right sentence.
 */
export class StreamDisconnectedError extends Error {
  constructor(message: string, options: { cause?: unknown }) {
    super(message, options)
    this.name = 'StreamDisconnectedError'
  }
}

/**
 * How a caller wants the transport to hand over text frames.
 *
 * Optional on purpose: the frame-by-frame contract is what the tests and the transport's own readers
 * assert. A live turn opts into a window, and a caller that needs every frame gets it by saying nothing.
 */
export interface StreamTurnOptions {
  /** Coalesce text and reasoning frames that arrive within this many milliseconds. */
  batchMs?: number
}

const RUN_REPLAY_POLL_MS = 500

/** How long a replay may keep asking before the turn is called interrupted: the remote watch's own limit. */
const RUN_REPLAY_MAX_MS = 3 * 60 * 1000

/** The longest a replay waits between two attempts; a doubling backoff has to stop somewhere. */
const RUN_REPLAY_BACKOFF_MAX_MS = 5_000

/** Consecutive failed attempts after which the connection is treated as gone rather than retried. */
const RUN_REPLAY_MAX_FAILURES = 10

/**
 * The most one unterminated SSE frame may buffer before the stream counts as broken.
 *
 * The worker's frames are bounded far below this; the cap is for a stream that never sends the blank line
 * that ends a frame, which would otherwise grow the string for as long as the connection stays open.
 */
const MAX_SSE_BUFFER_CHARS = 4 * 1024 * 1024

/**
 * Where an answer becomes long enough that re-parsing it on every text window stops being free.
 *
 * A live turn hands its text to the markdown renderer once per window, and that renderer parses,
 * sanitises and runs the formula and diagram passes over the whole answer each time. Under this many
 * characters the caller's window is imperceptible; past it the window widens to
 * `STREAM_LONG_TEXT_BATCH_MS` so a long answer re-parses about five times a second instead of sixteen,
 * while the words still arrive steadily. Short replies keep their snappier cadence.
 */
export const STREAM_LONG_TEXT_CHARS = 4_000

/** The text window used once an answer passes `STREAM_LONG_TEXT_CHARS`. */
export const STREAM_LONG_TEXT_BATCH_MS = 200

/** Waits `ms`, or until `signal` aborts, whichever comes first. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    let timer: ReturnType<typeof setTimeout>
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    timer = setTimeout(finish, Math.max(0, ms))
    signal.addEventListener('abort', finish, { once: true })
  })
}

/**
 * Reads a broken turn's remaining events from the worker's replay log until the run ends.
 *
 * Bounded in both directions: a total deadline so a run that never writes a terminal frame still ends the
 * turn, and an exponential backoff on network failures so a dead connection is not polled five times a
 * second. Exhausting either bound throws the stream's own interrupted error, which the store turns into
 * the same failure line a dropped connection gets, with the text already received kept on screen.
 */
async function replayRunEvents(
  conversationId: string,
  runId: number,
  after: number,
  onEvent: (event: ChatStreamEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const deadlineAt = Date.now() + RUN_REPLAY_MAX_MS
  const remaining = () => deadlineAt - Date.now()
  const giveUp = (cause: unknown): StreamDisconnectedError => new StreamDisconnectedError('The assistant stream ended before the turn was answered.', { cause })
  let failures = 0
  let delay = RUN_REPLAY_POLL_MS
  const backOff = async (error: unknown): Promise<void> => {
    failures += 1
    if (failures >= RUN_REPLAY_MAX_FAILURES) throw giveUp(error)
    await pause(Math.min(delay, Math.max(0, remaining())), signal)
    delay = Math.min(delay * 2, RUN_REPLAY_BACKOFF_MAX_MS)
  }
  while (!signal.aborted) {
    if (remaining() <= 0) throw giveUp(new Error('The run replay deadline passed before the answer finished.'))
    let response: Response
    try {
      response = await fetch(`/api/assistant/chat/runs/${encodeURIComponent(conversationId)}/${runId}/events`, {
        headers: { [CLIENT_HEADER]: '1', 'X-Inkstone-Origin': CLIENT_ID, 'Last-Event-ID': String(after) },
        credentials: 'same-origin',
        signal,
      })
    } catch (error) {
      if (signal.aborted) throw error
      await backOff(error)
      continue
    }
    if (!response.ok) throw new ApiError(502, 'internal', t('assistant.chat.stream_reader_unavailable'))
    let body: { events?: { seq: number, event: ChatStreamEvent }[], done?: boolean }
    try {
      body = await response.json() as { events?: { seq: number, event: ChatStreamEvent }[], done?: boolean }
    } catch (error) {
      if (signal.aborted) throw error
      await backOff(error)
      continue
    }
    failures = 0
    delay = RUN_REPLAY_POLL_MS
    for (const entry of body.events ?? []) {
      if (entry.seq <= after) continue
      after = entry.seq
      onEvent(entry.event)
      if (entry.event.type === 'done' || entry.event.type === 'error') return
    }
    if (body.done) return
    if (remaining() <= 0) throw giveUp(new Error('The run replay deadline passed before the answer finished.'))
    await pause(Math.min(delay, remaining()), signal)
  }
}

/**
 * One event for the words a whole window wrote.
 *
 * Every text frame otherwise causes a store write, and that write repaints the whole thread: the answer
 * is re-parsed as markdown, the markup is replaced, and the composer reconciles. The window keeps the
 * order of every other frame — a stage, a tool, a usage reading or `done` flushes the words before it —
 * and the caller flushes once more at the end, so the last words of a turn are never left in the buffer.
 */
function textBatcher(sink: (event: ChatStreamEvent) => void, windowMs: number) {
  let text = ''
  let reasoning = ''
  let timer: ReturnType<typeof setTimeout> | null = null
  let timerMs = 0
  /** Text characters pushed in this turn so far; decides whether the long-answer window applies. */
  let written = 0
  const flush = () => {
    if (timer !== null) { clearTimeout(timer); timer = null; timerMs = 0 }
    if (text) {
      const delta = text
      text = ''
      sink({ type: 'text', delta })
    }
    if (reasoning) {
      const delta = reasoning
      reasoning = ''
      sink({ type: 'reasoning', delta })
    }
  }
  const schedule = (nextMs: number) => {
    if (timer !== null) {
      // Crossing the long-answer ceiling widens the window for the batch that crossed it; a shorter
      // window never cuts a longer one short.
      if (nextMs <= timerMs) return
      clearTimeout(timer)
    }
    timerMs = nextMs
    timer = setTimeout(flush, nextMs)
  }
  const push = (event: ChatStreamEvent) => {
    if (event.type === 'text' && event.delta) {
      text += event.delta
      written += event.delta.length
      schedule(written >= STREAM_LONG_TEXT_CHARS ? Math.max(windowMs, STREAM_LONG_TEXT_BATCH_MS) : windowMs)
      return
    }
    if (event.type === 'reasoning' && event.delta) {
      reasoning += event.delta
      schedule(windowMs)
      return
    }
    flush()
    sink(event)
  }
  return { push, flush }
}

export async function streamAssistantTurn(
  input: StreamTurnInput,
  onEvent: (event: ChatStreamEvent) => void,
  signal: AbortSignal,
  options: StreamTurnOptions = {},
): Promise<void> {
  // The request is made inside the `try` below, and that placement is the whole point: a turn can lose its
  // connection before there is a response to read at all, and then the only thing the browser has to say
  // for itself is "Failed to fetch" — a sentence no reader was given, and no translator knows.
  let response: Response
  try {
    response = await fetch('/api/assistant/chat', {
      method: 'POST',
      headers: {
        [CLIENT_HEADER]: '1',
        'X-Inkstone-Origin': CLIENT_ID,
        'Accept-Language': getLocale(),
        'content-type': 'application/json',
        accept: 'text/event-stream',
      },
      body: JSON.stringify({
        ...(input.conversationId ? { conversationId: input.conversationId } : {}),
        message: input.message,
        ...(input.attachments?.length ? { attachments: input.attachments } : {}),
        ...(input.tools?.length ? { tools: input.tools } : {}),
        ...(input.scopes?.length ? { scopes: input.scopes } : {}),
        ...(input.contextNoteId ? { contextNoteId: input.contextNoteId } : {}),
        ...(input.contextFolderId ? { contextFolderId: input.contextFolderId } : {}),
        ...(input.activeArtifactId ? { activeArtifactId: input.activeArtifactId } : {}),
        ...(input.contextTodo ? { contextTodo: input.contextTodo } : {}),
        ...(input.contextMusic ? { contextMusic: input.contextMusic } : {}),
        ...(input.contextInknote ? { contextInknote: input.contextInknote } : {}),
        ...(input.contextPage ? { contextPage: input.contextPage } : {}),
        ...(input.noteId ? { noteId: input.noteId } : {}),
        ...(input.webSearch ? { webSearch: true } : {}),
        ...(input.modelId ? { modelId: input.modelId } : {}),
        ...(input.noTools ? { noTools: true } : {}),
        ...(input.allowedTools?.length ? { allowedTools: input.allowedTools } : {}),
        ...(input.ephemeral ? { ephemeral: true } : {}),
        ...(input.retry ? { retry: true } : {}),
        ...(input.retry && input.messageId ? { messageId: input.messageId } : {}),
        ...(input.continueTurn ? { continue: true } : {}),
      }),
      credentials: 'same-origin',
      signal,
    })
  } catch (error) {
    // The stop the reader pressed, again the one exception: an abort is the reader's own act and goes back
    // exactly as it came, or `send` would tell them their network is down because their finger was here.
    if (signal.aborted) throw error
    // Everything else is the same fact `request()` already answers for every other call in the app — the
    // request never got an answer — so it is answered with the same error and the same catalog sentence,
    // not with a third line written here. Deliberately not `StreamDisconnectedError`: that one points the
    // reader at `assistant.chat.continue`, and a turn the worker was never told about has no half answer to
    // carry on.
    throw new ApiError(0, 'offline', t('api.no_network_connection'))
  }

  if (!response.ok) {
    // The body is read here, and only the body: on success this response is a stream the helper owns, so
    // it cannot go through `request()`. A refusal is still an ordinary route's refusal, so it is turned
    // into an error by the same factory every other call uses — the bounds that keep a route's reason
    // printable are decided once there, and `stream-refusal.test.ts` holds the two paths to the same answer
    // for the same body rather than letting this one grow a second set of rules.
    let body: unknown = null
    try {
      body = await response.json()
    } catch {
      // A non-JSON failure still has to surface as an error, not as a stalled stream.
    }
    throw routeApiError(response.status, body, undefined, true)
  }
  if (!response.body) {
    throw new ApiError(502, 'internal', 'The assistant returned no stream.')
  }

  // Building the reader is the engine's own work: `TextDecoderStream` is what turns the bytes into text, and
  // an engine without that constructor, or one that will not pipe this body, fails right here — before a
  // single word of the answer has been read. Left bare, that failure is a `TypeError` in English, and the
  // bubble prints whatever the thrower handed up, which is the rule this turn has already agreed to break
  // twice above. So it is said from the catalog instead.
  //
  // Deliberately not `StreamDisconnectedError`: the line the store answers that with,
  // `assistant.chat.stream_disconnected`, ends by telling the reader to press the continue control, and
  // `ChatView.tsx`'s `canContinueAnswer` draws that control only for an answer with words in it. Nothing
  // arrived on this path, so the control is not on the screen and the sentence would name a button the
  // reader cannot press — the mistake `39ba8131` refused to make for the comparison column, for the same
  // reason. This one states the fact and nothing else, which is also why it reads correctly in the
  // comparison's column.
  //
  // There is no `signal.aborted` exception here, unlike the two catches either side of it, because there is
  // nothing to except: building a reader is synchronous, so the stop the reader pressed cannot be what made
  // this throw.
  let reader: ReadableStreamDefaultReader<string>
  try {
    reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  } catch (error) {
    const failure = new ApiError(502, 'internal', t('assistant.chat.stream_reader_unavailable'))
    // The engine's text stays on the error as its `cause` — the same place the reading loop puts it, for
    // whoever has to debug this rather than read it — and the reader gets the catalog line above.
    failure.cause = error
    throw failure
  }
  let conversationId = input.conversationId
  let runId: number | null = null
  let lastSeq = 0
  let settled = false
  const observe = (event: ChatStreamEvent): void => {
    if (event.conversationId) conversationId = event.conversationId
    if (typeof event.runId === 'number') runId = event.runId
    else if (typeof event.runToken === 'number') runId = event.runToken
    if (event.type === 'done' || event.type === 'error') settled = true
    onEvent(event)
  }
  let buffer = ''
  const batch = options.batchMs && options.batchMs > 0 ? textBatcher(observe, options.batchMs) : null
  const emit = batch ? batch.push : observe
  try {
    for (;;) {
      // A read that fails is the connection giving out under a turn the worker never refused. The stop the
      // reader pressed is the one exception, and `signal` is the proof of it: that stream is closed on
      // purpose, so its rejection goes back exactly as it came and the caller keeps treating it as a stop.
      let chunk
      try {
        chunk = await reader.read()
      } catch (error) {
        if (signal.aborted) throw error
        if (conversationId && runId !== null) {
          batch?.flush()
          await replayRunEvents(conversationId, runId, lastSeq, emit, signal)
          return
        }
        throw new StreamDisconnectedError('The assistant stream ended before the turn was answered.', { cause: error })
      }
      const { value, done } = chunk
      if (done) break
      if (buffer.length + value.length > MAX_SSE_BUFFER_CHARS) {
        // A frame this large is not one the worker writes. The stream is treated as broken — the reader is
        // cancelled and the turn moves to replay — rather than letting the buffer grow without bound.
        batch?.flush()
        try {
          await reader.cancel('sse-frame-too-large')
        } catch {
          // Best-effort: the stream is being abandoned either way, and a cancel that rejects must not hide
          // the reason the reader is being dropped.
        }
        if (conversationId && runId !== null) {
          await replayRunEvents(conversationId, runId, lastSeq, emit, signal)
          return
        }
        throw new StreamDisconnectedError('The assistant stream ended before the turn was answered.', { cause: new Error('An assistant stream frame exceeded the buffer limit.') })
      }
      buffer += value
      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        const eventId = frame.split('\n').find((line) => line.startsWith('id:'))
        const seq = eventId ? Number(eventId.slice(3).trim()) : 0
        if (Number.isSafeInteger(seq) && seq > lastSeq) lastSeq = seq
        const data = frame
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n')
        if (!data) {
          // Nothing to hand on: a comment line, which is what the worker's keepalive is. Skipping the frame
          // is right and skipping this index along with it is not — the buffer is now `boundary + 2` bytes
          // shorter than the number below was measured against, so the next cut would be taken from the
          // wrong place: it would slice the middle out of the following frame, and once the buffer runs out
          // it would never find another `\n\n` to stop on. Read the boundary again before going round.
          boundary = buffer.indexOf('\n\n')
          continue
        }
        try {
          emit(JSON.parse(data) as ChatStreamEvent)
        } catch (error) {
          // Best-effort on purpose, and it stays that way: a frame this reader cannot parse is one frame
          // lost, and the answer keeps arriving after it. Throwing would trade the rest of a reply the
          // reader is watching for a line the transport wrote badly, so the frame is skipped and only the
          // parse failure is recorded — the frame's own text is an answer's worth of reading material and
          // does not belong in a console log.
          console.warn('[inkstone] an assistant stream frame could not be parsed and was skipped', error)
        }
        boundary = buffer.indexOf('\n\n')
      }
    }
    if (!settled && conversationId && runId !== null) {
      batch?.flush()
      await replayRunEvents(conversationId, runId, lastSeq, observe, signal)
    }
  } finally {
    // A turn that ended, was refused, or was stopped still owns the words it already wrote.
    batch?.flush()
    // The fetch signal closes the connection, but the reader still holds the lock on the decoder's
    // stream. Releasing it lets both be collected with the turn instead of with the connection.
    try { reader.releaseLock() } catch {
      // The stream was torn down by the abort, so there is no lock left to release.
    }
  }
}
