import { useEffect, useState } from 'react'
import { BadgeCheck, Plus } from 'lucide-react'
import { request } from '../../../lib/api'
import { navigateToPath, usePathname } from '../../../lib/app-history'
import { t } from '../../../lib/i18n'
import { cn } from '../../../lib/cn'
import { useBreakpoint } from '../../../lib/hooks'
import { Badge, Button } from '../../../components/primitives'
import { Tabs } from '../../../components/tabs'
import { CopyButton } from '../../../components/copy-button'
import { HelpButton } from './help'
import type { CerthubConfigView, CerthubTokenView } from '../../../../shared/development/certhub/types'
import { BASE, api, toastError, viewForPath } from './certhub-app-support'
export { viewForPath } from './certhub-app-support'
export { ApplyDomainRow } from './CerthubApplyPage'
export { EventList } from './CerthubCertificatesPage'
import { AccountsPage } from './CerthubAccountsPage'
import { ApplyPage } from './CerthubApplyPage'
import { CertificatesPage, DetailPage, Info } from './CerthubCertificatesPage'
import { DnsPage } from './CerthubDnsPage'
import { OverviewPage } from './CerthubOverviewPage'
import { SettingsPage } from './CerthubSettingsPage'
import { Panel, StatusBadge, formatDate } from './CerthubShared'
import type { ModuleView } from './certhub-app-support'
export function CerthubApp() {
  const pathname = usePathname()
  const { view, id } = viewForPath(pathname)
  const breakpoint = useBreakpoint()
  const compact = breakpoint === 'mobile' || breakpoint === 'tablet'
  const [isOwner, setIsOwner] = useState(false)
  useEffect(() => {
    request<{ user?: { role?: string } }>('/api/auth/session')
      .then((session) => setIsOwner(session.user?.role === 'owner'))
      .catch((reason) => {
        console.warn('[certhub] session role failed to load:', reason instanceof Error ? reason.name : 'unknown')
        setIsOwner(false)
      })
  }, [])
  const tabs = [
    { id: 'overview', label: t('development.certhub.nav.overview') },
    { id: 'certificates', label: t('development.certhub.nav.certificates') },
    { id: 'apply', label: t('development.certhub.nav.apply') },
    { id: 'accounts', label: t('development.certhub.nav.accounts') },
    { id: 'dns', label: t('development.certhub.nav.dns') },
    { id: 'settings', label: t('development.certhub.nav.settings') },
    { id: 'api', label: t('development.certhub.nav.api') },
    ...(isOwner ? [{ id: 'admin', label: t('development.certhub.nav.admin') }] : []),
  ] as Array<{ id: ModuleView; label: string }>
  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--bg-base)]">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <BadgeCheck size={18} className="text-[var(--text-secondary)]" />
          <div className="min-w-0">
            <div className="truncate text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
              {t('development.certhub.module_name')}
            </div>
            <div className="truncate text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">
              {t('development.certhub.overview.subtitle')}
            </div>
          </div>
        </div>
        <Tabs
          value={view === 'detail' ? 'certificates' : view}
          onChange={(next: ModuleView) => navigateToPath(next === 'overview' ? '/development/certhub' : `/development/certhub/${next}`)}
          items={tabs}
          label={t('development.certhub.module_name')}
          className="max-w-full"
        />
        <div className="flex items-center gap-1.5">
          <HelpButton topic={view === 'detail' ? 'certificates' : view} />
          <Button size="sm" icon={<Plus size={14} />} onClick={() => navigateToPath('/development/certhub/new')}>
            {t('development.certhub.cert.new')}
          </Button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-3 md:p-5">
        {view === 'overview' ? <OverviewPage compact={compact} /> : null}
        {view === 'certificates' ? <CertificatesPage compact={compact} /> : null}
        {view === 'detail' ? <DetailPage id={id} compact={compact} /> : null}
        {view === 'apply' ? <ApplyPage compact={compact} /> : null}
        {view === 'accounts' ? <AccountsPage /> : null}
        {view === 'dns' ? <DnsPage compact={compact} /> : null}
        {view === 'settings' ? <SettingsPage compact={compact} /> : null}
        {view === 'api' ? <ApiPage /> : null}
        {view === 'admin' ? <AdminPage /> : null}
      </div>
    </div>
  )
}

