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
import { gotoKeyToTab, nextRowIndex } from './lib/shortcuts'
import type { GithubMirrorProbeResult, GithubMirrorSource } from '@shared/development/github/types'
import { DEFAULT_GITHUB_MIRRORS } from '@shared/development/github/types'
import type { GithubTab } from './components/ModuleTabs'
import { parseGithubRoute, tabAddress } from './routes'
import { AccountsDialog } from './components/AccountsView'
import { MirrorDialog } from './components/MirrorDialog'
import { ReposPane } from './components/ReposPane'
import { GistsPane } from './components/GistsPane'
import { GithubCommandPalette, GithubShortcutsHelp, type GithubCommandId } from './components/GithubShortcuts'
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
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [currentMirrorId, setCurrentMirrorId] = useState(loadCurrentMirrorId)
  const [autoSelectMirror, setAutoSelectMirror] = useState(loadMirrorAutoSelect)
  const [probeResults, setProbeResults] = useState<GithubMirrorProbeResult[]>(() => loadMirrorProbeCache()?.results ?? [])
  const [mountedTabs, setMountedTabs] = useState<GithubTab[]>(() => [tab])

  useEffect(() => {
    void load()
  }, [load])

  const focusSearch = useCallback(() => {
    const inputs = Array.from(document.querySelectorAll<HTMLInputElement>('[data-testid="github-app-root"] input[type="search"]'))
    const target = inputs.find((input) => input.offsetParent !== null)
    target?.focus()
    target?.select()
  }, [])

  const moveRow = useCallback((delta: number) => {
    const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="repo-select"], [data-slot="gist-select"]'))
      .filter((element) => element.offsetParent !== null)
    if (rows.length === 0) return
    const focused = rows.indexOf(document.activeElement as HTMLElement)
    const selected = rows.findIndex((element) => element.getAttribute('aria-current') === 'true')
    const next = nextRowIndex(focused, selected, rows.length, delta)
    rows[next]?.focus()
    rows[next]?.click()
    rows[next]?.scrollIntoView({ block: 'nearest' })
  }, [])

  const runCommand = useCallback((id: GithubCommandId) => {
    if (id === 'tab-repos') navigateToPath(tabAddress('repos'))
    else if (id === 'tab-gists') navigateToPath(tabAddress('gists'))
    else if (id === 'tab-store') navigateToPath(tabAddress('store'))
    else if (id === 'focus-search') focusSearch()
    else if (id === 'open-accounts') setAccountsOpen(true)
    else if (id === 'open-mirrors') setMirrorsOpen(true)
    else setHelpOpen(true)
  }, [focusSearch])

  useEffect(() => {
    let pendingGoto: string | null = null
    let gotoTimer: ReturnType<typeof setTimeout> | undefined
    const clearGoto = () => {
      pendingGoto = null
      if (gotoTimer) clearTimeout(gotoTimer)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setPaletteOpen((open) => !open)
        return
      }
      if (document.querySelector('[role="dialog"]')) return
      const target = event.target
      if (target instanceof HTMLElement && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const key = event.key.toLowerCase()
      if (key === '/') {
        event.preventDefault()
        focusSearch()
        return
      }
      if (key === '?') {
        event.preventDefault()
        setHelpOpen(true)
        return
      }
      if (key === 'j' || key === 'k') {
        event.preventDefault()
        moveRow(key === 'j' ? 1 : -1)
        return
      }
      if (key === 'g' && !pendingGoto) {
        pendingGoto = 'g'
        gotoTimer = setTimeout(clearGoto, 900)
        return
      }
      if (pendingGoto === 'g') {
        const nextTab = gotoKeyToTab(key)
        if (nextTab) navigateToPath(tabAddress(nextTab))
        clearGoto()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      clearGoto()
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [focusSearch, moveRow])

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

  const probeMirrorsWithCache = async (entries: readonly GithubMirrorSource[]): Promise<GithubMirrorProbeResult[]> => {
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
      <GithubCommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} onRun={runCommand} />
      <GithubShortcutsHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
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
