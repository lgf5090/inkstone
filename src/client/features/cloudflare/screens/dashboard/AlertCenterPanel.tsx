/**
 * Quota trouble, gathered from the same account read the cards below use.
 *
 * An alert is not a second data source: a resource is listed when it is exhausted or has crossed the
 * high-water mark. The panel is the first thing on the dashboard after the cards, so a reader who
 * needs to act does not have to open every account to find out which one is out.
 */
import type { AccountQuotaView } from '@shared/cloudflare/model'
import { Badge, Button } from '../../../../components/primitives'
import { navigateToAddress } from '../../../../lib/app-history'
import { cloudflareScreenPath } from '../../cloudflare-address'
import { useCfT } from '../../i18n'
import { quotaResourceLabel, quotaUsedPercent } from '../../lib/quota-view'
import { Panel, PanelEmpty } from './Panel'

const HIGH_WATER = 90

export function AlertCenterPanel({ accounts }: { accounts: readonly AccountQuotaView[] }) {
  const t = useCfT()
  const alerts = accounts.flatMap((account) => account.resources
    .filter((resource) => resource.exhausted || quotaUsedPercent(resource) >= HIGH_WATER)
    .map((resource) => ({ account, resource, percent: quotaUsedPercent(resource) })))

  return (
    <Panel
      title={t('cloudflare.dashboard.alert_center')}
      actions={(
        <Button size="sm" variant="secondary" onClick={() => navigateToAddress(cloudflareScreenPath('accounts'))}>
          {t('cloudflare.dashboard.alert_open_accounts')}
        </Button>
      )}
    >
      {alerts.length === 0 ? (
        <PanelEmpty compact>{t('cloudflare.dashboard.alert_center_empty')}</PanelEmpty>
      ) : (
        <ul className="divide-y divide-[var(--border-subtle)]">
          {alerts.map(({ account, resource, percent }) => (
            <li key={`${account.account_id}:${resource.resource}`} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
              <span className="flex min-w-0 flex-wrap items-center gap-2 text-[length:var(--text-12)] text-[var(--text-primary)]">
                <span className="truncate font-medium">{account.account_name}</span>
                <span className="text-[var(--text-tertiary)]">{quotaResourceLabel(resource.resource)}</span>
              </span>
              <Badge tone={resource.exhausted ? 'danger' : 'warning'}>
                {resource.exhausted
                  ? t('cloudflare.dashboard.alert_exhausted')
                  : t('cloudflare.dashboard.alert_high_usage', { percent })}
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}
