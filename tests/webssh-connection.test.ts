// @vitest-environment node
// W2 outbound gate: private/loopback/link-local/Cloudflare ranges, port 25, DNS answers and the
// development-only switch that lets a local Docker sshd be used.

import { describe, expect, it } from 'vitest'
import {
  isCloudflareAddress,
  openSshSocket,
  openWebsshConnection,
  readDevAllowPrivateHosts,
  resolveSshTarget,
  WebsshConnectionError,
  type DohLookup,
} from '../src/worker/webssh/connection'
import { SSHSessionError } from '../src/worker/webssh/ssh/errors'


function lookup(map: Record<string, string[]>): DohLookup {
  return async (name) => map[name] ?? []
}

describe('address range checks', () => {
  it('recognises Cloudflare IPv4 and IPv6 ranges', () => {
    expect(isCloudflareAddress('104.16.132.229')).toBe(true)
    expect(isCloudflareAddress('172.64.0.1')).toBe(true)
    expect(isCloudflareAddress('2606:4700::1')).toBe(true)
    expect(isCloudflareAddress('1.1.1.1')).toBe(false)
    expect(isCloudflareAddress('192.0.2.1')).toBe(false)
  })

  it('arms the development switch only for the exact words 1 and true', () => {
    expect(readDevAllowPrivateHosts('1')).toBe(true)
    expect(readDevAllowPrivateHosts('true')).toBe(true)
    expect(readDevAllowPrivateHosts('0')).toBe(false)
    expect(readDevAllowPrivateHosts('yes')).toBe(false)
    expect(readDevAllowPrivateHosts(undefined)).toBe(false)
  })
})

describe('literal targets', () => {
  it('rejects loopback, private, link-local and unique-local addresses by default', async () => {
    for (const host of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.1.1', '100.64.0.1', '::1', 'fc00::1', 'fe80::1']) {
      await expect(resolveSshTarget(host, 22)).rejects.toBeInstanceOf(WebsshConnectionError)
    }
  })

  it('rejects Cloudflare literal addresses even when the development switch is on', async () => {
    await expect(resolveSshTarget('104.16.132.229', 22, { allowPrivateHosts: true }))
      .rejects.toThrow('private, loopback or Cloudflare')
  })

  it('rejects port 25 even when the development switch is on', async () => {
    await expect(resolveSshTarget('127.0.0.1', 25, { allowPrivateHosts: true }))
      .rejects.toThrow('Port 25 is not allowed')
  })

  it('accepts a local literal only with the development switch and marks the override', async () => {
    const target = await resolveSshTarget('127.0.0.1', 2222, { allowPrivateHosts: true })
    expect(target).toEqual({ host: '127.0.0.1', port: 2222, address: '127.0.0.1', family: 4, devOverride: true })
  })

  it('accepts a public literal without the switch and does not mark an override', async () => {
    const target = await resolveSshTarget('93.184.216.34', 22)
    expect(target).toEqual({ host: '93.184.216.34', port: 22, address: '93.184.216.34', family: 4, devOverride: false })
  })

  it('rejects an invalid host or port', async () => {
    await expect(resolveSshTarget('not a host', 22)).rejects.toThrow('not a valid hostname')
    await expect(resolveSshTarget('93.184.216.34', 0)).rejects.toThrow('out of range')
  })
})

