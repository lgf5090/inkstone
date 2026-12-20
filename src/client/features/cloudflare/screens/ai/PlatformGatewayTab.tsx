/**
 * The Cloudflare-hosted AI Gateway tab: gateways, logs, routing, BYOK, spend limits, analytics and
 * logpush. The account is the one the Cloudflare app already stores; this screen never handles a
 * token.
 */
import { useEffect, useMemo, useState } from 'react'
import { Plus, RefreshCw } from 'lucide-react'
import type { CloudflareAccount } from '@shared/cloudflare/model'
import { LoadingBlock } from '../../../../components/feedback'
import { Checkbox, Field, Input } from '../../../../components/form'
import { Modal } from '../../../../components/overlay'
import { Badge, Button } from '../../../../components/primitives'
import { SelectMenu } from '../../../../components/select-menu'
import { accountsApi } from '../../api/accounts'
import {
  aiGatewayPlatformApi,
  type PlatformGateway,
  type PlatformPage,
} from '../../api/ai-gateway-platform'
import { useCfT } from '../../i18n'
import { useUi } from '../../../../store/ui'
import { AiEmpty, AiError, AiPanel } from './AiPanel'
import { AnalyticsSection } from './platform-gateway/AnalyticsSection'
import { BillingSection } from './platform-gateway/BillingSection'
import { LogpushSection } from './platform-gateway/LogpushSection'
import { LogsSection } from './platform-gateway/LogsSection'
import { OverviewSection } from './platform-gateway/OverviewSection'
import { ProvidersSection } from './platform-gateway/ProvidersSection'
import { RoutingSection } from './platform-gateway/RoutingSection'
import { Pager, permissionText, when } from './platform-gateway/shared'

type Section = 'overview' | 'logs' | 'routing' | 'providers' | 'billing' | 'analytics' | 'logpush'

const SECTIONS: Section[] = ['overview', 'logs', 'routing', 'providers', 'billing', 'analytics', 'logpush']

const SECTION_LABELS = {
  overview: 'cloudflare.ai_platform.section_overview',
  logs: 'cloudflare.ai_platform.section_logs',
  routing: 'cloudflare.ai_platform.section_routing',
  providers: 'cloudflare.ai_platform.section_providers',
  billing: 'cloudflare.ai_platform.section_billing',
  analytics: 'cloudflare.ai_platform.section_analytics',
  logpush: 'cloudflare.ai_platform.section_logpush',
} as const

