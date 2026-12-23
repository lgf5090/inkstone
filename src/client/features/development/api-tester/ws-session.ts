import { t } from '../../../lib/i18n'
import { createWsTicket } from './api'

export type WsStatus = 'idle' | 'connecting' | 'open' | 'closed' | 'error'

export interface WsMessage {
  id: string
  direction: 'in' | 'out' | 'system'
  data: string
  ts: number
}

export interface WsSession {
  status: WsStatus
  messages: WsMessage[]
  /** The close frame's code, kept so a server-side close is distinguishable from a local disconnect. */
  closeCode?: number
  closeReason?: string
  closedByUser?: boolean
}

const MAX_MESSAGES = 500
const EMPTY_SESSION: WsSession = { status: 'idle', messages: [] }
/** An unexpected close is retried this many times before the reader is told to take over. */
const RECONNECT_LIMIT = 5
const RECONNECT_BASE_MS = 1_000

/**
 * Socket sessions outlive the panel that shows them.
 *
 * A tab switch unmounts the panel but must not drop the connection or the transcript: the node id
 * owns both, so coming back shows the same conversation and the socket is closed only on an explicit
 * disconnect, a deleted node, or leaving the module.
 */
const sessions = new Map<string, WsSession>()
const sockets = new Map<string, WebSocket>()
const attempts = new Map<string, number>()
const listeners = new Set<() => void>()
/** What a retry needs to re-open: the same resolved URL and headers the reader last connected with. */
const targets = new Map<string, { url: string; headers: Array<{ key: string; value: string }>; protocols: string[]; autoReconnect: boolean }>()
const retryCounts = new Map<string, number>()
const retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
let messageSequence = 0

function emit(): void {
  for (const listener of [...listeners]) listener()
}

