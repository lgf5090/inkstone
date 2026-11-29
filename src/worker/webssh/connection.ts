// Outbound SSH target resolution and the SSRF gate for the WebSSH session runtime.
//
// Direct and ProxyJump targets are resolved here and checked before their socket/channel opens, so a
// second resolution cannot swap in a private target. SOCKS5/HTTP CONNECT validate and pin the proxy
// endpoint the same way; the proxy resolves the requested target inside its own network boundary.

import type {
  WebsshEgressMode,
  WebsshEgressPhase,
  WebsshEgressProxyConfig,
} from '@shared/webssh/types'
import { isBlockedTarget, isIpLiteralHost } from '@shared/ai-proxy-guard'
import { isValidHost } from './ssh/types'
import type { SSHConnectionConfig, SSHHostKeyInfo, SSHSessionSink, SSHTransportSocket } from './ssh/types'
import { SSHSession, type SSHDirectTCPIPChannel } from './ssh/session'
import { assertProxyAllowed, WebsshProxyBlockedError } from './egress'
import { toBase64, utf8 } from '../lib/encoding'
import { WEBSSH_CONNECT_TIMEOUT_MS } from './constants'

const DOH_URL_DEFAULT = 'https://cloudflare-dns.com/dns-query'
/** Snapshot of Cloudflare's published edge ranges; a deployment cannot open TCP to its own edge. */
const CLOUDFLARE_IPV4_RANGES: ReadonlyArray<[string, number]> = [
  ['173.245.48.0', 20],
  ['103.21.244.0', 22],
  ['103.22.200.0', 22],
  ['103.31.4.0', 22],
  ['141.101.64.0', 18],
  ['108.162.192.0', 18],
  ['190.93.240.0', 20],
  ['188.114.96.0', 20],
  ['197.234.240.0', 22],
  ['198.41.128.0', 17],
  ['162.158.0.0', 15],
  ['104.16.0.0', 13],
  ['104.24.0.0', 14],
  ['172.64.0.0', 13],
  ['131.0.72.0', 22],
]
const CLOUDFLARE_IPV6_RANGES: ReadonlyArray<[string, number]> = [
  ['2400:cb00::', 32],
  ['2606:4700::', 32],
  ['2803:f800::', 32],
  ['2405:b500::', 32],
  ['2405:8100::', 32],
  ['2a06:98c0::', 29],
  ['2c0f:f248::', 32],
]

/** Codes a session row records when the target never reaches SSH. */
export type WebsshConnectionFailureCode =
  | 'host_invalid'
  | 'port_blocked'
  | 'host_blocked'
  | 'dns_failed'
  | 'no_public_address'
  | 'connect_failed'
  | 'proxy_blocked'
  | 'proxy_auth_failed'
  | 'proxy_rejected'
  | 'proxy_protocol_error'
  | 'proxy_timeout'
  | 'jump_failed'

export class WebsshConnectionError extends Error {
  readonly code: WebsshConnectionFailureCode
  /** A refusal is not worth retrying; a DNS or TCP failure on a new attempt may succeed. */
  readonly retryable: boolean
  readonly phase: WebsshEgressPhase
  readonly via?: string

  constructor(
    code: WebsshConnectionFailureCode,
    message: string,
    options: { cause?: unknown; phase?: WebsshEgressPhase; via?: string; retryable?: boolean } = {},
  ) {
    super(message, options)
    this.name = 'WebsshConnectionError'
    this.code = code
    this.phase = options.phase ?? (code === 'dns_failed' ? 'dns' : 'connect')
    this.via = options.via
    this.retryable = options.retryable ?? !(code === 'host_invalid' || code === 'port_blocked' || code === 'host_blocked'
      || code === 'no_public_address' || code === 'proxy_blocked' || code === 'proxy_auth_failed'
      || code === 'proxy_rejected' || code === 'proxy_protocol_error')
  }
}

export interface SshTarget {
  host: string
  port: number
  /** The literal address the socket must use; the hostname is never re-resolved. */
  address: string
  family: 4 | 6
  /** True only when the development-only switch allowed a non-public address. */
  devOverride: boolean
}

