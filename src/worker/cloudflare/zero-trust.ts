/**
 * Zero Trust (Access) reads and the three create/delete pairs this screen exposes.
 *
 * Access applications, groups and service tokens are account-scoped. Identity providers, the
 * organization and device policies are read-only here: the account already has one IdP, one
 * organization and a default WARP policy, and the panel must not rewrite them.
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

export interface AccessApp {
  id: string
  name: string
  domain: string
  type: string
  sessionDuration: string
  createdAt: string
  updatedAt: string
}

export interface AccessPolicy {
  id: string
  name: string
  decision: string
}

export interface AccessGroup {
  id: string
  name: string
  createdAt: string
  updatedAt: string
}

export interface AccessReusablePolicy {
  id: string
  name: string
  decision: string
  emails: string[]
  appCount: number
  createdAt: string
  updatedAt: string
}

export interface AccessPolicyInput {
  name: string
  decision: 'allow' | 'deny'
  emails: string[]
}

/** A Gateway rule reduced to the fields the panel edits and displays. */
export interface GatewayRule {
  id: string
  name: string
  action: string
  enabled: boolean
  filters: string[]
  traffic: string
  description: string
  precedence: number
  createdAt: string
  updatedAt: string
}

export interface GatewayRuleInput {
  name: string
  action: string
  enabled: boolean
  filters: string[]
  traffic: string
  description: string
  precedence: number
}

/** A Gateway list without its item descriptions, which the panel does not edit. */
export interface GatewayList {
  id: string
  name: string
  type: string
  description: string
  count: number
  items: string[]
  createdAt: string
  updatedAt: string
}

export interface GatewayListInput {
  name: string
  type: string
  description: string
  items: string[]
}

export interface IdentityProvider {
  id: string
  name: string
  type: string
}

export interface ServiceToken {
  id: string
  name: string
  clientId: string
  expiresAt: string
  createdAt: string
  clientSecret?: string
}

export interface AccessOrganization {
  name: string
  authDomain: string
  createdAt: string
  updatedAt: string
  denyUnmatchedRequests: boolean
  strictServiceTokenAuth: boolean
}

export interface AccessDevice {
  id: string
  name: string
  deviceType: string
  osVersion: string
  lastSeen: string
}

export interface DevicePolicy {
  id: string
  default: boolean
  enabled: boolean
  profileType: string
}

export function toAccessApp(value: unknown): AccessApp | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  if (!id) return null
  return {
    id,
    name: textOf(row.name),
    domain: textOf(row.domain),
    type: textOf(row.type),
    sessionDuration: textOf(row.session_duration),
    createdAt: textOf(row.created_at),
    updatedAt: textOf(row.updated_at),
  }
}

export function toAccessPolicy(value: unknown): AccessPolicy | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  if (!id) return null
  return { id, name: textOf(row.name), decision: textOf(row.decision) }
}

export function toAccessGroup(value: unknown): AccessGroup | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  if (!id) return null
  return { id, name: textOf(row.name), createdAt: textOf(row.created_at), updatedAt: textOf(row.updated_at) }
}

function emailsFromRules(value: unknown): string[] {
  return asArray(value)
    .map((rule) => textOf(asRecord(asRecord(rule).email).email))
    .filter((email) => email !== '')
}

export function toAccessReusablePolicy(value: unknown): AccessReusablePolicy | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  if (!id) return null
  return {
    id,
    name: textOf(row.name),
    decision: textOf(row.decision),
    emails: emailsFromRules(row.include),
    appCount: typeof row.app_count === 'number' ? row.app_count : 0,
    createdAt: textOf(row.created_at),
    updatedAt: textOf(row.updated_at),
  }
}

