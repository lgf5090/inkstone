

import type { WebsshHostFilters } from '@shared/webssh/types'

import { t } from '../../lib/i18n'

import '@xterm/xterm/css/xterm.css'
import './webssh.css'

export function issueLabel(issue: string): string {
  if (issue === 'credential_missing') return t('webssh.error.credential_missing')
  if (issue === 'key_missing') return t('webssh.error.key_missing')
  if (issue === 'vault_unavailable') return t('webssh.error.vault_unavailable')
  if (issue === 'credential_unreadable') return t('webssh.error.credential_unreadable')
  if (issue === 'key_unreadable') return t('webssh.error.key_unreadable')
  return issue
}

export const SIDEBAR_KEY = 'webssh:sidebar-open'
export const DENSITY_KEY = 'webssh:row-density'
export const FILTER_STORE_KEY = 'webssh:host-filters'

export const EMPTY_HOST_FILTERS: WebsshHostFilters = {
  provider: '',
  pinned: false,
  status: '',
  connected: { from: '', to: '' },
  created: { from: '', to: '' },
}

export function initialParams(): URLSearchParams {
  try {
    if (window.location.search) return new URLSearchParams(window.location.search)
    const stored = window.localStorage.getItem(FILTER_STORE_KEY)
    return stored ? new URLSearchParams(stored) : new URLSearchParams()
  } catch {
    return new URLSearchParams()
  }
}

export function filtersFromParams(params: URLSearchParams): WebsshHostFilters {
  const status = params.get('status')
  return {
    provider: params.get('provider') ?? '',
    pinned: params.get('pinned') === '1',
    status: status === 'connected' || status === 'never' ? status : '',
    connected: { from: params.get('connectedFrom') ?? '', to: params.get('connectedTo') ?? '' },
    created: { from: params.get('createdFrom') ?? '', to: params.get('createdTo') ?? '' },
  }
}

export function filterCount(filters: WebsshHostFilters): number {
  let count = 0
  if (filters.provider) count += 1
  if (filters.pinned) count += 1
  if (filters.status) count += 1
  if (filters.connected.from) count += 1
  if (filters.connected.to) count += 1
  if (filters.created.from) count += 1
  if (filters.created.to) count += 1
  return count
}

export function readPreference<T extends string>(key: string, fallback: T, allowed: readonly T[]): T {
  try {
    const value = window.localStorage.getItem(key)
    return value && allowed.includes(value as T) ? value as T : fallback
  } catch {
    return fallback
  }
}

export function writePreference(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // A blocked storage area only costs the preference, not the action that set it.
  }
}

export function downloadText(text: string, fileName: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}