export type DohLookup = (name: string, type: 'A' | 'AAAA') => Promise<string[]>

export interface ResolveSshTargetOptions {
  lookup?: DohLookup
  /** Deployment-provided resolver endpoint; the default is Cloudflare's DoH service. */
  dohUrl?: string
  /** Development only; production must leave `WEBSSH_DEV_ALLOW_PRIVATE_HOSTS` unset. */
  allowPrivateHosts?: boolean
}

/** The switch is a plain environment value and only the exact words `1`/`true` arm it. */
export function readDevAllowPrivateHosts(value: string | undefined): boolean {
  return value === '1' || value === 'true'
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let value = 0
  for (const part of parts) {
    if (!/^(?:0|[1-9][0-9]{0,2})$/.test(part)) return null
    const octet = Number(part)
    if (octet > 255) return null
    value = (value << 8) | octet
  }
  return value >>> 0
}

function inIpv4Range(ip: string, base: string, bits: number): boolean {
  const value = ipv4ToInt(ip)
  const start = ipv4ToInt(base)
  if (value === null || start === null) return false
  const size = 2 ** (32 - bits)
  return value >= start && value < start + size
}

function ipv6ToBigInt(ip: string): bigint | null {
  const text = ip.split('%')[0]?.toLowerCase() ?? ''
  if (!text.includes(':')) return null
  const halves = text.split('::')
  if (halves.length > 2) return null
  const parse = (part: string): number[] | null => {
    if (!part) return []
    const words = part.split(':')
    const out: number[] = []
    for (const [index, word] of words.entries()) {
      if (/^[0-9a-f]{1,4}$/.test(word)) {
        out.push(Number.parseInt(word, 16))
        continue
      }
      if (index === words.length - 1 && word.includes('.')) {
        const embedded = ipv4ToInt(word)
        if (embedded === null) return null
        out.push(embedded >>> 16, embedded & 0xffff)
        continue
      }
      return null
    }
    return out
  }
  const head = parse(halves[0] ?? '')
  const tail = halves.length === 2 ? parse(halves[1] ?? '') : []
  if (!head || !tail) return null
  const missing = 8 - head.length - tail.length
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null
  const words = [...head, ...new Array(missing).fill(0), ...tail]
  let value = 0n
  for (const word of words) value = (value << 16n) | BigInt(word)
  return value
}

function inIpv6Range(ip: string, base: string, bits: number): boolean {
  const value = ipv6ToBigInt(ip)
  const start = ipv6ToBigInt(base)
  if (value === null || start === null) return false
  const shift = BigInt(128 - bits)
  return (value >> shift) === (start >> shift)
}

/** Whether an address belongs to Cloudflare's own edge; Workers may not open TCP to it. */
export function isCloudflareAddress(address: string): boolean {
  if (address.includes(':')) return CLOUDFLARE_IPV6_RANGES.some(([base, bits]) => inIpv6Range(address, base, bits))
  return CLOUDFLARE_IPV4_RANGES.some(([base, bits]) => inIpv4Range(address, base, bits))
}

function addressFamily(address: string): 4 | 6 | null {
  if (address.includes(':')) return ipv6ToBigInt(address) === null ? null : 6
  return ipv4ToInt(address) === null ? null : 4
}

/**
 * A literal address may be connected to when it is public, or when the development switch is on and
 * the only thing blocking it is the private/loopback/link-local rule. Cloudflare's own ranges stay
 * blocked in both cases: opening TCP to the edge is never part of a local test.
 */
function literalAddressAllowed(address: string, allowPrivateHosts: boolean): boolean {
  if (isCloudflareAddress(address)) return false
  if (!isBlockedTarget(address)) return true
  return allowPrivateHosts
}

