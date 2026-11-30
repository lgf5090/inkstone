// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeTerminalTransport } from '../src/client/features/webssh/transport/fake-transport'
import { WebSocketTerminalTransport } from '../src/client/features/webssh/transport/websocket-transport'
import { websshApi } from '../src/client/features/webssh/api'
import type { TransportPhaseEvent } from '../src/client/features/webssh/transport/types'

vi.mock('../src/client/lib/i18n', () => ({ t: (key: string) => key }))

function createHarness() {
  const phases: TransportPhaseEvent[] = []
  const chunks: string[] = []
  const transport = new FakeTerminalTransport({
    onPhase: (event) => phases.push(event),
    onOutput: (data) => chunks.push(data),
  })
  return { transport, phases, output: () => chunks.join('') }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('the WebSocket transport', () => {
  it('asks the UI to confirm a first-seen host key and returns the decision', async () => {
    const sockets: MockWebSocket[] = []
    class MockWebSocket {
      static OPEN = 1
      readyState = 1
      onopen: (() => void) | null = null
      onmessage: ((event: { data: string }) => void) | null = null
      onerror: (() => void) | null = null
      onclose: ((event: { reason: string }) => void) | null = null
      send = vi.fn()
      close = vi.fn()
      constructor(readonly url: string) { sockets.push(this) }
    }
    vi.stubGlobal('window', { location: { origin: 'https://notes.example.com' } })
    vi.stubGlobal('WebSocket', MockWebSocket)
    vi.spyOn(websshApi, 'createSession').mockResolvedValue({ sessionId: 'session-1', status: 'pending', region: '' })
    vi.spyOn(websshApi, 'issueTicket').mockResolvedValue({ ticket: 'ticket', url: '/ws', expiresAt: 1 })
    const onHostKey = vi.fn(async () => true)
    const onAuthChallenge = vi.fn(async () => ['123456'])
    const outputAck: { current: (() => void) | null } = { current: null }
    const onOutput = vi.fn((_data: string, ack: () => void) => { outputAck.current = ack })
    const phases: TransportPhaseEvent[] = []
    const transport = new WebSocketTerminalTransport({ onPhase: (event) => phases.push(event), onOutput, onHostKey, onAuthChallenge }, {
      hostId: 'host-1', cols: 80, rows: 24,
    })
    transport.connect({ cols: 80, rows: 24 })
    for (let index = 0; index < 4; index += 1) await Promise.resolve()
    const socket = sockets[0]!
    socket.onopen?.()
    socket.onmessage?.({ data: JSON.stringify({ type: 'output', data: 'hello', bytes: 5 }) })
    expect(onOutput).toHaveBeenCalledWith('hello', expect.any(Function))
    expect(socket.send).not.toHaveBeenCalledWith(JSON.stringify({ type: 'output-ack', bytes: 5 }))
    outputAck.current?.()
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'output-ack', bytes: 5 }))
    socket.onmessage?.({ data: JSON.stringify({ type: 'host-key', fingerprint: 'SHA256:test', keyType: 'ssh-ed25519', trust: 'first-seen' }) })
    for (let index = 0; index < 4; index += 1) await Promise.resolve()
    expect(onHostKey).toHaveBeenCalledWith({ type: 'host-key', fingerprint: 'SHA256:test', keyType: 'ssh-ed25519', trust: 'first-seen' })
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'host-key-result', fingerprint: 'SHA256:test', accepted: true }))
    socket.onmessage?.({ data: JSON.stringify({ type: 'auth-challenge', name: 'OTP', instruction: '', prompts: [{ text: 'Code', echo: false }] }) })
    for (let index = 0; index < 4; index += 1) await Promise.resolve()
    expect(onAuthChallenge).toHaveBeenCalledWith({ type: 'auth-challenge', name: 'OTP', instruction: '', prompts: [{ text: 'Code', echo: false }] })
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'auth-challenge-result', responses: ['123456'] }))
    socket.onmessage?.({ data: JSON.stringify({ type: 'error', code: 'host_blocked', message: 'blocked', egress: { name: 'WebsshConnectionError', message: 'blocked', phase: 'connect', address: '192.0.2.10', port: 22, elapsedMs: 1, mode: 'direct', region: '', retryable: true, retryRegion: 'weur' } }) })
    expect(phases.at(-1)).toMatchObject({ phase: 'error', reason: 'host_blocked', terminal: true })
    expect(websshApi.createSession).toHaveBeenCalledTimes(1)
    transport.dispose()
  })
})

describe('the demo transport', () => {
  it('reports connecting, then opens and introduces itself as a fake shell', () => {
    const harness = createHarness()
    harness.transport.connect({ cols: 100, rows: 30 })
    expect(harness.phases).toEqual([{ phase: 'connecting' }])
    vi.advanceTimersByTime(400)
    expect(harness.phases.at(-1)).toEqual({ phase: 'open' })
    expect(harness.output()).toContain('fake')
    expect(harness.output()).toContain('not a real SSH connection')
  })

  it('echoes typed characters and runs the echo command on Enter', () => {
    const harness = createHarness()
    harness.transport.connect({ cols: 80, rows: 24 })
    vi.advanceTimersByTime(400)
    harness.transport.send('echo')
    harness.transport.send(' hello')
    harness.transport.send('\r')
    expect(harness.output().endsWith('hello\r\ndemo@inkstone:~$ ')).toBe(true)
  })

  it('erases with backspace and cancels the line with Ctrl+C', () => {
    const harness = createHarness()
    harness.transport.connect({ cols: 80, rows: 24 })
    vi.advanceTimersByTime(400)
    harness.transport.send('ab\x7fc')
    expect(harness.output()).toContain('ab\b \bc')
    harness.transport.send('\x03')
    expect(harness.output()).toContain('^C\r\ndemo@inkstone:~$ ')
  })

  it('answers "stty size" with the last reported dimensions', () => {
    const harness = createHarness()
    harness.transport.connect({ cols: 80, rows: 24 })
    vi.advanceTimersByTime(400)
    harness.transport.resize(132, 43)
    harness.transport.send('stty size\r')
    expect(harness.output()).toContain('43 132\r\n')
  })

  it('drops on demand so the reconnect path can be exercised', () => {
    const harness = createHarness()
    harness.transport.connect({ cols: 80, rows: 24 })
    vi.advanceTimersByTime(400)
    harness.transport.simulateDrop()
    expect(harness.phases.at(-1)).toEqual({ phase: 'closed', reason: 'demo-drop' })
    expect(harness.output()).toContain('Connection dropped')
  })

  it('closes on exit and stops writing after dispose', () => {
    const first = createHarness()
    first.transport.connect({ cols: 80, rows: 24 })
    vi.advanceTimersByTime(400)
    first.transport.send('exit\r')
    expect(first.phases.at(-1)).toEqual({ phase: 'closed', reason: 'eof', terminal: true })

    const second = createHarness()
    second.transport.connect({ cols: 80, rows: 24 })
    second.transport.dispose()
    vi.advanceTimersByTime(400)
    expect(second.phases).toEqual([{ phase: 'connecting' }])
    second.transport.send('echo nope\r')
    expect(second.output()).toBe('')
  })

  it('walks the command history with the arrow keys', () => {
    const harness = createHarness()
    harness.transport.connect({ cols: 80, rows: 24 })
    vi.advanceTimersByTime(400)
    harness.transport.send('pwd\r')
    harness.transport.send('\x1b[A')
    expect(harness.output()).toContain('\r\x1b[2Kdemo@inkstone:~$ pwd')
  })
})
