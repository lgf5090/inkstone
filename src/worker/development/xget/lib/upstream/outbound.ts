const MAX_REDIRECTS = 5
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const PRIVATE_IPV4 = /^(?:10\.|127\.|0\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/

function isPrivateHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || host === '::') return true
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) && PRIVATE_IPV4.test(host)) return true
  if (host.includes(':')) {
    if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) return true
    if (host.startsWith('::ffff:')) {
      const ipv4 = host.slice('::ffff:'.length)
      return /^\d+\.\d+\.\d+\.\d+$/.test(ipv4) && PRIVATE_IPV4.test(ipv4)
    }
  }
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
