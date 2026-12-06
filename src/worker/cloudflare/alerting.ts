/**
 * Account notification policies.
 *
 * A policy pairs an alert type with delivery mechanisms. Email recipients are the only mechanism this
 * screen edits, because the account already has an eligible email destination; PagerDuty and webhooks
 * are left to Cloudflare's own dashboard rather than guessed at here.
 */
import type { CloudflareAuth } from './cf-api'
import { cfFetch } from './cf-api'
import { ApiError } from '../lib/errors'

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export interface AlertPolicy {
  id: string
  name: string
  description: string
  enabled: boolean
  alertType: string
  emails: string[]
  webhooks: string[]
  created: string
  modified: string
}

export interface AlertTypeOption {
  type: string
  displayName: string
  description: string
}

export interface AlertPolicyInput {
  name: string
  description: string
  alertType: string
  enabled: boolean
  emails: string[]
  webhooks: string[]
}

export function toAlertPolicy(value: unknown): AlertPolicy | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  if (!id) return null
  const mechanisms = asRecord(row.mechanisms)
  return {
    id,
    name: textOf(row.name),
    description: textOf(row.description),
    enabled: row.enabled === true,
    alertType: textOf(row.alert_type),
    emails: asArray(mechanisms.email)
      .map((item) => textOf(asRecord(item).id))
      .filter((email) => email.length > 0),
    webhooks: asArray(mechanisms.webhook)
      .map((item) => textOf(asRecord(item).id))
      .filter((webhook) => webhook.length > 0),
    created: textOf(row.created),
    modified: textOf(row.modified),
  }
}

export async function listAlertPolicies(auth: CloudflareAuth, accountId: string): Promise<AlertPolicy[]> {
  const body = await cfFetch<{ result?: unknown[] }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/alerting/v3/policies`,
  )
  return asArray(body.result).map(toAlertPolicy).filter((row): row is AlertPolicy => row !== null)
}

/** Cloudflare keys available alerts by product; the screen wants one flat list. */
export async function listAlertTypes(auth: CloudflareAuth, accountId: string): Promise<AlertTypeOption[]> {
  const body = await cfFetch<{ result?: Record<string, unknown> }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/alerting/v3/available_alerts`,
  )
  const groups = asRecord(body.result)
  const out: AlertTypeOption[] = []
  for (const group of Object.values(groups)) {
    for (const item of asArray(group)) {
      const row = asRecord(item)
      const type = textOf(row.type)
      if (!type) continue
      out.push({
        type,
        displayName: textOf(row.display_name) || type,
        description: textOf(row.description),
      })
    }
  }
  return out.sort((left, right) => left.displayName.localeCompare(right.displayName))
}

function policyBody(input: AlertPolicyInput): Record<string, unknown> {
  return {
    name: input.name,
    description: input.description,
    alert_type: input.alertType,
    enabled: input.enabled,
    mechanisms: {
      email: input.emails.map((email) => ({ id: email })),
      ...(input.webhooks.length > 0
        ? { webhook: input.webhooks.map((webhook) => ({ id: webhook })) }
        : {}),
    },
  }
}

export async function createAlertPolicy(
  auth: CloudflareAuth,
  accountId: string,
  input: AlertPolicyInput,
): Promise<AlertPolicy> {
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/alerting/v3/policies`,
    { method: 'POST', body: policyBody(input) },
  )
  const policy = toAlertPolicy(body.result)
  if (!policy) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare created a policy without answering with it')
  // The create answer carries the id but not the fields, so the screen's refresh uses the list; the
  // API answer is completed here so a caller does not have to guess whether the write landed.
  if (!policy.name || !policy.alertType) {
    const list = await listAlertPolicies(auth, accountId)
    return list.find((row) => row.id === policy.id) ?? policy
  }
  return policy
}

export async function updateAlertPolicy(
  auth: CloudflareAuth,
  accountId: string,
  policyId: string,
  input: AlertPolicyInput,
): Promise<void> {
  await cfFetch(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/alerting/v3/policies/${encodeURIComponent(policyId)}`,
    { method: 'PUT', body: policyBody(input) },
  )
}

export async function deleteAlertPolicy(
  auth: CloudflareAuth,
  accountId: string,
  policyId: string,
): Promise<void> {
  await cfFetch(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/alerting/v3/policies/${encodeURIComponent(policyId)}`,
    { method: 'DELETE' },
  )
}

export interface AlertWebhook {
  id: string
  name: string
  url: string
  type: string
  createdAt: string
  lastSuccess: string
  lastFailure: string
}

export function toAlertWebhook(value: unknown): AlertWebhook | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  if (!id) return null
  return {
    id,
    name: textOf(row.name),
    url: textOf(row.url),
    type: textOf(row.type),
    createdAt: textOf(row.created_at),
    lastSuccess: textOf(row.last_success),
    lastFailure: textOf(row.last_failure),
  }
}

export async function listAlertWebhooks(auth: CloudflareAuth, accountId: string): Promise<AlertWebhook[]> {
  const body = await cfFetch<{ result?: unknown[] }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/alerting/v3/destinations/webhooks`,
  )
  return asArray(body.result).map(toAlertWebhook).filter((row): row is AlertWebhook => row !== null)
}

export interface AlertWebhookInput {
  name: string
  url: string
  secret?: string
}

function webhookBody(input: AlertWebhookInput): Record<string, unknown> {
  const name = input.name.trim()
  if (!name || name.length > 100) throw ApiError.badRequest('A webhook name is required and may be at most 100 characters')
  const url = input.url.trim()
  if (!/^https?:\/\/[^\s]{1,2048}$/i.test(url)) throw ApiError.badRequest('A webhook URL must start with http:// or https://')
  const secret = input.secret?.trim() ?? ''
  if (secret.length > 1024) throw ApiError.badRequest('A webhook secret is too long')
  return { name, url, ...(secret ? { secret } : {}) }
}

export async function createAlertWebhook(
  auth: CloudflareAuth,
  accountId: string,
  input: AlertWebhookInput,
): Promise<AlertWebhook> {
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/alerting/v3/destinations/webhooks`,
    { method: 'POST', body: webhookBody(input) },
  )
  const row = asRecord(body.result)
  const id = textOf(row.id)
  if (!id) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare created a webhook without answering with its id')
  return (await listAlertWebhooks(auth, accountId)).find((webhook) => webhook.id === id)
    ?? { id, name: input.name.trim(), url: input.url.trim(), type: '', createdAt: '', lastSuccess: '', lastFailure: '' }
}

export async function updateAlertWebhook(
  auth: CloudflareAuth,
  accountId: string,
  webhookId: string,
  input: AlertWebhookInput,
): Promise<void> {
  await cfFetch(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/alerting/v3/destinations/webhooks/${encodeURIComponent(webhookId)}`,
    { method: 'PUT', body: webhookBody(input) },
  )
}

export async function deleteAlertWebhook(
  auth: CloudflareAuth,
  accountId: string,
  webhookId: string,
): Promise<void> {
  await cfFetch(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/alerting/v3/destinations/webhooks/${encodeURIComponent(webhookId)}`,
    { method: 'DELETE' },
  )
}
