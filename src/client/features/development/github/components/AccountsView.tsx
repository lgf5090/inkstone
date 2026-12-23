import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { CheckCircle2, Copy, ExternalLink, Eye, EyeOff, KeyRound, Loader2, LogIn, ShieldCheck, Trash2 } from 'lucide-react'
import type { GithubAccountView, GithubDeviceFlowPoll, GithubDeviceFlowStart } from '@shared/development/github/types'
import { localeTag, t } from '../../../../lib/i18n'
import { isImeComposing, isEnterKey } from '../../../../lib/ime'
import { Button, Badge, IconButton } from '../../../../components/primitives'
import { Input } from '../../../../components/form'
import { Empty } from '../../../../components/feedback'
import { Modal, confirm } from '../../../../components/overlay'
import { useUi } from '../../../../store/ui'
import { GithubIcon } from './GithubIcon'
import { GithubAvatar } from './GithubAvatar'

export function AccountsView({
  accounts,
  activeAccountId,
  onSetActive,
  onAdd,
  onDeviceStart,
  onDevicePoll,
  deviceFlowEnabled = false,
  onDelete,
}: {
  accounts: GithubAccountView[]
  activeAccountId: string | null
  onSetActive: (id: string) => void
  onAdd: (token: string) => Promise<GithubAccountView>
  onDeviceStart?: () => Promise<GithubDeviceFlowStart>
  onDevicePoll?: (deviceCode: string) => Promise<GithubDeviceFlowPoll>
  deviceFlowEnabled?: boolean
  onDelete: (id: string) => Promise<void>
}) {
  const toast = useUi((state) => state.toast)
  const [token, setToken] = useState('')
  const [showToken, setShowToken] = useState(false)
  const [pending, setPending] = useState(false)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [tokenError, setTokenError] = useState<string | null>(null)
  const [accountError, setAccountError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const tokenErrorId = useId()
  const [deviceFlow, setDeviceFlow] = useState<(GithubDeviceFlowStart & { expiresAt: number }) | null>(null)
  const [devicePending, setDevicePending] = useState(false)
  const [deviceError, setDeviceError] = useState<string | null>(null)
  const deviceFlowRef = useRef(deviceFlow)
  deviceFlowRef.current = deviceFlow

  useEffect(() => {
    if (!deviceFlow || !onDevicePoll) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let interval = Math.max(5, deviceFlow.interval)
    const tick = async () => {
      if (Date.now() >= deviceFlow.expiresAt) {
        if (cancelled) return
        setDeviceFlow(null)
        setDeviceError(t('development.github.accounts.device_expired'))
        return
      }
      try {
        const result = await onDevicePoll(deviceFlow.deviceCode)
        if (cancelled) return
        if (result.account) {
          setDeviceFlow(null)
          if (result.account.gistScope === false) {
            toast({ title: t('development.github.accounts.gist_scope_warning'), tone: 'warning' })
          }
          setSuccess(t('development.github.accounts.device_added', { username: result.account.username }))
          return
        }
        if (result.slowDown) interval = Math.min(60, interval + 5)
        timer = setTimeout(() => { void tick() }, interval * 1000)
      } catch (cause) {
        if (cancelled) return
        setDeviceFlow(null)
        setDeviceError(cause instanceof Error ? cause.message : t('development.github.accounts.device_failed'))
      }
    }
    timer = setTimeout(() => { void tick() }, interval * 1000)
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [deviceFlow, onDevicePoll, toast])

  const startDevice = useCallback(async () => {
    if (!onDeviceStart) return
    setDevicePending(true)
    setDeviceError(null)
    setTokenError(null)
    setSuccess(null)
    try {
      const flow = await onDeviceStart()
      setDeviceFlow({ ...flow, expiresAt: Date.now() + flow.expiresIn * 1000 })
    } catch (cause) {
      setDeviceError(cause instanceof Error ? cause.message : t('development.github.accounts.device_failed'))
    } finally {
      setDevicePending(false)
    }
  }, [onDeviceStart])

  const cancelDevice = () => {
    if (!deviceFlowRef.current) return
    setDeviceFlow(null)
    setDeviceError(null)
  }

  const copyUserCode = async () => {
    if (!deviceFlowRef.current) return
    try {
      await navigator.clipboard.writeText(deviceFlowRef.current.userCode)
      toast({ title: t('development.github.accounts.device_code_copied'), tone: 'success' })
    } catch {
      setDeviceError(t('development.github.accounts.device_copy_failed'))
    }
  }

  const add = async () => {
    const trimmed = token.trim()
    if (!trimmed) {
      setTokenError(t('development.github.accounts.token_required'))
      return
    }
    setPending(true)
    setTokenError(null)
    setAccountError(null)
    setSuccess(null)
    try {
      const account = await onAdd(trimmed)
      if (account.gistScope === false) {
        toast({ title: t('development.github.accounts.gist_scope_warning'), tone: 'warning' })
      }
      setSuccess(t('development.github.accounts.added_plain'))
      setToken('')
    } catch (cause) {
      setTokenError(cause instanceof Error ? cause.message : t('development.github.accounts.add_failed'))
    } finally {
      setPending(false)
    }
  }

  const remove = async (account: GithubAccountView) => {
    const ok = await confirm({
      title: t('development.github.accounts.delete'),
      description: t('development.github.accounts.delete_confirm', { username: account.username }),
      confirmLabel: t('common.delete'),
      tone: 'danger',
    })
    if (!ok) return
    setDeleting(account.id)
    setTokenError(null)
    setAccountError(null)
    setSuccess(null)
    try {
      await onDelete(account.id)
      setSuccess(t('development.github.accounts.deleted'))
    } catch (cause) {
      setAccountError(cause instanceof Error ? cause.message : t('development.github.accounts.delete_failed'))
    } finally {
      setDeleting(null)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="flex items-start gap-2 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-3 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
        <ShieldCheck size={15} className="mt-0.5 shrink-0 text-[var(--accent)]" />
        <div>
          <p className="font-medium text-[var(--text-secondary)]">{t('development.github.accounts.desc_title')}</p>
          <p className="mt-0.5">{t('development.github.accounts.desc')}</p>
          <p className="mt-1 text-[var(--text-tertiary)]">{t('development.github.accounts.current_scope_hint')}</p>
        </div>
      </div>

      <div className="min-h-0 flex-1">
        {accounts.length === 0 ? (
          <Empty art="select" title={t('development.github.accounts.empty')} />
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {accounts.map((account) => (
              <div key={account.id} className="flex items-center gap-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] p-3">
                <GithubAvatar src={account.avatarUrl} name={account.username} size={36} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[length:var(--text-13)] font-medium">{account.username}</p>
                  <p className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                    {t('development.github.accounts.added_at', { date: new Date(account.createdAt).toLocaleDateString(localeTag()) })}
                  </p>
                </div>
                {activeAccountId === account.id
                  ? <Badge tone="accent">{t('development.github.accounts.current')}</Badge>
                  : <Button variant="ghost" size="sm" onClick={() => onSetActive(account.id)}>{t('development.github.accounts.set_current')}</Button>}
                <a href={`https://github.com/${encodeURIComponent(account.username)}`} target="_blank" rel="noopener noreferrer" className="shrink-0 rounded p-1.5 text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]" title={t('development.github.accounts.open_profile')}>
                  <ExternalLink size={14} />
                </a>
                <IconButton label={t('development.github.accounts.delete_token', { username: account.username })} size="sm" onClick={() => void remove(account)} disabled={deleting === account.id}>
                  {deleting === account.id ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                </IconButton>
              </div>
            ))}
          </div>
        )}
      </div>

      {accountError && <p className="text-[length:var(--text-11)] text-[var(--danger)]" role="alert">{accountError}</p>}
      {deviceFlowEnabled && onDeviceStart && (
        <div className="shrink-0 space-y-2 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-[length:var(--text-12)] font-medium">{t('development.github.accounts.device_title')}</p>
              <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.github.accounts.device_desc')}</p>
            </div>
            <Button size="sm" onClick={() => void startDevice()} disabled={devicePending || Boolean(deviceFlow)} loading={devicePending}>
              <LogIn size={13} /> {t('development.github.accounts.device_start')}
            </Button>
          </div>
          {deviceFlow && (
            <div className="space-y-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
              <ol className="list-inside list-decimal space-y-1 text-[length:var(--text-11-5)] text-[var(--text-secondary)]">
                <li>
                  <a href={deviceFlow.verificationUri} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline">
                    {t('development.github.accounts.device_open_link')} <ExternalLink size={11} />
                  </a>
                </li>
                <li>{t('development.github.accounts.device_enter_code')}</li>
              </ol>
              <div className="flex flex-wrap items-center gap-2">
                <code className="rounded bg-[var(--bg-inset)] px-2 py-1 font-mono text-[length:var(--text-15)] font-semibold tracking-wider">{deviceFlow.userCode}</code>
                <Button variant="ghost" size="sm" onClick={() => void copyUserCode()}><Copy size={12} /> {t('development.github.accounts.device_copy')}</Button>
                <span role="status" className="inline-flex items-center gap-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  <Loader2 size={11} className="animate-spin" /> {t('development.github.accounts.device_waiting')}
                </span>
                <Button variant="ghost" size="sm" onClick={cancelDevice}>{t('common.cancel')}</Button>
              </div>
            </div>
          )}
          {deviceError && <p className="text-[length:var(--text-11)] text-[var(--danger)]" role="alert">{deviceError}</p>}
          {success && !deviceFlow && <p role="status" className="flex items-center gap-1 text-[length:var(--text-11)] text-[var(--success)]"><CheckCircle2 size={12} /> {success}</p>}
        </div>
      )}
      <div className="shrink-0 space-y-2 rounded-[var(--r-lg)] border border-[var(--border-subtle)] p-3">
        <label htmlFor="github-account-token" className="text-[length:var(--text-12)] font-medium">{t('development.github.accounts.add_new')}</label>
        <div className="flex items-center gap-2">
          <Input
            id="github-account-token"
            type={showToken ? 'text' : 'password'}
            value={token}
            onChange={(event) => { setToken(event.target.value); setTokenError(null) }}
            onKeyDown={(event) => { if (isImeComposing(event)) return; if (isEnterKey(event) && token.trim() && !pending) { event.preventDefault(); void add() } }}
            aria-invalid={Boolean(tokenError)}
            aria-describedby={tokenError ? tokenErrorId : undefined}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder={t('development.github.accounts.token_placeholder')}
            className="h-9 pr-11 font-mono text-[length:var(--text-12)] md:pr-9"
            leading={<KeyRound size={13} />}
            trailing={<IconButton label={showToken ? t('development.github.accounts.hide_token') : t('development.github.accounts.show_token')} size="sm" onClick={() => setShowToken((value) => !value)}>{showToken ? <EyeOff size={13} /> : <Eye size={13} />}</IconButton>}
          />
          <Button size="sm" onClick={() => void add()} disabled={pending || !token.trim()} loading={pending}>
            {t('development.github.accounts.add')}
          </Button>
        </div>
        <p className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">
          {t('development.github.accounts.token_hint')} <code className="rounded bg-[var(--bg-inset)] px-1">{t('development.github.accounts.token_scope')}</code>{t('development.github.accounts.token_hint2')}
        </p>
        <a href="https://github.com/settings/tokens/new?scopes=gist" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[length:var(--text-11)] text-[var(--accent)] hover:underline">
          <ExternalLink size={12} /> {t('development.github.accounts.create_token_link')}
        </a>
        <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.github.accounts.fine_grained_hint')}</p>
        <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[length:var(--text-11)] text-[var(--accent)] hover:underline">
          <ExternalLink size={12} /> {t('development.github.accounts.create_fine_grained_link')}
        </a>
        {tokenError && <p id={tokenErrorId} className="text-[length:var(--text-11)] text-[var(--danger)]" role="alert">{tokenError}</p>}
        {success && !deviceFlowEnabled && <p role="status" className="flex items-center gap-1 text-[length:var(--text-11)] text-[var(--success)]"><CheckCircle2 size={12} /> {success}</p>}
      </div>
    </div>
  )
}

export function AccountsDialog({
  open,
  onClose,
  accounts,
  activeAccountId,
  onSetActive,
  onAdd,
  onDeviceStart,
  onDevicePoll,
  deviceFlowEnabled,
  onDelete,
}: {
  open: boolean
  onClose: () => void
  accounts: GithubAccountView[]
  activeAccountId: string | null
  onSetActive: (id: string) => void
  onAdd: (token: string) => Promise<GithubAccountView>
  onDeviceStart?: () => Promise<GithubDeviceFlowStart>
  onDevicePoll?: (deviceCode: string) => Promise<GithubDeviceFlowPoll>
  deviceFlowEnabled?: boolean
  onDelete: (id: string) => Promise<void>
}) {
  return (
    <Modal open={open} onClose={onClose} title={<span className="inline-flex items-center gap-2"><GithubIcon className="size-4" /> {t('development.github.accounts.title')}</span>} description={t('development.github.accounts.title_desc')} width={680}>
      <AccountsView accounts={accounts} activeAccountId={activeAccountId} onSetActive={onSetActive} onAdd={onAdd} onDeviceStart={onDeviceStart} onDevicePoll={onDevicePoll} deviceFlowEnabled={deviceFlowEnabled} onDelete={onDelete} />
    </Modal>
  )
}
