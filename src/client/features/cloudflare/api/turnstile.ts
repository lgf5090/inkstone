/**
 * The platform screen's door to account Turnstile widgets.
 */
import { cfRequest } from './client'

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

export interface TurnstileWidgetInput {
  name: string
  domains: string[]
  mode: 'managed' | 'non-interactive' | 'invisible'
  region: 'world' | 'china'
  clearanceLevel: '' | 'no_clearance' | 'jschallenge' | 'managed' | 'interactive'
  botFightMode: boolean
  offlabel: boolean
}

export interface RotatedTurnstileSecret {
  sitekey: string
  secret: string
}

const BASE = '/platform'

export const turnstileApi = {
  list: (accountId: string) =>
    cfRequest<{ widgets: TurnstileWidget[] }>(`${BASE}/${accountId}/turnstile/widgets`),

  create: (accountId: string, input: TurnstileWidgetInput) =>
    cfRequest<TurnstileWidget>(`${BASE}/${accountId}/turnstile/widgets`, { method: 'POST', body: input }),

  update: (accountId: string, sitekey: string, input: TurnstileWidgetInput) =>
    cfRequest<TurnstileWidget>(
      `${BASE}/${accountId}/turnstile/widgets/${encodeURIComponent(sitekey)}`,
      { method: 'PUT', body: input },
    ),

  remove: (accountId: string, sitekey: string) =>
    cfRequest<{ deleted: true }>(
      `${BASE}/${accountId}/turnstile/widgets/${encodeURIComponent(sitekey)}`,
      { method: 'DELETE' },
    ),

  rotate: (accountId: string, sitekey: string, invalidateImmediately: boolean) =>
    cfRequest<RotatedTurnstileSecret>(
      `${BASE}/${accountId}/turnstile/widgets/${encodeURIComponent(sitekey)}/rotate`,
      { method: 'POST', body: { invalidateImmediately } },
    ),
}
