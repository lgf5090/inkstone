import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Download, FolderTree, History, KeyRound, Menu as MenuIcon, MoreHorizontal, PanelLeft, Palette, ScrollText, ShieldCheck, Sparkles, SquareTerminal, Upload } from 'lucide-react'
import type { AssistantPageContext } from '@shared/assistant'
import type {
  WebsshCredential,
  WebsshHost,
  WebsshHostExportFormat,
  WebsshHostFilters,
  WebsshHostGroup,
  WebsshHostKey,
  WebsshHostPreflight,
  WebsshHostQuickView,
  WebsshHostSort,
  WebsshHostsOverview,
  WebsshKey,
  WebsshProvider,
} from '@shared/webssh/types'
import { Button, IconButton } from '../../components/primitives'
import { Empty } from '../../components/feedback'
import { Menu, MenuSubmenuList, confirm, hasOpenLayer, type MenuItem } from '../../components/overlay'
import { useUi } from '../../store/ui'
import { useBreakpoint } from '../../lib/hooks'
import { t } from '../../lib/i18n'
import { ApiError } from '../../lib/api'
import { websshApi } from './api'
import { HostSidebar } from './HostSidebar'
import { HostList, type HostDensity } from './HostList'
import { HostFiltersDialog } from './HostFiltersDialog'

import { HostDialog } from './HostDialog'
import { GroupDialog } from './GroupDialog'
import { CredentialDialog } from './CredentialDialog'
import { KeyManagerDialog } from './KeyManagerDialog'
import { FingerprintDialog } from './FingerprintDialog'
import { TerminalWorkspace, type WebsshActiveSessionView } from './TerminalWorkspace'
import { AssistantDock } from "@/features/chat/AssistantDock"
import { SnippetsPanel } from './SnippetsPanel'
import { AppearanceSettingsDialog } from './AppearanceSettingsDialog'
import { loadAppearance, saveAppearance, siteTitle, type WebsshAppearance } from './appearance'
import { ImportDialog } from './ImportDialog'
import { AuditPanel } from './AuditPanel'
import { RecordingsPanel } from './RecordingsPanel'
import '@xterm/xterm/css/xterm.css'
import './webssh.css'

import { SIDEBAR_KEY, DENSITY_KEY, FILTER_STORE_KEY, EMPTY_HOST_FILTERS, initialParams, filtersFromParams, filterCount, readPreference, writePreference, downloadText } from './webssh-app-helpers'
import { HostDetail } from './WebsshHostDetail'
export { EMPTY_HOST_FILTERS } from './webssh-app-helpers'

