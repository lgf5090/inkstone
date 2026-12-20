/**
 * The Cloudflare dashboard: quota cards, resources and usage, zone traffic, recent activity.
 *
 * The screen owns only the quota read, because every other panel needs the account list it returns.
 * Each panel then loads its own data and shows its own loading, empty and error states, so one
 * Cloudflare product being unreachable cannot blank the screen.
 */
import { useEffect, useState } from 'react'
import { Star, StarOff } from 'lucide-react'
import type { AccountQuotaView } from '@shared/cloudflare/model'
import { LoadingBlock } from '../../../components/feedback'
import { Modal } from '../../../components/overlay'
import { Badge, Button, IconButton } from '../../../components/primitives'
import { SearchField } from '../components/SearchField'
import { SelectMenu } from '../../../components/select-menu'
import { cfErrorText } from '../api/client'
import { getQuota } from '../api/dashboard'
import { navigateToAddress } from '../../../lib/app-history'
import { cloudflareScreenPath } from '../cloudflare-address'
import { formatClockTime } from '../lib/format'
import { useCfT } from '../i18n'
import {
  QUOTA_RESOURCE_ORDER,
  quotaResourceLabel,
  quotaTone,
  quotaPlanLabel,
  quotaUsedPercent,
  quotaValueText,
} from '../lib/quota-view'
import { CompactAccountCard } from './dashboard/CompactAccountCard'
import { Panel, PanelEmpty, PanelError } from './dashboard/Panel'
import { AlertCenterPanel } from './dashboard/AlertCenterPanel'
import { GuideDialog } from './dashboard/GuideDialog'
import { PinnedPanel, readPins, writePins, type PinnedResource } from './dashboard/PinnedPanel'
import { RuleDraftPanel } from './dashboard/RuleDraftPanel'
import { ResourcesPanel } from './dashboard/ResourcesPanel'
import { TrafficPanel } from './dashboard/TrafficPanel'
import { AuditLogPanel } from './dashboard/AuditLogPanel'
import { CloudflareAuditPanel } from './dashboard/CloudflareAuditPanel'
import { StatusPanel } from './dashboard/StatusPanel'
import { SubscriptionPanel } from './dashboard/SubscriptionPanel'

type AccountSort = 'name' | 'name-desc' | 'usage-desc' | 'usage-asc'

/** How many times a stale quota answer is re-fetched while the background Cloudflare sync lands. */
const QUOTA_AUTO_RETRIES = 2
const QUOTA_RETRY_MS = 3_000

function formatCompact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (value >= 1_000) return `${Math.round(value / 1_000)}K`
  return String(value)
}

function maxUsage(account: AccountQuotaView): number {
  return Math.max(0, ...account.resources.map(quotaUsedPercent))
}

