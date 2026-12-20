/**
 * Resources the reader pinned from an account detail, across accounts and resource types.
 *
 * Pinning is a browser convenience, not server state: the list names an account id and a resource
 * key, and is shown only while both still exist in the quota read.
 */
import type { AccountQuotaView } from '@shared/cloudflare/model'
import { Button } from '../../../../components/primitives'
import { cfT } from '../../i18n'
import {
  quotaResourceLabel,
  quotaTone,
  quotaUsedPercent,
} from '../../lib/quota-view'
import { scopedStorageKey } from '../../lib/storage-scope'
import { Panel, PanelEmpty } from './Panel'

export interface PinnedResource {
  accountId: string
  resource: string
}

const PIN_KEY = 'cloudflare:dashboard:pins'

export function readPins(): PinnedResource[] {
  try {
    const raw = localStorage.getItem(scopedStorageKey(PIN_KEY))
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((entry): entry is PinnedResource => (
      Boolean(entry)
      && typeof entry === 'object'
      && typeof (entry as PinnedResource).accountId === 'string'
      && typeof (entry as PinnedResource).resource === 'string'
    ))
  } catch (error) {
    console.warn('[inkstone] Dashboard pins could not be read:', error)
    return []
  }
}

export function writePins(pins: readonly PinnedResource[]): void {
  try {
    localStorage.setItem(scopedStorageKey(PIN_KEY), JSON.stringify(pins))
  } catch (error) {
    console.warn('[inkstone] Dashboard pins could not be stored:', error)
  }
}

export function PinnedPanel({
  accounts,
  pins,
  onUnpin,
}: {
  accounts: readonly AccountQuotaView[]
  pins: readonly PinnedResource[]
  onUnpin: (pin: PinnedResource) => void
}) {
  const rows = pins.flatMap((pin) => {
    const account = accounts.find((entry) => entry.account_id === pin.accountId)
    const resource = account?.resources.find((entry) => entry.resource === pin.resource)
    return account && resource ? [{ pin, account, resource }] : []
  })

  return (
    <Panel title={cfT('cloudflare.dashboard.pinned_title')} bodyClassName="space-y-2">
      {rows.length === 0 ? (
        <PanelEmpty compact>{cfT('cloudflare.dashboard.pinned_empty')}</PanelEmpty>
      ) : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {rows.map(({ pin, account, resource }) => {
            const percent = quotaUsedPercent(resource)
            return (
              <div key={`${pin.accountId}:${pin.resource}`} className="rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{account.account_name}</p>
                    <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{quotaResourceLabel(resource.resource)}</p>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => onUnpin(pin)}>
                    {cfT('cloudflare.dashboard.unpin')}
                  </Button>
                </div>
                <div
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent}
                  aria-valuetext={`${percent}%`}
                  aria-label={`${account.account_name}: ${quotaResourceLabel(resource.resource)} ${percent}%`}
                  className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--bg-sunken)]"
                >
                  <div className="h-full rounded-full" style={{ width: `${percent}%`, backgroundColor: quotaTone(percent) }} />
                </div>
              </div>
            )
          })}
        </div>
      )}
    </Panel>
  )
}