export function subscribeWsSessions(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function wsSessionOf(nodeId: string): WsSession {
  return sessions.get(nodeId) ?? EMPTY_SESSION
}

function patch(nodeId: string, change: Partial<WsSession>): void {
  const current = sessions.get(nodeId) ?? EMPTY_SESSION
  sessions.set(nodeId, { ...current, ...change })
  emit()
}

function push(nodeId: string, direction: WsMessage['direction'], data: string): void {
  const current = sessions.get(nodeId) ?? EMPTY_SESSION
  messageSequence += 1
  const message: WsMessage = { id: `m${messageSequence}`, direction, data, ts: Date.now() }
  patch(nodeId, { messages: [...current.messages.slice(-(MAX_MESSAGES - 1)), message] })
}

function absoluteSocketUrl(path: string): string {
  const url = new URL(path, window.location.href)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

function dropSocket(nodeId: string): void {
  const socket = sockets.get(nodeId)
  if (!socket) return
  sockets.delete(nodeId)
  socket.onopen = null
  socket.onmessage = null
  socket.onerror = null
  socket.onclose = null
  try {
    socket.close()
  } catch {
    // The peer may already be gone; the session state below is what the user sees either way.
  }
}

function cancelRetry(nodeId: string): void {
  const timer = retryTimers.get(nodeId)
  if (timer !== undefined) clearTimeout(timer)
  retryTimers.delete(nodeId)
}

/** Re-opens an unexpected close with a doubling delay, up to the retry budget. */
function scheduleReconnect(nodeId: string): void {
  const target = targets.get(nodeId)
  if (!target?.autoReconnect) return
  const used = retryCounts.get(nodeId) ?? 0
  if (used >= RECONNECT_LIMIT) {
    push(nodeId, 'system', t('development.apitester.ws_reconnect_given_up', { limit: RECONNECT_LIMIT }))
    return
  }
  const next = used + 1
  retryCounts.set(nodeId, next)
  const delay = RECONNECT_BASE_MS * 2 ** (next - 1)
  push(nodeId, 'system', t('development.apitester.ws_reconnect_waiting', {
    seconds: Math.round(delay / 1_000),
    attempt: next,
    limit: RECONNECT_LIMIT,
  }))
  retryTimers.set(nodeId, setTimeout(() => {
    retryTimers.delete(nodeId)
    void openSocket(nodeId)
  }, delay))
}

export async function connectWs(
  nodeId: string,
  url: string,
  headers: Array<{ key: string; value: string }>,
  options: { autoReconnect?: boolean; protocols?: string[] } = {},
): Promise<void> {
  if (!url) return
  if (!/^wss?:\/\//i.test(url)) {
    push(nodeId, 'system', t('development.apitester.ws_url_invalid'))
    return
  }
  // An explicit connect supersedes any retry that was waiting: the reader has taken over.
  cancelRetry(nodeId)
  retryCounts.set(nodeId, 0)
  targets.set(nodeId, {
    url,
    headers,
    protocols: options.protocols ?? [],
    autoReconnect: Boolean(options.autoReconnect),
  })
  await openSocket(nodeId)
}

async function openSocket(nodeId: string): Promise<void> {
  const target = targets.get(nodeId)
  if (!target) return
  const attempt = (attempts.get(nodeId) ?? 0) + 1
  attempts.set(nodeId, attempt)
  dropSocket(nodeId)
  patch(nodeId, { status: 'connecting', closeCode: undefined, closeReason: undefined, closedByUser: undefined })
  push(nodeId, 'system', t('development.apitester.ws_connecting_msg', { url: target.url }))
  try {
    const ticket = await createWsTicket(target.url, target.headers, target.protocols)
    // A second connect/disconnect while the ticket was in flight owns the session now.
    if (attempts.get(nodeId) !== attempt || sessions.get(nodeId)?.status !== 'connecting') return
    const socket = target.protocols.length > 0
      ? new WebSocket(absoluteSocketUrl(ticket.url), target.protocols)
      : new WebSocket(absoluteSocketUrl(ticket.url))
    sockets.set(nodeId, socket)
    socket.onopen = () => {
      retryCounts.set(nodeId, 0)
      patch(nodeId, { status: 'open' })
      push(nodeId, 'system', t('development.apitester.ws_connected_msg'))
    }
    socket.onmessage = (event) => {
      if (typeof event.data === 'string') {
        push(nodeId, 'in', event.data)
      } else if (event.data instanceof ArrayBuffer) {
        push(nodeId, 'in', `${t('development.apitester.binary_data')} (${event.data.byteLength} B)`)
      } else if (typeof (event.data as Blob).size === 'number') {
        push(nodeId, 'in', `${t('development.apitester.binary_data')} (${(event.data as Blob).size} B)`)
      } else {
        push(nodeId, 'in', t('development.apitester.binary_data'))
      }
    }
    socket.onerror = () => {
      patch(nodeId, { status: 'error' })
      push(nodeId, 'system', t('development.apitester.ws_error_msg'))
    }
    socket.onclose = (event) => {
      if (sockets.get(nodeId) === socket) sockets.delete(nodeId)
      // A failed handshake fires `error` and then `close`; letting `close` win erased the only state
      // that said why the socket never opened.
      if (sessions.get(nodeId)?.status !== 'error') patch(nodeId, { status: 'closed' })
      patch(nodeId, {
        closeCode: event.code,
        closeReason: event.reason,
        closedByUser: false,
      })
      push(
        nodeId,
        'system',
        `${t('development.apitester.ws_closed_msg')}${event.code ? ` (${event.code})` : ''}${event.reason ? ` ${event.reason}` : ''}`,
      )
      scheduleReconnect(nodeId)
    }
  } catch (error) {
    patch(nodeId, { status: 'error' })
    push(nodeId, 'system', error instanceof Error ? error.message : String(error))
    scheduleReconnect(nodeId)
  }
}

export function disconnectWs(nodeId: string): void {
  cancelRetry(nodeId)
  retryCounts.delete(nodeId)
  targets.delete(nodeId)
  attempts.set(nodeId, (attempts.get(nodeId) ?? 0) + 1)
  dropSocket(nodeId)
  patch(nodeId, {
    status: 'closed',
    closeCode: undefined,
    closeReason: undefined,
    closedByUser: true,
  })
}

export function sendWsMessage(nodeId: string, text: string): boolean {
  const socket = sockets.get(nodeId)
  if (!socket || socket.readyState !== 1 || !text) return false
  socket.send(text)
  push(nodeId, 'out', text)
  return true
}

/** Sends bytes; the transcript records the frame's size, never its contents. */
export function sendWsBinary(nodeId: string, data: ArrayBuffer): boolean {
  const socket = sockets.get(nodeId)
  if (!socket || socket.readyState !== 1 || data.byteLength === 0) return false
  socket.send(data)
  push(nodeId, 'out', `${t('development.apitester.binary_data')} (${data.byteLength} B)`)
  return true
}

/** A deleted request takes its conversation with it. */
export function closeWsSession(nodeId: string): void {
  cancelRetry(nodeId)
  retryCounts.delete(nodeId)
  targets.delete(nodeId)
  attempts.set(nodeId, (attempts.get(nodeId) ?? 0) + 1)
  dropSocket(nodeId)
  sessions.delete(nodeId)
  emit()
}

export function closeAllWsSessions(): void {
  for (const nodeId of [...sockets.keys()]) {
    cancelRetry(nodeId)
    attempts.set(nodeId, (attempts.get(nodeId) ?? 0) + 1)
    dropSocket(nodeId)
  }
  for (const nodeId of [...retryTimers.keys()]) cancelRetry(nodeId)
  retryCounts.clear()
  targets.clear()
  sessions.clear()
  emit()
}
