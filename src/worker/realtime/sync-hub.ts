import type { ProjectRealtimeEntity, RealtimeMessage } from '@shared/types'
import type { Env } from '../env'
import { evaluateInternalGuard } from '../lib/internal-auth'


export class SyncHub implements DurableObject {
  constructor(private readonly state: DurableObjectState, private readonly env?: Env) {}

  async fetch(request: Request): Promise<Response> {
    const guard = evaluateInternalGuard(this.env, request)
    if (guard === 'denied') return new Response('Unauthorized', { status: 401 })
    if (guard === 'misconfigured') {
      return new Response('DO_AUTH_KEY is set but empty', { status: 500 })
    }
    const url = new URL(request.url)

    if (url.pathname === '/notify') {
      const body = (await request.json().catch(() => ({}))) as {
        cursor?: number
        origin?: string | null
        project?: {
          boardId?: string
          entity?: ProjectRealtimeEntity
          cardId?: string
          commentId?: string
        }
        musicRoom?: {
          playlistId?: string
          revision?: number
        }
      }
      const cursor = Number(body.cursor)
      const project = body.project
      const musicRoom = body.musicRoom
      const boardId = project?.boardId
      const entity = project?.entity
      const validProject = typeof boardId === 'string' && boardId.length > 0
        && (entity === 'board' || entity === 'card' || entity === 'comment' || entity === 'content' || entity === 'view')
      const musicPlaylistId = musicRoom?.playlistId
      const musicRevision = musicRoom?.revision
      const validMusicRoom = typeof musicPlaylistId === 'string' && musicPlaylistId.length > 0
        && typeof musicRevision === 'number' && Number.isSafeInteger(musicRevision) && musicRevision > 0
      this.broadcast(validMusicRoom ? {
        type: 'music-room-changed',
        playlistId: musicPlaylistId.slice(0, 128),
        revision: musicRevision,
        origin: typeof body.origin === 'string' ? body.origin.slice(0, 128) : null,
      } : validProject ? {
        type: 'project-changed',
        cursor: Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : 0,
        origin: typeof body.origin === 'string' ? body.origin.slice(0, 128) : null,
        boardId: boardId.slice(0, 128),
        entity,
        ...(typeof project?.cardId === 'string' ? { cardId: project.cardId.slice(0, 128) } : {}),
        ...(typeof project?.commentId === 'string' ? { commentId: project.commentId.slice(0, 128) } : {}),
      } : {
        type: 'changed',
        cursor: Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : 0,
        origin: typeof body.origin === 'string' ? body.origin.slice(0, 128) : null,
      })
      return new Response(null, { status: 204 })
    }

    if (url.pathname === '/connect') {
      if (request.headers.get('Upgrade') !== 'websocket') {
        return new Response('WebSocket upgrade required', { status: 426 })
      }
      if (this.state.getWebSockets().length >= 32) {
        return new Response('Too many realtime connections', { status: 429 })
      }
      const pair = new WebSocketPair()
      const [client, server] = [pair[0], pair[1]]

      this.state.acceptWebSocket(server)
      return new Response(null, { status: 101, webSocket: client })
    }

    return new Response('Unknown path', { status: 404 })
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message !== 'string') return
    if (message.length > 1024) {
      ws.close(1009, 'Message too large')
      return
    }
    let parsed: RealtimeMessage | null = null
    try {
      parsed = JSON.parse(message) as RealtimeMessage
    } catch {
      return
    }
    if (parsed?.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong', serverTime: Date.now() } satisfies RealtimeMessage))
    }
  }

  webSocketClose(ws: WebSocket, code: number, reason: string): void {
    try {
      ws.close(code === 1005 ? 1000 : code, reason)
    } catch (error) {
      // Best-effort release of the server side of a socket the far end already hung up on:
      // `close()` rejects once the connection is past `CLOSING`, which is exactly the state that
      // arrives here most of the time. There is no reader left to notify and nothing to retry.
      console.warn('[inkstone] Realtime socket release skipped:', error instanceof Error ? error.message : error)
    }
  }

  private broadcast(message: RealtimeMessage): void {
    const payload = JSON.stringify(message)
    for (const ws of this.state.getWebSockets()) {
      try {
        ws.send(payload)
      } catch (error) {
        // Best-effort push. A listed socket can already be closing, and the client behind it polls
        // the cursor on a timer, so a refused send costs one round-trip rather than a lost update.
        console.warn('[inkstone] Realtime push dropped for one socket:', error instanceof Error ? error.message : error)
      }
    }
  }
}


export async function notifySyncHub(
  namespace: DurableObjectNamespace | undefined,
  userId: string,
  cursor: number,
  origin: string | null,
  authKey?: string,
  project?: {
    boardId: string
    entity: ProjectRealtimeEntity
    cardId?: string
    commentId?: string
  },
  musicRoom?: {
    playlistId: string
    revision: number
  },
): Promise<void> {
  if (!namespace) return
  try {
    const stub = namespace.get(namespace.idFromName(userId))
    await stub.fetch('https://sync-hub.internal/notify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(authKey ? { 'X-Inkstone-Internal': authKey } : {}),
      },
      body: JSON.stringify({ cursor, origin, ...(project ? { project } : {}), ...(musicRoom ? { musicRoom } : {}) }),
    })
  } catch (err) {

    console.warn('[inkstone] Realtime broadcast failed:', err instanceof Error ? err.message : err)
  }
}
