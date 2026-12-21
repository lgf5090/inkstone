import type { CloudflareAuth } from './cf-api'
import { cfFetch } from './cf-api'
import { ApiError } from '../lib/errors'
import { ACCOUNT_ID, EMAIL, networkAccountPath, networkZonePath, asArray, asRecord, requiredText, textOf } from './network-shared'

export interface EmailRoutingSettings {
  enabled: boolean
  status: string
  name: string
}

export interface EmailRoutingMatcher {
  type: string
  field: string
  value: string
}

export interface EmailRoutingAction {
  type: string
  value: string[]
}

export interface EmailRoutingRule {
  id: string
  name: string
  enabled: boolean
  priority: number | null
  matchers: EmailRoutingMatcher[]
  actions: EmailRoutingAction[]
}

export interface EmailDestinationAddress {
  id: string
  email: string
  verified: boolean
  created: string
}

export function toEmailRoutingSettings(value: unknown): EmailRoutingSettings {
  const row = asRecord(value)
  return { enabled: row.enabled === true, status: textOf(row.status), name: textOf(row.name) }
}

export function toEmailRoutingRule(value: unknown): EmailRoutingRule | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  if (!id) return null
  return {
    id,
    name: textOf(row.name),
    enabled: row.enabled !== false,
    priority: typeof row.priority === 'number' ? row.priority : null,
    matchers: asArray(row.matchers).map((item) => {
      const matcher = asRecord(item)
      return { type: textOf(matcher.type), field: textOf(matcher.field), value: textOf(matcher.value) }
    }),
    actions: asArray(row.actions).map((item) => {
      const action = asRecord(item)
      return { type: textOf(action.type), value: asArray(action.value).filter((v): v is string => typeof v === 'string') }
    }),
  }
}

export function toEmailDestination(value: unknown): EmailDestinationAddress | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  const email = textOf(row.email)
  if (!id || !email) return null
  return { id, email, verified: Boolean(textOf(row.verified)), created: textOf(row.created) }
}

export interface CreateEmailRuleInput {
  name: string
  recipient: string
  action: 'drop' | 'forward'
  destination?: string
}

export async function createEmailRoutingRule(
  auth: CloudflareAuth,
  zoneId: string,
  input: CreateEmailRuleInput,
): Promise<EmailRoutingRule> {
  const recipient = requiredText(input.recipient, 'Recipient address', 90)
  if (!EMAIL.test(recipient)) throw ApiError.badRequest('A recipient must be an email address')
  if (input.action !== 'drop' && input.action !== 'forward') throw ApiError.badRequest('Unsupported email action')
  let destination = ''
  if (input.action === 'forward') {
    destination = requiredText(input.destination, 'Destination address', 90)
    if (!EMAIL.test(destination)) throw ApiError.badRequest('A destination must be an email address')
  }
  const name = input.name.trim().slice(0, 256)
  const body = await cfFetch<{ result?: unknown }>(auth, networkZonePath(zoneId, 'email/routing/rules'), {
    method: 'POST',
    body: {
      ...(name ? { name } : {}),
      enabled: true,
      priority: 0,
      matchers: [{ type: 'literal', field: 'to', value: recipient }],
      actions: input.action === 'forward'
        ? [{ type: 'forward', value: [destination] }]
        : [{ type: 'drop' }],
      source: 'api',
    },
  })
  const rule = toEmailRoutingRule(body.result)
  if (!rule) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare created a rule without answering with it')
  return rule
}

export async function deleteEmailRoutingRule(
  auth: CloudflareAuth,
  zoneId: string,
  ruleId: string,
): Promise<void> {
  if (!ACCOUNT_ID.test(ruleId)) throw ApiError.badRequest('Invalid rule id')
  await cfFetch(auth, networkZonePath(zoneId, `email/routing/rules/${encodeURIComponent(ruleId)}`), {
    method: 'DELETE',
  })
}