describe('hostname targets', () => {
  it('connects to the resolved address, never the hostname (DNS rebinding)', async () => {
    const target = await resolveSshTarget('ssh.example.com', 22, {
      lookup: lookup({ 'ssh.example.com': ['93.184.216.34'] }),
    })
    expect(target.host).toBe('ssh.example.com')
    expect(target.address).toBe('93.184.216.34')
    expect(target.family).toBe(4)
  })

  it('discards blocked answers and prefers the public one', async () => {
    const target = await resolveSshTarget('mixed.example.com', 22, {
      lookup: lookup({ 'mixed.example.com': ['127.0.0.1', '203.0.113.9'] }),
    })
    expect(target.address).toBe('203.0.113.9')
  })

  it('refuses a host that resolves only to private addresses without the switch', async () => {
    await expect(resolveSshTarget('internal.example.com', 22, {
      lookup: lookup({ 'internal.example.com': ['10.1.2.3'] }),
    })).rejects.toThrow('resolves only to blocked addresses')
  })

  it('accepts the private answer under the development switch and marks the override', async () => {
    const target = await resolveSshTarget('internal.example.com', 2222, {
      lookup: lookup({ 'internal.example.com': ['127.0.0.1'] }),
      allowPrivateHosts: true,
    })
    expect(target.address).toBe('127.0.0.1')
    expect(target.devOverride).toBe(true)
  })

  it('reports a DNS failure when no answer family resolves', async () => {
    await expect(resolveSshTarget('missing.example.com', 22, { lookup: async () => [] }))
      .rejects.toThrow('No address record')
  })

  it('rejects a Cloudflare answer for a public hostname', async () => {
    await expect(resolveSshTarget('edge.example.com', 22, {
      lookup: lookup({ 'edge.example.com': ['104.16.132.229'] }),
    })).rejects.toThrow('resolves only to blocked addresses')
  })
})

describe('socket opening', () => {
  it('opens the validated literal address rather than the configured hostname', async () => {
    const calls: Array<{ hostname: string; port: number }> = []
    const target = await resolveSshTarget('ssh.example.com', 22, {
      lookup: lookup({ 'ssh.example.com': ['93.184.216.34'] }),
    })
    const socket = await openSshSocket(target, (options) => {
      calls.push(options)
      return {} as Socket
    })
    expect(socket).toBeTruthy()
    expect(calls).toEqual([{ hostname: '93.184.216.34', port: 22 }])
  })

  it('wraps a connection failure with the connect_failed code', async () => {
    const target = await resolveSshTarget('93.184.216.34', 22)
    await expect(openSshSocket(target, () => { throw new Error('refused') }))
      .rejects.toMatchObject({ code: 'connect_failed' })
  })
})

interface FakeProxy {
  socket: Socket
  written: Uint8Array[]
  reply(...chunks: Uint8Array[]): void
  closeCount(): number
}

function fakeProxy(onWrite?: (bytes: Uint8Array) => void): FakeProxy {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const written: Uint8Array[] = []
  let closes = 0
  const socket = {
    readable: new ReadableStream<Uint8Array>({
      start(streamController) { controller = streamController },
    }),
    writable: new WritableStream<Uint8Array>({
      write(chunk) {
        written.push(chunk.slice())
        onWrite?.(chunk)
      },
    }),
    close() { closes += 1; return Promise.resolve() },
  } as unknown as Socket
  return {
    socket,
    written,
    reply(...chunks) {
      for (const chunk of chunks) controller.enqueue(chunk)
    },
    closeCount: () => closes,
  }
}

const encoder = new TextEncoder()
const proxyConfig = { host: '93.184.216.34', port: 1080, auth: 'none' as const, username: '', credentialId: '' }

