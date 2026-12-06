/**
 * Security and diagnostics tools: URL Scanner, Request Tracer, Security Center, Registrar and the
 * adaptive-analytics drill-down.
 *
 * One account selector feeds every section; the analytics section adds a zone selector because its
 * query is zone-scoped. Each section owns its loading/empty/error state so an unavailable product
 * never blanks the others.
 */
import { useEffect, useMemo, useState } from 'react'
import { ExternalLink, Search, ShieldAlert, Trash2 } from 'lucide-react'
import type { CloudflareAccount } from '@shared/cloudflare/model'
import { LoadingBlock } from '../../../../components/feedback'
import { Field, Input, Segmented } from '../../../../components/form'
import { Modal } from '../../../../components/overlay'
import { Badge, Button, IconButton } from '../../../../components/primitives'
import { SelectMenu } from '../../../../components/select-menu'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { accountsApi } from '../../api/accounts'
import { cfErrorText } from '../../api/client'
import { getDashboardZones, type DashboardZone } from '../../api/dashboard'
import {
  securityToolsApi,
  type AnalyticsRow,
  type RegistrarDomain,
  type RequestTrace,
  type SecurityInsight,
  type UrlScanResult,
  type UrlScanSummary,
} from '../../api/security-tools'
import { useCfT } from '../../i18n'
import { TBody, Table, TableScroll, Td, THead, Th, Tr } from '../../components/Table'
import { Panel, PanelEmpty, PanelError } from '../dashboard/Panel'

type ToolSection = 'scanner' | 'tracer' | 'insights' | 'registrar' | 'analytics'

const SECTIONS: readonly { value: ToolSection; label: string }[] = [
  { value: 'scanner', label: 'URL Scanner' },
  { value: 'tracer', label: 'Request Tracer' },
  { value: 'insights', label: 'Security Center' },
  { value: 'registrar', label: 'Registrar' },
  { value: 'analytics', label: 'Adaptive Analytics' },
]

