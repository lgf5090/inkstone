import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import { XGET_PLATFORMS, type XgetPlatform } from '@shared/development/xget/catalog'
import { XGET_CATEGORIES, type XgetCategory, type XgetSettings } from '@shared/development/xget/types'
import { t } from '../../../lib/i18n'
import {
  navigateToAddress,
  replaceAddress,
  setLeaveGuard,
  usePathname,
  useSearch,
} from '../../../lib/app-history'
import { useUiStore } from '../../../lib/ui-store'
import { useSession } from '../../../store/session'
import { Badge, Button, IconButton } from '../../../components/primitives'
import { Input } from '../../../components/form'
import { Empty } from '../../../components/feedback'
import { confirm } from '../../../components/overlay'
import { xgetApi, describeXgetError } from './api'
import { CATEGORY_ICONS, CATEGORY_LABEL_KEYS } from './lib/category'
import { loadXgetCategory, saveXgetCategory } from './lib/prefs'
import { parseXgetRoute, XGET_BASE_PATH, xgetAddress, type XgetView } from './routes'
import {
  clearXgetHistory,
  loadXgetHistory,
  prependXgetHistory,
  removeXgetHistoryItem,
  toggleXgetHistoryPin,
  type XgetHistoryItem,
} from './lib/history'
import { CategoryBar, CategoryRail } from './components/CategoryRail'
import { ConverterBar } from './components/ConverterBar'
import { HistoryCard } from './components/HistoryCard'
import { PlatformCard } from './components/PlatformCard'
import { PlatformDetail } from './components/PlatformDetail'
import { SettingsPanel } from './components/SettingsPanel'
import { StatsView } from './components/StatsView'
import { HelpView } from './components/HelpView'

const FALLBACK_BASE = `${typeof location === 'undefined' ? '' : location.origin}/api/development/xget`