/** RFC 8484 JSON queries over the configured resolver; the default is Cloudflare's DoH endpoint. */
export async function dohLookup(name: string, type: 'A' | 'AAAA', endpoint = DOH_URL_DEFAULT): Promise<string[]> {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    throw new WebsshConnectionError('dns_failed', 'The DNS-over-HTTPS endpoint is invalid')
  }
  if (url.protocol !== 'https:') throw new WebsshConnectionError('dns_failed', 'The DNS-over-HTTPS endpoint must use https')
  url.searchParams.set('name', name)
  url.searchParams.set('type', type)

  let response: Response
  try {
    response = await fetch(url.toString(), { headers: { accept: 'application/dns-json' } })
  } catch (error) {
    throw new WebsshConnectionError('dns_failed', `DNS lookup for ${name} failed`, { cause: error })
  }
  if (!response.ok) {
    throw new WebsshConnectionError('dns_failed', `DNS lookup for ${name} answered HTTP ${response.status}`)
  }
  let body: { Answer?: Array<{ type?: unknown; data?: unknown }> }
  try {
    body = await response.json() as typeof body
  } catch (error) {
    throw new WebsshConnectionError('dns_failed', `DNS lookup for ${name} returned malformed JSON`, { cause: error })
  }
  const expectedType = type === 'A' ? 1 : 28
  return (body.Answer ?? [])
    .filter((answer) => answer.type === expectedType && typeof answer.data === 'string')
    .map((answer) => (answer.data as string).trim())
    .filter((answer) => addressFamily(answer) !== null)
}

/**
 * Resolve and validate the SSH target.
 *
 * Literal addresses skip DNS entirely. For hostnames both answer families are queried; blocked
 * answers are discarded, and the first acceptable A record (then AAAA) becomes the connection target.
 * When the development switch is on and no public answer exists, a private answer is accepted so a
 * local Docker sshd can be used, and the target is marked `devOverride` for the audit trail.
 */
export async function resolveSshTarget(
  host: string,
  port: number,
  options: ResolveSshTargetOptions = {},
): Promise<SshTarget> {
  const allowPrivateHosts = options.allowPrivateHosts === true
  if (typeof host !== 'string' || !isValidHost(host.trim())) {
    throw new WebsshConnectionError('host_invalid', 'The SSH host is not a valid hostname or address')
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new WebsshConnectionError('host_invalid', 'The SSH port is out of range')
  }
  // SMTP is refused regardless of the development switch: it is the one port the platform bans outright.
  if (port === 25) throw new WebsshConnectionError('port_blocked', 'Port 25 is not allowed for outbound connections')

  const normalizedHost = host.trim().replace(/^\[|\]$/g, '').toLowerCase()
  if (isIpLiteralHost(normalizedHost)) {
    const family = addressFamily(normalizedHost)
    if (!family) throw new WebsshConnectionError('host_invalid', 'The SSH host is not a valid IP address')
    if (!literalAddressAllowed(normalizedHost, allowPrivateHosts)) {
      throw new WebsshConnectionError('host_blocked', 'The SSH host is a private, loopback or Cloudflare address')
    }
    return {
      host: normalizedHost,
      port,
      address: normalizedHost,
      family,
      devOverride: allowPrivateHosts && isBlockedTarget(normalizedHost),
    }
  }

  const lookup = options.lookup ?? ((name, type) => dohLookup(name, type, options.dohUrl))
  const [ipv4, ipv6] = await Promise.all([
    lookup(normalizedHost, 'A').catch(() => []),
    lookup(normalizedHost, 'AAAA').catch(() => []),
  ])
  const answers = [...ipv4, ...ipv6].filter((address) => addressFamily(address) !== null)
  if (!answers.length) throw new WebsshConnectionError('dns_failed', `No address record was found for ${normalizedHost}`)

  const publicAnswers = answers.filter((address) => literalAddressAllowed(address, false))
  const chosen = publicAnswers[0] ?? (allowPrivateHosts ? answers[0] : undefined)
  if (!chosen) {
    throw new WebsshConnectionError('no_public_address', 'The SSH host resolves only to blocked addresses')
  }
  return {
    host: normalizedHost,
    port,
    address: chosen,
    family: addressFamily(chosen) as 4 | 6,
    devOverride: allowPrivateHosts && !literalAddressAllowed(chosen, false),
  }
}