export async function createEmailDestination(
  auth: CloudflareAuth,
  cfAccountId: string,
  email: string,
): Promise<EmailDestinationAddress> {
  const address = requiredText(email, 'Destination email', 90)
  if (!EMAIL.test(address)) throw ApiError.badRequest('A destination must be an email address')
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    networkAccountPath(cfAccountId, 'email/routing/addresses'),
    { method: 'POST', body: { email: address } },
  )
  const destination = toEmailDestination(body.result)
  if (!destination) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare created an address without answering with it')
  return destination
}

/** Enable adds and locks MX/SPF records; disable removes the extra MX records Cloudflare added. */
export async function setEmailRoutingEnabled(
  auth: CloudflareAuth,
  zoneId: string,
  enabled: boolean,
): Promise<EmailRoutingSettings> {
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    networkZonePath(zoneId, `email/routing/${enabled ? 'enable' : 'disable'}`),
    { method: 'POST', body: {} },
  )
  if (body.result) return toEmailRoutingSettings(body.result)
  const settings = await cfFetch<{ result?: unknown }>(auth, networkZonePath(zoneId, 'email/routing'))
  return toEmailRoutingSettings(settings.result)
}

export async function deleteEmailDestination(
  auth: CloudflareAuth,
  cfAccountId: string,
  addressId: string,
): Promise<void> {
  if (!ACCOUNT_ID.test(addressId)) throw ApiError.badRequest('Invalid address id')
  await cfFetch(auth, networkAccountPath(cfAccountId, `email/routing/addresses/${encodeURIComponent(addressId)}`), {
    method: 'DELETE',
  })
}

/** Re-submitting a destination is how Cloudflare re-sends the verification email. */
export async function resendEmailDestination(
  auth: CloudflareAuth,
  cfAccountId: string,
  addressId: string,
): Promise<EmailDestinationAddress> {
  if (!ACCOUNT_ID.test(addressId)) throw ApiError.badRequest('Invalid address id')
  const current = await cfFetch<{ result?: unknown }>(
    auth,
    networkAccountPath(cfAccountId, `email/routing/addresses/${encodeURIComponent(addressId)}`),
  )
  const email = textOf(asRecord(current.result).email)
  if (!email) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare did not answer with the destination address')
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    networkAccountPath(cfAccountId, 'email/routing/addresses'),
    { method: 'POST', body: { email } },
  )
  const destination = toEmailDestination(body.result)
  if (!destination) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare did not answer with the destination address')
  return destination
}

export interface EmailCatchAll {
  name: string
  enabled: boolean
  matchers: EmailRoutingMatcher[]
  actions: EmailRoutingAction[]
}

export function toEmailCatchAll(value: unknown): EmailCatchAll {
  const row = asRecord(value)
  return {
    name: textOf(row.name),
    enabled: row.enabled !== false,
    matchers: asArray(row.matchers).map((item) => {
      const matcher = asRecord(item)
      return { type: textOf(matcher.type), field: textOf(matcher.field), value: textOf(matcher.value) }
    }),
    actions: asArray(row.actions).map((item) => {
      const action = asRecord(item)
      return { type: textOf(action.type), value: asArray(action.value).filter((v): v is string => typeof v === 'string') }
    }),
  }
}

export async function readEmailCatchAll(auth: CloudflareAuth, zoneId: string): Promise<EmailCatchAll> {
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    networkZonePath(zoneId, 'email/routing/rules/catch_all'),
  )
  return toEmailCatchAll(body.result)
}

export interface EmailCatchAllInput {
  name: string
  enabled: boolean
  action: 'drop' | 'forward'
  destination?: string
}

export async function updateEmailCatchAll(
  auth: CloudflareAuth,
  zoneId: string,
  input: EmailCatchAllInput,
): Promise<EmailCatchAll> {
  let destination = ''
  if (input.action === 'forward') {
    destination = requiredText(input.destination, 'Destination address', 90)
    if (!EMAIL.test(destination)) throw ApiError.badRequest('A destination must be an email address')
  }
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    networkZonePath(zoneId, 'email/routing/rules/catch_all'),
    {
      method: 'PUT',
      body: {
        name: input.name.trim().slice(0, 256) || 'Catch-all',
        enabled: input.enabled,
        matchers: [{ type: 'all' }],
        actions: input.action === 'forward'
          ? [{ type: 'forward', value: [destination] }]
          : [{ type: 'drop' }],
      },
    },
  )
  return toEmailCatchAll(body.result)
}