describe('SOCKS5 egress', () => {
  it('negotiates an unauthenticated tunnel and preserves bytes received with the reply', async () => {
    const proxy = fakeProxy((bytes) => {
      if (bytes.length === 3) proxy.reply(new Uint8Array([5, 0]))
      if (bytes.length > 3 && bytes[0] === 5 && bytes[3] === 3) {
        proxy.reply(new Uint8Array([5, 0, 0, 1, 127, 0, 0, 1, 0, 22]), encoder.encode('SSH-2.0-ready\r\n'))
      }
    })
    const opened = await openWebsshConnection('ssh.example.com', 22, {
      mode: 'socks5', proxy: proxyConfig, proxyAllowlist: ['93.184.216.34:1080'], connectImpl: () => proxy.socket,
    })
    expect(opened.via).toBe('93.184.216.34:1080')
    const reader = opened.socket.readable.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('SSH-2.0-ready\r\n')
    await opened.socket.close()
    expect(proxy.closeCount()).toBe(1)
  })

  it('sends RFC 1929 credentials and rejects bad authentication', async () => {
    const proxy = fakeProxy((bytes) => {
      if (bytes.length === 4) proxy.reply(new Uint8Array([5, 2]))
      else if (bytes[0] === 1) proxy.reply(new Uint8Array([1, 1]))
    })
    await expect(openWebsshConnection('ssh.example.com', 22, {
      mode: 'socks5',
      proxy: { ...proxyConfig, auth: 'password', username: 'alice', credentialId: 'credential' },
      proxyPassword: 'secret', proxyAllowlist: ['93.184.216.34'], connectImpl: () => proxy.socket,
    })).rejects.toMatchObject({ code: 'proxy_auth_failed', phase: 'proxy', retryable: false })
    expect(new TextDecoder().decode(proxy.written[1])).toBe('\u0001\u0005alice\u0006secret')
    expect(proxy.closeCount()).toBe(1)
  })

  it('completes username/password authentication before opening the target tunnel', async () => {
    const proxy = fakeProxy((bytes) => {
      if (bytes.length === 4) proxy.reply(new Uint8Array([5, 2]))
      else if (bytes[0] === 1) proxy.reply(new Uint8Array([1, 0]))
      else proxy.reply(new Uint8Array([5, 0, 0, 1, 93, 184, 216, 34, 0, 22]))
    })
    const opened = await openWebsshConnection('ssh.example.com', 22, {
      mode: 'socks5', proxy: { ...proxyConfig, auth: 'password', username: 'alice', credentialId: 'credential' },
      proxyPassword: 'secret', proxyAllowlist: ['93.184.216.34'], connectImpl: () => proxy.socket,
    })
    expect(proxy.written).toHaveLength(3)
    expect(proxy.written[2][3]).toBe(3)
    await opened.socket.close()
  })

  it('rejects malformed replies, refused targets and timeouts', async () => {
    const malformed = fakeProxy((bytes) => {
      if (bytes.length === 3) malformed.reply(new Uint8Array([4, 0]))
    })
    await expect(openWebsshConnection('ssh.example.com', 22, {
      mode: 'socks5', proxy: proxyConfig, proxyAllowlist: ['93.184.216.34'], connectImpl: () => malformed.socket,
    })).rejects.toMatchObject({ code: 'proxy_rejected' })

    const refused = fakeProxy((bytes) => {
      if (bytes.length === 3) refused.reply(new Uint8Array([5, 0]))
      else refused.reply(new Uint8Array([5, 5, 0, 1, 0, 0, 0, 0, 0, 0]))
    })
    await expect(openWebsshConnection('ssh.example.com', 22, {
      mode: 'socks5', proxy: proxyConfig, proxyAllowlist: ['93.184.216.34'], connectImpl: () => refused.socket,
    })).rejects.toMatchObject({ code: 'proxy_rejected' })

    const silent = fakeProxy()
    await expect(openWebsshConnection('ssh.example.com', 22, {
      mode: 'socks5', proxy: proxyConfig, proxyAllowlist: ['93.184.216.34'], connectImpl: () => silent.socket, timeoutMs: 5,
    })).rejects.toMatchObject({ code: 'proxy_timeout', phase: 'proxy' })
    expect(silent.closeCount()).toBe(1)
  })

  it('blocks private proxies even with the development override and never opens direct', async () => {
    let connects = 0
    await expect(openWebsshConnection('ssh.example.com', 22, {
      mode: 'socks5', proxy: { ...proxyConfig, host: '127.0.0.1' }, proxyAllowlist: ['127.0.0.1'],
      allowPrivateHosts: true, connectImpl: () => { connects += 1; return fakeProxy().socket },
    })).rejects.toMatchObject({ code: 'host_blocked', phase: 'connect' })
    expect(connects).toBe(0)
  })

  it('enforces the allowlist before DNS or any socket open', async () => {
    let connects = 0
    await expect(openWebsshConnection('ssh.example.com', 22, {
      mode: 'socks5', proxy: proxyConfig, proxyAllowlist: ['other.example.com'],
      connectImpl: () => { connects += 1; return fakeProxy().socket },
    })).rejects.toMatchObject({ code: 'proxy_blocked', phase: 'proxy' })
    expect(connects).toBe(0)
  })
})