export interface ConnectSocketOptions {
  hostname: string
  port: number
}

export type ConnectImpl = (options: ConnectSocketOptions) => Socket

export interface OpenSshSocketOptions {
  /** Defaults to `WEBSSH_CONNECT_TIMEOUT_MS`. */
  timeoutMs?: number
}

/**
 * Open the raw TCP socket against the validated address.
 *
 * `connect` is imported lazily so unit tests can inject their own transport without loading the
 * Workers-only module. Workers resolves the TCP outcome on `socket.opened`, so that promise is
 * awaited here: an unreachable destination otherwise surfaces only as a read-loop error, where the
 * phase and the elapsed time are no longer available.
 */
export async function openSshSocket(
  target: SshTarget,
  connectImpl?: ConnectImpl,
  options: OpenSshSocketOptions = {},
): Promise<Socket> {
  const connect = connectImpl ?? (await import('cloudflare:sockets')).connect
  let socket: Socket
  try {
    socket = connect({ hostname: target.address, port: target.port })
  } catch (error) {
    throw new WebsshConnectionError('connect_failed', `Could not open a TCP connection to ${target.address}:${target.port}`, { cause: error })
  }

  const opened = (socket as unknown as { opened?: Promise<unknown> }).opened
  if (opened && typeof opened.then === 'function') {
    const timeoutMs = options.timeoutMs ?? WEBSSH_CONNECT_TIMEOUT_MS
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      await Promise.race([
        opened,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new WebsshConnectionError(
              'connect_failed',
              `TCP connection to ${target.address}:${target.port} timed out after ${timeoutMs} ms`,
            ))
          }, timeoutMs)
        }),
      ])
    } catch (error) {
      try {
        await socket.close()
      } catch {
        // The platform may already have torn the socket down with the failed open.
      }
      throw new WebsshConnectionError(
        'connect_failed',
        `Could not open a TCP connection to ${target.address}:${target.port}`,
        { cause: error },
      )
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  return socket
}

const PROXY_RESPONSE_MAX_BYTES = 16 * 1024
const SOCKS_AUTH_FIELD_MAX_BYTES = 255

class ProxyResponseReader {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>
  private readonly deadline: number
  private buffered = new Uint8Array(0)

  constructor(
    private readonly socket: Socket,
    private readonly timeoutMs: number,
    deadline = Date.now() + timeoutMs,
  ) {
    this.reader = socket.readable.getReader()
    this.deadline = deadline
  }

  private remainingTimeout(): number {
    const remaining = this.deadline - Date.now()
    if (remaining <= 0) throw proxyFailure('proxy_timeout', `The proxy handshake timed out after ${this.timeoutMs} ms`)
    return remaining
  }

  deadlineMs(): number {
    this.remainingTimeout()
    return this.deadline
  }

