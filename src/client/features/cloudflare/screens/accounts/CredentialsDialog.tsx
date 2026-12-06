/**
 * The credential viewer.
 *
 * The summary never carries a plaintext secret: it shows the identity and a mask. Revealing the
 * values costs the current account password, which the server verifies again (with its own attempt
 * throttle) before it decrypts the bundle, and the reveal is what writes the audit row.
 *
 * A secret on screen is a secret in a screenshot, a recording and an unattended window, so the
 * dialog drops the revealed values when it closes and again sixty seconds after the reveal. Seeing
 * them a second time costs one more verified fetch, which is the trail this dialog exists to keep.
 */
import { useEffect, useState, type FormEvent } from 'react'
import type {
  CloudflareAccount,
  CloudflareAccountCredentials,
  CloudflareCredentialSecrets,
} from '@shared/cloudflare/model'
import { t } from '../../../../lib/i18n'
import { Badge, Button } from '../../../../components/primitives'
import { Field, Input } from '../../../../components/form'
import { LoadingBlock } from '../../../../components/feedback'
import { Modal } from '../../../../components/overlay'
import { CopyButton } from '../../components/CopyButton'
import { accountsApi } from '../../api/accounts'
import { cfErrorText } from '../../api/client'
import { cfT } from '../../i18n'
import { authTypeLabel } from './labels'

const CREDENTIALS_VISIBLE_MS = 60_000

export function CredentialsDialog({
  open,
  account,
  onClose,
}: {
  open: boolean
  account: CloudflareAccount | null
  onClose: () => void
}) {
  const [data, setData] = useState<CloudflareAccountCredentials | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [revealed, setRevealed] = useState<CloudflareCredentialSecrets | null>(null)
  const [password, setPassword] = useState('')
  const [revealing, setRevealing] = useState(false)
  const [revealError, setRevealError] = useState<string | null>(null)
  const [hidden, setHidden] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const accountId = account?.id ?? null

  useEffect(() => {
    if (!open || !accountId) {
      setData(null)
      setError(null)
      setRevealed(null)
      setPassword('')
      setRevealError(null)
      setHidden(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    setData(null)
    setRevealed(null)
    setPassword('')
    setRevealError(null)
    setHidden(false)
    accountsApi.credentials(accountId)
      .then((next) => {
        if (!cancelled) setData(next)
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(cfErrorText(caught))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [open, accountId, attempt])

  useEffect(() => {
    if (!open || !revealed) return
    const timer = window.setTimeout(() => {
      setRevealed(null)
      setHidden(true)
    }, CREDENTIALS_VISIBLE_MS)
    return () => window.clearTimeout(timer)
  }, [open, revealed])

  async function handleReveal(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (!accountId || !password) return
    setRevealing(true)
    setRevealError(null)
    try {
      const next = await accountsApi.revealCredentials(accountId, password)
      setRevealed(next)
      setPassword('')
      setHidden(false)
    } catch (caught) {
      setRevealError(cfErrorText(caught))
    } finally {
      setRevealing(false)
    }
  }

  const hasSecret = Boolean(data?.has_api_token || data?.has_api_key)

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={cfT('cloudflare.accounts.cred_modal_title')}
      width={520}
      footer={<Button variant="secondary" onClick={onClose}>{t('common.close')}</Button>}
    >
      {loading && <LoadingBlock label={t('common.loading')} />}
      {!loading && error && (
        <div role="alert" className="flex flex-col gap-2 rounded-[var(--r-sm)] bg-[var(--danger-soft)] p-3 text-[length:var(--text-12)] text-[var(--danger)]">
          <span>{cfT('cloudflare.accounts.msg.get_cred_failed', { error })}</span>
          <Button size="sm" variant="secondary" onClick={() => setAttempt((value) => value + 1)}>
            {t('common.retry')}
          </Button>
        </div>
      )}
      {!loading && !error && data && (
        <div className="grid gap-3">
          <p className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-2.5 text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {cfT('cloudflare.accounts.cred_warning')} {cfT('cloudflare.accounts.cred_auto_hide')}
          </p>
          <dl className="grid gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-3 text-[length:var(--text-12-5)]">
            <SummaryRow label={cfT('cloudflare.accounts.account_name')} value={data.name} />
            <SummaryRow label={cfT('cloudflare.accounts.table.account_id')} value={data.cf_account_id || '—'} mono />
            <div className="flex items-center justify-between gap-3">
              <dt className="text-[var(--text-tertiary)]">{cfT('cloudflare.accounts.auth_type')}</dt>
              <dd className="m-0">
                <Badge tone={data.auth_type === 'token' ? 'accent' : 'warning'}>{authTypeLabel(data.auth_type)}</Badge>
              </dd>
            </div>
            {data.auth_type === 'global_key' && (
              <SummaryRow label={cfT('cloudflare.accounts.email')} value={data.email || '—'} />
            )}
          </dl>
          {data.api_token && <MaskedRow label={cfT('cloudflare.accounts.api_token')} value={data.api_token} />}
          {data.api_key && <MaskedRow label={cfT('cloudflare.accounts.api_key')} value={data.api_key} />}
          {revealed && (
            <>
              <p role="status" className="rounded-[var(--r-sm)] bg-[var(--bg-sunken)] p-2.5 text-[length:var(--text-12)] text-[var(--text-secondary)]">
                {cfT('cloudflare.accounts.cred_auto_hide')}
              </p>
              {revealed.api_token && <SecretRow label={cfT('cloudflare.accounts.api_token')} value={revealed.api_token} />}
              {revealed.api_key && <SecretRow label={cfT('cloudflare.accounts.api_key')} value={revealed.api_key} />}
            </>
          )}
          {!revealed && hasSecret && (
            <form onSubmit={(event) => { void handleReveal(event) }} className="grid gap-2">
              {hidden && (
                <p role="status" className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                  {cfT('cloudflare.accounts.cred_hidden')}
                </p>
              )}
              <Field label={cfT('cloudflare.accounts.cred_reveal_password')}>
                <Input
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete="current-password"
                  spellCheck={false}
                />
              </Field>
              {revealError && (
                <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{revealError}</p>
              )}
              <div className="flex justify-end">
                <Button type="submit" size="sm" loading={revealing} disabled={!password}>
                  {cfT('cloudflare.accounts.cred_reveal_action')}
                </Button>
              </div>
            </form>
          )}
        </div>
      )}
    </Modal>
  )
}

function SummaryRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-[var(--text-tertiary)]">{label}</dt>
      <dd className={`m-0 min-w-0 truncate text-right ${mono ? 'font-mono text-[length:var(--text-11-5)]' : ''}`} title={value}>
        {value}
      </dd>
    </div>
  )
}

function MaskedRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="space-y-1">
      <span className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{label}</span>
      <Input
        readOnly
        value={value}
        aria-label={label}
        autoComplete="off"
        spellCheck={false}
        className="font-mono text-[length:var(--text-12)]"
      />
    </div>
  )
}

function SecretRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="space-y-1">
      <span className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{label}</span>
      <div className="flex items-center gap-1">
        <Input
          readOnly
          type="password"
          value={value}
          aria-label={label}
          autoComplete="off"
          spellCheck={false}
          className="font-mono text-[length:var(--text-12)]"
        />
        <CopyButton text={value} />
      </div>
    </div>
  )
}
