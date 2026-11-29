// @vitest-environment node
// W1 session lifecycle and chaos paths: handshake timeout, banner rejection, socket errors and
// configuration validation. The happy path runs against a real OpenSSH server in the live test.

import { describe, expect, it, vi } from 'vitest'
import { SSHSession } from '../src/worker/webssh/ssh/session'
import { SSHSessionError } from '../src/worker/webssh/ssh/errors'
import { classifyHostKey } from '../src/worker/webssh/ssh/host-key'
import { SSHChannel } from '../src/worker/webssh/ssh/channel'
import type { SSHConnectionConfig } from '../src/worker/webssh/ssh/types'
import { makeMemorySocket, makeTestSink } from './webssh-ssh-test-utils'

const baseConfig: SSHConnectionConfig = {
  host: '127.0.0.1',
  port: 22,
  username: 'testuser',
  authMethod: 'password',
  password: 'secret',
  cols: 120,
  rows: 40,
  term: 'xterm-256color',
}

describe('host key trust classification', () => {
  it('tells first-seen, trusted and changed apart', () => {
    expect(classifyHostKey(undefined, 'SHA256:new')).toBe('first-seen')
    expect(classifyHostKey('SHA256:same', 'SHA256:same')).toBe('trusted')
    expect(classifyHostKey('SHA256:old', 'SHA256:new')).toBe('changed')
  })
})

describe('connection config validation', () => {
  it('rejects an invalid port', () => {
    expect(() => new SSHSession(makeMemorySocket().socket, { ...baseConfig, port: 0 }, makeTestSink())).toThrow('Invalid SSH port')
  })

  it('rejects a password connection without a password', () => {
    expect(() => new SSHSession(makeMemorySocket().socket, { ...baseConfig, password: undefined }, makeTestSink())).toThrow('Password authentication requires exactly one password credential')
  })

  it('rejects a public-key connection without an OpenSSH key', () => {
    expect(() => new SSHSession(
      makeMemorySocket().socket,
      { ...baseConfig, authMethod: 'publickey', password: undefined, privateKey: 'not-a-key' },
      makeTestSink(),
    )).toThrow('Public-key authentication requires exactly one OpenSSH private key')
  })

  it('rejects an out-of-range terminal size', () => {
    expect(() => new SSHSession(makeMemorySocket().socket, { ...baseConfig, cols: 5 }, makeTestSink())).toThrow('Invalid terminal size')
  })

  it('rejects a malformed pinned fingerprint', () => {
    expect(() => new SSHSession(
      makeMemorySocket().socket,
      { ...baseConfig, expectedFingerprint: 'SHA256:not-valid' },
      makeTestSink(),
    )).toThrow('Invalid host key fingerprint')
  })
})

