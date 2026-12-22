import {
  formatEmailAddress,
  isValidEmailAddress,
  isValidEmailDisplayName,
  isValidEmailHeaderText,
  parseEmailAddressList,
} from './format'

export const EMAIL_DEPLOYMENT_DOMAINS_MAX = 10
export const EMAIL_RESEND_FROM_MAX_CHARS = 320
export const EMAIL_RESEND_KEY_MAX_CHARS = 4096

export type EmailSendingProvider = 'cloudflare' | 'resend'

export interface EmailDeploymentSettings {
  domains: string[]
  provider: EmailSendingProvider
  resendFrom: string
  hasResendKey: boolean
  resendKeyHint: string
  envDomains: string[]
  cloudflareSending: boolean
  attachmentsAvailable: boolean
  updatedAt: string | null
}

export interface EmailDeploymentPatch {
  domains?: string[]
  provider?: EmailSendingProvider
  resendFrom?: string
  resendApiKey?: string | null
}

export function normalizeDeploymentDomain(value: string): string {
  return value.trim().toLowerCase().replace(/\.$/, '')
}

export function normalizeDeploymentDomains(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    const domain = normalizeDeploymentDomain(entry)
    if (!domain || out.includes(domain)) continue
    out.push(domain)
  }
  return out.slice(0, EMAIL_DEPLOYMENT_DOMAINS_MAX)
}

export function isValidDeploymentDomain(value: string): boolean {
  const domain = normalizeDeploymentDomain(value)
  if (domain.length < 1 || domain.length > 253) return false
  return /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)
}

export function isValidResendFrom(value: string): boolean {
  const text = value.trim()
  if (!text || text.length > EMAIL_RESEND_FROM_MAX_CHARS) return false
  if (!isValidEmailHeaderText(text)) return false
  if ((/[<>]/.test(text)) && !/^[^<>]*<[^<>]+>$/.test(text)) return false
  const parsed = parseEmailAddressList(text)
  if (parsed.length !== 1) return false
  const entry = parsed[0]!
  if (!isValidEmailAddress(entry.address)) return false
  if (entry.name && !isValidEmailDisplayName(entry.name)) return false
  // Normalizing through the same formatter used for outbound headers catches quotes that would need
  // escaping differently than the stored value.
  return Boolean(formatEmailAddress(entry.name, entry.address))
}

export function isValidReplyTo(value: string): boolean {
  const text = value.trim()
  return text === '' || isValidEmailAddress(text)
}