export interface UpdateEmailRuleInput {
  name: string
  enabled: boolean
  recipient: string
  action: 'drop' | 'forward'
  destination?: string
}

export async function updateEmailRoutingRule(
  auth: CloudflareAuth,
  zoneId: string,
  ruleId: string,
  input: UpdateEmailRuleInput,
): Promise<EmailRoutingRule> {
  if (!ACCOUNT_ID.test(ruleId)) throw ApiError.badRequest('Invalid rule id')
  const recipient = requiredText(input.recipient, 'Recipient address', 90)
  if (!EMAIL.test(recipient)) throw ApiError.badRequest('A recipient must be an email address')
  if (input.action !== 'drop' && input.action !== 'forward') throw ApiError.badRequest('Unsupported email action')
  let destination = ''
  if (input.action === 'forward') {
    destination = requiredText(input.destination, 'Destination address', 90)
    if (!EMAIL.test(destination)) throw ApiError.badRequest('A destination must be an email address')
  }
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    networkZonePath(zoneId, `email/routing/rules/${encodeURIComponent(ruleId)}`),
    {
      method: 'PUT',
      body: {
        name: input.name.trim().slice(0, 256),
        enabled: input.enabled,
        matchers: [{ type: 'literal', field: 'to', value: recipient }],
        actions: input.action === 'forward'
          ? [{ type: 'forward', value: [destination] }]
          : [{ type: 'drop' }],
      },
    },
  )
  const rule = toEmailRoutingRule(body.result)
  if (!rule) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare updated a rule without answering with it')
  return rule
}

export interface EmailSuppression {
  id: string
  email: string
  reason: string
  note: string
  expiresAt: string
  readOnly: boolean
  scopeType: string
  scopeValue: string
  createdAt: string
}

export function toEmailSuppression(value: unknown): EmailSuppression | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  if (!id) return null
  const scope = asRecord(row.scope)
  return {
    id,
    email: textOf(row.email),
    reason: textOf(row.reason),
    note: textOf(row.note),
    expiresAt: textOf(row.expires_at),
    readOnly: row.read_only === true,
    scopeType: textOf(scope.type),
    scopeValue: textOf(scope.value),
    createdAt: textOf(row.created_at),
  }
}

export async function listEmailSuppressions(
  auth: CloudflareAuth,
  cfAccountId: string,
): Promise<EmailSuppression[]> {
  const body = await cfFetch<{ result?: unknown[] }>(
    auth,
    `${networkAccountPath(cfAccountId, 'email/sending/suppressions')}?per_page=100`,
  )
  return asArray(body.result).map(toEmailSuppression).filter((row): row is EmailSuppression => row !== null)
}

export async function createEmailSuppression(
  auth: CloudflareAuth,
  cfAccountId: string,
  email: string,
  note: string,
): Promise<EmailSuppression> {
  const address = requiredText(email, 'Email address', 90)
  if (!EMAIL.test(address)) throw ApiError.badRequest('A suppression must be an email address')
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    networkAccountPath(cfAccountId, 'email/sending/suppressions'),
    { method: 'POST', body: { email: address, ...(note.trim() ? { note: note.trim().slice(0, 256) } : {}) } },
  )
  const suppression = toEmailSuppression(body.result)
  if (!suppression) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare created a suppression without answering with it')
  return suppression
}

export async function deleteEmailSuppression(
  auth: CloudflareAuth,
  cfAccountId: string,
  suppressionId: string,
): Promise<void> {
  if (!ACCOUNT_ID.test(suppressionId)) throw ApiError.badRequest('Invalid suppression id')
  await cfFetch(
    auth,
    networkAccountPath(cfAccountId, `email/sending/suppressions/${encodeURIComponent(suppressionId)}`),
    { method: 'DELETE' },
  )
}