export function toGatewayRule(value: unknown): GatewayRule | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  if (!id) return null
  return {
    id,
    name: textOf(row.name),
    action: textOf(row.action),
    enabled: row.enabled === true,
    filters: asArray(row.filters).map(textOf).filter((filter) => filter !== ''),
    traffic: textOf(row.traffic),
    description: textOf(row.description),
    precedence: typeof row.precedence === 'number' ? row.precedence : 0,
    createdAt: textOf(row.created_at),
    updatedAt: textOf(row.updated_at),
  }
}

export function toGatewayList(value: unknown): GatewayList | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  if (!id) return null
  const items = asArray(row.items).map((item) => textOf(asRecord(item).value)).filter((item) => item !== '')
  return {
    id,
    name: textOf(row.name),
    type: textOf(row.type),
    description: textOf(row.description),
    count: typeof row.count === 'number' ? row.count : items.length,
    items,
    createdAt: textOf(row.created_at),
    updatedAt: textOf(row.updated_at),
  }
}

export function toIdentityProvider(value: unknown): IdentityProvider | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  if (!id) return null
  return { id, name: textOf(row.name) || textOf(row.type), type: textOf(row.type) }
}

export function toServiceToken(value: unknown): ServiceToken | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  if (!id) return null
  const secret = textOf(row.client_secret)
  return {
    id,
    name: textOf(row.name),
    clientId: textOf(row.client_id),
    expiresAt: textOf(row.expires_at),
    createdAt: textOf(row.created_at),
    ...(secret ? { clientSecret: secret } : {}),
  }
}

export function toOrganization(value: unknown): AccessOrganization {
  const row = asRecord(value)
  return {
    name: textOf(row.name),
    authDomain: textOf(row.auth_domain),
    createdAt: textOf(row.created_at),
    updatedAt: textOf(row.updated_at),
    denyUnmatchedRequests: row.deny_unmatched_requests === true,
    strictServiceTokenAuth: row.strict_service_token_auth === true,
  }
}

export function toAccessDevice(value: unknown): AccessDevice | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  if (!id) return null
  return {
    id,
    name: textOf(row.name),
    deviceType: textOf(row.device_type),
    osVersion: textOf(row.os_version),
    lastSeen: textOf(row.last_seen),
  }
}

export function toDevicePolicy(value: unknown): DevicePolicy | null {
  const row = asRecord(value)
  const id = textOf(row.policy_id) || textOf(row.id)
  if (!id) return null
  return {
    id,
    default: row.default === true,
    enabled: row.enabled === true,
    profileType: textOf(row.profile_type),
  }
}

export async function listAccessApps(auth: CloudflareAuth, accountId: string): Promise<AccessApp[]> {
  const body = await cfFetch<{ result?: unknown[] }>(auth, `/accounts/${encodeURIComponent(accountId)}/access/apps`)
  return asArray(body.result).map(toAccessApp).filter((row): row is AccessApp => row !== null)
}

export async function listAppPolicies(
  auth: CloudflareAuth,
  accountId: string,
  appId: string,
): Promise<AccessPolicy[]> {
  const body = await cfFetch<{ result?: unknown[] }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/access/apps/${encodeURIComponent(appId)}/policies`,
  )
  return asArray(body.result).map(toAccessPolicy).filter((row): row is AccessPolicy => row !== null)
}

export async function createAccessApp(
  auth: CloudflareAuth,
  accountId: string,
  input: { name: string; domain: string; allowedEmail?: string; policyIds?: string[]; sessionDuration?: string },
): Promise<AccessApp> {
  const policyIds = input.policyIds ?? []
  const email = input.allowedEmail?.trim() ?? ''
  if (policyIds.length === 0 && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw ApiError.badRequest('An existing Access policy or a valid email is required')
  }
  const body: Record<string, unknown> = {
    name: input.name,
    domain: input.domain,
    type: 'self_hosted',
    ...(input.sessionDuration ? { session_duration: input.sessionDuration } : {}),
    ...(policyIds.length > 0 ? { policies: policyIds.map((id) => ({ id })) } : {}),
  }
  const created = await cfFetch<{ result?: unknown }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/access/apps`,
    { method: 'POST', body },
  )
  const app = toAccessApp(created.result)
  if (!app) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare created an application without answering with it')
  if (policyIds.length > 0) return app
  try {
    await cfFetch(
      auth,
      `/accounts/${encodeURIComponent(accountId)}/access/apps/${encodeURIComponent(app.id)}/policies`,
      {
        method: 'POST',
        body: {
          name: `Allow ${email}`,
          decision: 'allow',
          include: [{ email: { email } }],
        },
      },
    )
  } catch (error) {
    try {
      await deleteAccessApp(auth, accountId, app.id)
    } catch (rollbackError) {
      const message = rollbackError instanceof Error ? rollbackError.message : 'unknown error'
      throw new ApiError(
        502,
        'cloudflare_upstream',
        `The Access policy could not be created and the empty app could not be removed: ${message}`,
      )
    }
    throw error
  }
  return app
}

