const MAX_REDIRECTS = 5
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

const BLOCKED_IPV4_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x00000000, 8], // 0.0.0.0/8 "this network"
  [0x0a000000, 8], // 10.0.0.0/8 private
  [0x64400000, 10], // 100.64.0.0/10 carrier-grade NAT
  [0x7f000000, 8], // 127.0.0.0/8 loopback
  [0xa9fe0000, 16], // 169.254.0.0/16 link-local / cloud metadata
  [0xac100000, 12], // 172.16.0.0/12 private
  [0xc0000000, 24], // 192.0.0.0/24 IETF protocol assignments
  [0xc0000200, 24], // 192.0.2.0/24 documentation
  [0xc0586300, 24], // 192.88.99.0/24 deprecated 6to4 relay
  [0xc0a80000, 16], // 192.168.0.0/16 private
  [0xc6120000, 15], // 198.18.0.0/15 benchmarking
  [0xc6336400, 24], // 198.51.100.0/24 documentation
  [0xcb007100, 24], // 203.0.113.0/24 documentation
  [0xe0000000, 4], // 224.0.0.0/4 multicast
  [0xf0000000, 4], // 240.0.0.0/4 reserved / limited broadcast
]

function parseIpv4(host: string): number | null {
  const parts = host.split('.')
  if (parts.length !== 4) return null
  let value = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const octet = Number(part)
    if (octet > 255) return null
    value = ((value << 8) | octet) >>> 0
  }
  return value
}

function isBlockedIpv4(value: number): boolean {
  return BLOCKED_IPV4_RANGES.some(([base, prefix]) => {
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0
    return (value & mask) >>> 0 === base
  })
}

function parseIpv6(input: string): number[] | null {
  let host = input
  const zoneIndex = host.indexOf('%')
  if (zoneIndex >= 0) host = host.slice(0, zoneIndex)

  const embeddedV4 = host.match(/(\d+\.\d+\.\d+\.\d+)$/)
  if (embeddedV4) {
    const value = parseIpv4(embeddedV4[1])
    if (value === null) return null
    const prefix = host.slice(0, host.length - embeddedV4[1].length)
    host = `${prefix}${((value >>> 16) & 0xffff).toString(16)}:${(value & 0xffff).toString(16)}`
  }

  const halves = host.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  let groups: string[]
  if (halves.length === 2) {
    const omitted = 8 - left.length - right.length
    if (omitted < 1) return null
    groups = [...left, ...Array<string>(omitted).fill('0'), ...right]
  } else {
    groups = left
  }
  if (groups.length !== 8) return null
  const values: number[] = []
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null
    values.push(Number.parseInt(group, 16))
  }
  return values
}

function ipv4FromGroups(high: number, low: number): number {
  return ((high << 16) | low) >>> 0
}

function isBlockedIpv6(groups: number[]): boolean {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups
  const firstSixZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0
  if (firstSixZero) {
    // ::, ::1, and deprecated IPv4-compatible addresses (::a.b.c.d).
    return g6 === 0 || g6 === 1 || isBlockedIpv4(ipv4FromGroups(g6, g7))
  }
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isBlockedIpv4(ipv4FromGroups(g6, g7))
  }
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isBlockedIpv4(ipv4FromGroups(g6, g7))
  }
  if (g0 === 0x2002) {
    return isBlockedIpv4(ipv4FromGroups(g1, g2))
  }
  if (g0 === 0x2001 && g1 === 0x0000) return true // Teredo
  if (g0 === 0x2001 && g1 === 0x0db8) return true // documentation
  if ((g0 & 0xfe00) === 0xfc00) return true // unique local fc00::/7
  if ((g0 & 0xffc0) === 0xfe80) return true // link-local fe80::/10
  if ((g0 & 0xffc0) === 0xfec0) return true // deprecated site-local fec0::/10
  if ((g0 & 0xff00) === 0xff00) return true // multicast ff00::/8
  return false
}

export function isPrivateHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (host.endsWith('.local') || host.endsWith('.internal')) return true
  if (host.includes(':')) {
    const groups = parseIpv6(host)
    return groups === null || isBlockedIpv6(groups)
  }
  const ipv4 = parseIpv4(host)
  if (ipv4 !== null) return isBlockedIpv4(ipv4)
  return false
}

export function assertSafeOutboundUrl(value: string | URL, label = 'upstream'): URL {
  const url = typeof value === 'string' ? new URL(value) : value
  if (url.protocol !== 'https:') throw new Error(`${label} must use https`)
  if (url.username || url.password) throw new Error(`${label} must not include credentials`)
  if (isPrivateHostname(url.hostname)) throw new Error(`${label} must use a public host`)
  return url
}

function isSensitiveHeader(name: string): boolean {
  const lower = name.toLowerCase()
  return (
    lower === 'authorization' ||
    lower === 'proxy-authorization' ||
    lower === 'cookie' ||
    lower === 'x-api-key' ||
    lower === 'api-key' ||
    lower === 'x-auth-token' ||
    lower === 'x-amz-security-token' ||
    /^x-.*(?:key|token|secret|credential).*$/.test(lower)
  )
}

export function headersForRedirect(source: URL, target: URL, headers: Headers): Headers {
  const next = new Headers(headers)
  if (source.origin !== target.origin) {
    for (const name of [...next.keys()]) {
      if (isSensitiveHeader(name)) next.delete(name)
    }
  }
  return next
}

function methodForRedirect(status: number, method: string): string {
  if (status === 303 && method !== 'HEAD') return 'GET'
  if ((status === 301 || status === 302) && method === 'POST') return 'GET'
  return method
}

async function cancelRedirectBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel()
  } catch (error) {
    console.warn(
      '[xget] Failed to cancel redirect response body:',
      error instanceof Error ? error.name : 'unknown error',
    )
  }
}

export async function fetchWithSafeRedirects(url: URL, init: RequestInit = {}): Promise<Response> {
  let currentUrl = assertSafeOutboundUrl(url)
  let currentInit: RequestInit = { ...init, redirect: 'manual' }

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const response = await fetch(currentUrl, currentInit)
    if (!REDIRECT_STATUSES.has(response.status)) return response

    const location = response.headers.get('Location')
    if (!location) return response
    await cancelRedirectBody(response)

    if (redirects === MAX_REDIRECTS) throw new Error('too many upstream redirects')

    let nextUrl: URL
    try {
      nextUrl = new URL(location, currentUrl)
    } catch {
      throw new Error('invalid upstream redirect target')
    }
    assertSafeOutboundUrl(nextUrl, 'upstream redirect')

    const method = methodForRedirect(response.status, currentInit.method?.toUpperCase() ?? 'GET')
    if (
      currentInit.body instanceof ReadableStream &&
      (response.status === 307 || response.status === 308)
    ) {
      throw new Error('cannot replay a streamed request body across a redirect')
    }
    const headers = headersForRedirect(currentUrl, nextUrl, new Headers(currentInit.headers))
    if (method !== currentInit.method?.toUpperCase()) {
      headers.delete('Content-Length')
      headers.delete('Content-Type')
    }

    currentInit = {
      ...currentInit,
      method,
      headers,
      body: method === 'GET' || method === 'HEAD' ? null : currentInit.body,
    }
    currentUrl = nextUrl
  }

  throw new Error('too many upstream redirects')
}