  private async nextChunk(): Promise<Uint8Array> {
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      const next = await Promise.race([
        this.reader.read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(proxyFailure('proxy_timeout', `The proxy handshake timed out after ${this.timeoutMs} ms`)), this.remainingTimeout())
        }),
      ])
      if (next.done) throw proxyFailure('proxy_protocol_error', 'The proxy closed before its handshake completed')
      return next.value
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  async read(length: number): Promise<Uint8Array> {
    while (this.buffered.length < length) {
      const value = await this.nextChunk()
      if (value.length > 0) {
        const merged = new Uint8Array(this.buffered.length + value.length)
        merged.set(this.buffered)
        merged.set(value, this.buffered.length)
        this.buffered = merged
      }
    }
    const out = this.buffered.slice(0, length)
    this.buffered = this.buffered.slice(length)
    return out
  }

  async readUntil(marker: Uint8Array): Promise<Uint8Array> {
    for (;;) {
      for (let index = 0; index <= this.buffered.length - marker.length; index += 1) {
        if (marker.every((byte, offset) => this.buffered[index + offset] === byte)) {
          const end = index + marker.length
          const out = this.buffered.slice(0, end)
          this.buffered = this.buffered.slice(end)
          return out
        }
      }
      if (this.buffered.length > PROXY_RESPONSE_MAX_BYTES) {
        throw proxyFailure('proxy_protocol_error', 'The proxy response headers are too large')
      }
      const value = await this.nextChunk()
      const merged = new Uint8Array(this.buffered.length + value.length)
      merged.set(this.buffered)
      merged.set(value, this.buffered.length)
      this.buffered = merged
      if (this.buffered.length > PROXY_RESPONSE_MAX_BYTES) {
        throw proxyFailure('proxy_protocol_error', 'The proxy response headers are too large')
      }
    }
  }

  transport(): SSHTransportSocket {
    const socket = this.socket
    const reader = this.reader
    const prefix = this.buffered
    const readable = new ReadableStream<Uint8Array>({
      start(streamController) {
        if (prefix.length > 0) streamController.enqueue(prefix)
      },
      async pull(streamController) {
        try {
          const next = await reader.read()
          if (next.done) {
            reader.releaseLock()
            streamController.close()
          } else streamController.enqueue(next.value)
        } catch (error) {
          reader.releaseLock()
          streamController.error(error)
        }
      },
      cancel() {
        void reader.cancel().catch(() => undefined)
      },
    })
    return { readable, writable: socket.writable, close: () => {
      void reader.cancel().catch(() => undefined)
      return socket.close()
    } }
  }
}

function proxyFailure(code: WebsshConnectionFailureCode, message: string): WebsshConnectionError {
  return new WebsshConnectionError(code, message, { phase: 'proxy' })
}

function encodeIpv6(address: string): Uint8Array {
  const value = ipv6ToBigInt(address)
  if (value === null) throw proxyFailure('proxy_protocol_error', 'The target IPv6 address is invalid')
  const out = new Uint8Array(16)
  for (let index = 0; index < 16; index += 1) out[index] = Number((value >> BigInt((15 - index) * 8)) & 0xffn)
  return out
}

function encodeSocksAddress(host: string): Uint8Array {
  const normalized = host.replace(/^\[|\]$/g, '')
  if (normalized.includes(':')) {
    const address = encodeIpv6(normalized)
    return new Uint8Array([4, ...address])
  }
  if (ipv4ToInt(normalized) !== null) {
    return new Uint8Array([1, ...normalized.split('.').map(Number)])
  }
  const name = utf8(normalized)
  if (name.length === 0 || name.length > 255) throw proxyFailure('proxy_protocol_error', 'The target hostname is invalid')
  return new Uint8Array([3, name.length, ...name])
}

function validateProxyCredentials(proxy: WebsshEgressProxyConfig, password: string | undefined): { username: Uint8Array; password: Uint8Array } | null {
  if (proxy.auth === 'none') return null
  if (!password || !proxy.username || /[\0\r\n]/.test(proxy.username)) {
    throw proxyFailure('proxy_auth_failed', 'The proxy password credential is unavailable')
  }
  const username = utf8(proxy.username)
  const secret = utf8(password)
  if (username.length > SOCKS_AUTH_FIELD_MAX_BYTES || secret.length > SOCKS_AUTH_FIELD_MAX_BYTES) {
    throw proxyFailure('proxy_auth_failed', 'The proxy username or password is too long')
  }
  return { username, password: secret }
}

