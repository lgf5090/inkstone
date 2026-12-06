/**
 * One dialog for adding and editing an account.
 *
 * On an edit the token fields start empty and an empty field means "keep what is stored", which is
 * why the placeholders say so. The API patch only sends what the reader typed, so an untouched field
 * cannot accidentally clear a credential. Switching the auth type is the one case that needs a fresh
 * value, and the route says which one is missing.
 */
import { useEffect, useState, type FormEvent } from 'react'
import {
  CLOUDFLARE_FEATURES,
  type CloudflareAccount,
  type CloudflareAuthType,
  type CloudflareFeature,
} from '@shared/cloudflare/model'
import { t } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { Button } from '../../../../components/primitives'
import { Checkbox, Field, Input, Segmented, Select } from '../../../../components/form'
import { Modal } from '../../../../components/overlay'
import {
  accountsApi,
  type AccountInput,
  type AccountUpdateInput,
  type DiscoveredAccount,
} from '../../api/accounts'
import { cfErrorDetail, cfErrorText } from '../../api/client'
import { cfT } from '../../i18n'
import { enabledFeatures, featureLabel } from './labels'
import { NON_CREDENTIAL_AUTOCOMPLETE } from '../../../../lib/autocomplete'

const FORM_ID = 'cloudflare-account-form'

