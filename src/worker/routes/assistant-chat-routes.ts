/** Chat streaming, research, run events and pending-action approval routes for the assistant API. */
import { Hono, type Context } from 'hono'
import { ASSISTANT_TOOL_BY_NAME, MAX_MESSAGE_CHARS, titleFromMessage, type AssistantMessage, type AssistantSettings, type AssistantTurnScope, normalizeAssistantPageContext } from '@shared/assistant'
import type { AppBindings } from '../env'
import { ApiError, errorLogContext } from '../lib/errors'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { writeWithTimeout } from '../lib/stream-write'
import { loadExternalTools } from '../assistant/mcp-tools'
import { isValidId } from '../lib/id'
import { AssistantStore } from '../assistant/store'
import { MemoryHistoryService } from '../assistant/memory-service'
import { AutomationService } from '../assistant/automations'
import { AssistantRunner } from '../assistant/runner'
import { readTodoContext } from '../assistant/todo-context'
import { readEmailContext } from '../assistant/email-context'
import { readNavContext } from '../assistant/nav-context'
import { readMusicContext } from '../music/assistant-context'
import { resolveInknoteContext } from '../inknote/context'
import { cancelApprovedAction, runApprovedAction } from '../assistant/tools'
import { resolveNoteScope } from '../assistant/note-scope'
import { executionContext, pinnedScopes, pinnedTools, readerDayEnd, requiredId, store, throttle } from './assistant-route-support'
export const chatRoutes = new Hono<AppBindings>()
// A disconnect keeps generation alive; an explicit Stop can abort it immediately when both requests share an isolate.
export const activeChatControllers = new Map<string, { controller: AbortController, runId: number | null }>()

// ----------------------------------------------------------------------- chat

export const TURN_MODEL_REFUSAL = 'The model named for this turn is not an enabled chat model of this account.'

/**
 * The model this turn asked to be answered by, or null when the caller named none.
 *
 * The id is checked against ownership and against what an id is allowed to mean here — one of *this*
 * account's models, enabled, and of the `chat` purpose — and anything else refuses the request outright
 * instead of answering on the account's own pick. That refusal is the whole point of the parameter: a
 * turn that quietly used a different model than the one it was asked for looks exactly like one answered
 * correctly, and a comparison built on that silence reads as a comparison that happened.
 *
 * `getModel` is scoped to the caller's own user id, so a foreign row is simply not found and gets the
 * same answer as an id that never existed: nothing here says whether it belongs to somebody else.
 */
export async function turnModelId(s: AssistantStore, value: unknown): Promise<string | null> {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || !isValidId(value)) throw ApiError.badRequest(TURN_MODEL_REFUSAL)
  const model = await s.getModel(value)
  if (!model || !model.enabled || model.purpose !== 'chat') throw ApiError.badRequest(TURN_MODEL_REFUSAL)
  return model.id
}

/** How long a turn may go without saying anything before the stream has to say something for it. */
export const KEEPALIVE_AFTER_MS = 15_000

export const STREAM_WRITE_TIMEOUT_MS = 15_000

/**
 * A turn this request can already see will not start, or null when nothing stops it.
 *
 * Every condition is a read of state settled before the first byte goes out: the day's budget as it
 * stands, and the shape of the transcript a retry or a continuation points at. The runner keeps its own
 * checks — it is still the trust boundary, and a race between the two just falls back to the `error`
 * frame. Answering them here is what lets a status code carry the failure, instead of only the one
 * client that knows how to read this stream.
 *
 * A turn with no model is deliberately left out. That one is not a request going nowhere: by the time the
 * runner finds no model it has filed the reader's question, and it files an answer row carrying the
 * reason — the thread is where this app tells a reader anything went wrong. Refusing before the stream
 * would take that record away to move one sentence into a status code.
 */