const HOST_PAGE_SIZE = 20
export function WebsshApp() {
  const breakpoint = useBreakpoint()
  const isMobile = breakpoint === 'mobile'
  // Tablet splits its width between the list and the detail pane, so the filter rail moves into a
  // drawer there too instead of squeezing both columns into a 768px viewport.
  const sidebarAsDrawer = breakpoint !== 'desktop'
  const compactHeader = breakpoint !== 'desktop'
  const [keys, setKeys] = useState<WebsshKey[]>([])
  const [credentials, setCredentials] = useState<WebsshCredential[]>([])
  const [overview, setOverview] = useState<WebsshHostsOverview | null>(null)
  const [providers, setProviders] = useState<WebsshProvider[]>([])
  const [hosts, setHosts] = useState<WebsshHost[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [queryInput, setQueryInput] = useState(() => initialParams().get('q') ?? '')
  const [query, setQuery] = useState(() => initialParams().get('q') ?? '')
  const [quick, setQuick] = useState<WebsshHostQuickView>(() => {
    const value = initialParams().get('quick')
    return value === 'favorites' || value === 'pinned' || value === 'recent' ? value : 'all'
  })
  const [folderId, setFolderId] = useState(() => initialParams().get('folder') ?? '')
  const [tag, setTag] = useState(() => initialParams().get('tag') ?? '')
  const [sort, setSort] = useState<WebsshHostSort>(() => {
    const value = initialParams().get('sort')
    return value === 'name' || value === 'recent' || value === 'created' || value === 'provider' ? value : 'manual'
  })
  const [filters, setFilters] = useState<WebsshHostFilters>(() => filtersFromParams(initialParams()))
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [density, setDensity] = useState<HostDensity>(() => readPreference(DENSITY_KEY, 'comfortable', ['comfortable', 'compact'] as const))
  const [sidebarOpen, setSidebarOpen] = useState(() => readPreference(SIDEBAR_KEY, 'true', ['true', 'false'] as const) === 'true')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [page, setPage] = useState(1)
  const pageSize = HOST_PAGE_SIZE
  const [refreshToken, setRefreshToken] = useState(0)
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [pinnedHost, setPinnedHost] = useState<WebsshHost | null>(null)
  const [workspaceHost, setWorkspaceHost] = useState<WebsshHost | null>(null)
  const [workspaceOpen, setWorkspaceOpen] = useState(false)
  const [workspaceEpoch, setWorkspaceEpoch] = useState(0)
  const [newTabToken, setNewTabToken] = useState(0)
  const [hostDialog, setHostDialog] = useState<{ open: boolean; host: WebsshHost | null; groupId?: string }>({ open: false, host: null })
  const [credentialsOpen, setCredentialsOpen] = useState(false)
  const [keysOpen, setKeysOpen] = useState(false)
  const [snippetsOpen, setSnippetsOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [auditOpen, setAuditOpen] = useState(false)
  const [recordingsOpen, setRecordingsOpen] = useState(false)
  const [alertCount, setAlertCount] = useState(0)
  const [fingerprintOpen, setFingerprintOpen] = useState(false)
  const [fingerprints, setFingerprints] = useState<WebsshHostKey[]>([])
  const [preflight, setPreflight] = useState<WebsshHostPreflight | null>(null)
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false)
  const [exportMenuOpen, setExportMenuOpen] = useState(false)
  const [groupsOpen, setGroupsOpen] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const headerMenuAnchor = useRef<HTMLButtonElement>(null)
  const exportMenuAnchor = useRef<HTMLButtonElement>(null)
  const [appearance, setAppearance] = useState<WebsshAppearance>(loadAppearance)
  const [appearanceOpen, setAppearanceOpen] = useState(false)
  const [activeSession, setActiveSession] = useState<WebsshActiveSessionView | null>(null)
  const assistantDockOpen = useUi((state) => state.assistantDockOpen)

  const refresh = () => setRefreshToken((value) => value + 1)
  const selected = hosts.find((host) => host.id === selectedId) ?? pinnedHost
  const groups: WebsshHostGroup[] = overview?.folders ?? []

  useEffect(() => {
    writePreference(SIDEBAR_KEY, sidebarOpen ? 'true' : 'false')
  }, [sidebarOpen])

  useEffect(() => {
    writePreference(DENSITY_KEY, density)
  }, [density])

  useEffect(() => {
    const params = new URLSearchParams()
    if (query) params.set('q', query)
    if (quick !== 'all') params.set('quick', quick)
    if (folderId) params.set('folder', folderId)
    if (tag) params.set('tag', tag)
    if (sort !== 'manual') params.set('sort', sort)
    if (filters.provider) params.set('provider', filters.provider)
    if (filters.pinned) params.set('pinned', '1')
    if (filters.status) params.set('status', filters.status)
    if (filters.connected.from) params.set('connectedFrom', filters.connected.from)
    if (filters.connected.to) params.set('connectedTo', filters.connected.to)
    if (filters.created.from) params.set('createdFrom', filters.created.from)
    if (filters.created.to) params.set('createdTo', filters.created.to)
    const serialized = params.toString()
    try {
      window.localStorage.setItem(FILTER_STORE_KEY, serialized)
      window.history.replaceState(null, '', `${window.location.pathname}${serialized ? `?${serialized}` : ''}`)
    } catch {
      // A blocked history/storage API only costs the shareable URL, not the list state.
    }
  }, [query, quick, folderId, tag, sort, filters])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return
      if (hasOpenLayer()) return
      event.preventDefault()
      searchRef.current?.focus()
      searchRef.current?.select()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    setChosen(new Set())
  }, [query, quick, folderId, tag, sort, filters])

  useEffect(() => {
    if (folderId && overview && !overview.folders.some((folder) => folder.id === folderId)) {
      setFolderId('')
    }
  }, [folderId, overview])

  useEffect(() => {
    saveAppearance(appearance)
  }, [appearance])

  /**
   * What "this page" means to the global assistant.
   *
   * It names the host and the live session so "what did I just run" has an anchor, and it never
   * carries a credential label, a password, a private key or a credential id: those live in tables
   * this page never reads into a prompt.
   */
  const pageContext = useMemo<AssistantPageContext>(() => {
    const host = workspaceOpen ? workspaceHost : null
    if (!host) {
      return { surface: 'webssh', label: t('webssh.app.title'), facts: [`saved hosts: ${total}`] }
    }
    const facts = [
      `host id: ${host.id}`,
      `address: ${host.username}@${host.host}:${host.port}`,
      `term type: ${host.termType}`,
    ]
    if (host.tags.length) facts.push(`tags: ${host.tags.slice(0, 5).join(', ')}`)
    if (activeSession?.sessionId) {
      facts.push(`session id: ${activeSession.sessionId}`)
      facts.push(`session status: ${activeSession.status ?? 'unknown'}`)
    }
    return { surface: 'webssh', label: host.name, facts }
  }, [workspaceOpen, workspaceHost, total, activeSession])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setQuery(queryInput)
      setPage(1)
    }, 250)
    return () => window.clearTimeout(timer)
  }, [queryInput])

  useEffect(() => {
    let cancelled = false
    Promise.all([websshApi.hostsOverview(), websshApi.listProviders()])
      .then(([nextOverview, nextProviders]) => {
        if (cancelled) return
        setOverview(nextOverview)
        setProviders(nextProviders)
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(caught instanceof ApiError ? caught.message : t('webssh.error.generic'))
      })
    return () => {
      cancelled = true
    }
  }, [refreshToken])

  // Keys and credentials are only needed by dialogs that show them; loading them on first open keeps
  // the initial page load to the host list, overview, providers and audit badge.
  const needsSecrets = hostDialog.open || credentialsOpen || keysOpen
  useEffect(() => {
    if (!needsSecrets) return
    let cancelled = false
    Promise.all([websshApi.listKeys(), websshApi.listCredentials()])
      .then(([nextKeys, nextCredentials]) => {
        if (cancelled) return
        setKeys(nextKeys)
        setCredentials(nextCredentials)
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          useUi.getState().toast({
            title: caught instanceof ApiError ? caught.message : t('webssh.error.generic'),
            tone: 'danger',
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [needsSecrets, refreshToken])

  useEffect(() => {
    let cancelled = false
    websshApi.auditHealth()
      .then((report) => {
        if (!cancelled) setAlertCount(report.alerts.length)
      })
      .catch(() => {
        // The header badge is a convenience; the audit panel surfaces a failed health read.
      })
    return () => {
      cancelled = true
    }
  }, [refreshToken])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    websshApi.listHosts({ q: query, groupId: folderId, quick, tag, sort, filters, page, pageSize })
      .then((response) => {
        if (cancelled) return
        setHosts(response.items)
        setTotal(response.total)
        setError(null)
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(caught instanceof ApiError ? caught.message : t('webssh.error.generic'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [query, quick, folderId, tag, sort, filters, page, pageSize, refreshToken])

  const leaveWorkspace = async (): Promise<boolean> => {
    const live = activeSession !== null && ['connecting', 'open', 'reconnecting'].includes(activeSession.status ?? '')
    if (workspaceOpen && live && workspaceHost) {
      const approved = await confirm({
        title: t('webssh.tabs.close', { name: workspaceHost.name }),
        confirmLabel: t('webssh.actions.close'),
      })
      if (!approved) return false
    }
    // Closing is a teardown, not a hide: unmounting the workspace disposes every pane transport,
    // which sends the close frame and ends the SSH sessions and any active recording.
    setWorkspaceOpen(false)
    setActiveSession(null)
    setWorkspaceHost(null)
    setWorkspaceEpoch((value) => value + 1)
    return true
  }

  const selectHost = (id: string) => {
    const apply = () => {
      setSelectedId(id || null)
      setPinnedHost(null)
      setPreflight(null)
      setFingerprints([])
    }
    if (workspaceOpen) void leaveWorkspace().then((approved) => { if (approved) apply() })
    else apply()
  }

  const openWorkspace = async (host: WebsshHost) => {
    if (workspaceOpen && workspaceHost?.id !== host.id && !(await leaveWorkspace())) return
    setSelectedId(host.id)
    setPinnedHost(host)
    setWorkspaceHost(host)
    setWorkspaceOpen(true)
    setDrawerOpen(false)
  }

  const selectQuick = (next: WebsshHostQuickView) => {
    setQuick(next)
    setFolderId('')
    setTag('')
    setPage(1)
  }

  const selectFolder = (next: string) => {
    setFolderId(next)
    setQuick('all')
    setTag('')
    setPage(1)
    setDrawerOpen(false)
  }

  const selectTag = (next: string) => {
    setTag(next)
    setQuick('all')
    setFolderId('')
    setPage(1)
    setDrawerOpen(false)
  }

  const clearFilters = () => {
    setQuick('all')
    setFolderId('')
    setTag('')
    setQuery('')
    setQueryInput('')
    setFilters(EMPTY_HOST_FILTERS)
    setPage(1)
  }

  const togglePinned = (host: WebsshHost) => {
    websshApi.patchHost(host.id, { pinned: !host.pinned })
      .then(() => {
        useUi.getState().toast({ title: host.pinned ? t('webssh.toast.unpinned') : t('webssh.toast.pinned'), tone: 'success' })
        refresh()
      })
      .catch((caught: unknown) => {
        useUi.getState().toast({ title: caught instanceof ApiError ? caught.message : t('webssh.error.generic'), tone: 'danger' })
      })
  }

  const connectHost = (host: WebsshHost) => {
    void openWorkspace(host)
  }

  const openHostTab = (host: WebsshHost) => {
    if (workspaceHost?.id === host.id) {
      if (!workspaceOpen) void openWorkspace(host)
      else setNewTabToken((value) => value + 1)
    } else {
      void openWorkspace(host)
    }
  }

  const runExport = async (format: WebsshHostExportFormat) => {
    try {
      const text = await websshApi.exportHosts(format, { q: query, groupId: folderId, quick, tag, sort, filters })
      downloadText(text, `webssh-hosts.${format === 'csv' ? 'csv' : 'conf'}`, format === 'csv' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8')
      useUi.getState().toast({ title: t('webssh.toast.exported'), tone: 'success' })
    } catch (caught) {
      useUi.getState().toast({
        title: caught instanceof ApiError ? caught.message : t('webssh.error.generic'),
        tone: 'danger',
      })
    }
  }

  const openFingerprints = async () => {
    if (!selected) return
    setFingerprintOpen(true)
    try {
      setFingerprints(await websshApi.listFingerprints(selected.id))
    } catch (caught) {
      useUi.getState().toast({
        title: caught instanceof ApiError ? caught.message : t('webssh.error.generic'),
        tone: 'danger',
      })
    }
  }

  const runPreflight = async () => {
    if (!selected) return
    try {
      const result = await websshApi.preflight(selected.id, {})
      setPreflight(result)
      useUi.getState().toast({
        title: result.ready ? t('webssh.toast.preflight_ok') : t('webssh.toast.preflight_failed'),
        tone: result.ready ? 'success' : 'warning',
      })
    } catch (caught) {
      useUi.getState().toast({
        title: caught instanceof ApiError ? caught.message : t('webssh.error.generic'),
        tone: 'danger',
      })
    }
  }

  const removeHost = async () => {
    if (!selected) return
    const approved = await confirm({
      title: t('webssh.host.remove_title'),
      description: t('webssh.host.remove_description', { name: selected.name }),
      tone: 'danger',
      confirmLabel: t('webssh.actions.delete'),
    })
    if (!approved) return
    try {
      await websshApi.deleteHost(selected.id)
      useUi.getState().toast({ title: t('webssh.toast.host_deleted'), tone: 'success' })
      setSelectedId(null)
      setPinnedHost(null)
      setPreflight(null)
      setWorkspaceOpen(false)
      setActiveSession(null)
      setWorkspaceHost(null)
      refresh()
    } catch (caught) {
      useUi.getState().toast({
        title: caught instanceof ApiError ? caught.message : t('webssh.error.generic'),
        tone: 'danger',
      })
    }
  }

  const workspace = workspaceHost ? (
    <section
      className={workspaceOpen ? 'flex min-h-0 min-w-0 flex-1 flex-col' : 'hidden'}
      hidden={!workspaceOpen}
      inert={!workspaceOpen}
      aria-hidden={!workspaceOpen}
      aria-label={workspaceHost.name}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1.5">
        <IconButton label={t('webssh.actions.back')} size="sm" onClick={() => {
          void leaveWorkspace().then((approved) => { if (approved) refresh() })
        }}>
          <ArrowLeft size={15} aria-hidden="true" />
        </IconButton>
        <span className="min-w-0 truncate text-[length:var(--text-12-5)] font-medium text-[var(--text-primary)]">
          {workspaceHost.name}
        </span>
        <span className="min-w-0 truncate font-mono text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
          {workspaceHost.username}@{workspaceHost.host}:{workspaceHost.port}
        </span>
      </div>
      <TerminalWorkspace
        key={`${workspaceHost.id}:${workspaceEpoch}`}
        host={workspaceHost}
        active={workspaceOpen}
        newTabToken={newTabToken}
        appearance={appearance}
        onActiveSession={setActiveSession}
      />
    </section>
  ) : null

  const detail = selected ? (
    <HostDetail
      host={selected}
      groupName={groups.find((group) => group.id === selected.groupId)?.name ?? null}
      providers={providers}
      credentialLabel={credentials.find((credential) => credential.id === selected.credentialId)?.label ?? null}
      keyLabel={keys.find((key) => key.id === selected.keyId)?.label ?? null}
      preflight={preflight}
      onBack={isMobile ? () => setSelectedId(null) : undefined}
      onConnect={() => void openWorkspace(selected)}
      onEdit={() => setHostDialog({ open: true, host: selected })}
      onDelete={removeHost}
      onCheck={runPreflight}
      onFingerprints={openFingerprints}
    />
  ) : (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      <Empty
        art="select"
        title={t('webssh.host.detail_empty_title')}
        description={t('webssh.host.detail_empty_description')}
      />
    </div>
  )

  const rightPane = workspaceOpen ? null : detail
  const viewLabel = tag
    ? `#${tag}`
    : folderId
      ? groups.find((group) => group.id === folderId)?.name ?? t('webssh.sidebar.folders')
      : quick === 'favorites'
        ? t('webssh.sidebar.favorites')
        : quick === 'recent'
          ? t('webssh.sidebar.recent')
          : t('webssh.sidebar.all')
  const exportItems: MenuItem[] = [
    { id: 'ssh-config', label: t('webssh.export.ssh_config'), icon: <Download size={13} aria-hidden="true" />, onSelect: () => void runExport('ssh-config') },
    { id: 'csv', label: t('webssh.export.csv'), icon: <Download size={13} aria-hidden="true" />, onSelect: () => void runExport('csv') },
  ]
  const mobileActions: MenuItem[] = [
    { id: 'groups', label: t('webssh.actions.groups'), icon: <FolderTree size={13} aria-hidden="true" />, onSelect: () => setGroupsOpen(true) },
    { id: 'credentials', label: t('webssh.actions.credentials'), onSelect: () => setCredentialsOpen(true) },
    { id: 'keys', label: t('webssh.actions.keys'), icon: <KeyRound size={13} aria-hidden="true" />, onSelect: () => setKeysOpen(true) },
    { id: 'snippets', label: t('webssh.snippet.open'), icon: <ScrollText size={13} aria-hidden="true" />, onSelect: () => setSnippetsOpen(true) },
    { id: 'appearance', label: t('webssh.appearance.open'), icon: <Palette size={13} aria-hidden="true" />, onSelect: () => setAppearanceOpen(true) },
    { id: 'assistant', label: t('webssh.ai.title'), icon: <Sparkles size={13} aria-hidden="true" />, onSelect: () => useUi.getState().setAssistantDock(!assistantDockOpen) },
    { id: 'import', label: t('webssh.actions.import'), icon: <Upload size={13} aria-hidden="true" />, onSelect: () => setImportOpen(true) },
    { id: 'recordings', label: t('webssh.recordings.open'), icon: <History size={13} aria-hidden="true" />, onSelect: () => setRecordingsOpen(true) },
    { id: 'audit', label: t('webssh.audit.open'), icon: <ShieldCheck size={13} aria-hidden="true" />, onSelect: () => setAuditOpen(true) },
    {
      id: 'export',
      label: t('webssh.actions.export'),
      icon: <Download size={13} aria-hidden="true" />,
      separatorBefore: true,
      submenu: ({ closeMenu }) => (
        <MenuSubmenuList
          label={t('webssh.actions.export')}
          items={[
            { id: 'export-conf', label: t('webssh.export.ssh_config'), onSelect: () => { closeMenu(); void runExport('ssh-config') } },
            { id: 'export-csv', label: t('webssh.export.csv'), onSelect: () => { closeMenu(); void runExport('csv') } },
          ]}
        />
      ),
    },
  ]

  return (
    <div
      data-testid="webssh-app-root"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--bg-base)]"
    >
      <header className="flex h-11 shrink-0 items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 md:px-3">
        {sidebarAsDrawer ? (
          <IconButton label={t('webssh.sidebar.title')} onClick={() => setDrawerOpen(true)}>
            <MenuIcon size={17} aria-hidden="true" />
          </IconButton>
        ) : (
          <IconButton
            label={t('webssh.sidebar.toggle')}
            active={sidebarOpen}
            aria-expanded={sidebarOpen}
            aria-controls="webssh-sidebar"
            onClick={() => setSidebarOpen((open) => !open)}
          >
            <PanelLeft size={15} aria-hidden="true" />
          </IconButton>
        )}
        <SquareTerminal size={16} aria-hidden="true" className="hidden shrink-0 text-[var(--text-secondary)] sm:block" />
        <div className="flex min-w-0 flex-1 items-baseline gap-2">
          <h1 className="shrink-0 truncate text-[length:var(--text-13-5)] font-semibold text-[var(--text-primary)]">
            {siteTitle(appearance, t('webssh.app.title'))}
          </h1>
          <span className="min-w-0 truncate text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{viewLabel}</span>
        </div>
        {!compactHeader && (
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => setGroupsOpen(true)} icon={<FolderTree size={13} aria-hidden="true" />}>
            {t('webssh.actions.groups')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setCredentialsOpen(true)}>{t('webssh.actions.credentials')}</Button>
          <Button size="sm" variant="ghost" onClick={() => setKeysOpen(true)} icon={<KeyRound size={13} aria-hidden="true" />}>{t('webssh.actions.keys')}</Button>
          <Button size="sm" variant="ghost" onClick={() => setSnippetsOpen(true)} icon={<ScrollText size={13} aria-hidden="true" />}>{t('webssh.snippet.open')}</Button>
          <IconButton label={t('webssh.appearance.open')} size="sm" onClick={() => setAppearanceOpen(true)}>
            <Palette size={14} aria-hidden="true" />
          </IconButton>
          <Button size="sm" variant="ghost" onClick={() => setImportOpen(true)} icon={<Upload size={13} aria-hidden="true" />}>{t('webssh.actions.import')}</Button>
          <Button size="sm" variant="ghost" onClick={() => setRecordingsOpen(true)} icon={<History size={13} aria-hidden="true" />}>{t('webssh.recordings.open')}</Button>
          <IconButton
            label={t('webssh.ai.title')}
            size="sm"
            active={assistantDockOpen}
            onClick={() => useUi.getState().setAssistantDock(!assistantDockOpen)}
          >
            <Sparkles size={14} aria-hidden="true" />
          </IconButton>
          <Button size="sm" variant="ghost" onClick={() => setAuditOpen(true)} icon={<ShieldCheck size={13} aria-hidden="true" />}>
            {t('webssh.audit.open')}
            {alertCount > 0 && (
              <span className="ms-0.5 rounded-full bg-[var(--danger)] px-1.5 text-[length:var(--text-10)] text-[var(--text-inverse)]">{alertCount}</span>
            )}
          </Button>
          <Button ref={exportMenuAnchor} size="sm" variant="ghost" onClick={() => setExportMenuOpen(true)} icon={<Download size={13} aria-hidden="true" />}>
            {t('webssh.actions.export')}
          </Button>
        </div>
        )}
        {compactHeader && (
          <IconButton ref={headerMenuAnchor} label={t('webssh.list.more_actions')} onClick={() => setHeaderMenuOpen(true)}>
            <MoreHorizontal size={17} aria-hidden="true" />
          </IconButton>
        )}
      </header>

      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col md:flex-row">
        <HostSidebar
          mobile={sidebarAsDrawer}
          open={sidebarAsDrawer ? drawerOpen : sidebarOpen}
          overview={overview}
          providers={providers}
          selection={{ quick, folderId, tag, provider: filters.provider }}
          onOpenChange={(next) => {
            if (sidebarAsDrawer) setDrawerOpen(next)
            else setSidebarOpen(next)
          }}
          onSelectQuick={selectQuick}
          onSelectFolder={selectFolder}
          onSelectTag={selectTag}
          onSelectProvider={(provider) => {
            setFilters((current) => ({ ...current, provider }))
            setPage(1)
            setDrawerOpen(false)
          }}
          onNewHost={(nextFolderId) => setHostDialog({ open: true, host: null, groupId: nextFolderId })}
          onMoveHost={(hostId, groupId) => {
            websshApi.moveHost(hostId, { groupId })
              .then(() => {
                useUi.getState().toast({ title: t('webssh.toast.host_moved'), tone: 'success' })
                refresh()
              })
              .catch((caught: unknown) => {
                useUi.getState().toast({
                  title: caught instanceof ApiError ? caught.message : t('webssh.error.generic'),
                  tone: 'danger',
                })
              })
          }}
          onChanged={refresh}
        />
        {(!compactHeader || (!selected && !workspaceOpen)) && (
          <HostList
            hosts={hosts}
            groups={groups}
            overview={overview}
            providers={providers}
            filters={filters}
            filterCount={filterCount(filters)}
            loading={loading}
            error={error}
            query={queryInput}
            quick={quick}
            folderId={folderId}
            tag={tag}
            sort={sort}
            density={density}
            selectedId={selectedId}
            chosen={chosen}
            page={page}
            pageSize={pageSize}
            total={total}
            searchRef={searchRef}
            onQueryChange={setQueryInput}
            onSortChange={(value) => {
              setSort(value)
              setPage(1)
            }}
            onDensityChange={setDensity}
            onSelect={selectHost}
            onChosenChange={setChosen}
            onPageChange={setPage}
            onNew={() => setHostDialog({ open: true, host: null, groupId: folderId })}
            onRetry={refresh}
            onConnect={connectHost}
            onNewTab={openHostTab}
            onEdit={(host) => setHostDialog({ open: true, host })}
            onFilterTag={selectTag}
            onFilterFolder={selectFolder}
            onClearFilters={clearFilters}
            onOpenFilters={() => setFiltersOpen(true)}
            onTogglePinned={togglePinned}
            onChanged={refresh}
          />
        )}
        {workspace}
        {(!isMobile || selected || !workspaceHost) && rightPane}
        </div>
        {assistantDockOpen && <AssistantDock surface="webssh" pageContext={pageContext} />}
      </div>

      <Menu anchor={exportMenuAnchor} open={exportMenuOpen} onClose={() => setExportMenuOpen(false)} items={exportItems} align="end" width={190} />
      <Menu anchor={headerMenuAnchor} open={headerMenuOpen} onClose={() => setHeaderMenuOpen(false)} items={mobileActions} align="end" width={210} />

      <HostFiltersDialog
        open={filtersOpen}
        filters={filters}
        providers={providers}
        onClose={() => setFiltersOpen(false)}
        onApply={(next) => {
          setFilters(next)
          setPage(1)
        }}
      />

      <HostDialog
        open={hostDialog.open}
        host={hostDialog.host}
        hosts={hosts}
        groups={groups}
        credentials={credentials}
        keys={keys}
        providers={providers}
        defaultGroupId={hostDialog.groupId}
        onClose={() => setHostDialog({ open: false, host: null })}
        onSaved={(host) => {
          useUi.getState().toast({
            title: hostDialog.host ? t('webssh.toast.host_saved') : t('webssh.toast.host_created'),
            tone: 'success',
          })
          setHostDialog({ open: false, host: null })
          setSelectedId(host.id)
          setPinnedHost(host)
          refresh()
        }}
        onOpenCredentials={() => setCredentialsOpen(true)}
        onOpenKeys={() => setKeysOpen(true)}
        onProvidersChanged={refresh}
      />

      <GroupDialog
        open={groupsOpen}
        groups={groups}
        onClose={() => setGroupsOpen(false)}
        onChanged={refresh}
      />

      <CredentialDialog
        open={credentialsOpen}
        credentials={credentials}
        onClose={() => setCredentialsOpen(false)}
        onChanged={refresh}
      />

      <KeyManagerDialog
        open={keysOpen}
        keys={keys}
        onClose={() => setKeysOpen(false)}
        onChanged={refresh}
      />

      <SnippetsPanel open={snippetsOpen} onClose={() => setSnippetsOpen(false)} />

      <AppearanceSettingsDialog
        open={appearanceOpen}
        onClose={() => setAppearanceOpen(false)}
        settings={appearance}
        onChange={setAppearance}
      />

      <ImportDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={() => {
          setImportOpen(false)
          refresh()
        }}
      />

      <RecordingsPanel open={recordingsOpen} onClose={() => setRecordingsOpen(false)} />

      <AuditPanel open={auditOpen} onClose={() => setAuditOpen(false)} />

      <FingerprintDialog
        open={fingerprintOpen}
        host={selected}
        fingerprints={fingerprints}
        onClose={() => setFingerprintOpen(false)}
        onChanged={async () => {
          if (!selected) return
          setFingerprints(await websshApi.listFingerprints(selected.id))
        }}
      />
    </div>
  )
}