async function writeProxy(socket: Socket, bytes: Uint8Array, deadline: number): Promise<void> {
  const writer = socket.writable.getWriter()
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    await Promise.race([
      writer.write(bytes),
      new Promise<never>((_, reject) => {
        const remaining = deadline - Date.now()
        if (remaining <= 0) reject(proxyFailure('proxy_timeout', 'The proxy handshake timed out'))
        else timer = setTimeout(() => reject(proxyFailure('proxy_timeout', 'The proxy handshake timed out')), remaining)
      }),
    ])
  } catch (error) {
    if (error instanceof WebsshConnectionError) throw error
    throw proxyFailure('proxy_protocol_error', `The proxy handshake write failed: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    if (timer) clearTimeout(timer)
    writer.releaseLock()
  }
}

async function negotiateSocks5(
  socket: Socket,
  targetHost: string,
  targetPort: number,
  proxy: WebsshEgressProxyConfig,
  password: string | undefined,
  timeoutMs: number,
): Promise<SSHTransportSocket> {
  const input = new ProxyResponseReader(socket, timeoutMs)
  const credentials = validateProxyCredentials(proxy, password)
  await writeProxy(socket, credentials
    ? new Uint8Array([5, 2, 0, 2])
    : new Uint8Array([5, 1, 0]), input.deadlineMs())
  const greeting = await input.read(2)
  if (greeting[0] !== 5 || greeting[1] !== (credentials ? 2 : 0)) {
    throw proxyFailure(credentials ? 'proxy_auth_failed' : 'proxy_rejected', 'The SOCKS5 proxy refused the requested authentication method')
  }
  if (credentials) {
    await writeProxy(socket, new Uint8Array([1, credentials.username.length, ...credentials.username, credentials.password.length, ...credentials.password]), input.deadlineMs())
    const auth = await input.read(2)
    if (auth[0] !== 1 || auth[1] !== 0) throw proxyFailure('proxy_auth_failed', 'SOCKS5 username/password authentication failed')
  }
  const port = new Uint8Array(2)
  new DataView(port.buffer).setUint16(0, targetPort)
  await writeProxy(socket, new Uint8Array([5, 1, 0, ...encodeSocksAddress(targetHost), ...port]), input.deadlineMs())
  const reply = await input.read(4)
  if (reply[0] !== 5 || reply[2] !== 0) throw proxyFailure('proxy_protocol_error', 'The SOCKS5 proxy returned a malformed response')
  if (reply[1] !== 0) throw proxyFailure('proxy_rejected', `The SOCKS5 proxy refused the target connection (code ${reply[1]})`)
  const addressType = reply[3]
  if (addressType === 1) await input.read(4)
  else if (addressType === 4) await input.read(16)
  else if (addressType === 3) {
    const length = (await input.read(1))[0]
    if (length === 0) throw proxyFailure('proxy_protocol_error', 'The SOCKS5 proxy returned an empty bound address')
    await input.read(length)
  } else throw proxyFailure('proxy_protocol_error', 'The SOCKS5 proxy returned an unsupported bound address type')
  await input.read(2)
  return input.transport()
}

async function negotiateHttpConnect(
  socket: Socket,
  targetHost: string,
  targetPort: number,
  proxy: WebsshEgressProxyConfig,
  password: string | undefined,
  timeoutMs: number,
): Promise<SSHTransportSocket> {
  const credentials = validateProxyCredentials(proxy, password)
  const authorityHost = targetHost.includes(':') && !targetHost.startsWith('[') ? `[${targetHost}]` : targetHost
  const authority = `${authorityHost}:${targetPort}`
  const headers = [
    `CONNECT ${authority} HTTP/1.1`,
    `Host: ${authority}`,
    'Proxy-Connection: Keep-Alive',
    ...(credentials ? [`Proxy-Authorization: Basic ${toBase64(utf8(`${proxy.username}:${password}`))}`] : []),
    '',
    '',
  ]
  const deadline = Date.now() + timeoutMs
  await writeProxy(socket, utf8(headers.join('\r\n')), deadline)
  const input = new ProxyResponseReader(socket, timeoutMs, deadline)
  const bytes = await input.readUntil(utf8('\r\n\r\n'))
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
  } catch (error) {
    throw proxyFailure('proxy_protocol_error', `The HTTP CONNECT proxy returned invalid UTF-8: ${error instanceof Error ? error.message : String(error)}`)
  }
  const lines = text.split('\r\n')
  const status = lines[0]
  if (!status || !/^HTTP\/1\.[01] 200(?: [^\r\n]*)?$/.test(status)) {
    const code = /^HTTP\/1\.[01] (\d{3})/.exec(status ?? '')?.[1]
    throw proxyFailure(code === '407' ? 'proxy_auth_failed' : 'proxy_rejected', `The HTTP CONNECT proxy rejected the tunnel${code ? ` (HTTP ${code})` : ''}`)
  }
  if (text.includes('\0') || /[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)
    || lines.slice(1).filter((line) => line.length > 0).some((line) => !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+:[^\r\n]*$/.test(line))) {
    throw proxyFailure('proxy_protocol_error', 'The HTTP CONNECT proxy returned malformed headers')
  }
  return input.transport()
}

export interface ProxyJumpConfig {
  config: SSHConnectionConfig
  onHostKey(info: SSHHostKeyInfo): Promise<boolean> | boolean
}

export type ProxyJumpSessionFactory = (
  socket: SSHTransportSocket,
  config: SSHConnectionConfig,
  sink: SSHSessionSink,
) => Pick<SSHSession, 'start' | 'openForward' | 'close'>

export interface OpenWebsshConnectionOptions {
  mode: WebsshEgressMode
  proxy?: WebsshEgressProxyConfig
  proxyAllowlist?: readonly string[]
  proxyPassword?: string
  jump?: ProxyJumpConfig
  allowPrivateHosts?: boolean
  dohUrl?: string
  lookup?: DohLookup
  connectImpl?: ConnectImpl
  jumpSessionFactory?: ProxyJumpSessionFactory
  timeoutMs?: number
}

export interface WebsshOpenedConnection {
  socket: SSHTransportSocket
  target: SshTarget | null
  via: string
}

async function openProxyJump(
  targetHost: string,
  targetPort: number,
  jump: ProxyJumpConfig,
  options: OpenWebsshConnectionOptions,
): Promise<SSHTransportSocket> {
  const target = await resolveSshTarget(jump.config.host, jump.config.port, {
    allowPrivateHosts: options.allowPrivateHosts,
    dohUrl: options.dohUrl,
    lookup: options.lookup,
  })
  const socket = await openSshSocket(target, options.connectImpl, { timeoutMs: options.timeoutMs })
  let session: Pick<SSHSession, 'start' | 'openForward' | 'close'> | null = null
  try {
    const ready = Promise.withResolvers<void>()
    const sink: SSHSessionSink = {
      status: () => undefined,
      output: () => undefined,
      hostKey: (info) => jump.onHostKey(info),
      ready: () => ready.resolve(),
      exit: () => undefined,
      closed: (_reason, error) => ready.reject(error ?? new Error('The ProxyJump SSH session closed before the tunnel opened')),
    }
    const createSession = options.jumpSessionFactory ?? ((jumpSocket, config, sink) => new SSHSession(jumpSocket, config, sink))
    session = createSession(socket as SSHTransportSocket, { ...jump.config, openShell: false }, sink)
    await session.start()
    let handshakeTimer: ReturnType<typeof setTimeout> | null = null
    try {
      await Promise.race([
        ready.promise,
        new Promise<never>((_, reject) => {
          const timeoutMs = jump.config.handshakeTimeoutMs ?? 20_000
          handshakeTimer = setTimeout(() => reject(new WebsshConnectionError('jump_failed', `The ProxyJump handshake timed out after ${timeoutMs} ms`, { phase: 'jump' })), timeoutMs)
        }),
      ])
    } finally {
      if (handshakeTimer) clearTimeout(handshakeTimer)
    }
    let channel: SSHDirectTCPIPChannel | null = null
    let streamController: ReadableStreamDefaultController<Uint8Array>
    let ended = false
    let closePromise: Promise<void> | null = null
    const readable = new ReadableStream<Uint8Array>({
      start(controller) { streamController = controller },
      cancel() { session?.close() },
    })
    channel = await session.openForward(targetHost, targetPort, {
      onData: (data) => { if (!ended) streamController.enqueue(data) },
      onEof: () => {
        if (ended) return
        ended = true
        streamController.close()
        session?.close()
      },
      onClose: () => {
        if (ended) return
        ended = true
        streamController.close()
        session?.close()
      },
    })
    const activeChannel = channel
    const activeSession = session
    const writable = new WritableStream<Uint8Array>({
      write(chunk) {
        if (ended) throw new Error('The ProxyJump channel is closed')
        return activeChannel.write(chunk)
      },
      abort() { activeSession.close() },
    })
    return {
      readable,
      writable,
      close: () => {
        if (closePromise) return closePromise
        ended = true
        closePromise = (async () => {
          try { await activeChannel.close() }
          finally { activeSession.close() }
        })()
        return closePromise
      },
    }
  } catch (error) {
    session?.close()
    if (error instanceof WebsshConnectionError) throw error
    const retryable = error instanceof Error && 'retryable' in error
      ? Boolean((error as { retryable?: unknown }).retryable)
      : true
    throw new WebsshConnectionError('jump_failed', `The ProxyJump tunnel failed: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
      phase: 'jump',
      retryable,
    })
  }
}