export async function unstartableTurn(
  s: AssistantStore,
  settings: AssistantSettings,
  turn: {
    conversationId?: string
    retry: boolean
    continueTurn: boolean
    retryMessageId?: string
  },
): Promise<ApiError | null> {
  // The offline answer names no provider and spends no request budget, so the ceiling does not apply.
  if (!settings.offlineMode) {
    const day = await s.currentUsageDay()
    // Read, not charged: the runner's own reservation is what spends the day, and it still runs.
    if (((await s.usageDays(day, day))[0]?.requests ?? 0) >= settings.limits.maxRequestsPerDay) {
      return ApiError.conflict(`The daily limit of ${settings.limits.maxRequestsPerDay} assistant requests is reached. It is adjustable in Assistant settings.`)
    }
  }
  if (!turn.conversationId) {
    if (turn.retry) return ApiError.badRequest('There is nothing to retry without a conversation.')
    if (turn.continueTurn) return ApiError.badRequest('There is nothing to continue without a conversation.')
    return null
  }
  if (turn.retry) {
    // The answer being replaced: by id when the reader named one, otherwise the newest row in the thread.
    const named = turn.retryMessageId ? await s.getMessage(turn.retryMessageId) : null
    if (turn.retryMessageId) {
      if (!named || named.conversationId !== turn.conversationId) return ApiError.notFound('Message not found')
      if (named.role !== 'assistant') return ApiError.badRequest('Only an answer can be asked again.')
    }
    // A question that never got an answer is what "retry the last turn" means; anything else retries the
    // newest answer.
    const target = named ?? await s.lastMessage(turn.conversationId)
    if (!target) return ApiError.conflict('Nothing to retry.')
    // Its question sits directly above the answer, so it is read by position: a two-row window ending at
    // the turn itself reaches a question hundreds of rows up, which no page of the thread would show.
    let previous: AssistantMessage | undefined
    if (target.role === 'user') {
      previous = target
    } else {
      const window = await s.messages(turn.conversationId, 2, { upto: { createdAt: target.createdAt, id: target.id } })
      previous = window.length === 2 ? window[0] : undefined
    }
    if (!previous || previous.role !== 'user') return ApiError.conflict('Nothing to retry.')
    if (previous.source === 'import') {
      return ApiError.conflict('A message restored from a backup cannot be retried. Send a new one instead.')
    }
  }
  if (turn.continueTurn) {
    const last = await s.lastMessage(turn.conversationId)
    if (!last || last.role !== 'assistant') return ApiError.conflict('There is no answer to continue.')
    if (!last.content.trim()) return ApiError.conflict('That answer has nothing to continue from; ask it again instead.')
    if (last.source === 'import') return ApiError.conflict('A message restored from a backup cannot be continued.')
  }
  return null
}

/**
 * One turn, streamed as server-sent events.
 *
 * The reader's own disconnect is the abort signal: when the write fails the generator stops, so a
 * closed tab does not keep spending the account's AI budget on an answer nobody is reading.
 */
/**
 * One page of a reader-owned PDF, indexed for the knowledge base.
 *
 * The worker cannot read a PDF, so the browser extracts the page and sends its words. Ownership is the
 * reader's own `reader_books` row; deleting the book deletes these chunks with it. Four chunks at most,
 * so a dense page does not turn into an unbounded number of embedding calls.
 */


chatRoutes.get('/chat/runs/:conversationId/:runId/events', async (c) => {
  const conversationId = requiredId(c.req.param('conversationId'))
  const runId = Number(c.req.param('runId'))
  if (!Number.isSafeInteger(runId) || runId <= 0) throw ApiError.badRequest('Unknown run id.')
  const s = store(c)
  if (!(await s.getConversation(conversationId))) throw ApiError.notFound('Conversation not found')
  const rawAfter = c.req.header('last-event-id') ?? c.req.query('after') ?? '0'
  const after = Number(rawAfter)
  if (!Number.isSafeInteger(after) || after < 0) throw ApiError.badRequest('Unknown event cursor.')
  const events = await s.listRunEvents(conversationId, runId, after)
  const terminal = (entry: { event: unknown }): boolean => {
    if (!entry.event || typeof entry.event !== 'object') return false
    const type = (entry.event as { type?: unknown }).type
    return type === 'done' || type === 'error'
  }
  let done = events.some(terminal)
  if (!done) {
    // The cursor alone cannot say the run ended: it may already have moved past the terminal frame, or the
    // run may have died without writing one. The store answers both — a terminal frame at or before the
    // cursor, or no live claim for this run — so a replay always converges instead of polling forever.
    const replay = await s.runReplayState(conversationId, runId)
    done = replay.finished || !replay.active
  }
  return c.json({ events, done })
})

