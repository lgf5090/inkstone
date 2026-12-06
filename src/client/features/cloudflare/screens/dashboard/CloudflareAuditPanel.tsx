/**
 * Cloudflare's own account audit log, separate from the module's local activity table below.
 *
 * The v2 endpoint is cursor-paged and needs a time window, so the panel offers an account, a window
 * and a "load more" that continues from Cloudflare's cursor. A failure (a token without
 * `account-settings.read`, for example) is shown as Cloudflare said it, never as an empty page.
 */
import { useEffect, useRef, useState } from 'react'
import type { AccountQuotaView } from '@shared/cloudflare/model'
import { LoadingBlock } from '../../../../components/feedback'
import { Modal } from '../../../../components/overlay'
import { Badge, Button } from '../../../../components/primitives'
import { SelectMenu } from '../../../../components/select-menu'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import {
  getCloudflareAudit,
  getCloudflareAuditHistory,
  type CfAuditEntry,
} from '../../api/dashboard'
import { useCfT } from '../../i18n'
import { formatDateTime } from '../../lib/format'
import { TBody, Table, TableScroll, Td, THead, Th, Tr } from '../../components/Table'
import { Panel, PanelEmpty, PanelError } from './Panel'

const WINDOWS = [
  { value: '1', labelKey: 'cloudflare.dashboard.audit_window_1d' },
  { value: '7', labelKey: 'cloudflare.dashboard.audit_window_7d' },
  { value: '30', labelKey: 'cloudflare.dashboard.audit_window_30d' },
] as const

function timeText(value: string | null): string {
  if (!value) return '—'
  const timestamp = Number.isNaN(Date.parse(value)) ? 0 : Date.parse(value)
  return timestamp ? formatDateTime(timestamp) : value
}

