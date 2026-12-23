import { useCallback, useEffect, useState } from 'react'
import './styles/github.css'
import { t } from '../../../lib/i18n'
import { navigateToPath, usePathname, useSearch } from '../../../lib/app-history'
import { LoadingBlock, Empty } from '../../../components/feedback'
import { Button } from '../../../components/primitives'
import { useGithubStore } from './store'
import { githubApi } from './api'
import { loadCurrentMirrorId, saveCurrentMirrorId, loadMirrorAutoSelect, saveMirrorAutoSelect, loadMirrorProbeCache, saveMirrorProbeCache } from './prefs'
import { fastestMirror, resolveMirror } from './lib/mirror'
import type { GithubMirrorProbeResult } from '@shared/development/github/types'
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
  const capabilities = useGithubStore((state) => state.capabilities)
  const saveMirrors = useGithubStore((state) => state.saveMirrors)
  const probeMirrors = useGithubStore((state) => state.probeMirrors)
  const startDeviceFlow = useCallback(() => githubApi.deviceStart(), [])
  const pollDeviceFlow = useCallback((deviceCode: string) => useGithubStore.getState().pollDeviceAccount(deviceCode), [])
  const pathname = usePathname()
  const search = useSearch()
  const route = parseGithubRoute(pathname, search)
  const tab = route.tab
  const changeTab = (next: GithubTab) => navigateToPath(tabAddress(next))
  const [accountsOpen, setAccountsOpen] = useState(false)
  const [mirrorsOpen, setMirrorsOpen] = useState(false)
  const [currentMirrorId, setCurrentMirrorId] = useState(loadCurrentMirrorId)
  const [autoSelectMirror, setAutoSelectMirror] = useState(loadMirrorAutoSelect)
  const [probeResults, setProbeResults] = useState<GithubMirrorProbeResult[]>(() => loadMirrorProbeCache()?.results ?? [])
  const [mountedTabs, setMountedTabs] = useState<GithubTab[]>(() => [tab])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    setMountedTabs((current) => (current.includes(tab) ? current : [...current, tab]))
  }, [tab])

  useEffect(() => {
    if (status !== 'ready' || !autoSelectMirror || loadMirrorProbeCache()) return
    let cancelled = false
    const candidates = mirrors.length > 0 ? mirrors : DEFAULT_GITHUB_MIRRORS
    void probeMirrors(candidates)
      .then((results) => {
        if (cancelled) return
        saveMirrorProbeCache(results)
        setProbeResults(results)
      })
      .catch((cause: unknown) => {
        console.warn('[inkstone] GitHub mirror auto probe failed:', cause)
      })
    return () => {
      cancelled = true
    }
  }, [autoSelectMirror, mirrors, probeMirrors, status])

  const normalizedMirrors = mirrors.length > 0 ? mirrors : DEFAULT_GITHUB_MIRRORS
  const autoMirror = autoSelectMirror ? fastestMirror(normalizedMirrors, probeResults) : null
  const currentMirror = autoMirror ?? resolveMirror(normalizedMirrors, currentMirrorId) ?? normalizedMirrors[0]

  const changeMirror = (id: string) => {
    setAutoSelectMirror(false)
    saveMirrorAutoSelect(false)
    setCurrentMirrorId(id)
    saveCurrentMirrorId(id)
  }

  const probeMirrorsWithCache = async (entries: typeof normalizedMirrors): Promise<GithubMirrorProbeResult[]> => {
    const cached = loadMirrorProbeCache()
    if (cached) {
      setProbeResults(cached.results)
      return cached.results
    }
    const results = await probeMirrors(entries)
    saveMirrorProbeCache(results)
    setProbeResults(results)
    return results
  }

  const changeAutoSelectMirror = (enabled: boolean) => {
    setAutoSelectMirror(enabled)
    saveMirrorAutoSelect(enabled)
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
        onDeviceStart={startDeviceFlow}
        onDevicePoll={pollDeviceFlow}
        deviceFlowEnabled={capabilities.oauthDeviceFlow === true}
        onDelete={async (id) => { await deleteAccount(id) }}
      />
      <MirrorDialog
        open={mirrorsOpen}
        onClose={() => setMirrorsOpen(false)}
        mirrors={normalizedMirrors}
        currentMirrorId={currentMirror?.id ?? ''}
        onSave={(next) => saveMirrors(next)}
        onCurrentChange={changeMirror}
        onProbe={probeMirrorsWithCache}
        autoSelect={autoSelectMirror}
        onAutoSelectChange={changeAutoSelectMirror}
      />
    </div>
  )
}