/**
 * A thread's live run without reading the thread: whether one is going, its frames after a cursor, and
 * the draft last renewed on its lease.
 *
 * Another device watching a turn used to re-read the whole conversation every couple of seconds; this
 * reads only the lease and the replay log. The lease is keyed by the account and the events are read
 * under that same key, so a thread the caller does not own answers as one with no live run.
 */
chatRoutes.get('/conversations/:id/run', async (c) => {
  const conversationId = requiredId(c.req.param('id'))
  const rawAfter = c.req.query('after') ?? '0'
  const after = Number(rawAfter)
  if (!Number.isSafeInteger(after) || after < 0) throw ApiError.badRequest('Unknown event cursor.')
  const s = store(c)
  const lease = await s.readRunLease(conversationId)
  const runId = lease.running ? lease.token : null
  const events = runId === null ? [] : await s.listRunEvents(conversationId, runId, after)
  return c.json({
    active: lease.running,
    runId,
    events,
    partialText: lease.text,
    partialTruncated: lease.truncated,
  })
})

chatRoutes.get('/research/run', async (c) => c.json({ run: await store(c).getResearchRun() }))

chatRoutes.put('/research/run', async (c) => {
  const body = await readJson<unknown>(c, 256 * 1024)
  return c.json({ run: await store(c).saveResearchRun(body) })
})

chatRoutes.delete('/research/run', async (c) => {
  await store(c).deleteResearchRun()
  return c.json({ deleted: true })
})

