/** Cert hub settings page. */
import { useEffect, useState } from 'react'
import { t } from '../../../lib/i18n'
import { cn } from '../../../lib/cn'
import { Button, SectionLabel } from '../../../components/primitives'
import { Checkbox, Field, Input } from '../../../components/form'
import { SelectMenu } from '../../../components/select-menu'
import { Empty, Skeleton } from '../../../components/feedback'
import { confirm } from '../../../components/overlay'
import { CopyButton } from '../../../components/copy-button'
import { CERTHUB_LIMITS } from '../../../../shared/development/certhub/limits'
import type { CerthubSettingsView, CerthubTokenScope, CerthubTokenView } from '../../../../shared/development/certhub/types'
import { ALGORITHM_OPTIONS, CA_OPTIONS, api, toastError } from './certhub-app-support'
import { TokenRow } from './CerthubApp'
import { Panel, Toggle } from './CerthubShared'
const TOKEN_SCOPES: CerthubTokenScope[] = ['read', 'issue', 'revoke', 'read-key']
const DAY_MS = 24 * 60 * 60 * 1000

export function SettingsPage({ compact }: { compact: boolean }) {
  const [settings, setSettings] = useState<CerthubSettingsView | null>(null)
  const [tokens, setTokens] = useState<CerthubTokenView[]>([])
  const [tokenName, setTokenName] = useState('')
  const [tokenScopes, setTokenScopes] = useState<CerthubTokenScope[]>(['read', 'issue'])
  const [tokenExpiry, setTokenExpiry] = useState<'never' | '30' | '90' | '180'>('90')
  const [revealed, setRevealed] = useState('')
  const [busy, setBusy] = useState(false)
  const [creating, setCreating] = useState(false)
  const load = () => {
    api<{ settings: CerthubSettingsView }>('/settings').then((data) => setSettings(data.settings)).catch(toastError)
    api<{ items: CerthubTokenView[] }>('/tokens').then((data) => setTokens(data.items)).catch(toastError)
  }
  useEffect(load, [])
  const save = async () => {
    if (!settings) return
    setBusy(true)
    try { await api('/settings', { method: 'PUT', body: settings }); load() } catch (reason) { toastError(reason) } finally { setBusy(false) }
  }
  const toggleScope = (scope: CerthubTokenScope) => {
    setTokenScopes((current) => current.includes(scope) ? current.filter((entry) => entry !== scope) : [...current, scope])
  }
  const createToken = async () => {
    if (!tokenName.trim() || tokenScopes.length === 0 || creating) return
    setCreating(true)
    try {
      const expiresAt = tokenExpiry === 'never' ? undefined : Date.now() + Number(tokenExpiry) * DAY_MS
      const result = await api<{ token: string; item: CerthubTokenView }>('/tokens', {
        method: 'POST',
        body: { name: tokenName.trim(), scopes: tokenScopes, ...(expiresAt !== undefined ? { expiresAt } : {}) },
      })
      setRevealed(result.token)
      setTokenName('')
      load()
    } catch (reason) { toastError(reason) } finally { setCreating(false) }
  }
  const revoke = async (id: string) => { if (await confirm({ title: t('development.certhub.settings.token_revoke'), tone: 'danger' })) { await api(`/tokens/${id}`, { method: 'DELETE' }).then(load).catch(toastError) } }
  const rotateToken = async (id: string) => {
    try {
      const result = await api<{ token: string }>(`/tokens/${id}/rotate`, { method: 'POST' })
      setRevealed(result.token)
      load()
    } catch (reason) { toastError(reason) }
  }
  return (
    <div className={cn('grid gap-3', compact ? 'grid-cols-1' : 'grid-cols-[1.4fr_1fr]')}>
      <Panel title={t('development.certhub.settings.title')} actions={<Button onClick={save} loading={busy}>{t('development.certhub.settings.save')}</Button>}>
        {!settings ? <Skeleton className="h-40" /> : (
          <div className="space-y-3">
            <Field label={t('development.certhub.settings.default_ca')}><SelectMenu label={t('development.certhub.settings.default_ca')} value={settings.defaultCa} options={CA_OPTIONS.filter((option) => !option.disabled)} onChange={(value) => setSettings({ ...settings, defaultCa: value })} /></Field>
            <Field label={t('development.certhub.settings.default_algorithm')}><SelectMenu label={t('development.certhub.settings.default_algorithm')} value={settings.defaultKeyAlgorithm} options={ALGORITHM_OPTIONS} onChange={(value) => setSettings({ ...settings, defaultKeyAlgorithm: value })} /></Field>
            <Field label={t('development.certhub.settings.renew_days')}><Input type="number" min={7} max={60} value={settings.renewDaysBefore} onChange={(event) => setSettings({ ...settings, renewDaysBefore: Number(event.target.value) })} /></Field>
            <Toggle label={t('development.certhub.settings.auto_renew')} checked={settings.defaultAutoRenew} onChange={(value) => setSettings({ ...settings, defaultAutoRenew: value })} />
            <Toggle label={t('development.certhub.settings.require_reauth')} checked={settings.requireReauthForKeys} onChange={(value) => setSettings({ ...settings, requireReauthForKeys: value })} />
            <SectionLabel>{t('development.certhub.settings.notifications')}</SectionLabel>
            <div className="grid grid-cols-2 gap-2">
              {([['notifyOnIssued', 'notify_issued'], ['notifyOnFailed', 'notify_failed'], ['notifyOnExpiring', 'notify_expiring'], ['notifyOnExpired', 'notify_expired']] as const).map(([key, label]) => (
                <Toggle key={key} label={t(`development.certhub.settings.${label}` as never)} checked={settings[key]} onChange={(value) => setSettings({ ...settings, [key]: value })} />
              ))}
            </div>
          </div>
        )}
      </Panel>
      <Panel title={t('development.certhub.settings.tokens')}>
        <div className="mb-3 space-y-2">
          <Field label={t('development.certhub.settings.token_name')}>
            <Input value={tokenName} maxLength={CERTHUB_LIMITS.maxTokenNameLength} onChange={(event) => setTokenName(event.target.value)} placeholder={t('development.certhub.settings.token_name')} />
          </Field>
          <Field label={t('development.certhub.settings.token_scopes')}>
            <div className="flex flex-wrap gap-2">
              {TOKEN_SCOPES.map((scope) => (
                <Checkbox
                  key={scope}
                  label={t(`development.certhub.scope.${scope.replace('-', '_')}` as never)}
                  checked={tokenScopes.includes(scope)}
                  onChange={() => toggleScope(scope)}
                />
              ))}
            </div>
          </Field>
          <Field label={t('development.certhub.settings.token_expiry')}>
            <SelectMenu
              label={t('development.certhub.settings.token_expiry')}
              value={tokenExpiry}
              options={[
                { value: 'never', label: t('development.certhub.settings.token_never_expires') },
                ...CERTHUB_LIMITS.tokenExpiryOptionsDays.map((days) => ({
                  value: String(days),
                  label: t('development.certhub.settings.token_expiry_days', { days }),
                })),
              ]}
              onChange={(value) => setTokenExpiry(value as 'never' | '30' | '90' | '180')}
            />
          </Field>
          <Button onClick={createToken} loading={creating} disabled={!tokenName.trim() || tokenScopes.length === 0}>{t('development.certhub.settings.token_create')}</Button>
        </div>
        {revealed ? <div className="mb-2 rounded-[var(--r-md)] bg-[var(--accent-soft)] p-2 text-[length:var(--text-11-5)] text-[var(--accent-on-soft)]"><div>{t('development.certhub.settings.token_reveal')}</div><code className="break-all">{revealed}</code><CopyButton text={revealed} label={t('common.copy')} /></div> : null}
        {tokens.length ? (
          <div className="space-y-2">
            {tokens.map((token) => <TokenRow key={token.id} token={token} onRevoke={revoke} onRotate={rotateToken} />)}
          </div>
        ) : <Empty art="starred" title={t('development.certhub.settings.tokens_empty')} compact />}
      </Panel>
    </div>
  )
}
