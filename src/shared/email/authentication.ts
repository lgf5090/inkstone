export interface EmailAuthenticationStatus {
  spf?: string
  dkim?: string
  dmarc?: string
}

export function emailAuthenticationStatus(headers: readonly { key: string, value: string }[]): EmailAuthenticationStatus {
  const value = headers
    .filter((header) => header.key.toLowerCase() === 'authentication-results')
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
  if (status.spf === 'fail' || status.dkim === 'fail') return 'authentication'
  return null
}
