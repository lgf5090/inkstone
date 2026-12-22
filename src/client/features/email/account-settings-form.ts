import type { EmailAccount, EmailInboxSettings, EmailSignature } from '@shared/email/model'
import { normalizeEmailInbox, normalizeEmailSignatures, normalizeEmailVacation } from '@shared/email/model'
import { t } from '../../lib/i18n'

export function mcpEndpoint(): string {
  if (typeof window === 'undefined') return '/mcp'
  return new URL('/mcp', window.location.origin).toString()
}

const VACATION_INPUT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/

function vacationInputValue(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (part: number): string => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function vacationInputTimestamp(value: string): number | null {
  const text = value.trim()
  if (!VACATION_INPUT_RE.test(text)) return null
  const time = Date.parse(text)
  return Number.isFinite(time) ? time : null
}

export function serializeSettingsDraft(value: {
  displayName: string
  replyTo: string
  signatures: EmailSignature[]
  defaultSignatureId: string | null
  agentPrompt: string
  autoDraft: boolean
  focusedInbox: boolean
  vacationEnabled: boolean
  vacationStart: string
  vacationEnd: string
  vacationSubject: string
  vacationBody: string
  inbox: EmailInboxSettings
}): string {
  return JSON.stringify(value)
}

export interface AccountSettingsFormState {
  displayName: string
  replyTo: string
  signatures: EmailSignature[]
  defaultSignatureId: string | null
  agentPrompt: string
  autoDraft: boolean
  focusedInbox: boolean
  inbox: EmailInboxSettings
  vacationEnabled: boolean
  vacationStart: string
  vacationEnd: string
  vacationSubject: string
  vacationBody: string
}

export function readAccountSettingsForm(account: EmailAccount): AccountSettingsFormState {
  const normalized = normalizeEmailSignatures(account.settings)
  const vacation = normalizeEmailVacation(account.settings)
  return {
    displayName: account.displayName,
    replyTo: account.settings.replyTo ?? '',
    signatures: normalized.signatures.map((signature) => ({
      ...signature,
      name: signature.name || t('email.signatures.untitled'),
    })),
    defaultSignatureId: normalized.defaultId,
    agentPrompt: account.settings.agentSystemPrompt ?? '',
    autoDraft: account.settings.autoDraft ?? true,
    focusedInbox: account.settings.focusedInbox !== false,
    inbox: normalizeEmailInbox(account.settings),
    vacationEnabled: vacation.enabled,
    vacationStart: vacationInputValue(vacation.start),
    vacationEnd: vacationInputValue(vacation.end),
    vacationSubject: vacation.subject,
    vacationBody: vacation.body,
  }
}