export function TokenRow({ token, onRevoke, onRotate }: { token: CerthubTokenView; onRevoke: (id: string) => void; onRotate?: (id: string) => void }) {
  const now = Date.now()
  const revoked = token.revokedAt !== null
  const expired = token.expiresAt !== null && token.expiresAt <= now
  const expiringSoon = token.expiresAt !== null && !expired && token.expiresAt - now <= 7 * 24 * 60 * 60 * 1000
  return (
    <div className={cn('rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-2 text-[length:var(--text-11-5)]', (revoked || expired) && 'opacity-60')}>
      <div className="flex items-center justify-between gap-2">
        <span className={cn('min-w-0 truncate', revoked || expired ? 'text-[var(--text-tertiary)] line-through' : 'text-[var(--text-primary)]')}>{token.name} · {token.prefix}…</span>
        {revoked
          ? <span className="shrink-0 text-[var(--text-quaternary)]">{t('development.certhub.settings.token_revoked_at', { time: formatDate(token.revokedAt) })}</span>
          : (
            <div className="flex shrink-0 items-center gap-1">
              {expired ? <span className="text-[var(--warning)]">{t('development.certhub.settings.token_expired_at', { time: formatDate(token.expiresAt) })}</span> : null}
              {onRotate && !expired ? <Button size="sm" variant="ghost" onClick={() => onRotate(token.id)}>{t('development.certhub.settings.token_rotate')}</Button> : null}
              <Button size="sm" variant="ghost" onClick={() => onRevoke(token.id)}>{t('development.certhub.settings.token_revoke')}</Button>
            </div>
          )}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1">
        {token.scopes.map((scope) => (
          <span key={scope} className="rounded-[var(--r-sm)] bg-[var(--bg-inset)] px-1.5 py-0.5 text-[var(--text-quaternary)]">{t(`development.certhub.scope.${scope.replace('-', '_')}` as never)}</span>
        ))}
        {token.expiresAt && !expired ? (
          <span className={cn(expiringSoon ? 'text-[var(--warning)]' : 'text-[var(--text-quaternary)]')}>
            · {t(expiringSoon ? 'development.certhub.settings.token_expiring_soon' : 'development.certhub.settings.token_expires', { time: formatDate(token.expiresAt) })}
          </span>
        ) : null}
      </div>
      {token.lastUsedAt ? <div className="mt-1 text-[var(--text-quaternary)]">{t('development.certhub.settings.token_last_used', { time: formatDate(token.lastUsedAt) })}</div> : null}
    </div>
  )
}

function ApiPage() {
  return (
    <Panel title={t('development.certhub.api.title')} subtitle={t('development.certhub.api.subtitle')}>
      <div className="space-y-2 text-[length:var(--text-12)]">
        {[
          ['POST', '/v1/orders', 'issue'],
          ['GET', '/v1/orders', 'read'],
          ['GET', '/v1/orders/:id', 'read'],
          ['GET', '/v1/orders/:id/download?kind=key', 'read-key'],
          ['POST', '/v1/orders/:id/revoke', 'revoke'],
        ].map(([method, path, scope]) => (
          <div key={path + method} className="flex flex-wrap items-center gap-2 rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-2">
            <Badge tone={method === 'POST' ? 'accent' : 'neutral'}>{method}</Badge>
            <code className="break-all">{BASE}${path}</code>
            <Badge tone="warning">{scope}</Badge>
            <CopyButton text={`${BASE}${path}`} label={t('common.copy')} />
          </div>
        ))}
        <pre className="overflow-x-auto rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-3 text-[length:var(--text-11-5)]">{'curl -H "Authorization: Bearer crt_..." ' + BASE + '/v1/orders'}</pre>
      </div>
    </Panel>
  )
}

function AdminPage() {
  const [overview, setOverview] = useState<{ counts: Array<{ status: string; c: number }>; failures24h: number; queue: CerthubConfigView } | null>(null)
  const [orders, setOrders] = useState<Array<{ id: string; user_id: string; status: string; ca: string; updated_at: number }>>([])
  const [config, setConfig] = useState<CerthubConfigView | null>(null)
  const load = () => {
    api<{ counts: Array<{ status: string; c: number }>; failures24h: number; queue: CerthubConfigView }>('/admin/overview').then(setOverview).catch(toastError)
    api<{ items: Array<{ id: string; user_id: string; status: string; ca: string; updated_at: number }> }>('/admin/orders').then((data) => setOrders(data.items)).catch(toastError)
    api<{ config: CerthubConfigView }>('/admin/config').then((data) => setConfig(data.config)).catch(toastError)
  }
  useEffect(load, [])
  return (
    <div className="grid gap-3">
      <Panel title={t('development.certhub.admin.title')} actions={<Button size="sm" onClick={load}>{t('common.retry')}</Button>}>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4 text-[length:var(--text-12)]">
          {(overview?.counts ?? []).map((row) => <Info key={row.status} label={row.status} value={String(row.c)} />)}
          <Info label={t('development.certhub.admin.failed')} value={String(overview?.failures24h ?? 0)} />
        </div>
      </Panel>
      <Panel title={t('development.certhub.admin.orders')}>
        <div className="space-y-1 text-[length:var(--text-11-5)]">
          {orders.map((order) => <div key={order.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-2"><span className="min-w-0 truncate">{order.id} · {order.user_id}</span><StatusBadge status={order.status} /></div>)}
        </div>
      </Panel>
      {config ? (
        <Panel title={t('development.certhub.admin.config')}>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-3 text-[length:var(--text-12)]">
            <Info label={t('development.certhub.admin.enabled_cas')} value={config.enabledCas.join(', ')} />
            <Info label={t('development.certhub.admin.daily')} value={String(config.maxOrdersPerDay)} />
            <Info label={t('development.certhub.admin.monthly')} value={String(config.maxOrdersPerMonth)} />
            <Info label={t('development.certhub.admin.queue')} value={String(config.jobBatchSize)} />
          </div>
        </Panel>
      ) : null}
    </div>
  )
}
