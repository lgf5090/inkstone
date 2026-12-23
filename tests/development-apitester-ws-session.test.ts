// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiMock = vi.hoisted(() => ({
  createWsTicket: vi.fn(),
}))

vi.mock('../src/client/features/development/api-tester/api', () => apiMock)

const {
  closeAllWsSessions,
  closeWsSession,
  connectWs,
  disconnectWs,
  sendWsBinary,
  sendWsMessage,
  subscribeWsSessions,
  wsSessionOf,
} = await import('../src/client/features/development/api-tester/ws-session')

class FakeSocket {
  static instances: FakeSocket[] = []
  readyState = 0
  sent: Array<string | ArrayBuffer> = []
  closed = false
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: ((event: { code: number; reason: string }) => void) | null = null

  constructor(readonly url: string, readonly protocols?: string[]) {
    FakeSocket.instances.push(this)
  }

  send(data: string | ArrayBuffer): void {
    this.sent.push(data)
  }

  close(): void {
    this.closed = true
    this.readyState = 3
  }

  open(): void {
    this.readyState = 1
    this.onopen?.()
  }
}

beforeEach(() => {
  FakeSocket.instances = []
  vi.stubGlobal('WebSocket', FakeSocket)
  apiMock.createWsTicket.mockReset()
  apiMock.createWsTicket.mockResolvedValue({ ticket: 't1', url: '/api/development/api-tester/ws?ticket=t1' })
  closeAllWsSessions()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('API Tester WebSocket sessions', () => {
  it('keeps the transcript and the socket when the panel goes away', async () => {
    await connectWs('node-1', 'wss://example.com/socket', [])
    const socket = FakeSocket.instances[0]!
    expect(socket.url).toContain('/api/development/api-tester/ws?ticket=t1')

    socket.open()
    expect(wsSessionOf('node-1').status).toBe('open')

    socket.onmessage?.({ data: 'hello' })
    expect(wsSessionOf('node-1').messages.at(-1)).toMatchObject({ direction: 'in', data: 'hello' })

    expect(wsSessionOf('node-1').status).toBe('open')
    expect(wsSessionOf('node-1').messages.some((message) => message.data === 'hello')).toBe(true)
  })

  it('requests subprotocols with the ticket and offers them to the browser socket', async () => {
    await connectWs('node-protocols', 'wss://example.com/socket', [], { protocols: ['chat', 'json'] })

    expect(apiMock.createWsTicket).toHaveBeenCalledWith('wss://example.com/socket', [], ['chat', 'json'])
    expect(FakeSocket.instances[0]?.protocols).toEqual(['chat', 'json'])
  })

  it('sends through the retained socket and records the outgoing frame', async () => {
    await connectWs('node-2', 'wss://example.com/socket', [])
    const socket = FakeSocket.instances[0]!

    expect(sendWsMessage('node-2', 'early')).toBe(false)
    socket.open()

    expect(sendWsMessage('node-2', 'ping')).toBe(true)
    expect(socket.sent).toEqual(['ping'])
    expect(wsSessionOf('node-2').messages.at(-1)).toMatchObject({ direction: 'out', data: 'ping' })
  })

  it('notifies subscribers and caps the transcript', async () => {
    const listener = vi.fn()
    const unsubscribe = subscribeWsSessions(listener)
    await connectWs('node-3', 'wss://example.com/socket', [])
    const socket = FakeSocket.instances[0]!
    socket.open()

    for (let index = 0; index < 520; index++) socket.onmessage?.({ data: `m${index}` })

    expect(listener).toHaveBeenCalled()
    expect(wsSessionOf('node-3').messages).toHaveLength(500)
    expect(wsSessionOf('node-3').messages.at(-1)?.data).toBe('m519')
    unsubscribe()
  })

  it('replaces the old socket when reconnecting and closes it on disconnect', async () => {
    await connectWs('node-4', 'wss://example.com/a', [])
    const first = FakeSocket.instances[0]!
    first.open()

    await connectWs('node-4', 'wss://example.com/b', [])
    const second = FakeSocket.instances[1]!
    expect(first.closed).toBe(true)
    second.open()

    disconnectWs('node-4')
    expect(second.closed).toBe(true)
    expect(wsSessionOf('node-4').status).toBe('closed')
  })

  it('drops the conversation when the request is deleted', async () => {
    await connectWs('node-5', 'wss://example.com/socket', [])
    const socket = FakeSocket.instances[0]!
    socket.open()

    closeWsSession('node-5')

    expect(socket.closed).toBe(true)
    expect(wsSessionOf('node-5')).toMatchObject({ status: 'idle', messages: [] })
  })

  it('keeps the error state when a failed handshake closes the socket', async () => {
    await connectWs('node-7', 'wss://example.com/socket', [])
    const socket = FakeSocket.instances[0]!

    socket.onerror?.()
    expect(wsSessionOf('node-7').status).toBe('error')

    socket.onclose?.({ code: 1006, reason: '' })
    expect(wsSessionOf('node-7').status).toBe('error')
    expect(wsSessionOf('node-7').messages.at(-1)?.data).toContain('1006')
  })

  it('refuses a non-WebSocket URL with a system message instead of opening a socket', async () => {
    await connectWs('node-6', 'https://example.com/socket', [])

    expect(FakeSocket.instances).toHaveLength(0)
    expect(wsSessionOf('node-6').messages.at(-1)?.direction).toBe('system')
  })

  it('re-opens an unexpected close when the node asks for it', async () => {
    vi.useFakeTimers()
    await connectWs('node-8', 'wss://example.com/socket', [], { autoReconnect: true })
    const first = FakeSocket.instances[0]!
    first.open()
    apiMock.createWsTicket.mockClear()

    first.onclose?.({ code: 1006, reason: '' })
    await vi.advanceTimersByTimeAsync(1_000)

    expect(apiMock.createWsTicket).toHaveBeenCalledTimes(1)
    expect(FakeSocket.instances).toHaveLength(2)
    expect(wsSessionOf('node-8').messages.at(-1)?.data).toMatch(/ws_connecting_msg|Connecting/)
  })

  it('gives up after the retry budget instead of looping forever', async () => {
    vi.useFakeTimers()
    await connectWs('node-9', 'wss://example.com/socket', [], { autoReconnect: true })
    apiMock.createWsTicket.mockClear()

    for (let attempt = 1; attempt <= 6; attempt++) {
      const socket = FakeSocket.instances.at(-1)!
      socket.onclose?.({ code: 1006, reason: '' })
      await vi.advanceTimersByTimeAsync(2 ** (attempt - 1) * 1_000 + 1)
    }

    // Five retries were spent; the sixth close only produced the give-up line.
    expect(apiMock.createWsTicket).toHaveBeenCalledTimes(5)
    expect(wsSessionOf('node-9').messages.at(-1)?.data).toMatch(/reconnect_given_up|Gave up/)
  })

  it('cancels a pending retry when the reader disconnects', async () => {
    vi.useFakeTimers()
    await connectWs('node-10', 'wss://example.com/socket', [], { autoReconnect: true })
    FakeSocket.instances[0]!.onclose?.({ code: 1006, reason: '' })
    apiMock.createWsTicket.mockClear()

    disconnectWs('node-10')
    await vi.advanceTimersByTimeAsync(5_000)

    expect(apiMock.createWsTicket).not.toHaveBeenCalled()
    expect(wsSessionOf('node-10').status).toBe('closed')
  })

  it('records close code and reason and distinguishes a local disconnect', async () => {
    await connectWs('node-12', 'wss://example.com/socket', [])
    const socket = FakeSocket.instances[0]!
    socket.open()
    socket.onclose?.({ code: 1001, reason: 'going away' })
    expect(wsSessionOf('node-12')).toMatchObject({
      status: 'closed',
      closeCode: 1001,
      closeReason: 'going away',
      closedByUser: false,
    })

    await connectWs('node-12', 'wss://example.com/socket', [])
    FakeSocket.instances[1]!.open()
    expect(wsSessionOf('node-12').closeCode).toBeUndefined()
    disconnectWs('node-12')
    expect(wsSessionOf('node-12')).toMatchObject({
      status: 'closed',
      closedByUser: true,
    })
    expect(wsSessionOf('node-12').closeCode).toBeUndefined()
  })

  it('sends a binary frame and records only its size', async () => {
    await connectWs('node-11', 'wss://example.com/socket', [])
    const socket = FakeSocket.instances[0]!
    socket.open()

    expect(sendWsBinary('node-11', new ArrayBuffer(4))).toBe(true)
    expect(socket.sent.at(-1)).toBeInstanceOf(ArrayBuffer)
    expect(wsSessionOf('node-11').messages.at(-1)).toMatchObject({ direction: 'out' })
    expect(wsSessionOf('node-11').messages.at(-1)?.data).toContain('4 B')
    expect(sendWsBinary('node-11', new ArrayBuffer(0))).toBe(false)
  })
})
