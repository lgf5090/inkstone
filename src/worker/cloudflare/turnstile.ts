/**
 * Turnstile widgets: account-level site keys and their one-time secret rotations.
 *
 * The widget secret is write-once in this module: list/detail/carry the public fields, and only
 * `rotateTurnstileSecret` returns a secret, because Cloudflare shows it once and never again.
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

export interface TurnstileWidget {
  sitekey: string
  name: string
  domains: string[]
  mode: string
  region: string
  clearanceLevel: string
  botFightMode: boolean
  offlabel: boolean
  createdOn: string
  modifiedOn: string
}

export function toTurnstileWidget(value: unknown): TurnstileWidget | null {
  const row = asRecord(value)
  const sitekey = textOf(row.sitekey)
  if (!sitekey) return null
  return {
    sitekey,
    name: textOf(row.name),
    domains: asArray(row.domains)
      .map((item) => typeof item === 'string' ? item : textOf(asRecord(item).domain))
      .filter(Boolean),
    mode: textOf(row.mode),
    region: textOf(row.region),
    clearanceLevel: textOf(row.clearance_level),
    botFightMode: row.bot_fight_mode === true,
    offlabel: row.offlabel === true,
    createdOn: textOf(row.created_on),
    modifiedOn: textOf(row.modified_on),
  }
}

export async function listTurnstileWidgets(
  auth: CloudflareAuth,
  accountId: string,
): Promise<TurnstileWidget[]> {
  const body = await cfFetch<{ result?: unknown[] }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/challenges/widgets?per_page=50`,
  )
  return asArray(body.result).map(toTurnstileWidget).filter((row): row is TurnstileWidget => row !== null)
}

export interface TurnstileWidgetInput {
  name: string
  domains: string[]
  mode: 'managed' | 'non-interactive' | 'invisible'
  region: 'world' | 'china'
  clearanceLevel: '' | 'no_clearance' | 'jschallenge' | 'managed' | 'interactive'
  botFightMode: boolean
  offlabel: boolean
}

const HOSTNAME = /^(?:\*\.)?[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/

export function parseTurnstileInput(body: Record<string, unknown>): TurnstileWidgetInput {
  const name = textOf(body.name).trim()
  if (!name || name.length > 100) throw ApiError.badRequest('A widget name is required and may be at most 100 characters')
  const rawDomains = Array.isArray(body.domains)
    ? body.domains
    : textOf(body.domains).split(/[\s,]+/)
  const domains = rawDomains
    .map((item) => typeof item === 'string' ? item.trim() : '')
    .filter(Boolean)
  if (domains.length === 0 || domains.length > 20) {
    throw ApiError.badRequest('A widget needs between 1 and 20 domains')
  }
  for (const domain of domains) {
    if (domain.length > 253 || /\s|[/:]/.test(domain) || (!HOSTNAME.test(domain) && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(domain))) {
      throw ApiError.badRequest(`Invalid widget domain: ${domain.slice(0, 64)}`)
    }
  }
  const mode = textOf(body.mode)
  if (!['managed', 'non-interactive', 'invisible'].includes(mode)) {
    throw ApiError.badRequest('mode must be managed, non-interactive or invisible')
  }
  const region = textOf(body.region) === 'china' ? 'china' : 'world'
  const clearance = textOf(body.clearanceLevel)
  if (clearance && !['no_clearance', 'jschallenge', 'managed', 'interactive'].includes(clearance)) {
    throw ApiError.badRequest('clearanceLevel must be no_clearance, jschallenge, managed or interactive')
  }
  return {
    name,
    domains,
    mode: mode as TurnstileWidgetInput['mode'],
    region,
    clearanceLevel: clearance as TurnstileWidgetInput['clearanceLevel'],
    botFightMode: body.botFightMode === true,
    offlabel: body.offlabel === true,
  }
}

function widgetBody(input: TurnstileWidgetInput): Record<string, unknown> {
  return {
    name: input.name,
    domains: input.domains,
    mode: input.mode,
    region: input.region,
    bot_fight_mode: input.botFightMode,
    offlabel: input.offlabel,
    ...(input.clearanceLevel ? { clearance_level: input.clearanceLevel } : {}),
  }
}

export async function createTurnstileWidget(
  auth: CloudflareAuth,
  accountId: string,
  input: TurnstileWidgetInput,
): Promise<TurnstileWidget> {
  const body = await cfFetch<{ result?: unknown }>(auth, `/accounts/${encodeURIComponent(accountId)}/challenges/widgets`, {
    method: 'POST',
    body: widgetBody(input),
  })
  const widget = toTurnstileWidget(body.result)
  if (!widget) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare created a widget without answering with it')
  return widget
}

export async function updateTurnstileWidget(
  auth: CloudflareAuth,
  accountId: string,
  sitekey: string,
  input: TurnstileWidgetInput,
): Promise<TurnstileWidget> {
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/challenges/widgets/${encodeURIComponent(sitekey)}`,
    { method: 'PUT', body: widgetBody(input) },
  )
  const widget = toTurnstileWidget(body.result)
  if (!widget) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare updated a widget without answering with it')
  return widget
}

export async function deleteTurnstileWidget(
  auth: CloudflareAuth,
  accountId: string,
  sitekey: string,
): Promise<void> {
  await cfFetch(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/challenges/widgets/${encodeURIComponent(sitekey)}`,
    { method: 'DELETE' },
  )
}

export interface RotatedTurnstileSecret {
  sitekey: string
  secret: string
}

export async function rotateTurnstileSecret(
  auth: CloudflareAuth,
  accountId: string,
  sitekey: string,
  invalidateImmediately: boolean,
): Promise<RotatedTurnstileSecret> {
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/challenges/widgets/${encodeURIComponent(sitekey)}/rotate_secret`,
    { method: 'POST', body: { invalidate_immediately: invalidateImmediately } },
  )
  const row = asRecord(body.result)
  const secret = textOf(row.secret)
  if (!secret) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare rotated the secret without answering with it')
  return { sitekey: textOf(row.sitekey) || sitekey, secret }
}