chatRoutes.post('/chat', async (c) => {
  await throttle(c, 'chat', 60, 60_000)
  const body = await readJson<{ conversationId?: unknown, message?: string, retry?: boolean, messageId?: unknown, continue?: unknown, attachments?: unknown, tools?: unknown, scopes?: unknown, webSearch?: unknown, contextNoteId?: unknown, contextFolderId?: unknown, contextSubscriptionId?: unknown, activeArtifactId?: unknown, contextTodo?: unknown, contextEmail?: unknown, contextNav?: unknown, contextMusic?: unknown, contextInknote?: unknown, contextPage?: unknown, noteId?: unknown, ephemeral?: unknown, modelId?: unknown, noTools?: unknown, allowedTools?: unknown }>(c, 64 * 1024)
  const s = store(c)
  const settings = await s.getSettings()
  const conversationId = body.conversationId === undefined || body.conversationId === null
    ? undefined
    : requiredId(body.conversationId)
  const message = typeof body.message === 'string' ? body.message : ''
  // A model named for this turn is a resource the caller has to own and be allowed to ask for, so it is
  // checked against this account's rows before anything runs — and a name that fails is refused here,
  // because answering it with the account's own pick would sell a different model as the one asked for.
  const modelId = await turnModelId(s, body.modelId)
  // Only ids the reader owns survive: an attachment they cannot name is not fuel for their turn.
  const attachments = Array.isArray(body.attachments)
    ? (await store(c).chatAttachments(body.attachments.filter((id): id is string => typeof id === 'string' && isValidId(id))).then((rows) => rows.map((row) => row.id)))
    : []

  // A tool the assistant cannot actually call is not a request, and a scope has to be a real id: both
  // narrow what the turn may reach, so neither may be invented by the caller.
  const tools = pinnedTools(body.tools)
  // A caller that owns the turn's tools (a template's declared capability list) narrows what the model
  // may be offered. The same name check as a pinned tool: a name the assistant cannot call is dropped.
  const allowedTools = pinnedTools(body.allowedTools)
  const scopes = pinnedScopes(body.scopes)
  const contextTodo = readTodoContext(body.contextTodo)
  const contextEmail = readEmailContext(body.contextEmail)
  const contextNav = readNavContext(body.contextNav)
  const contextMusic = readMusicContext(body.contextMusic)
  const contextInknote = await resolveInknoteContext(c.env, c.get('userId'), body.contextInknote)
  // The generic page. It is text the model reads rather than a resource it opens, so the only checks are
  // the bounds: an oversized label or too many facts is cut down to the limit, never refused. Unknown
  // fields are dropped here, so nothing outside the type can reach the prompt.
  const contextPage = normalizeAssistantPageContext(body.contextPage)

  // Which kind of turn this is, decided once: the preconditions below and the runner's own input have to
  // read it the same way, or a refusal answered here and a refusal answered as a frame would diverge.
  const retryTurn = body.retry === true
  const continueTurn = body.continue === true && !retryTurn
  const retryMessageId = retryTurn && typeof body.messageId === 'string' && isValidId(body.messageId) ? body.messageId : undefined
  const webSearch = body.webSearch === true
  // A turn may also ask to be answered with no tools at all. Nothing here decides whether that is a good
  // idea for this model — the runner enforces it, because a client-side promise is not a trust boundary.
  const noTools = body.noTools === true
  const turn = {
    conversationId,
    retry: retryTurn,
    continueTurn,
    retryMessageId,
  }

  if (conversationId) {
    if (!(await s.getConversation(conversationId))) throw ApiError.notFound('Conversation not found')
  } else if (!message.trim() && !attachments.length) {
    throw ApiError.badRequest('Write something first.')
  }
  // Refused before the claim: a turn that never opens a stream has no `finally` to release the thread it
  // claimed, and every other tab would wait out the lease for an answer that was never going to come.
  const blocker = await unstartableTurn(s, settings, turn)
  if (blocker) throw blocker

  // The claim's token travels to the release below, so a turn that outlives its lease cannot delete the
  // claim another tab has taken since. A turn that creates its own conversation learns its token from
  // the `start` event, because only the runner claimed that one.
  let claimedToken: number | null = null
  if (conversationId) {
    claimedToken = await s.claimRun(conversationId)
    if (claimedToken === null) {
      throw ApiError.conflict('A reply is already being generated in this conversation.')
    }
  }

  const runner = new AssistantRunner({
    store: s,
    env: c.env,
    ftsEnabled: c.get('database').ftsEnabled,
    origin: new URL(c.req.url).origin,
    executionCtx: executionContext(c),
    settings,
    // The route holds the claim on an existing conversation; the runner renews under that token.
    runToken: claimedToken,
  })

  const controller = new AbortController()
  const userId = c.get('userId')
  let controllerKey = conversationId ? `${userId}:${conversationId}` : null
  if (controllerKey) activeChatControllers.set(controllerKey, { controller, runId: claimedToken })
  let readerGone = false
  const requestSignal = c.req.raw.signal
  const onDisconnect = () => { readerGone = true }
  if (requestSignal.aborted) readerGone = true
  else requestSignal.addEventListener('abort', onDisconnect, { once: true })

  const encoder = new TextEncoder()
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
  const writer = writable.getWriter()
  let claimed = conversationId ?? ''
  let eventRunId = claimedToken
  let eventSeq = 0
  let eventBuffer: { seq: number, event: unknown }[] = []
  const flushEvents = async (): Promise<void> => {
    if (eventRunId === null || !claimed || !eventBuffer.length) return
    const pending = eventBuffer
    eventBuffer = []
    try {
      await s.appendRunEvents(claimed, eventRunId, pending)
    } catch (error) {
      console.warn('[inkstone] assistant event log write failed', errorLogContext(error))
    }
  }

  let lastFrameAt = Date.now()
  // A long tool call, or a model slow to its first token, gives an intermediary nothing to look at, and
  // one that sees a silent connection for long enough calls it dead and cuts it — the reader then loses
  // an answer that was still being produced. A comment frame is what SSE has for this: it carries no
  // payload, and `features/chat/stream.ts` only ever parses a frame that has a `data:` line.
  const failWriter = () => {
    readerGone = true
    void writer.abort().catch(() => undefined)
  }
  const writeFrame = async (frame: string): Promise<boolean> => {
    if (readerGone) return false
    const written = await writeWithTimeout(writer, encoder.encode(frame), STREAM_WRITE_TIMEOUT_MS)
    if (!written) failWriter()
    return written
  }
  const keepalive = setInterval(() => {
    if (readerGone || Date.now() - lastFrameAt < KEEPALIVE_AFTER_MS) return
    lastFrameAt = Date.now()
    void writeFrame(': keepalive\n\n')
  }, KEEPALIVE_AFTER_MS)
  const send = async (payload: unknown): Promise<boolean> => {
    const record = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
    if (typeof record.conversationId === 'string') {
      claimed = record.conversationId
      controllerKey = `${userId}:${claimed}`
      activeChatControllers.set(controllerKey, { controller, runId: claimedToken })
    }
    if (typeof record.runId === 'number') eventRunId = record.runId
    if (typeof record.runToken === 'number') {
      eventRunId = record.runToken
      claimedToken = record.runToken
      if (controllerKey) {
        const active = activeChatControllers.get(controllerKey)
        if (active?.controller === controller) active.runId = claimedToken
      }
    }
    let seq: number | undefined
    if (eventRunId !== null && claimed) {
      seq = ++eventSeq
      eventBuffer.push({ seq, event: payload })
      if (eventBuffer.length >= 16 || record.type === 'done' || record.type === 'error') await flushEvents()
    }
    // A stream with anything to say does not need to say it is alive as well.
    lastFrameAt = Date.now()
    if (readerGone) return false
    return await writeFrame(seq === undefined
      ? `data: ${JSON.stringify(payload)}\n\n`
      : `data: ${JSON.stringify(payload)}\nid: ${seq}\n\n`)
  }
  const run = async () => {
    try {
      if (settings.offlineMode) {
        // The offline answer makes its own conversation and claims it, so the claim it took comes back
        // with the id: released at the end of the turn under that token, it cannot delete a claim a second
        // tab has since taken on the thread it just made.
        const offline = await offlineTurn(s, runner, claimed || null, message, send, scopes, attachments)
        if (offline) {
          claimed = offline.conversationId
          if (offline.runToken !== null) claimedToken = offline.runToken
        }
        return
      }
      for await (const event of runner.chat({
        conversationId,
        message,
        attachments,
        tools,
        ...(allowedTools.length > 0 ? { allowedTools } : {}),
        scopes,
        // What the reader had on screen. Only ids survive, and the runner re-reads both against this
        // account before either reaches the skill — a caller cannot name someone else's note.
        ...(typeof body.contextNoteId === 'string' && isValidId(body.contextNoteId) ? { contextNoteId: body.contextNoteId } : {}),
        ...(typeof body.contextSubscriptionId === 'string' && isValidId(body.contextSubscriptionId) ? { contextSubscriptionId: body.contextSubscriptionId } : {}),
        ...(typeof body.contextFolderId === 'string' && isValidId(body.contextFolderId) ? { contextFolderId: body.contextFolderId } : {}),
        // The draft in the canvas. The runner re-reads it and checks it belongs to this conversation;
        // a malformed id never reaches the runner at all.
        ...(body.activeArtifactId === undefined || body.activeArtifactId === null
          ? {}
          : { activeArtifactId: requiredId(body.activeArtifactId) }),
        ...(contextTodo ? { contextTodo } : {}),
        ...(contextEmail ? { contextEmail } : {}),
        ...(contextNav ? { contextNav } : {}),
        ...(contextMusic ? { contextMusic } : {}),
        ...(contextInknote ? { contextInknote } : {}),
        ...(contextPage ? { contextPage } : {}),
        // The note the thread began beside, recorded on the conversation rather than on the turn.
        ...(typeof body.noteId === 'string' && isValidId(body.noteId) && await s.knownNote(body.noteId) ? { originNoteId: body.noteId } : {}),
        webSearch,
        // The turn's own model, when it named one: already checked against this account's enabled chat
        // models above, so a name that got here is a name the caller owns.
        ...(modelId ? { modelId } : {}),
        // Answer without tools. A comparison asks the same question twice, and a model that reaches for a
        // write tool on its own authority would perform it a second time.
        noTools,
        // Only read when the turn makes its own conversation; the runner says why a later turn cannot
        // change the kind of thread it is already in.
        ephemeral: body.ephemeral === true,
        retry: retryTurn,
        // Only a retry reads this: which answer to ask again, when it is not the newest one.
        ...(retryMessageId ? { retryFromMessageId: retryMessageId } : {}),
        // Resume the last answer instead of asking anything new. Never with a retry: one replaces the
        // turn, the other extends it.
        ...(continueTurn ? { continueTurn: true } : {}),
        signal: controller.signal,
      })) {
        await send(event)
      }
    } catch (error) {
      if (!(error instanceof ApiError)) {
        console.error('[inkstone] assistant stream failed', c.req.method, c.req.path, {
          ...errorLogContext(error),
          conversationId: claimed ?? conversationId ?? null,
          requestId: c.req.header('x-request-id') ?? c.req.header('cf-ray') ?? null,
        })
      }
      const reason = error instanceof ApiError ? error.message : 'The assistant could not answer.'
      await send({ type: 'error', code: error instanceof ApiError ? error.code : 'internal', message: reason })
    } finally {
      // Cleared before anything else closes: an interval outliving the turn would keep writing to a
      // stream nobody is reading, and hold the isolate open on a request that is already over.
      clearInterval(keepalive)
      requestSignal.removeEventListener('abort', onDisconnect)
      await flushEvents()
      if (controllerKey && activeChatControllers.get(controllerKey)?.controller === controller) {
        activeChatControllers.delete(controllerKey)
      }
      if (claimed) await s.releaseRun(claimed, claimedToken ?? undefined)
      try {
        await writer.close()
      } catch {
        /* already closed by the disconnect */
      }
    }
  }
  c.executionCtx.waitUntil(run())

  return new Response(readable, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
    },
  })
})

