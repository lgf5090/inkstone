/**
 * Developer platform: Queues, Durable Object namespaces and Hyperdrive.
 *
 * One account selector and three panels, each with its own fetch. Queues and Hyperdrive have the
 * create/delete pair Cloudflare offers; Durable Object namespaces are read-only because they are
 * created by deploying a Worker that declares the class.
 */
import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { CloudflareAccount } from '@shared/cloudflare/model'
import { LoadingBlock } from '../../../components/feedback'

import { Button } from '../../../components/primitives'
import { SelectMenu } from '../../../components/select-menu'
import { t as uiT } from '../../../lib/i18n'

import { accountsApi } from '../api/accounts'
import { cfErrorText } from '../api/client'

import { useCfT, type CloudflareMessageKey } from '../i18n'

import { PanelError } from './dashboard/Panel'
import { TurnstilePanel } from './platform/TurnstilePanel'
import { WorkersBuildsPanel } from './platform/WorkersBuildsPanel'

type PlatformTab = 'queues' | 'durable-objects' | 'hyperdrive' | 'turnstile' | 'builds'

const TABS: readonly { value: PlatformTab; labelKey: CloudflareMessageKey }[] = [
  { value: 'queues', labelKey: 'cloudflare.platform.tabs.queues' },
  { value: 'durable-objects', labelKey: 'cloudflare.platform.tabs.durable_objects' },
  { value: 'hyperdrive', labelKey: 'cloudflare.platform.tabs.hyperdrive' },
  { value: 'turnstile', labelKey: 'cloudflare.platform.tabs.turnstile' },
  { value: 'builds', labelKey: 'cloudflare.platform.tabs.builds' },
]

export { QueuePanel } from './PlatformQueuePanel'
export { DurableObjectsPanel, HyperdrivePanel } from './PlatformServicePanels'
import { QueuePanel } from './PlatformQueuePanel'
import { DurableObjectsPanel, HyperdrivePanel } from './PlatformServicePanels'

export function PlatformScreen() {
  const tcf = useCfT()
  const [accounts, setAccounts] = useState<CloudflareAccount[]>([])
  const [accountId, setAccountId] = useState('')
  const [tab, setTab] = useState<PlatformTab>('queues')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const [refreshKey, setRefreshKey] = useState(0)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void accountsApi.list({ pageSize: 100, filter: 'active' })
      .then((body) => {
        if (cancelled) return
        setAccounts(body.accounts)
        setAccountId((current) => current || body.accounts[0]?.id || '')
      })
      .catch((failure: unknown) => { if (!cancelled) setError(cfErrorText(failure)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [nonce])

  if (loading) return <div className="flex h-full items-center justify-center"><LoadingBlock /></div>
  if (error) return <div className="p-3"><PanelError message={error} onRetry={() => setNonce((value) => value + 1)} /></div>

  const readOnly = accounts.find((account) => account.id === accountId)?.is_demo ?? false
  const accountOptions = accounts.map((account) => ({ value: account.id, label: account.name }))

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-3">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-[length:var(--text-18)] font-semibold text-[var(--text-primary)]">
          {tcf('cloudflare.platform.title')}
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          <SelectMenu
            label={tcf('cloudflare.platform.account')}
            value={accountId}
            options={accountOptions}
            onChange={setAccountId}
            size="sm"
            width={170}
            className="w-40"
          />
          <Button size="sm" variant="secondary" icon={<RefreshCw size={14} />} onClick={() => setRefreshKey((value) => value + 1)}>
            {uiT('common.refresh')}
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap gap-1">
        {TABS.map((item) => (
          <Button
            key={item.value}
            size="sm"
            variant={tab === item.value ? 'primary' : 'secondary'}
            onClick={() => setTab(item.value)}
          >
            {tcf(item.labelKey)}
          </Button>
        ))}
      </div>

      <div key={`${tab}:${accountId}:${refreshKey}`}>
        {tab === 'queues' ? <QueuePanel accountId={accountId} readOnly={readOnly} /> : null}
        {tab === 'turnstile' ? <TurnstilePanel accountId={accountId} readOnly={readOnly} /> : null}
        {tab === 'builds' ? <WorkersBuildsPanel accountId={accountId} readOnly={readOnly} /> : null}        {tab === 'durable-objects' ? <DurableObjectsPanel accountId={accountId} readOnly={readOnly} /> : null}
        {tab === 'hyperdrive' ? <HyperdrivePanel accountId={accountId} readOnly={readOnly} /> : null}
      </div>
    </div>
  )
}