export async function updateAccessApp(
  auth: CloudflareAuth,
  accountId: string,
  appId: string,
  changes: { name?: string; domain?: string; sessionDuration?: string },
): Promise<AccessApp> {
  const path = `/accounts/${encodeURIComponent(accountId)}/access/apps/${encodeURIComponent(appId)}`
  const current = await cfFetch<{ result?: unknown }>(auth, path)
  const row = asRecord(current.result)
  const domain = changes.domain ?? textOf(row.domain)
  const type = textOf(row.type) || 'self_hosted'
  if (!domain) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare did not answer with the application domain')
  const body = await cfFetch<{ result?: unknown }>(auth, path, {
    method: 'PUT',
    body: {
      name: changes.name ?? textOf(row.name),
      domain,
      type,
      ...(changes.sessionDuration !== undefined ? { session_duration: changes.sessionDuration } : {}),
    },
  })
  const app = toAccessApp(body.result)
  if (!app) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare updated an application without answering with it')
  return app
}

export async function deleteAccessApp(auth: CloudflareAuth, accountId: string, appId: string): Promise<void> {
  await cfFetch(auth, `/accounts/${encodeURIComponent(accountId)}/access/apps/${encodeURIComponent(appId)}`, {
    method: 'DELETE',
  })
}

export async function listAccessGroups(auth: CloudflareAuth, accountId: string): Promise<AccessGroup[]> {
  const body = await cfFetch<{ result?: unknown[] }>(auth, `/accounts/${encodeURIComponent(accountId)}/access/groups`)
  return asArray(body.result).map(toAccessGroup).filter((row): row is AccessGroup => row !== null)
}

export async function createAccessGroup(
  auth: CloudflareAuth,
  accountId: string,
  input: { name: string; email: string },
): Promise<AccessGroup> {
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/access/groups`,
    { method: 'POST', body: { name: input.name, include: [{ email: { email: input.email } }] } },
  )
  const group = toAccessGroup(body.result)
  if (!group) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare created a group without answering with it')
  return group
}

export async function deleteAccessGroup(auth: CloudflareAuth, accountId: string, groupId: string): Promise<void> {
  await cfFetch(auth, `/accounts/${encodeURIComponent(accountId)}/access/groups/${encodeURIComponent(groupId)}`, {
    method: 'DELETE',
  })
}

export async function listIdentityProviders(
  auth: CloudflareAuth,
  accountId: string,
): Promise<IdentityProvider[]> {
  const body = await cfFetch<{ result?: unknown[] }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/access/identity_providers`,
  )
  return asArray(body.result).map(toIdentityProvider).filter((row): row is IdentityProvider => row !== null)
}

export async function listServiceTokens(auth: CloudflareAuth, accountId: string): Promise<ServiceToken[]> {
  const body = await cfFetch<{ result?: unknown[] }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/access/service_tokens`,
  )
  return asArray(body.result).map(toServiceToken).filter((row): row is ServiceToken => row !== null)
}

export async function createServiceToken(
  auth: CloudflareAuth,
  accountId: string,
  name: string,
): Promise<ServiceToken> {
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/access/service_tokens`,
    { method: 'POST', body: { name } },
  )
  const token = toServiceToken(body.result)
  if (!token) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare created a service token without answering with it')
  return token
}