/**
 * The offline answer, kept out of the streaming path.
 *
 * It writes the same two messages and emits the same events, so the client needs no second code path
 * and a reader can tell the difference from the reply's own words rather than from a special case.
 *
 * The claim is answered with its token: a conversation this turn made is claimed here, and the caller
 * releases it at the end of the turn. An existing conversation was claimed by the route, whose token it
 * already holds, so `runToken` comes back null and nothing new is reported.
 */
export async function offlineTurn(
  s: AssistantStore,
  runner: AssistantRunner,
  conversationId: string | null,
  message: string,
  send: (payload: unknown) => Promise<boolean>,
  /** The pins the turn was asked under: an offline turn is still a turn, and the transcript says so. */
  scopes: AssistantTurnScope[] = [],
  /** The files the route already proved are this account's; the offline bubble keeps them. */
  attachments: readonly string[] = [],
): Promise<{ conversationId: string, runToken: number | null } | null> {
  const content = message.trim().slice(0, MAX_MESSAGE_CHARS)
  if (!content) {
    await send({ type: 'error', code: 'bad_request', message: 'Write something first.' })
    return null
  }
  const conversation = conversationId
    ? await s.getConversation(conversationId)
    : await s.createConversation(titleFromMessage(content))
  if (!conversation) {
    await send({ type: 'error', code: 'not_found', message: 'Conversation not found' })
    return null
  }
  let runToken: number | null = null
  if (!conversationId) {
    runToken = await s.claimRun(conversation.id)
    if (runToken === null) {
      // A second offline turn that learned this brand-new id first owns the thread; the same refusal the
      // streamed path gives, for the same reason.
      await send({ type: 'error', code: 'conflict', message: 'A reply is already being generated in this conversation.' })
      return null
    }
  }
  const reply = await runner.offlineTurn(conversation.id, content, scopes, attachments)
  // The token goes out with the start event exactly as the streamed path sends it: the reader who stops
  // this turn is stopping the claim named here, and no other.
  await send({ type: 'start', conversationId: conversation.id, assistantMessageId: reply.id, ...(runToken === null ? {} : { runToken }) })
  await send({ type: 'text', delta: reply.content })
  await send({ type: 'done', finalMessage: reply })
  return { conversationId: conversation.id, runToken }
}