export function XgetApp() {
  const userId = useSession((state) => state.user?.id ?? null)
  const pathname = usePathname()
  const searchParam = useSearch()
  const fallbackCategory = useMemo(() => loadXgetCategory(userId) ?? 'code', [userId])
  const route = useMemo(
    () => parseXgetRoute(pathname, searchParam, fallbackCategory),
    [fallbackCategory, pathname, searchParam],
  )
  const [settings, setSettings] = useState<XgetSettings | null>(null)
  const [settingsLoading, setSettingsLoading] = useState(true)
  const [settingsError, setSettingsError] = useState<string | null>(null)
  const [view, setView] = useState<XgetView>('platforms')
  const [activeCategory, setActiveCategory] = useState<XgetCategory>('code')
  const [search, setSearch] = useState('')
  const [input, setInput] = useState('')
  const [convertSignal, setConvertSignal] = useState(0)
  const [history, setHistory] = useState<XgetHistoryItem[]>([])
  const [selectedPlatform, setSelectedPlatform] = useState<XgetPlatform | null>(null)
  const [detailOpen, setDetailOpen] = useState(false)
  const [settingsDirty, setSettingsDirty] = useState(false)
  const settingsDirtyRef = useRef(false)
  const confirmPendingRef = useRef<Promise<boolean> | null>(null)
  const bypassLeaveGuardRef = useRef(false)
  const previousRouteRef = useRef(route)

  const handleSettingsDirty = useCallback((dirty: boolean): void => {
    settingsDirtyRef.current = dirty
    setSettingsDirty(dirty)
  }, [])

  const confirmLeaveSettings = useCallback((): Promise<boolean> => {
    if (confirmPendingRef.current) return confirmPendingRef.current
    const pending = confirm({
      title: t('development.xget.settings.unsaved_title'),
      description: t('development.xget.settings.unsaved_desc'),
      tone: 'danger',
    }).then((ok) => {
      confirmPendingRef.current = null
      if (ok) {
        settingsDirtyRef.current = false
        setSettingsDirty(false)
      }
      return ok
    })
    confirmPendingRef.current = pending
    return pending
  }, [])

  const applyRoute = useCallback((next: typeof route): void => {
    setView(next.view)
    setActiveCategory(next.category)
    setSearch(next.search)
    if (next.platform) {
      const platform = XGET_PLATFORMS.find((entry) => entry.key === next.platform) ?? null
      setSelectedPlatform(platform)
      setDetailOpen(platform !== null)
    } else {
      setDetailOpen(false)
    }
  }, [])

  useEffect(() => {
    const dispose = setLeaveGuard((to) => {
      if (bypassLeaveGuardRef.current) {
        bypassLeaveGuardRef.current = false
        return true
      }
      if (!settingsDirtyRef.current) return true
      const url = new URL(to, window.location.origin)
      if (
        url.pathname === `${XGET_BASE_PATH}/settings` ||
        url.pathname.startsWith(`${XGET_BASE_PATH}/settings/`)
      ) {
        return true
      }
      void confirmLeaveSettings().then((ok) => {
        if (!ok) return
        navigateToAddress(url.pathname, url.search.replace(/^\?/, ''))
      })
      return false
    })
    return dispose
  }, [confirmLeaveSettings])

  // `beforeunload` cannot use the app dialog because the browser owns the prompt; register it
  // only while the settings form is dirty so ordinary tab closes stay silent.
  useEffect(() => {
    if (!settingsDirty) return
    const handleBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [settingsDirty])

  const loadSettings = useCallback(async (): Promise<void> => {
    setSettingsLoading(true)
    try {
      const loaded = await xgetApi.getSettings()
      setSettings(loaded)
      setSettingsError(null)
    } catch (cause) {
      setSettingsError(describeXgetError(cause))
    } finally {
      setSettingsLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadSettings()
  }, [loadSettings])

  useEffect(() => {
    setHistory(loadXgetHistory(userId))
  }, [userId])

  // The address is the source of truth, so a refresh, a shared link and the back button all land
  // on the same category, view and open platform. A dirty settings form holds the route change
  // until the reader confirms, then restores the settings address if they cancel.
  useEffect(() => {
    const previous = previousRouteRef.current
    const leavingSettings = previous.view === 'settings' && route.view !== 'settings'
    if (leavingSettings && settingsDirtyRef.current) {
      let cancelled = false
      void confirmLeaveSettings().then((ok) => {
        if (cancelled) return
        if (!ok) {
          const settingsAddress = xgetAddress(
            { ...route, view: 'settings' },
            { search: previous.search },
          )
          bypassLeaveGuardRef.current = true
          replaceAddress(settingsAddress.pathname, settingsAddress.search)
          return
        }
        previousRouteRef.current = route
        applyRoute(route)
      })
      return () => {
        cancelled = true
      }
    }
    previousRouteRef.current = route
    applyRoute(route)
  }, [applyRoute, confirmLeaveSettings, route])

  useEffect(() => {
    if (pathname !== XGET_BASE_PATH && pathname !== `${XGET_BASE_PATH}/`) return
    const address = xgetAddress(route)
    replaceAddress(address.pathname, address.search)
  }, [pathname, route])

  useEffect(() => {
    const canonical = xgetAddress(route, { search: route.search, platform: route.platform })
    const currentSearch = searchParam.replace(/^\?/, '')
    if (canonical.pathname === pathname && canonical.search === currentSearch) return
    if (settingsDirtyRef.current && route.view !== 'settings') return
    replaceAddress(canonical.pathname, canonical.search)
  }, [pathname, route, searchParam])

  const readOnly = settings?.read_only === true
  const canManage = settings?.can_manage ?? false
  const proxyBase = settings?.proxy_base_url || FALLBACK_BASE

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return XGET_PLATFORMS
    return XGET_PLATFORMS.filter(
      (platform) =>
        platform.key.toLowerCase().includes(query) ||
        platform.name.toLowerCase().includes(query) ||
        platform.hosts.some((host) => host.toLowerCase().includes(query)),
    )
  }, [search])

  const counts = useMemo(
    () =>
      Object.fromEntries(
        XGET_CATEGORIES.map((category) => [
          category,
          filtered.filter((platform) => platform.category === category).length,
        ]),
      ) as Record<XgetCategory, number>,
    [filtered],
  )

  const currentPlatforms = filtered.filter((platform) => platform.category === activeCategory)
  const otherMatches = search.trim() ? filtered.length - currentPlatforms.length : 0
  const otherCategory = otherMatches
    ? XGET_CATEGORIES.find(
        (category) =>
          category !== activeCategory &&
          filtered.some((platform) => platform.category === category),
      ) ?? null
    : null

  function selectCategory(category: XgetCategory): void {
    saveXgetCategory(userId, category)
    const address = xgetAddress(
      { ...route, view: 'platforms', category },
      { search: route.search },
    )
    navigateToAddress(address.pathname, address.search)
  }

  function showStats(): void {
    const address = xgetAddress({ ...route, view: 'stats' }, { search: route.search })
    navigateToAddress(address.pathname, address.search)
  }

  function showSettings(): void {
    const address = xgetAddress({ ...route, view: 'settings' }, { search: route.search })
    navigateToAddress(address.pathname, address.search)
  }

  function showHelp(): void {
    const address = xgetAddress({ ...route, view: 'help' }, { search: route.search })
    navigateToAddress(address.pathname, address.search)
  }

  function updateSearch(value: string): void {
    setSearch(value)
    const address = xgetAddress(route, { search: value, platform: route.platform })
    replaceAddress(address.pathname, address.search)
  }

  function reuseHistory(item: XgetHistoryItem): void {
    setInput(item.url)
    setConvertSignal((value) => value + 1)
  }

  function addHistory(item: XgetHistoryItem): void {
    const next = prependXgetHistory(userId, history, item, () => {
      useUiStore.getState().toast(t('development.xget.converter.history_save_failed'), 'error')
    })
    setHistory(next)
  }

  function toggleHistoryPin(item: XgetHistoryItem): void {
    setHistory(toggleXgetHistoryPin(userId, history, item.result, () => {
      useUiStore.getState().toast(t('development.xget.converter.history_save_failed'), 'error')
    }))
  }

  function removeHistory(item: XgetHistoryItem): void {
    setHistory(removeXgetHistoryItem(userId, history, item.result, () => {
      useUiStore.getState().toast(t('development.xget.converter.history_save_failed'), 'error')
    }))
  }

  function clearHistory(): void {
    const cleared = clearXgetHistory(userId, () => {
      useUiStore.getState().toast(t('development.xget.converter.history_clear_failed'), 'error')
    })
    if (cleared) setHistory([])
  }

  function openPlatform(platform: XgetPlatform): void {
    const address = xgetAddress(route, { search: route.search, platform: platform.key })
    navigateToAddress(address.pathname, address.search)
  }

  function closePlatform(): void {
    const address = xgetAddress(route, { search: route.search, platform: null })
    replaceAddress(address.pathname, address.search)
  }

  return (
    <div data-testid="xget-app-root" className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--bg-base)]">
      <div className="flex min-h-0 min-w-0 flex-1">
        <CategoryRail
          view={view}
          activeCategory={activeCategory}
          counts={counts}
          total={filtered.length}
          search={route.search}
          onSelectCategory={selectCategory}
          onShowStats={showStats}
          onShowSettings={showSettings}
          onShowHelp={showHelp}
        />

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <CategoryBar
            view={view}
            activeCategory={activeCategory}
            counts={counts}
            search={route.search}
            onSelectCategory={selectCategory}
            onShowStats={showStats}
            onShowSettings={showSettings}
            onShowHelp={showHelp}
          />

          {settingsError && (
            <p className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-1.5 text-[length:var(--text-11)] text-[var(--warning)]">
              {t('development.xget.converter.default_base')} — {settingsError}
            </p>
          )}

          <ConverterBar
            proxyBase={proxyBase}
            hasProxyToken={settings?.has_proxy_token ?? false}
            readOnly={readOnly}
            canProbe={canManage}
            input={input}
            onInputChange={setInput}
            convertSignal={convertSignal}
            onHistory={addHistory}
          />

          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {view === 'stats' && (
            <StatsView
              onBrowsePlatforms={() => selectCategory(activeCategory)}
              canManage={settings?.can_manage ?? false}
            />
          )}

            {view === 'platforms' && (
              <div>
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  {(() => {
                    const Icon = CATEGORY_ICONS[activeCategory]
                    return <Icon size={16} className="text-[var(--accent)]" />
                  })()}
                  <h2 className="text-[length:var(--text-15)] font-semibold text-[var(--text-primary)]">
                    {t(CATEGORY_LABEL_KEYS[activeCategory])}
                  </h2>
                  <span aria-live="polite">
                    <Badge>{currentPlatforms.length}</Badge>
                  </span>
                  <div className="ml-auto w-full sm:w-56">
                    <Input
                      value={search}
                      onChange={(event) => updateSearch(event.target.value)}
                      aria-label={t('development.xget.platforms.search')}
                      placeholder={t('development.xget.platforms.search')}
                      leading={<Search size={14} />}
                      trailing={
                        search ? (
                          <IconButton
                            label={t('development.xget.platforms.clear_search')}
                            size="sm"
                            onClick={() => updateSearch('')}
                          >
                            <X size={13} />
                          </IconButton>
                        ) : undefined
                      }
                    />
                  </div>
                </div>

                {currentPlatforms.length > 0 ? (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
                    {currentPlatforms.map((platform) => (
                      <PlatformCard key={platform.key} platform={platform} proxyBase={proxyBase} onOpen={openPlatform} />
                    ))}
                  </div>
                ) : otherCategory ? (
                  <Empty
                    compact
                    art="search"
                    title={t('development.xget.platforms.empty')}
                    description={t('development.xget.platforms.empty_other', {
                      count: otherMatches,
                    })}
                    action={
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => selectCategory(otherCategory)}
                      >
                        {t('development.xget.platforms.show_other', {
                          category: t(CATEGORY_LABEL_KEYS[otherCategory]),
                        })}
                      </Button>
                    }
                  />
                ) : (
                  <Empty compact art="search" title={t('development.xget.platforms.empty')} />
                )}

                <HistoryCard history={history} onReuse={reuseHistory} onTogglePin={toggleHistoryPin} onRemove={removeHistory} onClear={clearHistory} />
              </div>
            )}

            {view === 'settings' && (
              <SettingsPanel
                settings={settings}
                loading={settingsLoading}
                error={settingsError}
                onReload={loadSettings}
                onDirtyChange={handleSettingsDirty}
              />
            )}

            {view === 'help' && (
              <HelpView
                proxyBase={proxyBase}
                hasProxyToken={settings?.has_proxy_token ?? false}
                platformCount={XGET_PLATFORMS.length}
                onShowSettings={showSettings}
                onShowStats={showStats}
              />
            )}
          </div>
        </div>
      </div>

      <PlatformDetail
        open={detailOpen}
        platform={selectedPlatform}
        proxyBase={proxyBase}
        hasProxyToken={settings?.has_proxy_token ?? false}
        onOpenChange={(open) => {
          if (!open) closePlatform()
        }}
      />
    </div>
  )
}