export async function deleteServiceToken(auth: CloudflareAuth, accountId: string, tokenId: string): Promise<void> {
  await cfFetch(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/access/service_tokens/${encodeURIComponent(tokenId)}`,
    { method: 'DELETE' },
  )
}

export async function readOrganization(auth: CloudflareAuth, accountId: string): Promise<AccessOrganization> {
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/access/organizations`,
  )
  return toOrganization(body.result)
}

export async function listDevices(auth: CloudflareAuth, accountId: string): Promise<AccessDevice[]> {
  const body = await cfFetch<{ result?: unknown[] }>(auth, `/accounts/${encodeURIComponent(accountId)}/devices`)
  return asArray(body.result).map(toAccessDevice).filter((row): row is AccessDevice => row !== null)
}

export async function listDevicePolicies(auth: CloudflareAuth, accountId: string): Promise<DevicePolicy[]> {
  const body = await cfFetch<{ result?: unknown[] }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/devices/policies`,
  )
  return asArray(body.result).map(toDevicePolicy).filter((row): row is DevicePolicy => row !== null)
}

export async function listAccessReusablePolicies(
  auth: CloudflareAuth,
  accountId: string,
): Promise<AccessReusablePolicy[]> {
  const body = await cfFetch<{ result?: unknown[] }>(auth, `/accounts/${encodeURIComponent(accountId)}/access/policies`)
  return asArray(body.result)
    .map(toAccessReusablePolicy)
    .filter((row): row is AccessReusablePolicy => row !== null)
}

function policyInclude(emails: string[]): Array<{ email: { email: string } }> {
  return emails.map((email) => ({ email: { email } }))
}

export async function createAccessReusablePolicy(
  auth: CloudflareAuth,
  accountId: string,
  input: AccessPolicyInput,
): Promise<AccessReusablePolicy> {
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/access/policies`,
    {
      method: 'POST',
      body: { name: input.name, decision: input.decision, include: policyInclude(input.emails) },
    },
  )
  const policy = toAccessReusablePolicy(body.result)
  if (!policy) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare created a policy without answering with it')
  return policy
}

export async function updateAccessReusablePolicy(
  auth: CloudflareAuth,
  accountId: string,
  policyId: string,
  input: AccessPolicyInput,
): Promise<AccessReusablePolicy> {
  const path = `/accounts/${encodeURIComponent(accountId)}/access/policies/${encodeURIComponent(policyId)}`
  const current = await cfFetch<{ result?: unknown }>(auth, path)
  const row = asRecord(current.result)
  const keptRules = asArray(row.include)
    .filter((rule) => textOf(asRecord(asRecord(rule).email).email) === '')
  const payload: Record<string, unknown> = {
    ...row,
    name: input.name,
    decision: input.decision,
    include: [...keptRules, ...policyInclude(input.emails)],
  }
  for (const key of ['id', 'account_id', 'created_at', 'updated_at', 'app_count']) delete payload[key]
  const body = await cfFetch<{ result?: unknown }>(auth, path, { method: 'PUT', body: payload })
  const policy = toAccessReusablePolicy(body.result)
  if (!policy) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare updated a policy without answering with it')
  return policy
}

export async function deleteAccessReusablePolicy(
  auth: CloudflareAuth,
  accountId: string,
  policyId: string,
): Promise<void> {
  await cfFetch(auth, `/accounts/${encodeURIComponent(accountId)}/access/policies/${encodeURIComponent(policyId)}`, {
    method: 'DELETE',
  })
}