export function CloudflareAuditPanel({ accounts }: { accounts: AccountQuotaView[] }) {
  const tcf = useCfT()
  const toast = useUi((state) => state.toast)
  const [accountId, setAccountId] = useState('')
  const [days, setDays] = useState('7')
  const [entries, setEntries] = useState<CfAuditEntry[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [historyEntry, setHistoryEntry] = useState<CfAuditEntry | null>(null)
  const [history, setHistory] = useState<CfAuditEntry[]>([])
  const [historyStatus, setHistoryStatus] = useState('')
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setAccountId((current) => (
      accounts.some((account) => account.account_id === current) ? current : accounts[0]?.account_id ?? ''
    ))
  }, [accounts])

  useEffect(() => {
    if (!accountId) {
      setEntries([])
      setCursor(null)
      return
    }
    let cancelled = false
    const before = Date.now()
    const since = before - Number(days) * 86_400_000
    setLoading(true)
    setError(null)
    setEntries([])
    setCursor(null)
    void getCloudflareAudit({ accountId, since, before, limit: 50 })
      .then((page) => {
        if (cancelled) return
        setEntries(page.entries)
        setCursor(page.cursor)
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        const message = cfErrorText(reason)
        setError(message)
        toast({ title: uiT('common.action_failed'), description: message, tone: 'danger' })
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [accountId, days, reload, toast])

  async function loadMore(): Promise<void> {
    if (!accountId || !cursor) return
    const before = Date.now()
    const since = before - Number(days) * 86_400_000
    setLoading(true)
    try {
      const page = await getCloudflareAudit({ accountId, since, before, limit: 50, cursor })
      setEntries((current) => [...current, ...page.entries])
      setCursor(page.cursor)
      if (!page.cursor) {
        // The button that had focus disappears with the last page; return focus to the list rather
        // than letting it fall to <body>.
        requestAnimationFrame(() => listRef.current?.focus())
      }
    } catch (reason) {
      const message = cfErrorText(reason)
      setError(message)
      toast({ title: uiT('common.action_failed'), description: message, tone: 'danger' })
    } finally {
      setLoading(false)
    }
  }

  async function openHistory(entry: CfAuditEntry): Promise<void> {
    setHistoryEntry(entry)
    setHistory([])
    setHistoryStatus('')
    setHistoryError(null)
    if (!entry.time) {
      setHistoryError(tcf('cloudflare.dashboard.audit_history_no_time'))
      return
    }
    const before = Date.now()
    const since = before - Number(days) * 86_400_000
    setHistoryLoading(true)
    try {
      const page = await getCloudflareAuditHistory({
        accountId,
        entryId: entry.id,
        actionTime: entry.time,
        since,
        before,
        limit: 100,
      })
      setHistory(page.entries)
      setHistoryStatus(page.historyStatus)
    } catch (reason) {
      setHistoryError(cfErrorText(reason))
    } finally {
      setHistoryLoading(false)
    }
  }

  const accountOptions = accounts.map((account) => ({
    value: account.account_id,
    label: account.account_name,
  }))

  return (
    <>
    <Panel
      title={tcf('cloudflare.dashboard.cloudflare_audit')}
      actions={(
        <div className="flex flex-wrap items-center gap-2">
          <SelectMenu
            label={tcf('cloudflare.dashboard.account')}
            value={accountId}
            options={accountOptions}
            onChange={setAccountId}
            size="sm"
            width={170}
            className="w-40"
          />
          <SelectMenu
            label={tcf('cloudflare.dashboard.audit_window')}
            value={days}
            options={WINDOWS.map((window) => ({ value: window.value, label: tcf(window.labelKey) }))}
            onChange={setDays}
            size="sm"
            width={130}
            className="w-32"
          />
        </div>
      )}
      bodyClassName="space-y-2"
    >
      {error ? <PanelError message={error} onRetry={() => setReload((value) => value + 1)} /> : null}
      {loading && entries.length === 0 ? (
        <LoadingBlock />
      ) : entries.length === 0 && !error ? (
        <PanelEmpty>{tcf('cloudflare.dashboard.no_cf_audit')}</PanelEmpty>
      ) : (
        <>
          <div ref={listRef} tabIndex={-1} aria-label={tcf('cloudflare.dashboard.cloudflare_audit')} className="outline-none">
          <TableScroll label={tcf('cloudflare.dashboard.cloudflare_audit')}>
            <Table>
              <THead>
                <Tr>
                  <Th>{tcf('cloudflare.dashboard.time')}</Th>
                  <Th>{tcf('cloudflare.dashboard.actor')}</Th>
                  <Th>{tcf('cloudflare.dashboard.action')}</Th>
                  <Th>{tcf('cloudflare.dashboard.target')}</Th>
                  <Th>{tcf('cloudflare.dashboard.status')}</Th>
                  <Th>{uiT('common.more_actions')}</Th>
                </Tr>
              </THead>
              <TBody>
                {entries.map((entry) => (
                  <Tr key={entry.id}>
                    <Td className="whitespace-nowrap text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
                      {timeText(entry.time)}
                    </Td>
                    <Td className="whitespace-nowrap">
                      <span className="block max-w-40 truncate" title={entry.actor_email ?? undefined}>
                        {entry.actor_email || entry.actor_ip || entry.actor_type || '—'}
                      </span>
                    </Td>
                    <Td>
                      <span className="block max-w-64 truncate" title={entry.description ?? undefined}>
                        {entry.description || '—'}
                      </span>
                    </Td>
                    <Td className="whitespace-nowrap text-[var(--text-tertiary)]">
                      {[entry.resource_product, entry.resource_type, entry.zone_name].filter(Boolean).join(' · ') || '—'}
                    </Td>
                    <Td>
                      <Badge tone={entry.result?.toLowerCase() === 'success' ? 'success' : entry.result ? 'danger' : 'neutral'}>
                        {entry.result || '—'}
                      </Badge>
                    </Td>
                    <Td>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={!entry.id}
                        onClick={() => { void openHistory(entry) }}
                      >
                        {tcf('cloudflare.dashboard.audit_history')}
                      </Button>
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </TableScroll>
          </div>
          {cursor ? (
            <div className="flex justify-end">
              <Button size="sm" variant="secondary" loading={loading} onClick={() => void loadMore()}>
                {tcf('cloudflare.dashboard.load_more')}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </Panel>

    <Modal
      open={historyEntry !== null}
      onClose={() => setHistoryEntry(null)}
      title={tcf('cloudflare.dashboard.audit_history_title')}
      width={760}
      footer={(
        <Button variant="secondary" onClick={() => setHistoryEntry(null)}>
          {uiT('common.close')}
        </Button>
      )}
    >
      {historyEntry ? (
        <div className="space-y-4">
          <dl className="grid grid-cols-1 gap-2 text-[length:var(--text-12)] sm:grid-cols-2">
            <div>
              <dt className="text-[var(--text-tertiary)]">{tcf('cloudflare.dashboard.time')}</dt>
              <dd className="text-[var(--text-primary)]">{timeText(historyEntry.time)}</dd>
            </div>
            <div>
              <dt className="text-[var(--text-tertiary)]">{tcf('cloudflare.dashboard.actor')}</dt>
              <dd className="text-[var(--text-primary)]">
                {historyEntry.actor_email || historyEntry.actor_ip || historyEntry.actor_type || '—'}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--text-tertiary)]">{tcf('cloudflare.dashboard.action')}</dt>
              <dd className="text-[var(--text-primary)]">{historyEntry.description || '—'}</dd>
            </div>
            <div>
              <dt className="text-[var(--text-tertiary)]">{tcf('cloudflare.dashboard.target')}</dt>
              <dd className="text-[var(--text-primary)]">
                {[historyEntry.resource_product, historyEntry.resource_type, historyEntry.zone_name].filter(Boolean).join(' · ') || '—'}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--text-tertiary)]">{tcf('cloudflare.dashboard.status')}</dt>
              <dd>
                <Badge tone={historyEntry.result?.toLowerCase() === 'success' ? 'success' : historyEntry.result ? 'danger' : 'neutral'}>
                  {historyEntry.result || '—'}
                </Badge>
              </dd>
            </div>
            <div>
              <dt className="text-[var(--text-tertiary)]">{tcf('cloudflare.dashboard.audit_resource_id')}</dt>
              <dd className="break-all font-mono text-[length:var(--text-11)] text-[var(--text-secondary)]">
                {historyEntry.resource_id || '—'}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--text-tertiary)]">{tcf('cloudflare.dashboard.audit_method')}</dt>
              <dd className="font-mono text-[length:var(--text-11)] text-[var(--text-secondary)]">
                {[historyEntry.method, historyEntry.uri].filter(Boolean).join(' ') || '—'}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--text-tertiary)]">{tcf('cloudflare.dashboard.audit_ip')}</dt>
              <dd className="font-mono text-[length:var(--text-11)] text-[var(--text-secondary)]">
                {historyEntry.actor_ip || '—'}
              </dd>
            </div>
          </dl>

          <div className="space-y-2">
            <div>
              <h3 className="text-[length:var(--text-12-5)] font-semibold text-[var(--text-primary)]">
                {tcf('cloudflare.dashboard.audit_history_resource')}
              </h3>
              <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {tcf('cloudflare.dashboard.audit_history_hint')}
              </p>
            </div>
            {historyError ? (
              <p role="alert" className="rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-2 text-[length:var(--text-11-5)] text-[var(--danger)]">
                {historyError}
              </p>
            ) : historyLoading ? (
              <LoadingBlock />
            ) : historyStatus === 'unavailable' ? (
              <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
                {tcf('cloudflare.dashboard.audit_history_unavailable')}
              </p>
            ) : history.length === 0 ? (
              <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
                {tcf('cloudflare.dashboard.audit_history_empty')}
              </p>
            ) : (
              <>
                {historyStatus === 'approximate' ? (
                  <p className="rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-2 text-[length:var(--text-11-5)] text-[var(--warning)]">
                    {tcf('cloudflare.dashboard.audit_history_approximate')}
                  </p>
                ) : null}
                <TableScroll label={tcf('cloudflare.dashboard.audit_history_resource')}>
                  <Table>
                    <THead>
                      <Tr>
                        <Th>{tcf('cloudflare.dashboard.time')}</Th>
                        <Th>{tcf('cloudflare.dashboard.actor')}</Th>
                        <Th>{tcf('cloudflare.dashboard.action')}</Th>
                        <Th>{tcf('cloudflare.dashboard.status')}</Th>
                      </Tr>
                    </THead>
                    <TBody>
                      {history.map((entry) => (
                        <Tr key={entry.id}>
                          <Td className="whitespace-nowrap text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
                            {timeText(entry.time)}
                          </Td>
                          <Td className="whitespace-nowrap">
                            <span className="block max-w-40 truncate">
                              {entry.actor_email || entry.actor_ip || entry.actor_type || '—'}
                            </span>
                          </Td>
                          <Td>
                            <span className="block max-w-72 truncate" title={entry.description ?? undefined}>
                              {entry.description || '—'}
                            </span>
                          </Td>
                          <Td>
                            <Badge tone={entry.result?.toLowerCase() === 'success' ? 'success' : entry.result ? 'danger' : 'neutral'}>
                              {entry.result || '—'}
                            </Badge>
                          </Td>
                        </Tr>
                      ))}
                    </TBody>
                  </Table>
                </TableScroll>
              </>
            )}
          </div>
        </div>
      ) : null}
    </Modal>
    </>
  )
}