/** One outbound path for live sessions and probes. Relay failures never fall back to direct. */
export async function openWebsshConnection(
  host: string,
  port: number,
  options: OpenWebsshConnectionOptions,
): Promise<WebsshOpenedConnection> {
  if (options.mode === 'direct' || options.mode === 'jump') {
    const target = await resolveSshTarget(host, port, {
      allowPrivateHosts: options.allowPrivateHosts,
      dohUrl: options.dohUrl,
      lookup: options.lookup,
    })
    if (options.mode === 'jump') {
      if (!options.jump) throw new WebsshConnectionError('jump_failed', 'ProxyJump has no jump host configured', { phase: 'jump' })
      const socket = await openProxyJump(target.address, target.port, options.jump, options)
      return { socket, target, via: `${options.jump.config.host}:${options.jump.config.port}` }
    }
    const socket = await openSshSocket(target, options.connectImpl, { timeoutMs: options.timeoutMs })
    return { socket: socket as SSHTransportSocket, target, via: '' }
  }

  const proxy = options.proxy
  if (!proxy || !isValidHost(proxy.host.trim()) || !Number.isInteger(proxy.port) || proxy.port < 1 || proxy.port > 65535) {
    throw new WebsshConnectionError('host_invalid', 'The proxy host or port is invalid', { phase: 'proxy' })
  }
  if (!isValidHost(host.trim()) || !Number.isInteger(port) || port < 1 || port > 65535 || port === 25) {
    throw new WebsshConnectionError('host_invalid', 'The relayed SSH target is invalid', { phase: 'proxy' })
  }
  try {
    assertProxyAllowed(proxy, options.proxyAllowlist ?? [])
  } catch (error) {
    if (error instanceof WebsshProxyBlockedError) {
      throw new WebsshConnectionError('proxy_blocked', error.message, { phase: 'proxy', via: `${proxy.host}:${proxy.port}` })
    }
    throw error
  }
  // Proxies are always public endpoints, even when local sshd development overrides are enabled.
  const proxyTarget = await resolveSshTarget(proxy.host, proxy.port, {
    allowPrivateHosts: false,
    dohUrl: options.dohUrl,
    lookup: options.lookup,
  })
  const socket = await openSshSocket(proxyTarget, options.connectImpl, { timeoutMs: options.timeoutMs })
  const timeoutMs = options.timeoutMs ?? WEBSSH_CONNECT_TIMEOUT_MS
  try {
    const targetHost = host.trim().replace(/^\[|\]$/g, '')
    const transport = options.mode === 'socks5'
      ? await negotiateSocks5(socket, targetHost, port, proxy, options.proxyPassword, timeoutMs)
      : await negotiateHttpConnect(socket, targetHost, port, proxy, options.proxyPassword, timeoutMs)
    return { socket: transport, target: null, via: `${proxy.host}:${proxy.port}` }
  } catch (error) {
    await socket.close().catch(() => undefined)
    throw error
  }
}
