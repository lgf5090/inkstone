/** Cert hub shell: module tabs, responsive content container, and route dispatch. */
import { useEffect, useState } from 'react'
import { BadgeCheck, Plus } from 'lucide-react'
import { request } from '../../../lib/api'
import { navigateToPath, usePathname } from '../../../lib/app-history'
import { t } from '../../../lib/i18n'
import { useBreakpoint } from '../../../lib/hooks'
import { Button } from '../../../components/primitives'
import { Tabs } from '../../../components/tabs'
import { Empty } from '../../../components/feedback'
import { HelpButton } from './help'
import { viewForPath } from './certhub-app-support'
import type { ModuleView } from './certhub-app-support'
import { AccountsPage } from './CerthubAccountsPage'
import { AdminPage } from './CerthubAdminPage'
import { ApiPage } from './CerthubApiPage'
import { ApplyPage } from './CerthubApplyPage'
import { CertificatesPage } from './CerthubCertificatesPage'
import { DetailPage } from './CerthubDetailPage'
import { DnsPage } from './CerthubDnsPage'
import { OverviewPage } from './CerthubOverviewPage'
import { SettingsPage } from './CerthubSettingsPage'
export { viewForPath } from './certhub-app-support'
export { ApplyDomainRow } from './CerthubApplyPage'
export { EventList } from './CerthubShared'
export { TokenRow } from './CerthubTokenRow'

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
      <header className="shrink-0 border-b border-[var(--border-subtle)] px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <BadgeCheck size={18} className="text-[var(--text-secondary)]" aria-hidden="true" />
            <div className="min-w-0">
              <h1 className="truncate text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
                {t('development.certhub.module_name')}
              </h1>
              <div className="truncate text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">
                {t('development.certhub.overview.subtitle')}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <HelpButton topic={view === 'detail' ? 'certificates' : view === 'notFound' ? 'overview' : view} />
            <Button size="sm" icon={<Plus size={14} />} onClick={() => navigateToPath('/development/certhub/new')}>
              {t('development.certhub.cert.new')}
            </Button>
          </div>
        </div>
        <div className="mt-2 min-w-0 overflow-x-auto">
          <Tabs
            value={view === 'detail' ? 'certificates' : view === 'notFound' ? 'overview' : view}
            onChange={(next: ModuleView) => navigateToPath(next === 'overview' ? '/development/certhub' : `/development/certhub/${next}`)}
            items={tabs}
            label={t('development.certhub.module_name')}
            className="max-w-full"
          />
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-3 md:p-5">
        <div className="mx-auto w-full max-w-[1440px]">
          {view === 'overview' ? <OverviewPage compact={compact} /> : null}
          {view === 'certificates' ? <CertificatesPage compact={compact} /> : null}
          {view === 'detail' ? <DetailPage id={id} compact={compact} /> : null}
          {view === 'apply' ? <ApplyPage compact={compact} /> : null}
          {view === 'accounts' ? <AccountsPage /> : null}
          {view === 'dns' ? <DnsPage compact={compact} /> : null}
          {view === 'settings' ? <SettingsPage compact={compact} /> : null}
          {view === 'api' ? <ApiPage /> : null}
          {view === 'admin' ? <AdminPage /> : null}
          {view === 'notFound' ? (
            <Empty
              art="search"
              title={t('development.certhub.error.page_not_found')}
              action={<Button onClick={() => navigateToPath('/development/certhub')}>{t('development.certhub.error.back_overview')}</Button>}
            />
          ) : null}
        </div>
      </div>
    </div>
  )
}