describe('session chaos paths', () => {
  it('fails with connection_timeout when the server never speaks', async () => {
    const memory = makeMemorySocket()
    const sink = makeTestSink()
    const session = new SSHSession(memory.socket, { ...baseConfig, handshakeTimeoutMs: 500 }, sink)
    await session.start()
    const closed = await sink.closedSignal.promise
    expect(closed.reason).toBe('error')
    expect(closed.error).toBeInstanceOf(SSHSessionError)
    expect((closed.error as SSHSessionError).code).toBe('connection_timeout')
    await session.waitForReadLoop()
  })

  it('fails with version_rejected for an SSH 1.x banner', async () => {
    const memory = makeMemorySocket()
    const sink = makeTestSink()
    const session = new SSHSession(memory.socket, baseConfig, sink)
    await session.start()
    memory.push(new TextEncoder().encode('SSH-1.5-legacy\r\n'))
    const closed = await sink.closedSignal.promise
    expect((closed.error as SSHSessionError).code).toBe('version_rejected')
    expect(closed.error?.message).toContain('does not support SSH 2.0')
    await session.waitForReadLoop()
  })

  it('fails with version_rejected for an oversized banner', async () => {
    const memory = makeMemorySocket()
    const sink = makeTestSink()
    const session = new SSHSession(memory.socket, baseConfig, sink)
    await session.start()
    memory.push(new Uint8Array(9_000).fill(0x41))
    const closed = await sink.closedSignal.promise
    expect((closed.error as SSHSessionError).code).toBe('version_rejected')
    expect(closed.error?.message).toContain('banner is too large')
    await session.waitForReadLoop()
  })

  it('reports a socket error as SSHSessionError', async () => {
    const memory = makeMemorySocket()
    const sink = makeTestSink()
    const session = new SSHSession(memory.socket, baseConfig, sink)
    await session.start()
    memory.fail(new Error('connection reset'))
    const closed = await sink.closedSignal.promise
    expect(closed.reason).toBe('error')
    expect((closed.error as SSHSessionError).code).toBe('socket_error')
    await session.waitForReadLoop()
  })

  it('does not mark ready when the server rejects the shell request', async () => {
    const memory = makeMemorySocket()
    const sink = makeTestSink()
    const session = new SSHSession(memory.socket, baseConfig, sink)
    const harness = session as unknown as {
      phase: string
      pendingChannelRequest: string
      handleShellChannel(type: number, payload: Uint8Array, channel: SSHChannel): Promise<void>
    }
    harness.phase = 'shell'
    harness.pendingChannelRequest = 'shell'
    const failure = new Uint8Array(5)
    failure[0] = 100
    await expect(harness.handleShellChannel(100, failure, new SSHChannel()))
      .rejects.toMatchObject({ code: 'channel_rejected', retryable: false })
    expect(sink.statuses.some((status) => status.event === 'shell_ready')).toBe(false)
  })

  it('tolerates late packets and repeated CLOSE while an auxiliary channel is closing', async () => {
    const memory = makeMemorySocket()
    const session = new SSHSession(memory.socket, baseConfig, makeTestSink())
    let closes = 0
    const entry = {
      localId: 1,
      stage: 'closed',
      closeNotified: false,
      channel: new SSHChannel(),
      exitCode: null,
      exitSignal: null,
      handlers: { onData() {}, onClose() { closes += 1 } },
    }
    const harness = session as unknown as {
      channels: Map<number, typeof entry>
      handleAuxiliaryChannel(type: number, payload: Uint8Array, value: typeof entry, sequence: number): Promise<void>
    }
    harness.channels.set(1, entry)
    const close = new Uint8Array(5)
    close[0] = 97
    await harness.handleAuxiliaryChannel(94, new Uint8Array(9), entry, 1)
    await harness.handleAuxiliaryChannel(97, close, entry, 2)
    await harness.handleAuxiliaryChannel(97, close, entry, 3)
    expect(closes).toBe(1)
    expect(harness.channels.has(1)).toBe(false)
    session.close()
  })

  it('accepts partial-success and asks the UI for the remaining keyboard-interactive factor', async () => {
    const memory = makeMemorySocket()
    const sink = makeTestSink()
    const authChallenge = vi.fn(async () => ['123456'])
    const session = new SSHSession(memory.socket, baseConfig, { ...sink, authChallenge })
    const harness = session as unknown as {
      config: SSHConnectionConfig
      passwordAuthMethod: 'password' | 'keyboard-interactive'
      authRequestSent: boolean
      sendEncrypted(data: Uint8Array): Promise<void>
      handleAuth(type: number, payload: Uint8Array): Promise<void>
      validateAuthFailure(payload: Uint8Array): { methods: string[]; partialSuccess: boolean }
    }
    harness.passwordAuthMethod = 'keyboard-interactive'
    harness.authRequestSent = true
    harness.config.password = undefined
    harness.sendEncrypted = vi.fn(async () => {})
    const encode = (value: string) => {
      const bytes = new TextEncoder().encode(value)
      const length = new Uint8Array(4)
      new DataView(length.buffer).setUint32(0, bytes.length)
      return [...length, ...bytes]
    }
    const count = new Uint8Array(4)
    new DataView(count.buffer).setUint32(0, 1)
    const challenge = new Uint8Array([
      60,
      ...encode(''), ...encode(''), ...encode('en'),
      ...count, ...encode('Verification code:'), 0,
    ])
    await harness.handleAuth(60, challenge)
    expect(authChallenge).toHaveBeenCalledWith({
      name: '', instruction: '', language: 'en', prompts: [{ text: 'Verification code:', echo: false }],
    })
    expect(harness.sendEncrypted).toHaveBeenCalledOnce()

    const methods = new TextEncoder().encode('keyboard-interactive')
    const failure = new Uint8Array([51, 0, 0, 0, methods.length, ...methods, 1])
    expect(harness.validateAuthFailure(failure)).toEqual({ methods: ['keyboard-interactive'], partialSuccess: true })
    session.close()
  })

  it('classifies fatal protocol and credential errors as non-retryable', () => {
    expect(new SSHSessionError('protocol_error', 'bad packet').retryable).toBe(false)
    expect(new SSHSessionError('auth_failed', 'bad credentials').retryable).toBe(false)
    expect(new SSHSessionError('socket_error', 'reset').retryable).toBe(true)
  })

  it('rejects terminal input before the shell is ready', async () => {
    const memory = makeMemorySocket()
    const sink = makeTestSink()
    const session = new SSHSession(memory.socket, baseConfig, sink)
    await session.start()
    expect(() => session.write(new TextEncoder().encode('echo hi\n'))).toThrow('Terminal is not ready')
    session.close()
  })
})