/**
 * Releases the conversation's claim and asks a co-located upstream to stop.
 *
 * A reader disconnect does not cancel generation, because another tab may reconnect to the same run. Stop is
 * the explicit request that aborts a controller in this isolate; other isolates observe the released lease at
 * their next checkpoint. Naming the token keeps a late Stop from aborting a newer turn.
 *
 * Without a token this is the blunt unlock used by a remote marker and conversation deletion.
 */
chatRoutes.post('/chat/cancel', async (c) => {
  const s = store(c)
  const body = await readJson<{ conversationId?: unknown, runToken?: unknown }>(c, JSON_BODY_LIMITS.small)
  const id = requiredId(body.conversationId)
  if (!(await s.getConversation(id))) throw ApiError.notFound('Conversation not found')
  const token = optionalRunToken(body.runToken)
  const active = activeChatControllers.get(`${c.get('userId')}:${id}`)
  if (active && (token === undefined || active.runId === token)) active.controller.abort()
  await s.releaseRun(id, token)
  return c.json({ cancelled: true })
})

/**
 * The lease a caller names as the one it is letting go of, or nothing.
 *
 * A token is the `started_at` of a claim, so a value that is not one is not a claim being named: refused
 * rather than treated as absent, because a mistyped token would silently turn a targeted stop back into
 * the unlock that releases whatever turn the conversation is running.
 */