export function SecurityToolsPanel() {
  const tcf = useCfT()
  const toast = useUi((state) => state.toast)
  const [accounts, setAccounts] = useState<CloudflareAccount[]>([])
  const [accountId, setAccountId] = useState('')
  const [section, setSection] = useState<ToolSection>('scanner')
  const [zones, setZones] = useState<DashboardZone[]>([])
  const [zoneId, setZoneId] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    accountsApi.list({ pageSize: 100, filter: 'active' })
      .then((body) => {
        if (cancelled) return
        setAccounts(body.accounts)
        setAccountId((current) => current || body.accounts[0]?.id || '')
      })
      .catch((reason: unknown) => { if (!cancelled) setError(cfErrorText(reason)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    if (!accountId) return
    let cancelled = false
    void getDashboardZones(accountId)
      .then((body) => {
        if (cancelled) return
        setZones(body.zones)
        setZoneId((current) => current || body.zones[0]?.id || '')
      })
      .catch((reason: unknown) => {
        if (!cancelled) toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
      })
    return () => { cancelled = true }
  }, [accountId, toast])

  const accountOptions = useMemo(
    () => accounts.map((account) => ({ value: account.id, label: account.name })),
    [accounts],
  )
  const zoneOptions = useMemo(
    () => zones.map((zone) => ({ value: zone.id, label: zone.name })),
    [zones],
  )

  return (
    <Panel
      title={tcf('cloudflare.toolbox.security.title')}
      actions={(
        <SelectMenu
          label={tcf('cloudflare.toolbox.security.account')}
          value={accountId}
          options={accountOptions}
          onChange={setAccountId}
          size="sm"
          width={180}
        />
      )}
    >
      {loading && accounts.length === 0 ? <LoadingBlock /> : error && accounts.length === 0 ? (
        <PanelError message={error} onRetry={() => window.location.reload()} />
      ) : (
        <div className="space-y-3">
          <div className="overflow-x-auto">
            <Segmented value={section} onChange={setSection} size="sm" label={tcf('cloudflare.toolbox.security.title')} options={[...SECTIONS]} />
          </div>
          {accounts.length === 0 || !accountId ? (
            <PanelEmpty>{tcf('cloudflare.toolbox.security.no_account')}</PanelEmpty>
          ) : (
            <>
              {section === 'scanner' ? <ScannerSection accountId={accountId} /> : null}
              {section === 'tracer' ? <TracerSection accountId={accountId} /> : null}
              {section === 'insights' ? <InsightsSection accountId={accountId} /> : null}
              {section === 'registrar' ? <RegistrarSection accountId={accountId} /> : null}
              {section === 'analytics' ? (
                <AnalyticsSection accountId={accountId} zones={zones} zoneId={zoneId} onZoneChange={setZoneId} zoneOptions={zoneOptions} />
              ) : null}
            </>
          )}
        </div>
      )}
    </Panel>
  )
}

function ScannerSection({ accountId }: { accountId: string }) {
  const tcf = useCfT()
  const toast = useUi((state) => state.toast)
  const [query, setQuery] = useState('')
  const [scans, setScans] = useState<UrlScanSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [detail, setDetail] = useState<UrlScanResult | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    securityToolsApi.scans(accountId, query)
      .then((body) => { if (!cancelled) setScans(body.scans) })
      .catch((reason: unknown) => { if (!cancelled) setError(cfErrorText(reason)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [accountId, query, nonce])

  async function submit(): Promise<void> {
    if (!url.trim() || busy) return
    setBusy(true)
    try {
      const created = await securityToolsApi.createScan(accountId, url.trim())
      toast({ title: tcf('cloudflare.toolbox.security.scan_started'), tone: 'success' })
      setUrl('')
      setQuery(created.url)
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function openDetail(scan: UrlScanSummary): Promise<void> {
    setDetailLoading(true)
    try {
      setDetail(await securityToolsApi.scan(accountId, scan.uuid))
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setDetailLoading(false)
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <Field label={tcf('cloudflare.toolbox.security.scan_url')} className="min-w-0 flex-1">
          <Input value={url} placeholder="https://example.com" onChange={(event) => setUrl(event.target.value)} />
        </Field>
        <Button loading={busy} disabled={!url.trim()} onClick={() => void submit()}>
          {tcf('cloudflare.toolbox.security.scan_submit')}
        </Button>
      </div>
      <Field label={tcf('cloudflare.toolbox.security.scan_search')}>
        <div className="flex gap-2">
          <Input value={query} placeholder={tcf('cloudflare.toolbox.security.scan_search_placeholder')} onChange={(event) => setQuery(event.target.value)} />
          <Button size="sm" variant="secondary" icon={<Search size={13} />} onClick={() => setQuery((value) => value.trim())}>
            {tcf('cloudflare.toolbox.security.search')}
          </Button>
        </div>
      </Field>
      {loading ? <LoadingBlock /> : error ? <PanelError message={error} onRetry={() => setNonce((value) => value + 1)} /> : scans.length === 0 ? (
        <PanelEmpty>{tcf('cloudflare.toolbox.security.no_scans')}</PanelEmpty>
      ) : (
        <TableScroll label={tcf('cloudflare.toolbox.security.scans')}>
          <Table>
            <THead>
              <Tr>
                <Th>{tcf('cloudflare.toolbox.security.scan_target')}</Th>
                <Th>{tcf('cloudflare.toolbox.security.scan_time')}</Th>
                <Th>{tcf('cloudflare.toolbox.security.verdict')}</Th>
                <Th>{tcf('cloudflare.toolbox.security.scan_requests')}</Th>
                <Th>{tcf('cloudflare.network.actions')}</Th>
              </Tr>
            </THead>
            <TBody>
              {scans.map((scan) => (
                <Tr key={scan.uuid}>
                  <Td className="max-w-80 truncate font-mono text-[length:var(--text-11-5)]" title={scan.url}>{scan.url}</Td>
                  <Td className="text-[var(--text-tertiary)]">{scan.time || '—'}</Td>
                  <Td>
                    <Badge tone={scan.malicious ? 'danger' : 'success'}>
                      {scan.malicious ? tcf('cloudflare.toolbox.security.malicious') : tcf('cloudflare.toolbox.security.clean')}
                    </Badge>
                  </Td>
                  <Td className="tabular">{scan.requests} / {scan.countries} / {scan.ips}</Td>
                  <Td>
                    <Button size="sm" variant="ghost" loading={detailLoading} onClick={() => void openDetail(scan)}>
                      {tcf('cloudflare.platform.detail')}
                    </Button>
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </TableScroll>
      )}
      <Modal open={detail !== null} onClose={() => setDetail(null)} title={detail?.url || detail?.uuid || ''} width={640}>
        {detail ? (
          <div className="space-y-3 text-[length:var(--text-12-5)]">
            <div className="flex flex-wrap gap-2">
              <Badge tone={detail.malicious ? 'danger' : 'success'}>
                {detail.malicious ? tcf('cloudflare.toolbox.security.malicious') : tcf('cloudflare.toolbox.security.clean')}
              </Badge>
              <Badge tone="neutral">{detail.status || '—'}</Badge>
            </div>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div><dt className="text-[var(--text-tertiary)]">{tcf('cloudflare.toolbox.security.scan_requests')}</dt><dd className="tabular">{detail.requests}</dd></div>
              <div><dt className="text-[var(--text-tertiary)]">{tcf('cloudflare.toolbox.security.scan_countries')}</dt><dd className="tabular">{detail.countries}</dd></div>
              <div><dt className="text-[var(--text-tertiary)]">{tcf('cloudflare.toolbox.security.scan_ips')}</dt><dd className="tabular">{detail.ips}</dd></div>
              <div><dt className="text-[var(--text-tertiary)]">{tcf('cloudflare.toolbox.security.scan_bytes')}</dt><dd className="tabular">{detail.dataLength}</dd></div>
            </dl>
            {detail.consoleLines.length > 0 ? (
              <div>
                <p className="mb-1 text-[var(--text-tertiary)]">{tcf('cloudflare.toolbox.security.console')}</p>
                <pre className="max-h-40 overflow-auto rounded-[var(--r-sm)] bg-[var(--bg-sunken)] p-2 font-mono text-[length:var(--text-11)]">{detail.consoleLines.join('\n')}</pre>
              </div>
            ) : null}
            {detail.resourceUrls.length > 0 ? (
              <div>
                <p className="mb-1 text-[var(--text-tertiary)]">{tcf('cloudflare.toolbox.security.resources')}</p>
                <ul className="max-h-40 space-y-1 overflow-auto font-mono text-[length:var(--text-11)]">
                  {detail.resourceUrls.map((resource) => <li key={resource} className="truncate" title={resource}>{resource}</li>)}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </div>
  )
}

function TracerSection({ accountId }: { accountId: string }) {
  const tcf = useCfT()
  const toast = useUi((state) => state.toast)
  const [url, setUrl] = useState('')
  const [method, setMethod] = useState('GET')
  const [busy, setBusy] = useState(false)
  const [trace, setTrace] = useState<RequestTrace | null>(null)

  async function run(): Promise<void> {
    if (!url.trim() || busy) return
    setBusy(true)
    try {
      setTrace(await securityToolsApi.trace(accountId, url.trim(), method))
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <Field label={tcf('cloudflare.toolbox.security.trace_url')} className="min-w-0 flex-1">
          <Input value={url} placeholder="https://example.com/path" onChange={(event) => setUrl(event.target.value)} />
        </Field>
        <div className="w-32">
          <SelectMenu
            label={tcf('cloudflare.toolbox.security.trace_method')}
            value={method}
            options={[
              { value: 'GET', label: 'GET' },
              { value: 'POST', label: 'POST' },
              { value: 'PUT', label: 'PUT' },
              { value: 'DELETE', label: 'DELETE' },
            ]}
            onChange={setMethod}
          />
        </div>
        <Button loading={busy} disabled={!url.trim()} onClick={() => void run()}>
          {tcf('cloudflare.toolbox.security.trace_run')}
        </Button>
      </div>
      {trace ? (
        <div className="space-y-2">
          <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {tcf('cloudflare.toolbox.security.trace_status')} {trace.statusCode ?? '—'}
          </p>
          {trace.steps.length === 0 ? <PanelEmpty>{tcf('cloudflare.toolbox.security.trace_empty')}</PanelEmpty> : (
            <ul className="space-y-1">
              {trace.steps.map((step, index) => (
                <li
                  key={`${step.name}-${index}`}
                  className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-2 py-1.5 text-[length:var(--text-11-5)]"
                  style={{ marginLeft: `${step.depth * 16}px` }}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={step.matched ? 'success' : 'neutral'}>{step.type || step.name || '—'}</Badge>
                    {step.action ? <span className="font-medium">{step.action}</span> : null}
                    {step.description ? <span className="text-[var(--text-secondary)]">{step.description}</span> : null}
                  </div>
                  {step.expression ? <p className="mt-1 break-all font-mono text-[length:var(--text-11)] text-[var(--text-tertiary)]">{step.expression}</p> : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <PanelEmpty>{tcf('cloudflare.toolbox.security.trace_hint')}</PanelEmpty>
      )}
    </div>
  )
}

function InsightsSection({ accountId }: { accountId: string }) {
  const tcf = useCfT()
  const toast = useUi((state) => state.toast)
  const [insights, setInsights] = useState<SecurityInsight[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    securityToolsApi.insights(accountId)
      .then((body) => { if (!cancelled) setInsights(body.insights) })
      .catch((reason: unknown) => { if (!cancelled) setError(cfErrorText(reason)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [accountId, nonce])

  async function dismiss(insight: SecurityInsight): Promise<void> {
    setBusy(insight.id)
    try {
      await securityToolsApi.dismissInsight(accountId, insight.id)
      setInsights((current) => current.filter((row) => row.id !== insight.id))
      toast({ title: tcf('cloudflare.toolbox.security.insight_dismissed'), tone: 'success' })
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy('')
    }
  }

  if (loading) return <LoadingBlock />
  if (error) return <PanelError message={error} onRetry={() => setNonce((value) => value + 1)} />
  if (insights.length === 0) return <PanelEmpty>{tcf('cloudflare.toolbox.security.no_insights')}</PanelEmpty>

  return (
    <TableScroll label={tcf('cloudflare.toolbox.security.insights')}>
      <Table>
        <THead>
          <Tr>
            <Th>{tcf('cloudflare.toolbox.security.insight_subject')}</Th>
            <Th>{tcf('cloudflare.toolbox.security.insight_severity')}</Th>
            <Th>{tcf('cloudflare.toolbox.security.insight_status')}</Th>
            <Th>{tcf('cloudflare.toolbox.security.insight_since')}</Th>
            <Th>{tcf('cloudflare.network.actions')}</Th>
          </Tr>
        </THead>
        <TBody>
          {insights.map((insight) => (
            <Tr key={insight.id}>
              <Td>
                <span className="flex items-center gap-1.5 font-medium">
                  <ShieldAlert size={13} /> {insight.subject || insight.issueClass || insight.id}
                </span>
              </Td>
              <Td><Badge tone={insight.severity === 'Critical' ? 'danger' : insight.severity === 'Moderate' ? 'warning' : 'neutral'}>{insight.severity || '—'}</Badge></Td>
              <Td>{insight.status || '—'}</Td>
              <Td className="text-[var(--text-tertiary)]">{insight.since || insight.timestamp || '—'}</Td>
              <Td>
                <div className="flex items-center gap-1">
                  {insight.resolveLink ? (
                    <a
                      href={insight.resolveLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[var(--accent)] hover:underline"
                      aria-label={uiT('common.open')}
                    >
                      <ExternalLink size={13} />
                    </a>
                  ) : null}
                  <IconButton label={tcf('cloudflare.toolbox.security.dismiss')} size="xs" disabled={Boolean(busy)} onClick={() => void dismiss(insight)}>
                    <Trash2 size={13} />
                  </IconButton>
                </div>
              </Td>
            </Tr>
          ))}
        </TBody>
      </Table>
    </TableScroll>
  )
}

function RegistrarSection({ accountId }: { accountId: string }) {
  const tcf = useCfT()
  const toast = useUi((state) => state.toast)
  const [domains, setDomains] = useState<RegistrarDomain[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    securityToolsApi.registrarDomains(accountId)
      .then((body) => { if (!cancelled) setDomains(body.domains) })
      .catch((reason: unknown) => { if (!cancelled) setError(cfErrorText(reason)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [accountId, nonce])

  async function update(domain: RegistrarDomain, input: { autoRenew?: boolean; locked?: boolean }): Promise<void> {
    setBusy(domain.name)
    try {
      await securityToolsApi.updateRegistrarDomain(accountId, domain.name, input)
      toast({ title: tcf('cloudflare.toolbox.security.registrar_saved'), tone: 'success' })
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy('')
    }
  }

  if (loading) return <LoadingBlock />
  if (error) return <PanelError message={error} onRetry={() => setNonce((value) => value + 1)} />
  if (domains.length === 0) return <PanelEmpty>{tcf('cloudflare.toolbox.security.no_domains')}</PanelEmpty>

  return (
    <TableScroll label={tcf('cloudflare.toolbox.security.registrar')}>
      <Table>
        <THead>
          <Tr>
            <Th>{tcf('cloudflare.toolbox.domain')}</Th>
            <Th>{tcf('cloudflare.toolbox.security.registrar_current')}</Th>
            <Th>{tcf('cloudflare.toolbox.security.registrar_expires')}</Th>
            <Th>{tcf('cloudflare.toolbox.security.registrar_lock')}</Th>
            <Th>{tcf('cloudflare.network.actions')}</Th>
          </Tr>
        </THead>
        <TBody>
          {domains.map((domain) => (
            <Tr key={domain.name}>
              <Td className="font-medium">{domain.name}</Td>
              <Td>{domain.currentRegistrar || '—'}</Td>
              <Td className="text-[var(--text-tertiary)]">{domain.expiresAt || '—'}</Td>
              <Td>{domain.locked ? tcf('cloudflare.toolbox.security.locked') : tcf('cloudflare.toolbox.security.unlocked')}</Td>
              <Td>
                <div className="flex flex-wrap gap-1">
                  <Button size="sm" variant="ghost" loading={busy === domain.name} onClick={() => void update(domain, { autoRenew: true })}>
                    {tcf('cloudflare.toolbox.security.enable_auto_renew')}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy === domain.name} onClick={() => void update(domain, { autoRenew: false })}>
                    {tcf('cloudflare.toolbox.security.disable_auto_renew')}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy === domain.name} onClick={() => void update(domain, { locked: !domain.locked })}>
                    {domain.locked ? tcf('cloudflare.toolbox.security.unlock') : tcf('cloudflare.toolbox.security.lock')}
                  </Button>
                </div>
              </Td>
            </Tr>
          ))}
        </TBody>
      </Table>
    </TableScroll>
  )
}

function AnalyticsSection({
  accountId,
  zones,
  zoneId,
  onZoneChange,
  zoneOptions,
}: {
  accountId: string
  zones: DashboardZone[]
  zoneId: string
  onZoneChange: (value: string) => void
  zoneOptions: Array<{ value: string; label: string }>
}) {
  const tcf = useCfT()
  const toast = useUi((state) => state.toast)
  const [dimension, setDimension] = useState<'host' | 'path' | 'status' | 'country'>('host')
  const [rows, setRows] = useState<AnalyticsRow[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  async function run(): Promise<void> {
    if (!zoneId) return
    setLoading(true)
    setError('')
    try {
      const body = await securityToolsApi.analytics(accountId, zoneId, dimension, 24)
      setRows(body.rows)
    } catch (reason) {
      const message = cfErrorText(reason)
      setError(message)
      toast({ title: uiT('common.action_failed'), description: message, tone: 'danger' })
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="w-56">
          <p className="mb-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">{tcf('cloudflare.toolbox.security.zone')}</p>
          <SelectMenu label={tcf('cloudflare.toolbox.security.zone')} value={zoneId} options={zoneOptions} onChange={onZoneChange} />
        </div>
        <div className="w-48">
          <p className="mb-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">{tcf('cloudflare.toolbox.security.dimension')}</p>
          <SelectMenu
            label={tcf('cloudflare.toolbox.security.dimension')}
            value={dimension}
            options={[
              { value: 'host', label: tcf('cloudflare.toolbox.security.dimension_host') },
              { value: 'path', label: tcf('cloudflare.toolbox.security.dimension_path') },
              { value: 'status', label: tcf('cloudflare.toolbox.security.dimension_status') },
              { value: 'country', label: tcf('cloudflare.toolbox.security.dimension_country') },
            ]}
            onChange={(value) => setDimension(value as typeof dimension)}
          />
        </div>
        <Button loading={loading} disabled={!zoneId} onClick={() => void run()}>
          {tcf('cloudflare.toolbox.security.query')}
        </Button>
      </div>
      {zones.length === 0 ? <PanelEmpty>{tcf('cloudflare.toolbox.security.no_zone')}</PanelEmpty> : error ? (
        <PanelError message={error} onRetry={() => void run()} />
      ) : loading ? <LoadingBlock /> : rows.length === 0 ? (
        <PanelEmpty>{tcf('cloudflare.toolbox.security.no_rows')}</PanelEmpty>
      ) : (
        <TableScroll label={tcf('cloudflare.toolbox.security.analytics')}>
          <Table>
            <THead><Tr><Th>{tcf('cloudflare.toolbox.security.dimension')}</Th><Th>{tcf('cloudflare.toolbox.security.requests')}</Th></Tr></THead>
            <TBody>
              {rows.map((row) => (
                <Tr key={row.label}>
                  <Td className="max-w-96 truncate font-mono text-[length:var(--text-11-5)]" title={row.label}>{row.label}</Td>
                  <Td className="tabular">{row.requests.toLocaleString()}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </TableScroll>
      )}
    </div>
  )
}
