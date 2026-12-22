export interface EmailAuthenticationStatus {
  spf?: string
  dkim?: string
  dmarc?: string
}

export const EMAIL_TRUSTED_AUTH_HEADER = 'x-inkstone-authentication-results'

const UNTRUSTED_AUTH_HEADERS = new Set([
  'authentication-results',
  'received-spf',
  'arc-authentication-results',
])

const INTERNAL_HEADER_PREFIX = 'x-inkstone-'

export function isUntrustedAuthHeader(key: string): boolean {
  const normalized = key.trim().toLowerCase()
  return UNTRUSTED_AUTH_HEADERS.has(normalized) || normalized.startsWith(INTERNAL_HEADER_PREFIX)
}

export function stripUntrustedAuthHeaders<T extends { key: string }>(headers: readonly T[]): T[] {
  return headers.filter((header) => !isUntrustedAuthHeader(header.key))
}

export function sanitizeStoredRawHeaders(raw: string | null | undefined): string | null {
  if (!raw) return raw ?? null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return null
    const headers = parsed.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return []
      const row = entry as Record<string, unknown>
      const key = typeof row.key === 'string' ? row.key : typeof row.name === 'string' ? row.name : ''
      if (!key || isUntrustedAuthHeader(key)) return []
      return [{ key, value: String(row.value ?? '') }]
    })
    return JSON.stringify(headers)
  } catch {
    return null
  }
}

export function emailAuthenticationStatus(headers: readonly { key: string, value: string }[]): EmailAuthenticationStatus {
  const value = headers
    .filter((header) => header.key.toLowerCase() === EMAIL_TRUSTED_AUTH_HEADER)
    .map((header) => header.value)
    .join(';')
  const status: EmailAuthenticationStatus = {}
  for (const match of value.matchAll(/\b(spf|dkim|dmarc)\s*=\s*([a-z0-9-]+)/gi)) {
    const mechanism = match[1]!.toLowerCase() as keyof EmailAuthenticationStatus
    status[mechanism] = match[2]!.toLowerCase()
  }
  return status
}

const ANGLE_ADDRESS_RE = /^\s*(.*)\s*<([^<>]+)>\s*$/
const QUOTED_NAME_RE = /^"([\s\S]*)"$/
const ADDRESS_IN_TEXT_RE = /[^\s,;<>"@]+@[^\s,;<>"]+/g
const TRAILING_PUNCTUATION_RE = /[.,;:!?)\]}>]+$/

/**
 * The address a `From` display name claims while the message came from another one.
 *
 * A name such as `"Billing <billing@paypa1.com>" <notice@paypal.com>` is the cheapest spoof there
 * is; the reader marks it instead of hiding the message.
 */
export function emailSenderNameMismatch(sender: string): string | null {
  const raw = (sender ?? '').trim()
  const angle = ANGLE_ADDRESS_RE.exec(raw)
  if (!angle) return null
  const name = (angle[1] ?? '').trim().replace(QUOTED_NAME_RE, '$1').trim()
  const address = (angle[2] ?? '').trim().toLowerCase()
  if (!name || !address.includes('@')) return null
  for (const match of name.matchAll(ADDRESS_IN_TEXT_RE)) {
    const claimed = match[0].replace(TRAILING_PUNCTUATION_RE, '').toLowerCase()
    if (claimed && claimed !== address) return claimed
  }
  return null
}

export type EmailSenderRisk = 'display-name' | 'authentication'

/** Why a message header deserves care in the reader, or null when nothing stands out. */
export function emailSenderRisk(status: EmailAuthenticationStatus, sender: string): EmailSenderRisk | null {
  if (emailSenderNameMismatch(sender)) return 'display-name'
  if (status.spf === 'fail' || status.dkim === 'fail' || status.dmarc === 'fail') return 'authentication'
  return null
}
