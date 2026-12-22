/** Ruleset lookup, payload validation and WAF-managed helpers for Cloudflare DNS routes. */
import type { LoadedAccount } from '../../cloudflare/accounts'
import { cfFetch } from '../../cloudflare/cf-api'
import { parseRuleInput, toDnsRule, type DnsRule } from '../../cloudflare/dns'
import { RULE_PHASES, type RulePhase } from '../../cloudflare/rule-phases'
import { ApiError } from '../../lib/errors'

export function pathId(value: string, label: string): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(value)) throw ApiError.badRequest(`Invalid ${label}`)
  return value
}

export interface RulesetTarget {
  scope: string
  kind: 'zone' | 'root'
  phase: string
}

export function rulesetTarget(account: LoadedAccount, zoneId: string, phase: RulePhase): RulesetTarget {
  const definition = RULE_PHASES[phase]
  if (definition.scope === 'account') {
    const cfAccountId = account.row.cf_account_id
    if (!cfAccountId) {
      throw ApiError.badRequest('This rule type is account-level, but the account has no Cloudflare account id')
    }
    return { scope: `/accounts/${pathId(cfAccountId, 'Cloudflare account id')}/rulesets`, kind: 'root', phase: definition.phase }
  }
  return { scope: `/zones/${zoneId}/rulesets`, kind: 'zone', phase: definition.phase }
}

export interface LoadedRuleset {
  rulesetId: string
  rules: DnsRule[]
}

export async function  loadRuleset(
  account: LoadedAccount,
  target: RulesetTarget,
): Promise<LoadedRuleset> {
  const listed = await cfFetch<{ result?: Array<{ id?: string; phase?: string }> }>(account.auth, target.scope)
  const existing = (listed.result ?? []).find((item) => item.phase === target.phase && item.id)
  if (existing?.id) {
    const detail = await cfFetch<{ result?: { rules?: unknown[] } }>(
      account.auth,
      `${target.scope}/${existing.id}`,
    )
    const rules = (detail.result?.rules ?? [])
      .map(toDnsRule)
      .filter((rule): rule is DnsRule => rule !== null)
    return { rulesetId: existing.id, rules }
  }
  const created = await cfFetch<{ result?: { id?: string } }>(account.auth, target.scope, {
    method: 'POST',
    body: { kind: target.kind, phase: target.phase, name: `${target.phase} rules`, rules: [] },
  })
  const rulesetId = created.result?.id
  if (!rulesetId) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare did not return a ruleset id')
  return { rulesetId, rules: [] }
}

export async function  putRules(
  account: LoadedAccount,
  target: RulesetTarget,
  rulesetId: string,
  rules: DnsRule[],
  dryRun = false,
): Promise<DnsRule[]> {
  const response = await cfFetch<{ result?: { rules?: unknown[] } }>(
    account.auth,
    `${target.scope}/${rulesetId}${dryRun ? '?dry_run=true' : ''}`,
    { method: 'PUT', body: { rules } },
  )
  if (!response.result) {
    throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare did not return the ruleset')
  }
  return (response.result.rules ?? [])
    .map(toDnsRule)
    .filter((rule): rule is DnsRule => rule !== null)
}

export function rulePayload(input: ReturnType<typeof parseRuleInput>): DnsRule {
  const rule: DnsRule = {
    expression: input.expression,
    action: input.action,
    enabled: input.enabled,
  }
  if (input.description !== undefined) rule.description = input.description
  if (input.action_parameters !== undefined) rule.action_parameters = input.action_parameters
  return rule
}

export const WAF_OVERRIDE_ACTIONS = new Set(['block', 'challenge', 'js_challenge', 'managed_challenge', 'log', 'skip'])

export function managedAction(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string' || !WAF_OVERRIDE_ACTIONS.has(value)) {
    throw ApiError.badRequest(`${label} must be one of ${[...WAF_OVERRIDE_ACTIONS].join(', ')}`)
  }
  return value
}

