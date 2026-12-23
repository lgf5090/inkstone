import { useEffect, useState } from 'react'
import './styles/github.css'
import { t } from '../../../lib/i18n'
import { navigateToPath, usePathname, useSearch } from '../../../lib/app-history'
import { LoadingBlock, Empty } from '../../../components/feedback'
import { Button } from '../../../components/primitives'
import { useGithubStore } from './store'
import { loadCurrentMirrorId, saveCurrentMirrorId } from './prefs'
import { resolveMirror } from './lib/mirror'
import { DEFAULT_GITHUB_MIRRORS } from '@shared/development/github/types'
import type { GithubTab } from './components/ModuleTabs'
import { parseGithubRoute, tabAddress } from './routes'
import { AccountsDialog } from './components/AccountsView'
import { MirrorDialog } from './components/MirrorDialog'
import { ReposPane } from './components/ReposPane'
import { GistsPane } from './components/GistsPane'
import { StorePane } from './components/StorePane'

export function GithubApp() {
  const status = useGithubStore((state) => state.status)
  const error = useGithubStore((state) => state.error)
  const load = useGithubStore((state) => state.load)
  const mirrors = useGithubStore((state) => state.mirrors)
  const accounts = useGithubStore((state) => state.accounts)
  const activeAccountId = useGithubStore((state) => state.activeAccountId)
  const setActiveAccount = useGithubStore((state) => state.setActiveAccount)
  const addAccount = useGithubStore((state) => state.addAccount)
  const deleteAccount = useGithubStore((state) => state.deleteAccount)
  const saveMirrors = useGithubStore((state) => state.saveMirrors)
  const probeMirrors = useGithubStore((state) => state.probeMirrors)
  const pathname = usePathname()
  const search = useSearch()
  const route = parseGithubRoute(pathname, search)
  const tab = route.tab
  const changeTab = (next: GithubTab) => navigateToPath(tabAddress(next))
  const [accountsOpen, setAccountsOpen] = useState(false)
  const [mirrorsOpen, setMirrorsOpen] = useState(false)
  const [currentMirrorId, setCurrentMirrorId] = useState(loadCurrentMirrorId)
  const [mountedTabs, setMountedTabs] = useState<GithubTab[]>(() => [tab])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    setMountedTabs((current) => (current.includes(tab) ? current : [...current, tab]))
  }, [tab])

  const normalizedMirrors = mirrors.length > 0 ? mirrors : DEFAULT_GITHUB_MIRRORS
  const currentMirror = resolveMirror(normalizedMirrors, currentMirrorId) ?? normalizedMirrors[0]

  const changeMirror = (id: string) => {
    setCurrentMirrorId(id)
    saveCurrentMirrorId(id)
  }

  if (status === 'loading' || status === 'idle') return <LoadingBlock label={t('development.github.common.loading')} />

  if (status === 'error') {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <Empty
          art="search"
          title={t('development.github.common.load_failed')}
          description={error ?? undefined}
          action={<Button size="sm" onClick={() => void load()}>{t('development.github.common.retry')}</Button>}
        />
      </div>
    )
  }

  const shared = {
    tab,
    onTabChange: changeTab,
    onOpenAccounts: () => setAccountsOpen(true),
    onOpenMirrors: () => setMirrorsOpen(true),
    currentMirrorId: currentMirror?.id ?? '',
    onCurrentMirrorChange: changeMirror,
  }

  return (
    <div data-testid="github-app-root" className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--bg-base)]">
      {mountedTabs.includes('repos') && (
        <div data-testid="github-tab-repos" className={tab === 'repos' ? 'contents' : 'hidden'}>
          <ReposPane {...shared} deepLinkRepo={route.repoFullName} deepLinkView={route.viewId} active={tab === 'repos'} />
        </div>
      )}
      {mountedTabs.includes('gists') && (
        <div data-testid="github-tab-gists" className={tab === 'gists' ? 'contents' : 'hidden'}>
          <GistsPane tab={tab} onTabChange={changeTab} onOpenAccounts={shared.onOpenAccounts} onOpenMirrors={shared.onOpenMirrors} currentMirrorId={shared.currentMirrorId} deepLinkGistId={route.gistId} initialView={route.gistView} initialPage={route.gistPage} active={tab === 'gists'} />
        </div>
      )}
      {mountedTabs.includes('store') && (
        <div data-testid="github-tab-store" className={tab === 'store' ? 'contents' : 'hidden'}>
          <StorePane tab={tab} onTabChange={changeTab} onOpenAccounts={shared.onOpenAccounts} onOpenMirrors={shared.onOpenMirrors} currentMirrorId={shared.currentMirrorId} initialView={route.storeView} active={tab === 'store'} />
        </div>
      )}
      <AccountsDialog
        open={accountsOpen}
        onClose={() => setAccountsOpen(false)}
        accounts={accounts}
        activeAccountId={activeAccountId}
        onSetActive={setActiveAccount}
        onAdd={addAccount}
        onDelete={async (id) => { await deleteAccount(id) }}
      />
      <MirrorDialog
        open={mirrorsOpen}
        onClose={() => setMirrorsOpen(false)}
        mirrors={normalizedMirrors}
        currentMirrorId={currentMirror?.id ?? ''}
        onSave={(next) => saveMirrors(next)}
        onCurrentChange={changeMirror}
        onProbe={probeMirrors}
      />
    </div>
  )
}
