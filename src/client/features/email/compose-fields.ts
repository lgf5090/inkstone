import type { EmailAccount, EmailMessage, EmailSignature } from '@shared/email/model'
import { normalizeEmailSignatures } from '@shared/email/model'
import { buildEmailQuoteMarkdown, formatEmailQuotedDate, parseEmailAddresses, parseEmailAddressList, splitEmailList, stripEmailHtmlToText } from '@shared/email/format'
import { t } from '../../lib/i18n'
import { ApiError } from './compose-service'
import type { EmailComposeMode } from './email-address'

export interface ComposeAttachment {
  id: string
  filename: string
  mime: string
  size: number
  contentId?: string | null
  disposition?: string | null
  /** Server-side immutable version token (`createdAt`) used to detect stale attachment sets. */
  version?: string
}

/** The other device's copy of this draft, as a save refused it. */
export interface DraftConflict {
  subject: string
  recipient: string
  cc: string | null
  bcc: string | null
  body: string
  bodySource: string | null
  updatedAt: number
  attachments: ComposeAttachment[]
}

export interface ComposedSignature {
  id: string | null
  block: string
}

export type SchedulePreset = 'hour' | 'tomorrow' | 'week'

export const AUTO_SAVE_DELAY_MS = 1600
export const AUTO_SAVE_RETRY_BASE_MS = 2000
export const AUTO_SAVE_RETRY_MAX_MS = 30000
export const UNDO_TICK_MS = 1000
export const INLINE_IMAGE_ACCEPT = 'image/png,image/jpeg,image/gif,image/webp'
export const INLINE_IMAGE_TYPES = new Set(INLINE_IMAGE_ACCEPT.split(','))

const HOUR_MS = 60 * 60 * 1000
const SCHEDULE_HOUR = 8

const NO_SIGNATURE: ComposedSignature = { id: null, block: '' }

export function isOfflineFailure(reason: unknown): boolean {
  return reason instanceof ApiError && reason.isOffline || reason instanceof TypeError
}

/** A failed draft save worth retrying without the reader changing anything first. */
export function isRetryableSaveFailure(reason: unknown): boolean {
  return reason instanceof ApiError && (reason.status >= 500 || reason.status === 429)
}

/** A drag carrying files, as opposed to a dragged message row or a text selection. */
export function hasDroppedFiles(event: { dataTransfer: DataTransfer | null }): boolean {
  return event.dataTransfer?.types.includes('Files') === true
}

export function inlineImageAlt(filename: string): string {
  return filename.replace(/[\r\n\\[\]]/g, ' ').trim() || t('email.compose.insert_image')
}

export function scheduledTime(preset: SchedulePreset, now = new Date()): Date {
  if (preset === 'hour') return new Date(now.getTime() + HOUR_MS)
  const next = new Date(now)
  next.setDate(next.getDate() + (preset === 'tomorrow' ? 1 : 7))
  next.setHours(SCHEDULE_HOUR, 0, 0, 0)
  return next
}

export function localDateTimeValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function signatureBlock(signature: EmailSignature | null): string {
  if (!signature || signature.enabled === false || !signature.text.trim()) return ''
  return `\n\n--\n${signature.text.trim()}`
}

export function signatureName(signature: EmailSignature): string {
  return signature.name.trim() || t('email.signatures.untitled')
}

export function initialSignature(account: EmailAccount): ComposedSignature {
  const { signatures, defaultId } = normalizeEmailSignatures(account.settings)
  const selected = signatures.find((signature) => signature.id === defaultId && signature.enabled !== false && signature.text.trim())
    ?? signatures.find((signature) => signature.enabled !== false && signature.text.trim())
    ?? null
  return selected ? { id: selected.id, block: signatureBlock(selected) } : NO_SIGNATURE
}

export function insertSignatureBlock(body: string, block: string): string {
  const match = /\n\n(?:> On [^\n]*wrote:|---------- Forwarded message ----------)/.exec(body)
  if (!match) {
    if (!body.trim()) return block.trimStart()
    return `${body}${body.endsWith('\n') ? '\n' : '\n\n'}${block.trim()}`
  }
  const before = body.slice(0, match.index)
  const quote = body.slice(match.index + 2)
  return before ? `${before}${block}\n\n${quote}` : `${block.trimStart()}\n\n${quote}`
}

export function recipientAddresses(value: string): string {
  return parseEmailAddresses(value).join(', ')
}

function recipientIdentity(value: string): string {
  const parsed = parseEmailAddressList(value)[0]
  return (parsed?.address || value).trim().toLowerCase()
}

function replyAllRecipients(original: EmailMessage, self: string): { to: string; cc: string } {
  const selfAddress = self.toLowerCase()
  const to: string[] = []
  const seen = new Set<string>()
  const push = (address: string) => {
    const normalized = recipientIdentity(address)
    if (!normalized || normalized === selfAddress || seen.has(normalized)) return
    seen.add(normalized)
    to.push(address.trim())
  }
  push(original.sender)
  for (const address of splitEmailList(original.recipient)) push(address)
  const cc: string[] = []
  for (const address of splitEmailList(original.cc)) {
    const normalized = recipientIdentity(address)
    if (!normalized || normalized === selfAddress || seen.has(normalized)) continue
    seen.add(normalized)
    cc.push(address.trim())
  }
  return { to: to.join(', '), cc: cc.join(', ') }
}

export interface ComposeFields {
  to: string
  cc: string
  bcc: string
  subject: string
  body: string
}

export function initialFields(account: EmailAccount, mode: EmailComposeMode, original: EmailMessage | null): {
  to: string
  cc: string
  bcc: string
  subject: string
  body: string
  showCc: boolean
  signature: ComposedSignature
} {
  const selected = initialSignature(account)
  const signature = selected.block
  if (!original || mode === 'new') {
    return { to: '', cc: '', bcc: '', subject: '', body: signature.trimStart(), showCc: false, signature: selected }
  }
  const quote = buildEmailQuoteMarkdown(original.date, original.sender, original.body)
  if (mode === 'forward') {
    const forwarded = `\n\n---------- Forwarded message ----------\nFrom: ${original.sender}\nDate: ${formatEmailQuotedDate(original.date)}\nSubject: ${original.subject}\n\n${stripEmailHtmlToText(original.body)}`
    return { to: '', cc: '', bcc: '', subject: original.subject.startsWith('Fwd:') ? original.subject : `Fwd: ${original.subject}`, body: `${signature}${forwarded}`.trimStart(), showCc: false, signature: selected }
  }
  const subject = original.subject.startsWith('Re:') ? original.subject : `Re: ${original.subject}`
  const body = `${signature}${quote}`.trimStart()
  if (mode === 'reply-all') {
    const recipients = replyAllRecipients(original, account.address)
    return { to: recipients.to, cc: recipients.cc, bcc: '', subject, body, showCc: Boolean(recipients.cc), signature: selected }
  }
  return { to: original.sender, cc: '', bcc: '', subject, body, showCc: false, signature: selected }
}
