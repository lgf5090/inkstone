import { isBlockedTarget, isIpLiteralHost } from '@shared/ai-proxy-guard'

export const REMOTE_URL_MAX_LENGTH = 8192
const DOH_URL = 'https://cloudflare-dns.com/dns-query'
const DOH_TIMEOUT_MS = 2500

export type PublicAddressLookup = (hostname: string, type: 'A' | 'AAAA') => Promise<string[]>

function stripHostBrackets(hostname: string): string {
  return hostname.trim().replace(/^\[|\]$/g, '')
}

export function isPublicRemoteHost(hostname: string): boolean {
  const host = stripHostBrackets(hostname).toLowerCase().replace(/\.$/, '')
  if (!host || !host.includes('.') || host.includes(':') || hostname.trim().startsWith('[')) return false
  if (isIpLiteralHost(host) || isBlockedTarget(host)) return false
  return true
}

export function publicRemoteHttpsUrl(value: string | URL): URL | null {
  const raw = value instanceof URL ? value.href : value
  if (!raw || raw.length > REMOTE_URL_MAX_LENGTH || /[\u0000-\u001f\u007f]/.test(raw)) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
  if (!isPublicRemoteHost(url.hostname)) return null
  return url
}

async function dohLookup(hostname: string, type: 'A' | 'AAAA'): Promise<string[]> {
  const url = new URL(DOH_URL)
  url.searchParams.set('name', hostname)
  url.searchParams.set('type', type)
  const response = await fetch(url.toString(), {
    headers: { Accept: 'application/dns-json' },
    signal: AbortSignal.timeout(DOH_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`DoH lookup answered HTTP ${response.status}`)
  const body = await response.json() as { Answer?: Array<{ type?: unknown; data?: unknown }> }
  const expectedType = type === 'A' ? 1 : 28
  return (body.Answer ?? [])
    .filter((answer) => answer.type === expectedType && typeof answer.data === 'string')
    .map((answer) => (answer.data as string).trim())
}

function isPublicResolvedAddress(address: string): boolean {
  const normalized = stripHostBrackets(address)
  return isIpLiteralHost(normalized) && !isBlockedTarget(normalized)
}

export async function resolvePublicRemoteUrl(
  value: string | URL,
  lookup: PublicAddressLookup = dohLookup,
): Promise<URL | null> {
  const url = publicRemoteHttpsUrl(value)
  if (!url) return null
  const hostname = stripHostBrackets(url.hostname)
  let answers: string[]
  try {
    const [ipv4, ipv6] = await Promise.all([lookup(hostname, 'A'), lookup(hostname, 'AAAA')])
    answers = [...ipv4, ...ipv6]
  } catch {
    return null
  }
  if (answers.length === 0 || answers.some((address) => !isPublicResolvedAddress(address))) return null
  return url
}