describe('HTTP CONNECT egress', () => {
  it('writes an authenticated CONNECT request and accepts only HTTP 200', async () => {
    const proxy = fakeProxy((bytes) => {
      if (new TextDecoder().decode(bytes).startsWith('CONNECT ')) {
        proxy.reply(encoder.encode('HTTP/1.1 200 Connection Established\r\nX-Test: yes\r\n\r\n'))
      }
    })
    const opened = await openWebsshConnection('ssh.example.com', 2222, {
      mode: 'http-connect', proxy: { ...proxyConfig, auth: 'password', username: 'alice', credentialId: 'credential' },
      proxyPassword: 'secret', proxyAllowlist: ['93.184.216.34'], connectImpl: () => proxy.socket,
    })
    const request = new TextDecoder().decode(proxy.written[0])
    expect(request).toContain('CONNECT ssh.example.com:2222 HTTP/1.1\r\n')
    expect(request).toContain('Proxy-Authorization: Basic YWxpY2U6c2VjcmV0\r\n')
    await opened.socket.close()

    const rejected = fakeProxy((bytes) => {
      if (new TextDecoder().decode(bytes).startsWith('CONNECT ')) rejected.reply(encoder.encode('HTTP/1.1 403 Forbidden\r\n\r\n'))
    })
    await expect(openWebsshConnection('ssh.example.com', 22, {
      mode: 'http-connect', proxy: proxyConfig, proxyAllowlist: ['93.184.216.34'], connectImpl: () => rejected.socket,
    })).rejects.toMatchObject({ code: 'proxy_rejected', retryable: false })
  })

  it('maps HTTP 407 to authentication failure and bounds silent responses', async () => {
    const denied = fakeProxy((bytes) => {
      if (new TextDecoder().decode(bytes).startsWith('CONNECT ')) denied.reply(encoder.encode('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n'))
    })
    await expect(openWebsshConnection('ssh.example.com', 22, {
      mode: 'http-connect', proxy: proxyConfig, proxyAllowlist: ['93.184.216.34'], connectImpl: () => denied.socket,
    })).rejects.toMatchObject({ code: 'proxy_auth_failed' })

    const silent = fakeProxy()
    await expect(openWebsshConnection('ssh.example.com', 22, {
      mode: 'http-connect', proxy: proxyConfig, proxyAllowlist: ['93.184.216.34'], connectImpl: () => silent.socket, timeoutMs: 5,
    })).rejects.toMatchObject({ code: 'proxy_timeout' })
  })
})