export async function listGatewayRules(auth: CloudflareAuth, accountId: string): Promise<GatewayRule[]> {
  const body = await cfFetch<{ result?: unknown[] }>(auth, `/accounts/${encodeURIComponent(accountId)}/gateway/rules`)
  return asArray(body.result).map(toGatewayRule).filter((row): row is GatewayRule => row !== null)
}

export async function createGatewayRule(
  auth: CloudflareAuth,
  accountId: string,
  input: GatewayRuleInput,
): Promise<GatewayRule> {
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/gateway/rules`,
    {
      method: 'POST',
      body: {
        name: input.name,
        action: input.action,
        enabled: input.enabled,
        traffic: input.traffic,
        description: input.description,
        precedence: input.precedence,
        ...(input.filters.length > 0 ? { filters: input.filters } : {}),
      },
    },
  )
  const rule = toGatewayRule(body.result)
  if (!rule) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare created a Gateway rule without answering with it')
  return rule
}

export async function updateGatewayRule(
  auth: CloudflareAuth,
  accountId: string,
  ruleId: string,
  input: GatewayRuleInput,
): Promise<GatewayRule> {
  const path = `/accounts/${encodeURIComponent(accountId)}/gateway/rules/${encodeURIComponent(ruleId)}`
  const current = await cfFetch<{ result?: unknown }>(auth, path)
  const payload: Record<string, unknown> = {
    ...asRecord(current.result),
    name: input.name,
    action: input.action,
    enabled: input.enabled,
    traffic: input.traffic,
    description: input.description,
    precedence: input.precedence,
    filters: input.filters,
  }
  for (const key of ['id', 'created_at', 'updated_at', 'deleted_at', 'read_only', 'version']) delete payload[key]
  const body = await cfFetch<{ result?: unknown }>(auth, path, { method: 'PUT', body: payload })
  const rule = toGatewayRule(body.result)
  if (!rule) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare updated a Gateway rule without answering with it')
  return rule
}

export async function deleteGatewayRule(auth: CloudflareAuth, accountId: string, ruleId: string): Promise<void> {
  await cfFetch(auth, `/accounts/${encodeURIComponent(accountId)}/gateway/rules/${encodeURIComponent(ruleId)}`, {
    method: 'DELETE',
  })
}

export async function listGatewayLists(auth: CloudflareAuth, accountId: string): Promise<GatewayList[]> {
  const body = await cfFetch<{ result?: unknown[] }>(auth, `/accounts/${encodeURIComponent(accountId)}/gateway/lists`)
  return asArray(body.result).map(toGatewayList).filter((row): row is GatewayList => row !== null)
}

export async function createGatewayList(
  auth: CloudflareAuth,
  accountId: string,
  input: GatewayListInput,
): Promise<GatewayList> {
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/gateway/lists`,
    {
      method: 'POST',
      body: {
        name: input.name,
        type: input.type,
        description: input.description,
        ...(input.items.length > 0 ? { items: input.items.map((value) => ({ value })) } : {}),
      },
    },
  )
  const list = toGatewayList(body.result)
  if (!list) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare created a Gateway list without answering with it')
  return list
}

export async function updateGatewayList(
  auth: CloudflareAuth,
  accountId: string,
  listId: string,
  input: GatewayListInput,
): Promise<GatewayList> {
  const path = `/accounts/${encodeURIComponent(accountId)}/gateway/lists/${encodeURIComponent(listId)}`
  const body = await cfFetch<{ result?: unknown }>(auth, path, {
    method: 'PUT',
    body: {
      name: input.name,
      description: input.description,
      ...(input.items.length > 0 ? { items: input.items.map((value) => ({ value })) } : {}),
    },
  })
  const list = toGatewayList(body.result)
  if (!list) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare updated a Gateway list without answering with it')
  return list
}

export async function deleteGatewayList(auth: CloudflareAuth, accountId: string, listId: string): Promise<void> {
  await cfFetch(auth, `/accounts/${encodeURIComponent(accountId)}/gateway/lists/${encodeURIComponent(listId)}`, {
    method: 'DELETE',
  })
}
