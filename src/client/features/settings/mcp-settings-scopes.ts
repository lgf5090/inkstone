

import type { McpSettingsInfo } from '@shared/types'

import { t } from '../../lib/i18n'

export function clientSnippets(info: McpSettingsInfo): Array<{ id: string; name: string; value: string }> {
  const scopes = [
    'notes:read',
    ...(info.preferences.writeEnabled ? ['notes:write'] : []),
    ...(info.preferences.trashEnabled ? ['notes:trash'] : []),
  ]
  const scopeText = scopes.join(' ')
  const endpoint = info.endpoint
  const claudeJson = JSON.stringify({
    type: 'http',
    url: endpoint,
    oauth: { scopes: scopeText },
  })
  const bearerJson = JSON.stringify({
    type: 'http',
    url: endpoint,
    headers: { Authorization: 'Bearer <API_KEY>' },
  })
  return [
    {
      id: 'codex',
      name: 'Codex',
      value: `codex mcp add inkstone --url "${endpoint}"`,
    },
    {
      id: 'claude-code',
      name: 'Claude Code',
      value: `claude mcp add-json inkstone '${claudeJson}' --scope user\nclaude mcp login inkstone`,
    },
    {
      id: 'hermes',
      name: 'Hermes Agent',
      value: `hermes mcp add inkstone --url "${endpoint}" --auth oauth\nhermes mcp login inkstone`,
    },
    {
      id: 'openclaw',
      name: 'OpenClaw',
      value: `openclaw mcp add inkstone --url "${endpoint}" --transport streamable-http --auth oauth --oauth-scope "${scopeText}"\nopenclaw mcp login inkstone`,
    },
    {
      id: 'generic',
      name: t('settings.mcp_generic_client'),
      value: t('settings.mcp_generic_client_snippet', { endpoint, bearerJson }),
    },
  ]
}

/**
 * The permissions a key may be denied.
 *
 * `notes:read` is the floor every key stands on, so it is not offered. `todos:read` is not a floor but a
 * second data domain: it is offered only while the account's to-do read switch is on, and this is the only
 * place a reader can ask for it — a key minted with "whatever this account allows" stays on notes, and the
 * server refuses a to-do scope that was never named by name.
 */
export const EMAIL_SCOPE_CHOICES = ['email:read', 'email:write', 'email:send', 'email:trash'] as const

export const DATABASE_SCOPE_CHOICES = ['database:read', 'database:write'] as const

export const DEFAULT_KEY_SCOPE_CHOICES = [
  'notes:write',
  'notes:trash',
  'todos:read',
  'todos:write',
  'todos:danger',
  'rss:read',
  ...EMAIL_SCOPE_CHOICES,
] as const

export const KEY_SCOPE_CHOICES = [
  ...DEFAULT_KEY_SCOPE_CHOICES,
  ...DATABASE_SCOPE_CHOICES,
] as const

export function scopeAllowed(scope: string, preferences: McpSettingsInfo['preferences']): boolean {
  if (scope === 'notes:write' || scope === 'todos:write') return preferences.writeEnabled
  if (scope === 'notes:trash' || scope === 'todos:danger') return preferences.trashEnabled
  if (scope === 'todos:read') return preferences.todoReadEnabled !== false
  if (scope === 'email:read') return preferences.emailEnabled === true
  if (scope === 'email:write' || scope === 'email:send') {
    return preferences.emailEnabled === true && preferences.writeEnabled
  }
  if (scope === 'email:trash') return preferences.emailEnabled === true && preferences.trashEnabled
  if (scope === 'database:read') return true
  if (scope === 'database:write') return preferences.writeEnabled
  return true
}

export function scopeSummary(scopes: string[]): string {
  return scopes.map((scope) => {
    if (scope === 'notes:read') return t('settings.mcp_scope_read')
    if (scope === 'notes:write') return t('settings.mcp_scope_write')
    if (scope === 'notes:trash') return t('settings.mcp_scope_trash')
    if (scope === 'todos:read') return t('settings.mcp_scope_todo_read')
    if (scope === 'todos:write') return t('settings.mcp_scope_todo_write')
    if (scope === 'todos:danger') return t('settings.mcp_scope_todo_danger')
    if (scope === 'rss:read') return t('settings.mcp_scope_rss_read')
    if (scope === 'email:read') return t('settings.mcp_email_scope_read')
    if (scope === 'email:write') return t('settings.mcp_email_scope_write')
    if (scope === 'email:send') return t('settings.mcp_email_scope_send')
    if (scope === 'email:trash') return t('settings.mcp_email_scope_trash')
    if (scope === 'database:read') return t('settings.mcp_database_scope_read')
    if (scope === 'database:write') return t('settings.mcp_database_scope_write')
    return scope
  }).join(' · ')
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