export function managedOverrides(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) throw ApiError.badRequest('overrides must be an object')
  const raw = value as Record<string, unknown>
  const overrides: Record<string, unknown> = {}
  const action = managedAction(raw.action, 'overrides.action')
  if (action) overrides.action = action
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') throw ApiError.badRequest('overrides.enabled must be a boolean')
    overrides.enabled = raw.enabled
  }
  if (raw.categories !== undefined) {
    if (!Array.isArray(raw.categories) || raw.categories.length > 100) {
      throw ApiError.badRequest('overrides.categories must be an array of at most 100 entries')
    }
    overrides.categories = raw.categories.map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw ApiError.badRequest('Each category override must be an object')
      }
      const row = item as Record<string, unknown>
      if (typeof row.category !== 'string' || !row.category.trim()) {
        throw ApiError.badRequest('Each category override needs a category name')
      }
      const entry: Record<string, unknown> = { category: row.category.trim().slice(0, 128) }
      const categoryAction = managedAction(row.action, 'category.action')
      if (categoryAction) entry.action = categoryAction
      if (row.enabled !== undefined) {
        if (typeof row.enabled !== 'boolean') throw ApiError.badRequest('category.enabled must be a boolean')
        entry.enabled = row.enabled
      }
      return entry
    })
  }
  if (raw.rules !== undefined) {
    if (!Array.isArray(raw.rules) || raw.rules.length > 100) {
      throw ApiError.badRequest('overrides.rules must be an array of at most 100 entries')
    }
    overrides.rules = raw.rules.map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw ApiError.badRequest('Each rule override must be an object')
      }
      const row = item as Record<string, unknown>
      const id = typeof row.id === 'string' ? row.id.trim() : ''
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw ApiError.badRequest('Each rule override needs a rule id')
      const entry: Record<string, unknown> = { id }
      const ruleAction = managedAction(row.action, 'rule.action')
      if (ruleAction) entry.action = ruleAction
      if (row.enabled !== undefined) {
        if (typeof row.enabled !== 'boolean') throw ApiError.badRequest('rule.enabled must be a boolean')
        entry.enabled = row.enabled
      }
      if (row.score_threshold !== undefined) {
        const score = Number(row.score_threshold)
        if (!Number.isInteger(score) || score < 0 || score > 1000) {
          throw ApiError.badRequest('rule.score_threshold must be an integer between 0 and 1000')
        }
        entry.score_threshold = score
      }
      return entry
    })
  }
  return Object.keys(overrides).length > 0 ? overrides : undefined
}

export function managedTarget(zoneId: string): RulesetTarget {
  return { scope: `/zones/${zoneId}/rulesets`, kind: 'zone', phase: 'http_request_firewall_managed' }
}

export interface ManagedRulesetView {
  id: string
  name: string
  description: string
  kind: string
  version: string
  lastUpdated: string
}

export function toManagedRuleset(value: unknown): ManagedRulesetView | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const id = typeof row.id === 'string' ? row.id : ''
  if (!id) return null
  return {
    id,
    name: typeof row.name === 'string' ? row.name : '',
    description: typeof row.description === 'string' ? row.description : '',
    kind: typeof row.kind === 'string' ? row.kind : '',
    version: typeof row.version === 'string' ? row.version : '',
    lastUpdated: typeof row.last_updated === 'string' ? row.last_updated : '',
  }
}

export function deployedManagedRules(rules: DnsRule[]): Array<Record<string, unknown>> {
  return rules.flatMap((rule) => {
    const parameters = rule.action_parameters ?? {}
    const rulesetId = typeof parameters.id === 'string' ? parameters.id : ''
    if (rule.action !== 'execute' || !rulesetId) return []
    const overrides = parameters.overrides && typeof parameters.overrides === 'object' && !Array.isArray(parameters.overrides)
      ? parameters.overrides as Record<string, unknown>
      : {}
    return [{
      id: rule.id ?? '',
      rulesetId,
      description: rule.description ?? '',
      enabled: rule.enabled !== false,
      action: typeof overrides.action === 'string' ? overrides.action : '',
      overrides,
    }]
  })
}
