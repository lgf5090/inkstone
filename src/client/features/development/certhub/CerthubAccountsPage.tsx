/** Cert hub accounts page. */
import { useEffect, useState } from 'react'
import { Plus, ShieldCheck } from 'lucide-react'
import { t } from '../../../lib/i18n'
import { Badge, Button } from '../../../components/primitives'
import { SelectMenu } from '../../../components/select-menu'
import { Empty, Skeleton } from '../../../components/feedback'
import { Modal, confirm } from '../../../components/overlay'
import { CopyButton } from '../../../components/copy-button'
import type { CerthubAccountView, CerthubCa } from '../../../../shared/development/certhub/types'
import { api, caLabel, caOptions, toastError } from './certhub-app-support'
import { Info, Panel } from './CerthubShared'

const ACCOUNT_STATUS_TONE: Record<string, 'success' | 'danger' | 'neutral'> = {
  active: 'success',
  error: 'danger',
  deactivated: 'neutral',
}

export function AccountsPage() {
  const [accounts, setAccounts] = useState<CerthubAccountView[] | null>(null)
  const [choices, setChoices] = useState(() => caOptions())
  const [stagingAvailable, setStagingAvailable] = useState(false)
  const [environment, setEnvironment] = useState<'production' | 'staging'>('production')
  const [ca, setCa] = useState<CerthubCa>('lets-encrypt')
  const [busy, setBusy] = useState(false)
  const [detail, setDetail] = useState<CerthubAccountView | null>(null)
  const [error, setError] = useState(false)
  const load = () => {
    setError(false)
    api<{ items: CerthubAccountView[] }>('/accounts')
      .then((data) => setAccounts(data.items))
      .catch((reason) => { setError(true); toastError(reason) })
  }
  useEffect(() => {
    let cancelled = false
    load()
    api<{ enabledCas: CerthubCa[]; staging: boolean }>('/health')
      .then((health) => {
        if (cancelled) return
        const options = caOptions(health.enabledCas)
        if (options.length > 0) {
          setChoices(options)
          setCa((current) => options.some((option) => option.value === current) ? current : options[0]!.value)
        }
        setStagingAvailable(Boolean(health.staging))
      })
      .catch((reason) => {
        console.warn('[certhub] account health failed to load:', reason instanceof Error ? reason.name : 'unknown')
      })
    return () => { cancelled = true }
  }, [])
  const create = async () => {
    if (busy) return
    setBusy(true)
    try {
      await api('/accounts', { method: 'POST', body: { ca, environment } })
      load()
    } catch (reason) { toastError(reason) } finally { setBusy(false) }
  }
  const rotate = async (account: CerthubAccountView) => {
    const ok = await confirm({
      title: t('development.certhub.accounts.rotate'),
      description: t('development.certhub.accounts.rotate_confirm', { name: `${account.ca} (${account.environment})` }),
      tone: 'danger',
    })
    if (!ok) return
    try { await api(`/accounts/${account.id}/rotate`, { method: 'POST' }); load() } catch (reason) { toastError(reason) }
  }
  const grouped = (accounts ?? []).reduce<Record<string, CerthubAccountView[]>>((groups, account) => {
    const key = account.environment
    groups[key] = [...(groups[key] ?? []), account]
    return groups
  }, {})
  return (
    <Panel title={t('development.certhub.accounts.title')}>
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <SelectMenu label={t('development.certhub.accounts.ca')} value={ca} options={choices} onChange={setCa} size="sm" width={200} />
        {stagingAvailable ? (
          <SelectMenu
            label={t('development.certhub.accounts.environment')}
            value={environment}
            options={[
              { value: 'production', label: t('development.certhub.apply.environment_production') },
              { value: 'staging', label: t('development.certhub.apply.environment_staging') },
            ]}
            onChange={(value) => setEnvironment(value === 'staging' ? 'staging' : 'production')}
            size="sm"
            width={160}
          />
        ) : null}
        <Button onClick={create} loading={busy} disabled={busy} icon={<Plus size={14} />}>{t('development.certhub.accounts.create')}</Button>
      </div>
      {accounts === null ? <Skeleton className="h-24" /> : error && accounts.length === 0 ? (
        <Empty art="search" title={t('development.certhub.error.generic')} action={<Button onClick={load}>{t('common.retry')}</Button>} compact />
      ) : accounts.length === 0 ? <Empty art="starred" title={t('development.certhub.accounts.empty')} compact /> : (
        <div className="space-y-3">
          {(['production', 'staging'] as const).filter((env) => (grouped[env]?.length ?? 0) > 0).map((env) => (
            <div key={env} className="space-y-2">
              <div className="text-[length:var(--text-11-5)] font-medium text-[var(--text-tertiary)]">
                {t(env === 'staging' ? 'development.certhub.apply.environment_staging' : 'development.certhub.apply.environment_production')}
              </div>
              {grouped[env]!.map((account) => (
                <div key={account.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-[length:var(--text-12-5)] font-medium"><ShieldCheck size={14} aria-hidden="true" />{caLabel(account.ca)}</div>
                    <div className="mt-1 break-all text-[length:var(--text-11)] text-[var(--text-quaternary)]">{account.keyFingerprint || '-'}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge tone={ACCOUNT_STATUS_TONE[account.status] ?? 'neutral'}>{t(`development.certhub.accounts.status_${account.status}` as never)}</Badge>
                    <Button size="sm" onClick={() => setDetail(account)}>{t('development.certhub.dns.view')}</Button>
                    <Button size="sm" onClick={() => rotate(account)}>{t('development.certhub.accounts.rotate')}</Button>
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
      <Modal open={Boolean(detail)} onClose={() => setDetail(null)} title={t('development.certhub.accounts.title')} width={480}>
        {detail ? (
          <div className="space-y-1.5 text-[length:var(--text-12)]">
            <Info label={t('development.certhub.accounts.ca')} value={caLabel(detail.ca)} />
            <Info label={t('development.certhub.accounts.environment')} value={t(detail.environment === 'staging' ? 'development.certhub.apply.environment_staging' : 'development.certhub.apply.environment_production')} />
            <Info label={t('development.certhub.accounts.status')} value={t(`development.certhub.accounts.status_${detail.status}` as never)} />
            <Info label={t('development.certhub.accounts.account_url')} value={detail.accountUrl || '-'} />
            <Info label={t('development.certhub.accounts.directory_url')} value={detail.directoryUrl || '-'} />
            <Info label={t('development.certhub.accounts.fingerprint')} value={detail.keyFingerprint || '-'} />
            {detail.accountUrl ? <CopyButton text={detail.accountUrl} label={t('development.certhub.accounts.copy_url')} /> : null}
          </div>
        ) : null}
      </Modal>
    </Panel>
  )
}