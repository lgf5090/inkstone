/** Cert hub accounts page. */
import { useEffect, useState } from 'react'
import { Plus, ShieldCheck } from 'lucide-react'
import { t } from '../../../lib/i18n'
import { Badge, Button } from '../../../components/primitives'
import { SelectMenu } from '../../../components/select-menu'
import { Empty } from '../../../components/feedback'
import { confirm } from '../../../components/overlay'
import type { CerthubAccountView, CerthubCa } from '../../../../shared/development/certhub/types'
import { CA_OPTIONS, api, toastError } from './certhub-app-support'
import { Panel } from './CerthubShared'
export function AccountsPage() {
  const [accounts, setAccounts] = useState<CerthubAccountView[]>([])
  const [ca, setCa] = useState<CerthubCa>('lets-encrypt')
  const [busy, setBusy] = useState(false)
  const load = () => api<{ items: CerthubAccountView[] }>('/accounts').then((data) => setAccounts(data.items)).catch(toastError)
  useEffect(() => { void load() }, [])
  const create = async () => {
    setBusy(true)
    try { await api('/accounts', { method: 'POST', body: { ca } }); load() } catch (reason) { toastError(reason) } finally { setBusy(false) }
  }
  const rotate = async (id: string) => {
    if (!(await confirm({ title: t('development.certhub.accounts.rotate'), description: id, tone: 'danger' }))) return
    try { await api(`/accounts/${id}/rotate`, { method: 'POST' }); load() } catch (reason) { toastError(reason) }
  }
  return (
    <Panel title={t('development.certhub.accounts.title')}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SelectMenu label={t('development.certhub.accounts.ca')} value={ca} options={CA_OPTIONS.filter((option) => !option.disabled)} onChange={setCa} size="sm" width={200} />
        <Button onClick={create} loading={busy} icon={<Plus size={14} />}>{t('development.certhub.accounts.create')}</Button>
      </div>
      {accounts.length === 0 ? <Empty art="starred" title={t('development.certhub.accounts.empty')} compact /> : (
        <div className="space-y-2">
          {accounts.map((account) => (
            <div key={account.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-[length:var(--text-12-5)] font-medium"><ShieldCheck size={14} />{account.ca}</div>
                <div className="mt-1 break-all text-[length:var(--text-11)] text-[var(--text-quaternary)]">{account.keyFingerprint || '-'}</div>
              </div>
              <div className="flex items-center gap-2"><Badge tone={account.status === 'active' ? 'success' : 'danger'}>{account.status}</Badge><Button size="sm" onClick={() => rotate(account.id)}>{t('development.certhub.accounts.rotate')}</Button></div>
            </div>
          ))}
        </div>
      )}
    </Panel>
  )
}
