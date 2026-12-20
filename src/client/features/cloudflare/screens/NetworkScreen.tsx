/**
 * Network & routing: load balancing, Bulk Redirects, Email Routing and Snippets.
 *
 * Four management surfaces that share one account/zone selector. Each tab owns its fetch and its
 * loading/empty/error states, so one Cloudflare product being unavailable (or not included in the
 * plan) never blanks the others. Writes are the create/delete pair plus the edits Cloudflare's API
 * actually supports: a load balancer PATCH and a whole-list redirect item replacement.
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
import { getDashboardZones } from '../api/dashboard'
import { useCfT, type CloudflareMessageKey } from '../i18n'
import { PanelError } from './dashboard/Panel'
import { HealthChecksPanel } from './network/HealthChecksPanel'
import { BulkRedirectsPanel } from './network/BulkRedirectsPanel'
import { EmailRoutingPanel } from './network/EmailRoutingPanel'
import { LoadBalancingPanel } from './network/LoadBalancingPanel'
import { SnippetsPanel } from './network/SnippetsPanel'

type NetworkTab = 'load-balancing' | 'health-checks' | 'bulk-redirects' | 'email-routing' | 'snippets'

const TABS: readonly { value: NetworkTab; labelKey: CloudflareMessageKey }[] = [
  { value: 'load-balancing', labelKey: 'cloudflare.network.tabs.load_balancing' },
  { value: 'health-checks', labelKey: 'cloudflare.network.tabs.health_checks' },
  { value: 'bulk-redirects', labelKey: 'cloudflare.network.tabs.bulk_redirects' },
  { value: 'email-routing', labelKey: 'cloudflare.network.tabs.email_routing' },
  { value: 'snippets', labelKey: 'cloudflare.network.tabs.snippets' },
]

export function NetworkScreen() {
  const tcf = useCfT()
  const [accounts, setAccounts] = useState<CloudflareAccount[]>([])
  const [accountId, setAccountId] = useState('')
  const [zones, setZones] = useState<Array<{ id: string; name: string }>>([])
  const [zoneId, setZoneId] = useState('')
  const [tab, setTab] = useState<NetworkTab>('load-balancing')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadAccounts, setReloadAccounts] = useState(0)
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
  }, [reloadAccounts])

  useEffect(() => {
    if (!accountId) return
    let cancelled = false
    void getDashboardZones(accountId)
      .then((body) => {
        if (cancelled) return
        setZones(body.zones)
        setZoneId((current) => body.zones.some((zone) => zone.id === current) ? current : body.zones[0]?.id ?? '')
      })
      .catch((failure: unknown) => {
        if (!cancelled) setError(cfErrorText(failure))
      })
    return () => { cancelled = true }
  }, [accountId])

  if (loading) return <div className="flex h-full items-center justify-center"><LoadingBlock /></div>
  if (error) return <div className="p-3"><PanelError message={error} onRetry={() => setReloadAccounts((value) => value + 1)} /></div>

  const accountOptions = accounts.map((account) => ({ value: account.id, label: account.name }))
  const zoneOptions = zones.map((zone) => ({ value: zone.id, label: zone.name }))
  const readOnly = accounts.find((account) => account.id === accountId)?.is_demo ?? false

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-3">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-[length:var(--text-18)] font-semibold text-[var(--text-primary)]">
          {tcf('cloudflare.network.title')}
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          <SelectMenu
            label={tcf('cloudflare.network.account')}
            value={accountId}
            options={accountOptions}
            onChange={setAccountId}
            size="sm"
            width={170}
            className="w-40"
          />
          <SelectMenu
            label={tcf('cloudflare.network.zone')}
            value={zoneId}
            options={zoneOptions}
            onChange={setZoneId}
            size="sm"
            width={190}
            className="w-44"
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

      <div key={`${tab}:${accountId}:${zoneId}:${refreshKey}`}>
        {tab === 'load-balancing' ? <LoadBalancingPanel accountId={accountId} zoneId={zoneId} readOnly={readOnly} /> : null}
        {tab === 'health-checks' ? <HealthChecksPanel accountId={accountId} zoneId={zoneId} readOnly={readOnly} /> : null}
        {tab === 'bulk-redirects' ? <BulkRedirectsPanel accountId={accountId} readOnly={readOnly} /> : null}
        {tab === 'email-routing' ? <EmailRoutingPanel accountId={accountId} zoneId={zoneId} readOnly={readOnly} /> : null}
        {tab === 'snippets' ? <SnippetsPanel accountId={accountId} zoneId={zoneId} readOnly={readOnly} /> : null}
      </div>
    </div>
  )
}