describe('ProxyJump egress', () => {
  it('adapts direct-tcpip to a transport and closes the jump session with the target', async () => {
    const channelHandlers: { onData(data: Uint8Array): void; onEof(): void; onClose(): void } = {
      onData() { throw new Error('channel data before open') },
      onEof() {},
      onClose() {},
    }
    let closes = 0
    let target = ''
    const opened = await openWebsshConnection('ssh.example.com', 22, {
      mode: 'jump',
      jump: {
        config: { host: 'jump.example.com', port: 22, username: 'jump', authMethod: 'password', password: 'jump-secret', cols: 80, rows: 24, term: 'xterm' },
        onHostKey: () => true,
      },
      connectImpl: () => fakeProxy().socket,
      lookup: lookup({ 'ssh.example.com': ['93.184.216.34'], 'jump.example.com': ['93.184.216.34'] }),
      jumpSessionFactory: (_socket, config, sink) => {
        expect(config.openShell).toBe(false)
        return {
          async start() { sink.ready({ kex: '', hostKeyAlgorithm: '', cipherC2S: '', cipherS2C: '', macC2S: '', macS2C: '', hostKeyFingerprint: '', hostKeyType: '' }) },
          async openForward(host, port, handlers) {
            target = `${host}:${port}`
            Object.assign(channelHandlers, handlers)
            return { localId: 1, write: async () => undefined, close: async () => undefined }
          },
          close() { closes += 1 },
        }
      },
    })
    expect(target).toBe('93.184.216.34:22')
    const writer = opened.socket.writable.getWriter()
    await writer.write(encoder.encode('ping'))
    channelHandlers.onData(encoder.encode('pong'))
    expect(new TextDecoder().decode((await opened.socket.readable.getReader().read()).value)).toBe('pong')
    await opened.socket.close()
    expect(closes).toBe(1)
  })

  it('times out a silent jump handshake and releases its socket', async () => {
    let closes = 0
    const raw = fakeProxy()
    await expect(openWebsshConnection('ssh.example.com', 22, {
      mode: 'jump',
      jump: {
        config: { host: 'jump.example.com', port: 22, username: 'jump', authMethod: 'password', password: 'jump-secret', cols: 80, rows: 24, term: 'xterm', handshakeTimeoutMs: 500 },
        onHostKey: () => true,
      },
      connectImpl: () => raw.socket,
      lookup: lookup({ 'ssh.example.com': ['93.184.216.34'], 'jump.example.com': ['93.184.216.34'] }),
      jumpSessionFactory: () => ({
        async start() {},
        openForward: async () => { throw new Error('must not open') },
        close() { closes += 1 },
      }),
    })).rejects.toMatchObject({ code: 'jump_failed', phase: 'jump' })
    expect(closes).toBe(1)
  })

  it('reports a rejected direct-tcpip target and closes the jump host', async () => {
    let closes = 0
    await expect(openWebsshConnection('ssh.example.com', 22, {
      mode: 'jump',
      jump: {
        config: { host: 'jump.example.com', port: 22, username: 'jump', authMethod: 'password', password: 'jump-secret', cols: 80, rows: 24, term: 'xterm' },
        onHostKey: () => true,
      },
      connectImpl: () => fakeProxy().socket,
      lookup: lookup({ 'ssh.example.com': ['93.184.216.34'], 'jump.example.com': ['93.184.216.34'] }),
      jumpSessionFactory: (_socket, _config, sink) => ({
        async start() { sink.ready({ kex: '', hostKeyAlgorithm: '', cipherC2S: '', cipherS2C: '', macC2S: '', macS2C: '', hostKeyFingerprint: '', hostKeyType: '' }) },
        async openForward() { throw new SSHSessionError('channel_rejected', 'target unreachable') },
        close() { closes += 1 },
      }),
    })).rejects.toMatchObject({ code: 'jump_failed', phase: 'jump', retryable: false })
    expect(closes).toBe(1)
  })

  it('reports jump authentication failure without retrying or falling back', async () => {
    let closes = 0
    await expect(openWebsshConnection('ssh.example.com', 22, {
      mode: 'jump',
      jump: {
        config: { host: 'jump.example.com', port: 22, username: 'jump', authMethod: 'password', password: 'bad', cols: 80, rows: 24, term: 'xterm' },
        onHostKey: () => true,
      },
      connectImpl: () => fakeProxy().socket,
      lookup: lookup({ 'ssh.example.com': ['93.184.216.34'], 'jump.example.com': ['93.184.216.34'] }),
      jumpSessionFactory: (_socket, _config, sink) => ({
        async start() { sink.closed('error', new SSHSessionError('auth_failed', 'authentication failed')) },
        openForward: async () => { throw new Error('must not open') },
        close() { closes += 1 },
      }),
    })).rejects.toMatchObject({ code: 'jump_failed', phase: 'jump', retryable: false })
    expect(closes).toBe(1)
  })
})