export function AccountFormDialog({
  open,
  account,
  onClose,
  onSaved,
}: {
  open: boolean
  account: CloudflareAccount | null
  onClose: () => void
  onSaved: () => void
}) {
  const toast = useUi((state) => state.toast)
  const [name, setName] = useState('')
  const [authType, setAuthType] = useState<CloudflareAuthType>('token')
  const [token, setToken] = useState('')
  const [email, setEmail] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [cfAccountId, setCfAccountId] = useState('')
  const [discovered, setDiscovered] = useState<DiscoveredAccount[]>([])
  const [discovering, setDiscovering] = useState(false)
  const [features, setFeatures] = useState<CloudflareFeature[]>([...CLOUDFLARE_FEATURES])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setName(account?.name ?? '')
    setAuthType(account?.auth_type ?? 'token')
    setToken('')
    setEmail('')
    setApiKey('')
    setCfAccountId(account?.cf_account_id ?? '')
    setDiscovered([])
    setDiscovering(false)
    setFeatures(account ? enabledFeatures(account.enabled_features) : [...CLOUDFLARE_FEATURES])
    setBusy(false)
    setError(null)
  }, [open, account])

  function toggleFeature(feature: CloudflareFeature, next: boolean): void {
    setFeatures((previous) => {
      if (next) return previous.includes(feature) ? previous : [...previous, feature]
      return previous.filter((item) => item !== feature)
    })
  }

  async function handleDiscover(): Promise<void> {
    if (authType === 'token' && !token.trim()) {
      toast({ title: cfT('cloudflare.accounts.msg.token_required'), tone: 'warning' })
      return
    }
    if (authType === 'global_key' && (!apiKey.trim() || !email.trim())) {
      toast({ title: cfT('cloudflare.accounts.msg.api_key_required'), tone: 'warning' })
      return
    }
    setDiscovering(true)
    setError(null)
    try {
      const result = await accountsApi.discover({
        auth_type: authType,
        cf_account_id: cfAccountId.trim() || null,
        ...(authType === 'token'
          ? { api_token: token.trim() }
          : { api_key: apiKey.trim(), email: email.trim() }),
      })
      setDiscovered(result.accounts)
      if (result.accounts.length === 1) setCfAccountId(result.accounts[0].id)
      if (result.accounts.length === 0) {
        toast({ title: cfT('cloudflare.accounts.msg.detect_no_accounts'), tone: 'warning' })
      }
    } catch (caught) {
      const shown = cfErrorDetail(caught)
        ? `${cfErrorText(caught)} — ${cfErrorDetail(caught)}`
        : cfErrorText(caught)
      setError(shown)
      toast({ title: t('common.action_failed'), description: shown, tone: 'danger' })
    } finally {
      setDiscovering(false)
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (!name.trim()) {
      toast({ title: cfT('cloudflare.accounts.msg.name_required'), tone: 'warning' })
      return
    }
    if (authType === 'token') {
      if (!token.trim()) {
        toast({ title: cfT('cloudflare.accounts.msg.token_required'), tone: 'warning' })
        return
      }
    } else {
      const address = email.trim()
      if (!address && !account) {
        toast({ title: cfT('cloudflare.accounts.msg.email_required'), tone: 'warning' })
        return
      }
      if (address && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
        toast({ title: cfT('cloudflare.accounts.msg.email_invalid'), tone: 'warning' })
        return
      }
      if (!apiKey.trim() && !account) {
        toast({ title: cfT('cloudflare.accounts.msg.api_key_required'), tone: 'warning' })
        return
      }
    }
    setBusy(true)
    setError(null)
    try {
      if (account) {
        const patch: AccountUpdateInput = { name: name.trim(), auth_type: authType }
        if (authType === 'token') {
          if (token.trim()) patch.api_token = token.trim()
        } else {
          if (email.trim()) patch.email = email.trim()
          if (apiKey.trim()) patch.api_key = apiKey.trim()
        }
        const nextAccountId = cfAccountId.trim() || null
        if (nextAccountId !== (account.cf_account_id ?? null)) patch.cf_account_id = nextAccountId
        await accountsApi.update(account.id, patch)
        toast({ title: cfT('cloudflare.accounts.msg.update_success'), tone: 'success' })
      } else {
        const input: AccountInput = {
          name: name.trim(),
          auth_type: authType,
          enabled_features: features.join(','),
          cf_account_id: cfAccountId.trim() || null,
        }
        if (authType === 'token') {
          input.api_token = token.trim()
        } else {
          input.email = email.trim()
          input.api_key = apiKey.trim()
        }
        await accountsApi.create(input)
        toast({ title: cfT('cloudflare.accounts.msg.add_success'), tone: 'success' })
      }
      onSaved()
      onClose()
    } catch (caught) {
      const message = cfErrorText(caught)
      const detail = cfErrorDetail(caught)
      const shown = detail ? `${message} — ${detail}` : message
      setError(shown)
      toast({ title: t('common.action_failed'), description: shown, tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const emailPlaceholder = account
    ? account.email
      ? cfT('cloudflare.accounts.email_edit_with_original', { email: account.email })
      : cfT('cloudflare.accounts.email_edit_placeholder')
    : cfT('cloudflare.accounts.email_placeholder')

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={account ? cfT('cloudflare.accounts.edit_modal_title') : cfT('cloudflare.accounts.add_modal_title')}
      width={520}
      dismissible={!busy}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>{t('common.cancel')}</Button>
          <Button type="submit" form={FORM_ID} loading={busy}>
            {account ? t('common.save') : cfT('cloudflare.accounts.add_account')}
          </Button>
        </>
      )}
    >
      <form id={FORM_ID} onSubmit={(event) => { void handleSubmit(event) }} className="grid gap-3">
        <Field label={cfT('cloudflare.accounts.account_name')} required>
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={cfT('cloudflare.accounts.account_name_placeholder')}
            autoComplete={NON_CREDENTIAL_AUTOCOMPLETE}
            maxLength={120}
            required
          />
        </Field>

        <Field label={cfT('cloudflare.accounts.auth_type')}>
          <Segmented
            value={authType}
            onChange={setAuthType}
            label={cfT('cloudflare.accounts.auth_type')}
            options={[
              { value: 'token', label: cfT('cloudflare.accounts.auth_type_token') },
              { value: 'global_key', label: cfT('cloudflare.accounts.auth_type_key') },
            ]}
          />
        </Field>

        {authType === 'token' ? (
          <Field label={cfT('cloudflare.accounts.api_token')}>
            <Input
              type="password"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder={account
                ? cfT('cloudflare.accounts.api_token_edit_placeholder')
                : cfT('cloudflare.accounts.api_token_placeholder')}
              autoComplete={NON_CREDENTIAL_AUTOCOMPLETE}
              spellCheck={false}
              maxLength={4096}
            />
          </Field>
        ) : (
          <>
            <Field label={cfT('cloudflare.accounts.email')}>
              <Input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder={emailPlaceholder}
                autoComplete={NON_CREDENTIAL_AUTOCOMPLETE}
                spellCheck={false}
                maxLength={254}
              />
            </Field>
            <Field label={cfT('cloudflare.accounts.api_key')}>
              <Input
                type="password"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                placeholder={account
                  ? cfT('cloudflare.accounts.api_key_edit_placeholder')
                  : cfT('cloudflare.accounts.api_key_placeholder')}
                autoComplete={NON_CREDENTIAL_AUTOCOMPLETE}
                spellCheck={false}
                maxLength={4096}
              />
            </Field>
          </>
        )}

        <Field
          label={cfT('cloudflare.accounts.cf_account_id')}
          hint={cfT('cloudflare.accounts.cf_account_id_hint')}
        >
          <div className="flex gap-2">
            <Input
              value={cfAccountId}
              onChange={(event) => setCfAccountId(event.target.value)}
              placeholder={cfT('cloudflare.accounts.cf_account_id_placeholder')}
              aria-label={cfT('cloudflare.accounts.cf_account_id')}
              autoComplete={NON_CREDENTIAL_AUTOCOMPLETE}
              spellCheck={false}
              maxLength={64}
              className="min-w-0 flex-1"
            />
            {!account && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => { void handleDiscover() }}
                loading={discovering}
                className="shrink-0 self-center"
              >
                {cfT('cloudflare.accounts.detect_accounts')}
              </Button>
            )}
          </div>
        </Field>

        {discovered.length > 1 && (
          <Field label={cfT('cloudflare.accounts.detect_choose')}>
            <Select
              value={cfAccountId}
              onChange={(event) => setCfAccountId(event.target.value)}
            >
              <option value="">{cfT('cloudflare.accounts.detect_choose_placeholder')}</option>
              {discovered.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name === item.id ? item.id : `${item.name} (${item.id})`}
                </option>
              ))}
            </Select>
          </Field>
        )}

        {!account && (
          <fieldset className="space-y-1.5">
            <legend className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
              {cfT('cloudflare.accounts.enable_features')}
            </legend>
            <div className="flex flex-wrap gap-x-3">
              {CLOUDFLARE_FEATURES.map((feature) => (
                <Checkbox
                  key={feature}
                  checked={features.includes(feature)}
                  onChange={(next) => toggleFeature(feature, next)}
                  label={featureLabel(feature)}
                />
              ))}
            </div>
          </fieldset>
        )}

        {error && (
          <p role="alert" className="rounded-[var(--r-sm)] bg-[var(--danger-soft)] px-2.5 py-1.5 text-[length:var(--text-11-5)] text-[var(--danger)]">
            {error}
          </p>
        )}
      </form>
    </Modal>
  )
}