export function PlatformGatewayTab() {
  const t = useCfT()
  const toast = useUi((state) => state.toast)
  const [accounts, setAccounts] = useState<CloudflareAccount[]>([])
  const [accountId, setAccountId] = useState('')
  const [search, setSearch] = useState('')
  const [reload, setReload] = useState(0)
  const [gateways, setGateways] = useState<PlatformPage<PlatformGateway> | null>(null)
  const [gatewayPage, setGatewayPage] = useState(1)
  const [gatewaysError, setGatewaysError] = useState<string | null>(null)
  const [gatewaysLoading, setGatewaysLoading] = useState(false)
  const [gatewayId, setGatewayId] = useState('')
  const [gateway, setGateway] = useState<PlatformGateway | null>(null)
  const [gatewayError, setGatewayError] = useState<string | null>(null)
  const [gatewayLoading, setGatewayLoading] = useState(false)
  const [section, setSection] = useState<Section>('overview')
  const [createOpen, setCreateOpen] = useState(false)
  const [createBusy, setCreateBusy] = useState(false)
  const [draftId, setDraftId] = useState('')
  const [draftCache, setDraftCache] = useState('60')
  const [draftInterval, setDraftInterval] = useState('0')
  const [draftLimit, setDraftLimit] = useState('0')
  const [draftLogs, setDraftLogs] = useState(true)

  useEffect(() => {
    let cancelled = false
    accountsApi.list({ pageSize: 100, filter: 'active' })
      .then((body) => {
        if (cancelled) return
        const usable = body.accounts.filter((account) => account.cf_account_id && !account.is_demo)
        setAccounts(usable)
        setAccountId((current) => current || usable[0]?.id || '')
      })
      .catch(() => { if (!cancelled) setAccounts([]) })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    if (!accountId) return
    let cancelled = false
    setGatewaysLoading(true)
    aiGatewayPlatformApi.gateways(accountId, { search, page: gatewayPage, perPage: 20 })
      .then((body) => {
        if (cancelled) return
        setGateways(body)
        setGatewaysError(null)
        setGatewayId((current) => (body.items.some((item) => item.id === current) ? current : (body.items[0]?.id ?? '')))
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setGateways(null)
        setGatewayId('')
        setGatewaysError(permissionText(error, t('cloudflare.ai_platform.permission_denied')))
      })
      .finally(() => { if (!cancelled) setGatewaysLoading(false) })
    return () => { cancelled = true }
  }, [accountId, search, gatewayPage, reload, t])

  useEffect(() => {
    if (!accountId || !gatewayId) {
      setGateway(null)
      return
    }
    let cancelled = false
    setGatewayLoading(true)
    aiGatewayPlatformApi.gateway(accountId, gatewayId)
      .then((body) => { if (!cancelled) { setGateway(body); setGatewayError(null) } })
      .catch((error: unknown) => {
        if (cancelled) return
        setGateway(null)
        setGatewayError(permissionText(error, t('cloudflare.ai_platform.permission_denied')))
      })
      .finally(() => { if (!cancelled) setGatewayLoading(false) })
    return () => { cancelled = true }
  }, [accountId, gatewayId, reload, t])

  const accountOptions = useMemo(() => accounts.map((account) => ({
    value: account.id,
    label: `${account.name}${account.cf_account_id ? '' : ` (${t('cloudflare.ai_platform.no_cf_account_id')})`}`,
  })), [accounts, t])

  const selectedAccount = accounts.find((account) => account.id === accountId) ?? null
  const cfAccountId = selectedAccount?.cf_account_id ?? ''

  async function submitCreate(): Promise<void> {
    if (!accountId || createBusy) return
    setCreateBusy(true)
    try {
      const created = await aiGatewayPlatformApi.createGateway(accountId, {
        id: draftId.trim(),
        cache_ttl: Number(draftCache) || 0,
        collect_logs: draftLogs,
        rate_limiting_interval: Number(draftInterval) || 0,
        rate_limiting_limit: Number(draftLimit) || 0,
      })
      toast({ title: t('cloudflare.ai_platform.created_toast', { id: created.gateway.id }), tone: 'success' })
      setCreateOpen(false)
      setDraftId('')
      setGatewayId(created.gateway.id)
      setReload((value) => value + 1)
    } catch (error) {
      toast({ title: permissionText(error, t('cloudflare.ai_platform.plan_unsupported')), tone: 'danger' })
    } finally {
      setCreateBusy(false)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-4">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
            {t('cloudflare.ai_platform.title')}
          </h2>
          <p className="mt-0.5 max-w-[70ch] text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
            {t('cloudflare.ai_platform.subtitle')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('cloudflare.ai_platform.account')}</span>
          <SelectMenu
            label={t('cloudflare.ai_platform.account')}
            value={accountId}
            options={accountOptions}
            onChange={(value) => { setAccountId(value); setGatewayPage(1); setGatewayId('') }}
            width={220}
            disabled={accountOptions.length === 0}
          />
          <Button size="sm" variant="secondary" onClick={() => setReload((value) => value + 1)}>
            <RefreshCw aria-hidden="true" className="mr-1 size-3.5" />
            {t('cloudflare.ai_platform.refresh')}
          </Button>
          <Button size="sm" onClick={() => setCreateOpen(true)} disabled={!accountId}>
            <Plus aria-hidden="true" className="mr-1 size-3.5" />
            {t('cloudflare.ai_platform.create_gateway')}
          </Button>
        </div>
      </header>

      {accountOptions.length === 0 ? (
        <AiPanel title={t('cloudflare.ai_platform.gateways')}>
          <AiEmpty>
            {t('cloudflare.ai_platform.no_account')} {t('cloudflare.ai_platform.no_account_hint')}
          </AiEmpty>
        </AiPanel>
      ) : (
        <div className="grid min-h-0 gap-3 lg:grid-cols-[minmax(260px,340px)_1fr]">
          <AiPanel title={t('cloudflare.ai_platform.gateways')} className="min-w-0" bodyClassName="space-y-2">
            <Input
              value={search}
              onChange={(event) => { setSearch(event.target.value); setGatewayPage(1) }}
              placeholder={t('cloudflare.ai_platform.search')}
              aria-label={t('cloudflare.ai_platform.search')}
            />
            {gatewaysLoading ? <LoadingBlock label={t('cloudflare.ai_platform.loading')} /> : null}
            {gatewaysError ? <AiError message={gatewaysError} onRetry={() => setReload((value) => value + 1)} /> : null}
            {!gatewaysLoading && !gatewaysError && gateways && gateways.items.length === 0 ? (
              <AiEmpty>
                {t('cloudflare.ai_platform.empty_gateways')} {t('cloudflare.ai_platform.empty_gateways_hint')}
              </AiEmpty>
            ) : null}
            <nav aria-label={t('cloudflare.ai_platform.gateways')} className="flex flex-col gap-1">
              {(gateways?.items ?? []).map((item) => {
                const active = item.id === gatewayId
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={active ? 'true' : undefined}
                    onClick={() => setGatewayId(item.id)}
                    className={`min-h-10 rounded-[var(--r-sm)] border px-2.5 py-1.5 text-left transition-colors duration-[var(--dur-fast)] ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <span className="flex min-w-0 items-center justify-between gap-2">
                      <span className="truncate text-[length:var(--text-12-5)] font-medium text-[var(--text-primary)]">{item.id}</span>
                      {item.collect_logs ? <Badge tone="accent">{t('cloudflare.ai_platform.section_logs')}</Badge> : null}
                    </span>
                    <span className="mt-0.5 block text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                      {t('cloudflare.ai_platform.created')}: {when(item.created_at)}
                    </span>
                  </button>
                )
              })}
            </nav>
            {gateways ? (
              <Pager page={gateways} onPage={setGatewayPage} label={t('cloudflare.ai_platform.page', { page: gateways.page, pages: gateways.totalPages })} />
            ) : null}
          </AiPanel>

          <div className="flex min-w-0 flex-col gap-3">
            {!gatewayId ? (
              <AiPanel title={t('cloudflare.ai_platform.gateways')}>
                <AiEmpty>{t('cloudflare.ai_platform.select_gateway')}</AiEmpty>
              </AiPanel>
            ) : gatewayLoading ? (
              <AiPanel title={gatewayId}>
                <LoadingBlock label={t('cloudflare.ai_platform.loading')} />
              </AiPanel>
            ) : gatewayError ? (
              <AiPanel title={gatewayId}>
                <AiError message={gatewayError} onRetry={() => setReload((value) => value + 1)} />
              </AiPanel>
            ) : gateway ? (
              <>
                <nav aria-label={t('cloudflare.ai_platform.section_nav')} className="flex flex-wrap gap-1">
                  {SECTIONS.map((entry) => {
                    const active = entry === section
                    return (
                      <button
                        key={entry}
                        type="button"
                        aria-current={active ? 'page' : undefined}
                        onClick={() => setSection(entry)}
                        className={`min-h-8 rounded-full border px-3 text-[length:var(--text-11-5)] ${
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                            : 'border-[var(--border-subtle)] text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]'
                        }`}
                      >
                        {t(SECTION_LABELS[entry])}
                      </button>
                    )
                  })}
                </nav>
                {section === 'overview' ? <OverviewSection accountId={accountId} gateway={gateway} cfAccountId={cfAccountId} onChanged={() => setReload((value) => value + 1)} /> : null}
                {section === 'logs' ? <LogsSection accountId={accountId} gatewayId={gateway.id} /> : null}
                {section === 'routing' ? <RoutingSection accountId={accountId} gatewayId={gateway.id} cfAccountId={cfAccountId} /> : null}
                {section === 'providers' ? <ProvidersSection accountId={accountId} gatewayId={gateway.id} /> : null}
                {section === 'billing' ? <BillingSection accountId={accountId} gateway={gateway} onChanged={() => setReload((value) => value + 1)} /> : null}
                {section === 'analytics' ? <AnalyticsSection accountId={accountId} gatewayId={gateway.id} /> : null}
                {section === 'logpush' ? <LogpushSection gateway={gateway} /> : null}
              </>
            ) : null}
          </div>
        </div>
      )}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title={t('cloudflare.ai_platform.create_gateway')}
        width={560}
        footer={(
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>{t('cloudflare.ai_platform.cancel')}</Button>
            <Button onClick={() => { void submitCreate() }} disabled={createBusy || !draftId.trim()}>
              {createBusy ? t('cloudflare.ai_platform.saving') : t('cloudflare.ai_platform.save')}
            </Button>
          </div>
        )}
      >
        <div className="space-y-3">
          <Field label={t('cloudflare.ai_platform.gateway_id')}>
            <Input value={draftId} onChange={(event) => setDraftId(event.target.value)} placeholder="parity-panel-verify" />
          </Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t('cloudflare.ai_platform.cache_ttl')}>
              <Input type="number" min={0} value={draftCache} onChange={(event) => setDraftCache(event.target.value)} />
            </Field>
            <Field label={t('cloudflare.ai_platform.rate_interval')}>
              <Input type="number" min={0} value={draftInterval} onChange={(event) => setDraftInterval(event.target.value)} />
            </Field>
            <Field label={t('cloudflare.ai_platform.rate_limit')}>
              <Input type="number" min={0} value={draftLimit} onChange={(event) => setDraftLimit(event.target.value)} />
            </Field>
          </div>
          <Checkbox checked={draftLogs} onChange={setDraftLogs} label={t('cloudflare.ai_platform.collect_logs')} />
        </div>
      </Modal>
    </div>
  )
}