export function optionalRunToken(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined
  const numeric = typeof value === 'number' || typeof value === 'string' ? Number(value) : Number.NaN
  if (!Number.isSafeInteger(numeric) || numeric <= 0) throw ApiError.badRequest('The run token has to be the number the turn reported.')
  return numeric
}

chatRoutes.post('/actions/:id/approve', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const body = await readJson<{ always?: unknown, args?: unknown }>(c, JSON_BODY_LIMITS.small).catch(() => ({}) as { always?: unknown, args?: unknown })
  const stored = await s.getPendingAction(id)
  if (!stored) throw ApiError.notFound('This action no longer exists.')
  const override = body.args && typeof body.args === 'object' && !Array.isArray(body.args)
    ? body.args as Record<string, unknown>
    : undefined
  const conversation = await s.getConversation(stored.conversationId)
  if (!conversation) throw ApiError.notFound('This conversation no longer exists.')
  const settings = await s.getSettings()
  // A tool that makes a file (an image) leaves it in this array, because the turn it belongs to was
  // written before the reader pressed Approve and there is no `addMessage` left to carry the id.
  const generated: string[] = []
  // "Always allow this tool" is validated before the action runs, so a refused grant cannot be the
  // side effect of an action that already happened. It is remembered as a grant for this one name:
  // it cannot widen the account's class policy or an Agent's switch — those are checked before it —
  // and it is stored in settings so a later tab asks once rather than on every call. External tools
  // are never granted: their permission belongs to a third party, and the card stays every time.
  if (body.always === true) {
    const spec = ASSISTANT_TOOL_BY_NAME.get(stored.tool)
    if (stored.tool.startsWith('mcp_') || !spec) {
      throw ApiError.badRequest('An external tool cannot be allowed for every future call.')
    }
    if (spec.permission === 'destructive') {
      throw ApiError.badRequest('A destructive tool cannot be allowed for every future call.')
    }
  }
  // The thread's project, re-read rather than remembered: an approved memory write must land in the
  // same scope the proposal was made in, and a thread moved between projects since then has moved.
  const outcome = await runApprovedAction(s, await approvalContext(c, s, settings, generated, conversation.projectId ?? null), id, override)
  if (outcome.action) {
    const located = await s.messageForAction(id)
    if (located) {
      await s.attachActionToMessage(located.messageId, located.toolId, outcome.action, outcome.result)
      if (generated.length) await s.appendMessageAttachments(located.messageId, generated)
    }
  }
  if (body.always === true) {
    await s.saveSettings({
      ...settings,
      toolGrants: { ...settings.toolGrants, [stored.tool]: 'auto' },
    })
  }
  return c.json(outcome)
})

chatRoutes.post('/actions/:id/cancel', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const action = await cancelApprovedAction(s, id)
  if (action) {
    const located = await s.messageForAction(id)
    if (located) await s.attachActionToMessage(located.messageId, located.toolId, action)
  }
  return c.json({ action })
})

/**
 * The context an approved action runs in.
 *
 * It is built here rather than reused from a turn because the turn that proposed the action has long
 * finished: the note may have been edited since, and the reader's settings may have changed. The scope
 * is re-read from settings for the same reason — an exclusion added after the proposal must hold.
 */
export async function approvalContext(
  c: Context<AppBindings>,
  s: AssistantStore,
  settings: Awaited<ReturnType<AssistantStore['getSettings']>>,
  generatedAttachments: string[] | undefined,
  projectId: string | null,
) {
  const scope = await resolveNoteScope(c.env.DB, s.userId, settings.noteScope)
  const external = await loadExternalTools(s)
  return {
    externalByName: new Map(external.definitions.map((definition) => [definition.name, definition])),
    store: s,
    env: c.env,
    ftsEnabled: c.get('database').ftsEnabled,
    origin: new URL(c.req.url).origin,
    settings,
    timezone: settings.timezone,
    dayEnd: readerDayEnd(settings.timezone),
    mode: 'chat' as const,
    memoryHistory: new MemoryHistoryService(s, {}, settings.conflictReview),
    memoryScope: { projectId },
    automations: new AutomationService(s, settings),
    noteScope: async () => scope,
    ...(generatedAttachments ? { generatedAttachments } : {}),
    writeContext: {
      env: c.env,
      userId: s.userId,
      ftsEnabled: c.get('database').ftsEnabled,
      executionCtx: executionContext(c),
    },
  }
}
