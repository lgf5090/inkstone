/**
 * Shared SSRF and transport guard for outbound music requests.
 *
 * Literal/suffix checks (`isBlockedTarget`) run before the DNS verdict (`resolvePublicHost`), which
 * resolves A and AAAA records and refuses any non-public answer. HTTPS is required by default: only
 * exact origins in the server-configured allowlist may use HTTP or resolve to private networks, and
 * link-local metadata addresses stay refused even for allowlisted origins.
 */
import { isBlockedTarget } from '@shared/ai-proxy-guard'
import { resolvePublicHost } from '../lib/host-guard'

export interface MusicOutboundOptions {
  /** Comma-separated exact origins allowed to use HTTP and private IPs, as configured by the server. */
  allowedOrigins?: string
}

function normalizeAllowedOrigins(raw?: string): Set<string> {
  const origins = new Set<string>()
  for (const entry of (raw ?? '').split(',')) {
    const trimmed = entry.trim()
    if (!trimmed) continue
    try {
      const parsed = new URL(trimmed)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') origins.add(parsed.origin)
    } catch {
      // Ignore malformed allowlist entries; they simply grant no exception.
    }
  }
  return origins
}

function isLinkLocalTarget(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return host === '169.254.169.254'
    || host.startsWith('169.254.')
    || host === 'metadata.google.internal'
    || host.startsWith('fe80')
}

/**
 * Validate an outbound URL and resolve its host before any network request is issued.
 * Returns a fresh URL object on success; throws an English-message `Error` on refusal.
 */
export async function assertMusicOutboundTarget(
  raw: string | URL,
  options: MusicOutboundOptions = {},
): Promise<URL> {
  let url: URL
  try {
    url = new URL(raw instanceof URL ? raw.toString() : raw)
  } catch {
    throw new Error('Outbound target is not a valid URL')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Outbound target must use HTTP or HTTPS')
  }
  if (url.username || url.password) {
    throw new Error('Outbound target must not carry username or password')
  }
  const allowlisted = normalizeAllowedOrigins(options.allowedOrigins).has(url.origin)
  if (url.protocol !== 'https:' && !allowlisted) {
    throw new Error('Outbound target must use HTTPS')
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase()
  if (!hostname) throw new Error('Outbound target host is missing')
  if (allowlisted) {
    if (isLinkLocalTarget(hostname)) throw new Error('Outbound link-local target is blocked')
    return url
  }
  if (isBlockedTarget(hostname)) throw new Error('Outbound target host is blocked')
  const verdict = await resolvePublicHost(hostname)
  if (verdict !== 'ok') throw new Error('Outbound target host is not publicly reachable')
  return url
}

/**
 * Remove Subsonic `u`, `t`, `s` credentials from a cross-origin redirect target. Official CDN signed
 * query strings do not carry this trio and are left untouched.
 */
export function stripSubsonicRedirectAuth(url: URL): void {
  if (url.searchParams.has('u') && url.searchParams.has('t') && url.searchParams.has('s')) {
    url.searchParams.delete('u')
    url.searchParams.delete('t')
    url.searchParams.delete('s')
  }
}
