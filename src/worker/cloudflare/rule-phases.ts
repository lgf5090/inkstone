/**
 * Every Cloudflare ruleset phase this app writes, in one table.
 *
 * The DNS surface and the tunnel rule builder each kept their own copy and the two drifted: the DNS
 * table knew about dynamic redirects, config, compression and custom errors, while the tunnel table
 * did not. This union is the single source; a screen picks the subset it offers.
 */
import { ApiError } from '../lib/errors'

export const RULE_PHASES = {
  origin: { phase: 'http_request_origin', scope: 'zone' },
  redirect: { phase: 'http_request_redirect', scope: 'account' },
  single_redirect: { phase: 'http_request_dynamic_redirect', scope: 'zone' },
  transform: { phase: 'http_request_transform', scope: 'zone' },
  request_headers: { phase: 'http_request_late_transform', scope: 'zone' },
  response_headers: { phase: 'http_response_headers_transform', scope: 'zone' },
  cache_settings: { phase: 'http_request_cache_settings', scope: 'zone' },
  config: { phase: 'http_config_settings', scope: 'zone' },
  compression: { phase: 'http_response_compression', scope: 'zone' },
  custom_errors: { phase: 'http_custom_errors', scope: 'zone' },
  firewall: { phase: 'http_request_firewall_custom', scope: 'zone' },
  rate_limit: { phase: 'http_ratelimit', scope: 'zone' },
} as const

export type RulePhase = keyof typeof RULE_PHASES

export function isRulePhase(value: string): value is RulePhase {
  return Object.hasOwn(RULE_PHASES, value)
}

export function parseRulePhase(value: string): RulePhase {
  if (!isRulePhase(value)) {
    throw ApiError.badRequest('Unknown rule phase', { allowed: Object.keys(RULE_PHASES) })
  }
  return value
}
