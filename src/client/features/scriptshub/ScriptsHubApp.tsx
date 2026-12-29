/**
 * The ScriptsHub container.
 *
 * Desktop keeps the rail, the list and the editor on screen together; a phone shows the list and
 * opens the editor over it, because three columns on 390px is a strip of each. Import and export live
 * in the one header the whole app shares, and `Ctrl/Cmd+K` focuses the list's search from anywhere in
 * this container — the closest thing to the global quick search a single app can offer without
 * taking over the shell's own palette.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Bot, Download, Menu as MenuIcon, PanelLeft, Upload } from 'lucide-react'
import { t } from '../../lib/i18n'
import { navigateToAddress, replaceAddress, usePathname } from '../../lib/app-history'
import { useBreakpoint, useMediaQuery } from '../../lib/hooks'
import { useUi } from '../../store/ui'
import { Button, IconButton } from '../../components/primitives'
import { Drawer, Menu, hasOpenLayer, type MenuItem } from '../../components/overlay'
import { AssistantDock } from "@/features/chat/AssistantDock"
import { SnippetsSidebar } from './sidebar'
import { SnippetList } from './snippet-list'
import { SnippetEditor, EditorError, EditorLoading, EditorPlaceholder, clearStoredDraft, confirmScriptsHubDraftDiscard } from './snippet-editor'
import { StatsPage } from './stats-page'
import { PublicationsPage } from './publications-page'
import { ImportDialog } from './import-dialog'
import { scriptshubApi } from './api'
import { useScriptsHub, folderPathOf } from './store'
import { buildScriptsHubPageContext } from './assistant-context'
import { downloadJson } from './snippet-list-support'
import type { ScriptSnippetInput } from '@shared/scriptshub/types'

export function ScriptsHubApp() {
  const pathname = usePathname()
  const breakpoint = useBreakpoint()
  const wideEnoughForDock = useMediaQuery('(min-width: 1600px)')
  const assistantDockOpen = useUi((state) => state.assistantDockOpen)
  const compact = breakpoint !== 'desktop' || (assistantDockOpen && !wideEnoughForDock)
  const bootstrap = useScriptsHub((state) => state.bootstrap)
  const overview = useScriptsHub((state) => state.overview)
  const query = useScriptsHub((state) => state.query)
  const snippets = useScriptsHub((state) => state.snippets)
  const total = useScriptsHub((state) => state.total)
  const selectedId = useScriptsHub((state) => state.selectedId)
  const detail = useScriptsHub((state) => state.detail)
  const detailLoading = useScriptsHub((state) => state.detailLoading)
  const detailError = useScriptsHub((state) => state.detailError)
  const select = useScriptsHub((state) => state.select)
  const toast = useUi((state) => state.toast)
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    try {
      return window.localStorage.getItem('scriptshub:sidebar-open') !== 'false'
    } catch {
      return true
    }
  })
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [panelRequest, setPanelRequest] = useState<{ id: string; panel: 'history' | 'publish' } | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const exportAnchor = useRef<HTMLButtonElement>(null)
  const draftDirtyRef = useRef(false)
  const isStats = pathname === '/scripts/stats'
  const isPublications = pathname === '/scripts/publications'
  const routeId = pathname.startsWith('/scripts/') ? pathname.slice('/scripts/'.length) : null
  const setDraftDirty = useCallback((dirty: boolean) => {
    draftDirtyRef.current = dirty
  }, [])

  const discardCurrentDraft = useCallback(async () => {
    if (!draftDirtyRef.current) return true
    const agreed = await confirmScriptsHubDraftDiscard()
    if (!agreed) return false
    if (selectedId) clearStoredDraft(selectedId)
    draftDirtyRef.current = false
    return true
  }, [selectedId])

  const guardSelect = useCallback(async (id: string | null) => {
    if (id === selectedId) return
    if (!await discardCurrentDraft()) {
      // The address has already moved (back/forward or a pasted link) while the reader chose to stay
      // on the open snippet; put the address back so a refresh does not lose the selection.
      const kept = useScriptsHub.getState().selectedId
      replaceAddress(kept ? `/scripts/${encodeURIComponent(kept)}` : '/scripts')
      return
    }
    await select(id)
    navigateToAddress(id ? `/scripts/${encodeURIComponent(id)}` : '/scripts')
  }, [discardCurrentDraft, select, selectedId])
  const guardSelectRef = useRef(guardSelect)
  guardSelectRef.current = guardSelect

  const guardCreate = useCallback(async (input: ScriptSnippetInput) => {
    if (!await discardCurrentDraft()) return
    const detail = await useScriptsHub.getState().create(input)
    navigateToAddress(`/scripts/${encodeURIComponent(detail.id)}`)
  }, [discardCurrentDraft])

  const guardDuplicate = useCallback(async (id: string) => {
    if (!await discardCurrentDraft()) return
    const detail = await useScriptsHub.getState().duplicate(id)
    await useScriptsHub.getState().select(detail.id)
    navigateToAddress(`/scripts/${encodeURIComponent(detail.id)}`)
  }, [discardCurrentDraft, navigateToAddress])

  const openPanel = useCallback(async (id: string, panel: 'history' | 'publish') => {
    await guardSelect(id)
    if (useScriptsHub.getState().selectedId === id) setPanelRequest({ id, panel })
  }, [guardSelect])

  const folders = overview?.folders ?? []
  const tags = overview?.tags ?? []
  // One label for where the reader is, shown beside the one app title rather than as a second title
  // inside the rail. It follows the same query the list does.
  const sectionLabel = useMemo(() => {
    if (query.folderId) {
      const path = folderPathOf(folders, query.folderId).map((entry) => entry.name).join(' / ')
      return path || t('scriptshub.sidebar.unfiled')
    }
    if (query.tagId) {
      const tag = tags.find((entry) => entry.id === query.tagId)
      return tag ? `#${tag.name}` : t('scriptshub.sidebar.tags')
    }
    const quick = query.quick ?? 'all'
    return t({
      all: 'scriptshub.sidebar.all',
      favorites: 'scriptshub.sidebar.favorites',
      pinned: 'scriptshub.sidebar.pinned',
      published: 'scriptshub.sidebar.published',
      deprecated: 'scriptshub.sidebar.deprecated',
      trash: 'scriptshub.sidebar.trash',
    }[quick] as 'scriptshub.sidebar.all')
  }, [folders, query.folderId, query.quick, query.tagId, tags])

  useEffect(() => {
    void bootstrap()
  }, [bootstrap])

  useEffect(() => {
    if (isStats || isPublications) return
    if (!routeId) {
      if (useScriptsHub.getState().selectedId) void guardSelectRef.current(null)
      return
    }
    try {
      const id = decodeURIComponent(routeId)
      if (id !== 'stats' && id !== 'publications') void guardSelectRef.current(id)
    } catch {
      navigateToAddress('/scripts')
    }
  }, [isPublications, isStats, navigateToAddress, routeId])

  useEffect(() => {
    try {
      window.localStorage.setItem('scriptshub:sidebar-open', sidebarOpen ? 'true' : 'false')
    } catch {
      // A blocked storage area only costs the preference, not the toggle.
    }
  }, [sidebarOpen])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return
      if (hasOpenLayer()) return
      // Leave the shortcut to the browser while the reader is typing in a field, where Ctrl/Cmd+K
      // is the address bar and stealing it would swallow a keystroke mid-edit.
      const target = event.target
      if (target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return
      event.preventDefault()
      searchRef.current?.focus()
      searchRef.current?.select()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const pageContext = useMemo(() => {
    const folder = query.folderId ? folderPathOf(folders, query.folderId).map((entry) => entry.name).join(' / ') : ''
    const tag = query.tagId ? tags.find((entry) => entry.id === query.tagId)?.name ?? null : null
    return buildScriptsHubPageContext({
      folderPath: folder,
      tagName: tag,
      quick: query.quick ?? 'all',
      search: query.search ?? '',
      visible: snippets.length,
      selected: detail,
      items: snippets,
    })
  }, [detail, folders, query.folderId, query.quick, query.search, query.tagId, snippets, tags])

  const exportItems: MenuItem[] = [
    {
      id: 'generic',
      label: t('scriptshub.export.generic'),
      icon: <Download size={13} aria-hidden="true" />,
      onSelect: () => void runExport('generic'),
    },
    {
      id: 'masscode',
      label: t('scriptshub.export.masscode'),
      onSelect: () => void runExport('masscode'),
    },
    {
      id: 'vscode',
      label: t('scriptshub.export.vscode'),
      onSelect: () => void runExport('vscode'),
    },
  ]

  const exportMenu = <Menu anchor={exportAnchor} open={exportOpen} onClose={() => setExportOpen(false)} items={exportItems} align="end" width={200} />

  async function runExport(format: 'generic' | 'masscode' | 'vscode'): Promise<void> {
    try {
      const text = await scriptshubApi.exportEntries(format)
      downloadJson(text, `scriptshub-${format}.json`)
      toast({ title: t('scriptshub.export.done'), tone: 'success' })
    } catch (error) {
      toast({ title: t('scriptshub.export.failed'), description: error instanceof Error ? error.message : String(error), tone: 'danger' })
    }
  }

  const leaveAfterDelete = useCallback(async (id: string) => {
    clearStoredDraft(id)
    draftDirtyRef.current = false
    await select(null)
    navigateToAddress('/scripts')
  }, [navigateToAddress, select])

  if (isStats) {
    return <StatsPage onBack={() => navigateToAddress(selectedId ? `/scripts/${encodeURIComponent(selectedId)}` : '/scripts')} />
  }
  if (isPublications) {
    return <PublicationsPage onBack={() => navigateToAddress(selectedId ? `/scripts/${encodeURIComponent(selectedId)}` : '/scripts')} />
  }

  const editor = detail
    ? (
      <SnippetEditor
        detail={detail}
        folders={folders}
        tags={tags}
        mobile={compact}
        openPanel={panelRequest?.id === detail.id ? panelRequest.panel : null}
        onPanelHandled={() => setPanelRequest(null)}
        onBack={(afterDelete) => { if (afterDelete) void leaveAfterDelete(detail.id); else void guardSelect(null) }}
        onDirtyChange={setDraftDirty}
      />
    )
    : detailLoading
      ? <EditorLoading />
      : detailError
        ? <EditorError message={detailError} onRetry={() => { if (selectedId) void select(selectedId) }} />
        : (
          <EditorPlaceholder
            art="notes"
            title={t('scriptshub.editor.empty_title')}
            description={t('scriptshub.editor.empty_body')}
            action={(
              <Button
                variant="primary"
                onClick={() => {
                  void guardCreate({
                    title: t('scriptshub.defaults.new_title'),
                    folderId: useScriptsHub.getState().query.folderId,
                    language: 'shell',
                  })
                }}
              >
                {t('scriptshub.sidebar.new_snippet')}
              </Button>
            )}
          />
        )

  if (compact) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-[var(--bg-base)]">
        <header className="flex items-center gap-1.5 border-b border-[var(--border-subtle)] px-2 pt-[calc(0.5rem+env(safe-area-inset-top))] pb-2">
          <IconButton label={t('scriptshub.sidebar.title')} onClick={() => setDrawerOpen(true)}>
            <MenuIcon size={17} aria-hidden="true" />
          </IconButton>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">{t('scriptshub.sidebar.title')}</p>
            <p className="truncate text-[length:var(--text-10)] text-[var(--text-quaternary)]">{t('scriptshub.list.count', { count: total })}</p>
          </div>
          <IconButton label={t('scriptshub.import.title')} onClick={() => setImportOpen(true)}>
            <Upload size={16} aria-hidden="true" />
          </IconButton>
          <IconButton ref={exportAnchor} label={t('scriptshub.export.title')} onClick={() => setExportOpen(true)}>
            <Download size={16} aria-hidden="true" />
          </IconButton>
          <IconButton label={t('scriptshub.assistant.toggle')} active={assistantDockOpen} onClick={() => useUi.getState().setAssistantDock(!assistantDockOpen)}>
            <Bot size={16} aria-hidden="true" />
          </IconButton>
          {exportMenu}
        </header>
        <div className="min-h-0 flex-1">
          <SnippetList
            searchRef={searchRef}
            onSelectRow={(id) => guardSelect(id)}
            onCreate={(input) => guardCreate(input)}
            onDuplicate={guardDuplicate}
            onOpenPanel={(id, panel) => void openPanel(id, panel)}
          />
        </div>
        {selectedId && (
          <Drawer open side="right" width="min(760px, 100vw)" onClose={() => void guardSelect(null)} ariaLabel={t('scriptshub.sidebar.title')} bodyClassName="overflow-hidden">
            {editor}
          </Drawer>
        )}
        {drawerOpen && <SnippetsSidebar mobile onCreate={(input) => guardCreate(input)} onNavigate={() => setDrawerOpen(false)} onBeforeStats={() => discardCurrentDraft()} />}
        <ImportDialog open={importOpen} folders={folders} onClose={() => setImportOpen(false)} onImported={() => void bootstrap()} />
        {assistantDockOpen && <AssistantDock surface="scriptshub" pageContext={pageContext} />}
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-base)]">
      <header className="flex h-11 shrink-0 items-center gap-1.5 border-b border-[var(--border-subtle)] px-3">
        <IconButton
          label={t('scriptshub.sidebar.toggle')}
          active={sidebarOpen}
          aria-expanded={sidebarOpen}
          aria-controls="scriptshub-sidebar"
          onClick={() => setSidebarOpen((open) => !open)}
        >
          <PanelLeft size={15} aria-hidden="true" />
        </IconButton>
        <div className="flex min-w-0 flex-1 items-baseline gap-2">
          <h1 className="shrink-0 text-[length:var(--text-13-5)] font-semibold text-[var(--text-primary)]">{t('scriptshub.sidebar.title')}</h1>
          <span className="min-w-0 truncate text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{sectionLabel}</span>
        </div>
        <Button size="sm" variant="ghost" icon={<Upload size={13} aria-hidden="true" />} onClick={() => setImportOpen(true)}>
          {t('scriptshub.import.title')}
        </Button>
        <Button ref={exportAnchor} size="sm" variant="ghost" icon={<Download size={13} aria-hidden="true" />} onClick={() => setExportOpen(true)}>
          {t('scriptshub.export.title')}
        </Button>
        {exportMenu}
        <IconButton label={t('scriptshub.assistant.toggle')} active={assistantDockOpen} onClick={() => useUi.getState().setAssistantDock(!assistantDockOpen)}>
          <Bot size={17} aria-hidden="true" />
        </IconButton>
      </header>
      <div className="flex min-h-0 flex-1">
        <SnippetsSidebar open={sidebarOpen} onCreate={(input) => guardCreate(input)} onBeforeStats={() => discardCurrentDraft()} />
        <SnippetList
          searchRef={searchRef}
          expanded={!sidebarOpen}
          onSelectRow={(id) => guardSelect(id)}
          onCreate={(input) => guardCreate(input)}
          onDuplicate={guardDuplicate}
          onOpenPanel={(id, panel) => void openPanel(id, panel)}
        />
        <div className="min-w-0 flex-1">{editor}</div>
        {assistantDockOpen && <AssistantDock surface="scriptshub" pageContext={pageContext} />}
      </div>
      <ImportDialog open={importOpen} folders={folders} onClose={() => setImportOpen(false)} onImported={() => void bootstrap()} />
    </div>
  )
}