export function DashboardScreen() {
  const tcf = useCfT()
  const [quota, setQuota] = useState<AccountQuotaView[] | null>(null)
  const [syncedAt, setSyncedAt] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [autoRetries, setAutoRetries] = useState(0)
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<AccountSort>('name')
  const [detail, setDetail] = useState<AccountQuotaView | null>(null)
  const [pins, setPins] = useState<PinnedResource[]>(() => readPins())
  const [guideOpen, setGuideOpen] = useState(false)

  function togglePin(accountId: string, resource: string): void {
    setPins((current) => {
      const exists = current.some((pin) => pin.accountId === accountId && pin.resource === resource)
      const next = exists
        ? current.filter((pin) => !(pin.accountId === accountId && pin.resource === resource))
        : [...current, { accountId, resource }]
      writePins(next)
      return next
    })
  }

  useEffect(() => {
    let cancelled = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    setLoading(true)
    setError(null)
    void getQuota()
      .then((body) => {
        if (cancelled) return
        setQuota(body.accounts)
        setSyncedAt(body.syncedAt)
        // The server answers from storage while Cloudflare refreshes behind the response; ask again
        // shortly so the numbers the sync just produced actually reach the cards.
        if (body.stale && autoRetries < QUOTA_AUTO_RETRIES) {
          retryTimer = setTimeout(() => {
            if (!cancelled) setAutoRetries((count) => count + 1)
          }, QUOTA_RETRY_MS)
        }
      })
      .catch((failure: unknown) => {
        if (!cancelled) setError(cfErrorText(failure))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
      if (retryTimer) clearTimeout(retryTimer)
    }
  }, [reload, autoRetries])

  function reloadQuota(): void {
    setAutoRetries(0)
    setReload((value) => value + 1)
  }

  const accounts = quota ?? []
  const noAccounts = !loading && !error && quota !== null && accounts.length === 0
  const withResources = accounts.filter((account) => account.resources.length > 0)
  const query = search.trim().toLowerCase()
  const visible = withResources
    .filter((account) => !query
      || account.account_name.toLowerCase().includes(query)
      || account.account_id.toLowerCase().includes(query)
      || account.resources.some((row) => quotaResourceLabel(row.resource).toLowerCase().includes(query)))
    .sort((left, right) => {
      switch (sort) {
        case 'name-desc':
          return right.account_name.localeCompare(left.account_name)
        case 'usage-desc':
          return maxUsage(right) - maxUsage(left)
        case 'usage-asc':
          return maxUsage(left) - maxUsage(right)
        default:
          return left.account_name.localeCompare(right.account_name)
      }
    })

  const aiExhausted = withResources.filter((account) => (
    account.resources.some((row) => row.resource === 'ai_neurons' && row.exhausted)
  )).length
  const browserExhausted = withResources.filter((account) => (
    account.resources.some((row) => row.resource === 'browser_render_seconds' && row.exhausted)
  )).length
  const totals = {
    ai: withResources.reduce((sum, account) => (
      sum + (account.resources.find((row) => row.resource === 'ai_neurons')?.count ?? 0)
    ), 0),
    workers: withResources.reduce((sum, account) => (
      sum + (account.resources.find((row) => row.resource === 'workers_requests')?.count ?? 0)
    ), 0),
    browser: withResources.reduce((sum, account) => (
      sum + (account.resources.find((row) => row.resource === 'browser_render_seconds')?.count ?? 0)
    ), 0),
  }

  const sortOptions = [
    { value: 'name', label: tcf('cloudflare.dashboard.sort_name_asc') },
    { value: 'name-desc', label: tcf('cloudflare.dashboard.sort_name_desc') },
    { value: 'usage-desc', label: tcf('cloudflare.dashboard.sort_usage_desc') },
    { value: 'usage-asc', label: tcf('cloudflare.dashboard.sort_usage_asc') },
  ] as const

  const detailResources = detail
    ? QUOTA_RESOURCE_ORDER
      .filter((key) => detail.resources.some((row) => row.resource === key))
      .map((key) => detail.resources.find((row) => row.resource === key)!)
    : []

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-3">
      <header className="flex flex-wrap items-center gap-2">
        <h1 className="text-[length:var(--text-18)] font-semibold text-[var(--text-primary)]">
          {tcf('cloudflare.dashboard.title')}
        </h1>
        <Button size="sm" variant="secondary" className="ml-auto" onClick={() => setGuideOpen(true)}>
          {tcf('cloudflare.dashboard.guide')}
        </Button>
      </header>

      <Panel
        title={tcf('cloudflare.dashboard.today_quota')}
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            <SelectMenu
              label={tcf('cloudflare.dashboard.sort_by')}
              value={sort}
              options={sortOptions}
              onChange={setSort}
              size="sm"
              width={180}
              className="w-40"
            />
            <SearchField
              value={search}
              onChange={setSearch}
              placeholder={tcf('cloudflare.dashboard.search_accounts')}
              label={tcf('cloudflare.dashboard.search_accounts')}
              className="w-48"
            />
          </div>
        )}
        bodyClassName="space-y-3"
      >
        {error ? <PanelError message={error} onRetry={reloadQuota} /> : null}
        {loading && quota === null ? (
          <LoadingBlock />
        ) : withResources.length === 0 ? (
          error ? null : noAccounts ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--r-md)] bg-[var(--bg-sunken)] px-3 py-2.5">
              <p className="min-w-0 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                {tcf('cloudflare.dashboard.no_accounts_hint')}
              </p>
              <Button size="sm" variant="primary" onClick={() => navigateToAddress(cloudflareScreenPath('accounts'))}>
                {tcf('cloudflare.dashboard.add_account')}
              </Button>
            </div>
          ) : <PanelEmpty>{tcf('cloudflare.dashboard.no_account_data')}</PanelEmpty>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge>
                {withResources.length} {tcf('cloudflare.dashboard.accounts')}
              </Badge>
              {aiExhausted > 0 ? (
                <Badge tone="danger">
                  {tcf('cloudflare.compact_card.ai_neurons')} {aiExhausted}
                </Badge>
              ) : null}
              {browserExhausted > 0 ? (
                <Badge tone="danger">
                  {tcf('cloudflare.compact_card.browser_render')} {browserExhausted}
                </Badge>
              ) : null}
              <Badge tone="accent">
                {tcf('cloudflare.compact_card.ai_neurons')} {formatCompact(totals.ai)}
              </Badge>
              <Badge>
                {tcf('cloudflare.compact_card.workers_requests')} {formatCompact(totals.workers)}
              </Badge>
              {totals.browser > 0 ? (
                <Badge>
                  {tcf('cloudflare.compact_card.browser_render')} {tcf('cloudflare.browser_render.format_seconds', { s: formatCompact(totals.browser) })}
                </Badge>
              ) : null}
              {syncedAt !== null ? (
                <span className="ml-auto text-[length:var(--text-11)] tabular-nums text-[var(--text-tertiary)]">
                  {tcf('cloudflare.dashboard.quota_synced_at', { time: formatClockTime(syncedAt) })}
                </span>
              ) : null}
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5 xl:grid-cols-8">
              {visible.map((account) => (
                <CompactAccountCard
                  key={account.account_id}
                  account={account}
                  onOpen={() => setDetail(account)}
                />
              ))}
            </div>
            {visible.length === 0 ? (
              <PanelEmpty>{tcf('cloudflare.dashboard.no_account_data')}</PanelEmpty>
            ) : null}
          </>
        )}
      </Panel>

      {noAccounts ? null : (
        <>
          <ResourcesPanel accounts={accounts} />
          <TrafficPanel accounts={accounts} />
        </>
      )}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        <AlertCenterPanel accounts={accounts} />
        <PinnedPanel
          accounts={accounts}
          pins={pins}
          onUnpin={(pin) => togglePin(pin.accountId, pin.resource)}
        />
        <RuleDraftPanel />
      </div>
      <AuditLogPanel />
      <CloudflareAuditPanel accounts={accounts} />
      <SubscriptionPanel accounts={accounts} />
      <StatusPanel />

      <Modal
        open={detail !== null}
        onClose={() => setDetail(null)}
        title={detail?.account_name ?? ''}
        width={420}
      >
        {detailResources.length === 0 ? (
          <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            {tcf('cloudflare.compact_card.no_data')}
          </p>
        ) : (
          <div className="space-y-3">
            {detail ? (
              <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                {tcf('cloudflare.dashboard.plan')}: {quotaPlanLabel(detail.plan)}
              </p>
            ) : null}
            {detailResources.map((row) => {
              const label = quotaResourceLabel(row.resource)
              const percent = quotaUsedPercent(row)
              const pinned = pins.some((pin) => pin.accountId === detail?.account_id && pin.resource === row.resource)
              return (
                <div key={row.resource}>
                  <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-[length:var(--text-12)]">
                    <span className="flex items-center gap-1.5 text-[var(--text-primary)]">
                      {label}
                      <IconButton
                        label={pinned ? tcf('cloudflare.dashboard.unpin') : tcf('cloudflare.dashboard.pin')}
                        size="xs"
                        onClick={() => { if (detail) togglePin(detail.account_id, row.resource) }}
                      >
                        {pinned ? <StarOff size={12} /> : <Star size={12} />}
                      </IconButton>
                      {row.exhausted ? (
                        <Badge tone="danger">{tcf('cloudflare.compact_card.exhausted')}</Badge>
                      ) : null}
                    </span>
                    <span className="tabular-nums text-[var(--text-tertiary)]">{quotaValueText(row)}</span>
                  </div>
                  <div
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={percent}
                    aria-valuetext={`${percent}%`}
                    aria-label={`${label}: ${percent}%`}
                    className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-sunken)]"
                  >
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${percent}%`, backgroundColor: quotaTone(percent) }}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </Modal>
      <GuideDialog open={guideOpen} onClose={() => setGuideOpen(false)} />
    </div>
  )
}
