
import type { ChatStreamEvent } from '@shared/assistant'
import { api } from '../../lib/api'
import { t, translateAssistantMessage } from '../../lib/i18n'
import { announceChat } from './chat-notify'
import { streamAssistantTurn } from './stream'
import { useUi } from '../../store/ui'
import type { AssistantState, LiveTurn } from './assistant-store-types'
import { inflight, inflightConversations, nextTurnToken, replaceDraft, queueFor, replaceQueue, moveConversationScope, drainQueue, isStreamDisconnected, turnFailureLine, STREAM_TEXT_BATCH_MS, adoptThread, stopRemoteStreamWatch } from './assistant-store-support'
import type { AssistantStoreGet, AssistantStoreSet } from './assistant-store-types'

export function createSendActions(set: AssistantStoreSet, get: AssistantStoreGet) {
  return {
  send: async (text, opts = {}) => {
    const state = get()
    const conversationId = state.activeId
    if (state.turn && (!state.turn.done || state.turn.streamClosed === false)) {
      if (opts.retry || opts.continue) return false
      const queuedText = text.trim()
      if (!queuedText) return false
      if (state.queued.length >= 5) {
        useUi.getState().toast({ title: t('assistant.chat.queue_full'), tone: 'warning' })
        return false
      }
      replaceQueue(conversationId, [...state.queued, {
        id: crypto.randomUUID(),
        conversationId,
        text: queuedText,
        ...(opts.modelId ? { modelId: opts.modelId } : {}),
      }])
      return true
    }
    const retry = opts.retry === true
    // A continued answer has nothing to send: the question is already in the thread and the reader is
    // asking the model to finish what it started.
    const continuing = opts.continue === true && !retry
    const attached = retry || continuing ? [] : state.pending.filter((entry) => entry.status === 'ready' && entry.id).map((entry) => entry.id)
    if (!retry && !continuing && !text.trim() && !attached.length) return false
    if (!retry && !continuing && state.pending.some((entry) => entry.status === 'uploading')) {
      useUi.getState().toast({ title: t('assistant.attach.waiting'), tone: 'danger' })
      return false
    }
    const token = nextTurnToken()
    const controller = new AbortController()
    inflight.set(token, controller)
    inflightConversations.set(token, conversationId)
    // This turn is now the one the screen owns; a reply another device was writing is no longer the
    // thing the reader is waiting for, and the poller would keep replacing the messages under it.
    stopRemoteStreamWatch()
    // The draft becomes the turn's, and is handed back by the finally below if the request never
    // reached the worker — the reader should not have to upload again because the network refused.
    const draft = { pending: state.pending, turnTools: state.turnTools, turnScopes: state.turnScopes }
    set({
      turn: {
        token,
        conversationId,
        userText: retry || continuing ? '' : text.trim(),
        attachments: retry || continuing ? [] : attached,
        assistantId: null,
        text: '',
        reasoning: '',
        tools: [],
        stage: 'waiting',
        error: null,
        done: false,
        streamClosed: false,
        startedAt: Date.now(),
        usage: null,
        contextBreakdown: null,
        finishedAt: null,
      },
      remoteStreaming: false,
      // This send is the turn that takes a dead claim over, and the worker files the fragment it held as
      // the unfinished answer of the turn that died. Leaving the draft here too would show one half answer
      // twice — once on the screen and once, shortly, in the thread it was written for.
      remotePartial: null,
      remotePartialTruncated: false,
      ...(retry || continuing ? {} : { pending: [], turnTools: [], turnScopes: [] }),
    })
    if (!retry && !continuing) replaceDraft(conversationId, { pending: [], turnTools: [], turnScopes: [] })

    // Where the worker filed this turn: known from the first frame when this send is the one that made
    // the conversation, and from the reader's own thread id when it already existed.
    let filedConversationId = conversationId
    // False until a frame arrives. A stream that threw before its first frame is a request the worker
    // never took, which is the one case where the draft is still the reader's.
    let accepted = false
    let firstTokenAt: number | null = null
    const apply = (event: ChatStreamEvent) => {
      // The first text frame is the only clock the reader actually experiences as "waiting for an
      // answer"; start/usage/tool frames arrive before it and must not be counted as the first token.
      if (event.type === 'text' && event.delta && firstTokenAt === null) firstTokenAt = Date.now()
      if (event.type !== 'title') {
        // The promise `send` returns only settles when the stream ends. A caller that has work to start
        // beside this turn needs to know the worker took it, not that it finished.
        if (!accepted) opts.onAccepted?.()
        accepted = true
      }
      if (event.type === 'start' && event.conversationId) filedConversationId = event.conversationId
      // A draft arrives whole rather than as deltas: the tool writes a row and the row is what the
      // panel draws. It belongs to the turn that asked for it, so the same token check the other frames
      // use applies here before anything touches the list.
      if (event.type === 'artifact' && event.artifact) {
        const incoming = event.artifact
        const currentTurn = get().turn
        if (!currentTurn || currentTurn.token !== token) return
        if (incoming.conversationId !== (currentTurn.conversationId ?? get().activeId)) return
        const wasOpen = get().canvasOpen && get().activeArtifactId === incoming.id
        set((current) => {
          const known = current.artifacts.some((entry) => entry.id === incoming.id)
          const artifacts = known
            ? current.artifacts.map((entry) => (entry.id === incoming.id ? incoming : entry))
            : [incoming, ...current.artifacts]
          return event.change === 'created'
            ? { artifacts, artifactsReady: true, canvasOpen: true, activeArtifactId: incoming.id, canvasContextOn: true }
            : { artifacts, artifactsReady: true }
        })
        // An update to a panel the reader is not looking at would otherwise land silently. Creating one
        // opens the panel, because that is what the reader asked the model to do.
        if (event.change !== 'created' && !wasOpen) {
          useUi.getState().toast({
            title: t('assistant.canvas.updated', { title: incoming.title || t('assistant.canvas.untitled') }),
          })
        }
        return
      }
      set((current) => {
        const turn = current.turn
        // An event belongs to the turn that asked for it. After the reader leaves the conversation and
        // starts another turn, this stream's token is no longer the one on screen, and writing into it
        // is exactly how one thread's words used to appear in another.
        if (!turn || turn.token !== token) return current
        switch (event.type) {
          case 'start':
            if (turn.conversationId === null && event.conversationId) moveConversationScope(null, event.conversationId)
            return {
              turn: {
                ...turn,
                conversationId: event.conversationId ?? turn.conversationId,
                assistantId: event.assistantMessageId ?? null,
                runToken: event.runToken ?? turn.runToken,
              },
              activeId: current.activeId ?? event.conversationId ?? null,
            }
          case 'text': {
            if (firstTokenAt === null) firstTokenAt = Date.now()
            // Write the measurement as soon as the first word arrives, so the live bubble can show it
            // while the rest of the answer is still streaming instead of only after the row is filed.
            const measured = typeof turn.startedAt === 'number' ? Math.max(0, firstTokenAt - turn.startedAt) : null
            return {
              turn: {
                ...turn, text: turn.text + (event.delta ?? ''), stage: undefined,
                ...(turn.ttftMs === undefined && measured !== null ? { ttftMs: measured } : {}),
              },
            }
          }
          case 'reasoning':
            return { turn: { ...turn, reasoning: turn.reasoning + (event.delta ?? '') } }
          case 'stage':
            return { turn: { ...turn, stage: event.stage } }
          case 'usage':
            // Kept so the answer's column can say what this turn spent. A second `usage` frame from a
            // multi-step turn replaces the first, which is the number the worker last reported.
            return { turn: { ...turn, usage: event.usage ?? turn.usage, contextBreakdown: event.contextBreakdown ?? turn.contextBreakdown } }
          case 'tool': {
            const incoming = event.tool
            if (!incoming) return current
            const known = turn.tools.some((tool) => tool.id === incoming.id)
            if (!known && incoming.approval) {
              const settings = get().settings
              if (settings) announceChat(
                settings,
                'approval',
                t('assistant.notify.approval_title'),
                t('assistant.notify.approval_body', { name: incoming.approval.targetLabel || incoming.name }),
              )
            }
            return {
              turn: {
                ...turn,
                tools: known
                  ? turn.tools.map((tool) => (tool.id === incoming.id ? incoming : tool))
                  : [...turn.tools, incoming],
              },
            }
          }
          case 'notice':
            // Something the reader asked for that this turn could not do — said out loud rather than
            // left to look like it worked.
            if (event.notice === 'web_search_unavailable') {
              useUi.getState().toast({ title: t('assistant.search.unavailable'), tone: 'warning' })
            }
            return current
          case 'mcp_problem':
            // A server the reader added did not answer. The turn still proceeds without its
            // tools, so this is said out loud rather than swallowed.
            useUi.getState().toast({ title: t('assistant.mcp.problem', { server: event.server ?? '', error: event.error ?? '' }), tone: 'warning' })
            return current
          case 'error':
            return { turn: { ...turn, error: event.message ? translateAssistantMessage(event.message) : null, errorCode: event.code ?? null } }
          case 'done': {
            if (!turn.done && event.finalMessage?.status === 'complete') {
              const settings = get().settings
              if (settings) announceChat(settings, 'finish', t('assistant.notify.finish_title'), t('assistant.notify.finish_body'))
            }
            return {
              turn: {
                ...turn,
                done: true,
                // The final row is the worker's own record of where the answer really ended. A stopped
                // turn's last step never completed, and a worker that merges the fragment before filing
                // it says here what it kept — which is at least what arrived. When it says nothing, the
                // fragment on screen stays: it is what the reader chose not to throw away.
                text: event.finalMessage?.role === 'assistant' && event.finalMessage.content
                  ? event.finalMessage.content
                  : turn.text,
                // The pages this turn's search consulted live on the row, not on any frame, so this is the
                // one moment the bubble on screen can be given them.
                sources: event.finalMessage?.sources ?? turn.sources,
              },
            }
          }
          default:
            return current
        }
      })
      if (event.type === 'title') {
        // The follow-ups are the answer's own, so they are written onto the row they arrived for rather
        // than fetched with the whole thread again: a reader may already be typing the next question into
        // this one, and a reload would take the loaded page and their place in it away from under them.
        const messageId = event.assistantMessageId
        const incoming = event.suggestions ?? []
        if (messageId && incoming.length) {
          set((current) => {
            const index = current.messages.findIndex((message) => message.id === messageId)
            const row = current.messages[index]
            if (index < 0 || !row || row.role !== 'assistant') return current
            return { messages: current.messages.map((message, position) => (position === index ? { ...message, suggestions: incoming } : message)) }
          })
        }
        void get().loadConversations()
      }
      // An approved artifact write runs outside the stream (the card replayed it), so no artifact frame
      // arrived for it. Reading the list once the turn closes is the fallback that keeps a write made
      // through an approval from being invisible until the next reload. A cancelled run can also have
      // written a draft after its chip was shown but before it could be settled, so the tool name is
      // enough to ask again.
      if (event.type === 'done') {
        const tools = get().turn?.tools ?? []
        if (tools.some((tool) => tool.artifactId) || tools.some((tool) => tool.name === 'create_artifact' || tool.name === 'update_artifact')) {
          void get().loadArtifacts()
        }
      }
    }

    // What the reader had on screen when they asked. The notebook's own pointer is the only thing that
    // makes "summarise this" work without naming the note, and it costs two ids on the wire.
    const ui = useUi.getState()
    const originNoteId = state.turnScopes.find((scope) => scope.kind === 'note')?.id ?? ui.activeNoteId
    try {
      await streamAssistantTurn(
        {
          ...(conversationId ? { conversationId } : {}),
          message: text,
          attachments: attached,
          tools: state.turnTools,
          scopes: state.turnScopes,
          ...(retry || continuing ? {} : {
            ...(state.dockSurface === 'notebook' && state.noteContextOn && ui.activeNoteId ? { contextNoteId: ui.activeNoteId } : {}),
            ...(state.dockSurface === 'notebook' && state.folderContextOn && ui.folderId ? { contextFolderId: ui.folderId } : {}),
            // Every page that is not the notebook says what it is, in the generic shape: a slug, a label,
            // and a few bounded facts. The notebook is left out because its note and folder pointers are
            // the more precise answer and a page block beside them would only repeat the same screen.
            ...(state.dockSurface !== 'notebook' && state.pageContextOn && state.pageContext ? { contextPage: state.pageContext } : {}),
            // Named by id, not by title: two plans can share a name, and the reader pointed at one of them.
            ...(state.subscriptionContext ? { contextSubscriptionId: state.subscriptionContext.id } : {}),
            // The canvas chip is the visible half of this: a draft the reader can see on screen but
            // cannot see in the context row is one they cannot take back off the next question.
            ...(state.canvasOpen && state.canvasContextOn && state.activeArtifactId ? { activeArtifactId: state.activeArtifactId } : {}),
            ...(opts?.activeArtifactId ? { activeArtifactId: opts.activeArtifactId } : {}),
            // The to-do chip is the same promise one app over: what the reader sees beside the dock is
            // what the turn may read, and taking it off leaves the list on screen unsent.
            ...(state.dockSurface === 'todos' && state.todoContextOn && state.todoContext ? { contextTodo: state.todoContext } : {}),
            ...(state.dockSurface === 'email' && state.emailContextOn && state.emailContext ? { contextEmail: state.emailContext } : {}),
            ...(state.dockSurface === 'nav' && state.navContextOn && state.navContext ? { contextNav: state.navContext } : {}),
            ...(state.dockSurface === 'database' && state.databaseContextOn && state.databaseContext ? { contextDatabase: state.databaseContext } : {}),
            ...(state.dockSurface === 'music' && state.musicContextOn && state.musicContext ? { contextMusic: state.musicContext } : {}),
            // The hand-written note chip: the worker re-reads the id and replaces the title from its row.
            ...(state.dockSurface === 'inknote' && state.inknoteContextOn && state.inknoteContext ? { contextInknote: state.inknoteContext } : {}),
            // Where this thread began. The worker records it once and never re-labels the thread, so a
            // later turn asked beside another note leaves the origin alone.
            //
            // The note the reader aimed "chat about this" at is the answer; the page that happens to be
            // open afterwards is not. `startChatAboutNote` pins exactly one note scope on a fresh thread,
            // so that chip is the record of the request, and the open page stays the fallback for a thread
            // begun beside a note without the command.
            ...(state.dockSurface === 'notebook' && originNoteId ? { noteId: originNoteId } : {}),
          }),
          webSearch: state.webSearch,
          ...(opts?.modelId ? { modelId: opts.modelId } : {}),
          ...(opts?.noTools ? { noTools: true } : {}),
          ...(opts?.allowedTools ? { allowedTools: [...opts.allowedTools] } : {}),
          // Only when this turn is the one that makes the conversation: the flag is read at creation and
          // never again, because the promise is about the whole thread.
          ...(state.ephemeral && !conversationId ? { ephemeral: true } : {}),
          retry,
          // Only a retry reads this: the answer to ask again, when it is not the newest one.
          ...(retry && opts.messageId ? { messageId: opts.messageId } : {}),
          ...(continuing ? { continueTurn: true } : {}),
        },
        apply,
        controller.signal,
        { batchMs: STREAM_TEXT_BATCH_MS },
      )
    } catch (error) {
      if (!controller.signal.aborted) {
        // The line and the fact are written together: the line is the one that is true whatever the thread
        // is drawing, and the fact is what lets the thread ask for the promise it can actually keep.
        const interrupted = isStreamDisconnected(error)
        set((current) => (current.turn?.token === token
          ? {
            turn: {
              ...current.turn,
              error: turnFailureLine(error),
              errorCode: interrupted ? 'stream' : 'internal',
              streamInterrupted: interrupted,
              done: true,
            },
          }
          : current))
      }
    } finally {
      inflight.delete(token)
      inflightConversations.delete(token)
      // Only the turn this request started may be settled here. A later send owns the screen after a
      // stop or a change of conversation, and its token is what tells the two apart.
      const mine = get().turn?.token === token ? get().turn : null
      if (mine) {
        const finished: LiveTurn = {
          ...mine, done: true, streamClosed: true, finishedAt: Date.now(),
          ...(firstTokenAt !== null && mine.startedAt ? { ttftMs: Math.max(0, firstTokenAt - mine.startedAt) } : {}),
        }
        set({ turn: finished })
        // A turn that never reached the worker has no stored row to adopt; the draft comes back instead.
        if (accepted && filedConversationId) await adoptThread(filedConversationId, finished)
      } else if (accepted && filedConversationId) {
        // A stream whose turn left the screen while it was running: the thread is all that can be
        // updated now, and only if the reader happens to be looking at it.
        await adoptThread(filedConversationId, null)
      }
      if (!accepted && !(retry || continuing)) {
        // The turn was not accepted — the request was refused, or Stop was pressed before the worker's
        // first frame, which is the same outcome for the reader: the draft is still theirs. The words are
        // the composer's half of the same promise, and a newer turn owns the screen, which is what the
        // token says.
        replaceDraft(conversationId, draft)
      }
      void get().loadConversations()
      void get().refreshAfterTurn()
      await drainQueue(filedConversationId)
    }
    return accepted
  },

  removeQueued: (id) => {
    const state = get()
    const entry = state.queued.find((item) => item.id === id)
    if (entry) replaceQueue(entry.conversationId, queueFor(entry.conversationId).filter((item) => item.id !== id))
  },

  refreshAfterTurn: async () => {
    const state = get()
    if (state.view === 'memory') await state.loadMemories()
    if (state.view === 'automations') await state.loadAutomations()
  },


  stop: () => {
    const turn = get().turn
    const token = turn?.token
    // Only the turn on screen is stopped. A reply still running for a conversation the reader left is
    // not what this press is about, and aborting it from here would end an answer they are still owed.
    if (token !== undefined) inflight.get(token)?.abort()
    set((current) => (current.turn && current.turn.token === token ? { turn: { ...current.turn, done: true, streamClosed: true } } : current))
    // A stopped turn hands the last queued message back to the box; the rest are dropped, which is the
    // reference project's behaviour and the only one that cannot silently lose the message the reader
    // was about to send if they expected the queue to continue.
    const queued = get().queued
    if (queued.length) {
      const last = queued[queued.length - 1]!
      replaceQueue(turn?.conversationId ?? get().activeId, [])
      set({ composerSeed: last.text })
      if (queued.length > 1) {
        useUi.getState().toast({ title: t('assistant.chat.queue_restored', { count: queued.length - 1 }), tone: 'warning' })
      }
    }
    // A remote marker has no local handle; the cancel below is what ends the turn another device owns.
    const conversationId = turn?.conversationId ?? get().activeId
    // Best-effort notice to the worker. Stop is carried out here first — the request is aborted and the
    // turn is marked done — while the worker stops at its next lease checkpoint if this notice cannot reach it.
    const localTurn = token !== undefined && inflight.has(token)
    if (conversationId && (!localTurn || turn?.runToken !== undefined)) {
      void api.assistant.cancel(conversationId, turn?.runToken).catch(() => {})
    }
  },
  } satisfies Partial<AssistantState>
}

