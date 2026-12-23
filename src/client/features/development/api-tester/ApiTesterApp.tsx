import { Suspense, lazy, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Code2, Radio, Send, Webhook } from 'lucide-react'
import { newApiTesterId } from '@shared/development/api-tester/ids'
import { defaultRequest, defaultWs, kv } from '@shared/development/api-tester/state'
import { t } from '../../../lib/i18n'
import { replaceAddress } from '../../../lib/app-history'
import { useBreakpoint } from '../../../lib/hooks'
import { Empty, LoadingBlock } from '../../../components/feedback'
import { Button } from '../../../components/primitives'
import { Drawer, hasOpenLayer } from '../../../components/overlay'
import { useApiTesterStore } from './store'
import { sendActiveRequest } from './send'
import { isPaletteShortcut, isSendShortcut } from './lib/shortcut'
import { requestUrlFocus } from './lib/url-focus'
import { closeAllWsSessions } from './ws-session'
import { disposeScriptSandbox } from './lib/script-sandbox'
import { AppToolbar, type ToolbarDialog } from './components/AppToolbar'
import { TabBar } from './components/TabBar'
import { ConflictBanner, ReadOnlyBanner } from './components/ConflictBanner'
import { Resizer } from '../../shell/Resizer'
import { EnvironmentDialog } from './components/EnvironmentDialog'
import { WorkspaceManagerDialog } from './components/WorkspaceManagerDialog'
import { HistoryDialog } from './components/HistoryDialog'
import { ApiDocsDialog } from './components/ApiDocsDialog'
import { CookieJarDialog } from './components/CookieJarDialog'
import { CurlImportDialog } from './components/CurlImportDialog'
import { ImportExportDialog } from './components/ImportExportDialog'
import { MockGeneratorDialog } from './components/MockGeneratorDialog'
import { MockServerDialog } from './components/MockServerDialog'
import { TagManagerHost } from './components/TagManagerHost'
import { CollectionRunner } from './components/CollectionRunner'
import { CommandPalette, type PaletteAction } from './components/CommandPalette'
import type { CollectionNode } from '@shared/development/api-tester/types'

const CollectionsPanel = lazy(() =>
  import('./components/CollectionsPanel').then((module) => ({ default: module.CollectionsPanel })),
)
const WorkspaceView = lazy(() =>
  import('./components/WorkspaceView').then((module) => ({ default: module.WorkspaceView })),
)

export function ApiTesterApp() {
  const breakpoint = useBreakpoint()
  const compact = breakpoint !== 'desktop'
  const [dialog, setDialog] = useState<ToolbarDialog | null>(null)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [collectionsOpen, setCollectionsOpen] = useState(false)
  const workspacePanelId = `api-tester-workspace-${useId()}`
  const [runnerFolder, setRunnerFolder] = useState<CollectionNode | null>(null)
  const [collectionWidth, setCollectionWidth] = useState(() => {
    try {
      const stored = Number(localStorage.getItem('inkstone.development.api-tester.collections-width'))
      return Number.isFinite(stored) && stored >= 160 ? Math.min(420, Math.max(160, stored)) : 260
    } catch {
      return 260
    }
  })

  const loaded = useApiTesterStore((s) => s.loaded)
  const loading = useApiTesterStore((s) => s.loading)
  const loadError = useApiTesterStore((s) => s.loadError)
  const saveError = useApiTesterStore((s) => s.saveError)
  const activeId = useApiTesterStore((s) => s.activeId)
  const openTabs = useApiTesterStore((s) => s.openTabs)
  const nodes = useApiTesterStore((s) => s.state.nodes)
  const sidebarCollapsed = useApiTesterStore((s) => s.state.settings.sidebarCollapsed)
  const results = useApiTesterStore((s) => s.results)
  const loadingTabs = useApiTesterStore((s) => s.loadingTabs)
  const testResults = useApiTesterStore((s) => s.testResults)
  const activeNode = useMemo(() => nodes.find((node) => node.id === activeId) ?? null, [nodes, activeId])
  const tabs = useMemo(
    () => openTabs.map((id) => nodes.find((node) => node.id === id)).filter((node): node is NonNullable<typeof node> => Boolean(node)),
    [openTabs, nodes],
  )

  useEffect(() => {
    void useApiTesterStore.getState().initialize()
    return () => {
      void useApiTesterStore.getState().flush()
      closeAllWsSessions()
      disposeScriptSandbox()
    }
  }, [])

  // Xget links here with a prepared URL (and optional token header hint) so the reader can inspect
  // the accelerated resource without rebuilding the request by hand. The query is cleared after
  // the draft is created so refreshing does not duplicate the request node.
  const consumedXgetDraft = useRef(false)
  useEffect(() => {
    if (!loaded || consumedXgetDraft.current) return
    const params = new URLSearchParams(window.location.search)
    const url = params.get('xgetUrl') ?? ''
    if (!/^https?:\/\//i.test(url) || url.length > 4096) return
    consumedXgetDraft.current = true
    const request = defaultRequest()
    request.url = url
    if (params.get('xgetToken') === '1') {
      request.headers.push(kv('X-Xget-Token', '<token>', false))
    }
    const rawName = (params.get('xgetName') ?? '').trim()
    const name = rawName ? rawName.slice(0, 120) : t('development.apitester.new_request_name')
    useApiTesterStore.getState().addNode({
      id: newApiTesterId(),
      type: 'request',
      kind: 'rest',
      name,
      parentId: null,
      order: Date.now(),
      tags: [],
      request,
      updatedAt: Date.now(),
    })
    params.delete('xgetUrl')
    params.delete('xgetName')
    params.delete('xgetToken')
    const remaining = params.toString()
    replaceAddress(window.location.pathname, remaining ? `?${remaining}` : '')
  }, [loaded])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isPaletteShortcut(event)) {
        // Another dialog owns the keyboard; opening a palette behind it would take the caret away.
        if (hasOpenLayer() && !paletteOpen) return
        event.preventDefault()
        setPaletteOpen((open) => !open)
        return
      }
      if (!isSendShortcut(event)) return
      const store = useApiTesterStore.getState()
      const node = store.state.nodes.find((entry) => entry.id === store.activeId)
      if (!node || node.type !== 'request' || node.kind === 'websocket' || !node.request) return
      // A modal, drawer or menu owns the keyboard while it is open; sending behind one would be a
      // surprise. `hasOpenLayer` reads the stack those overlays already keep, so a menu — which is
      // `role="menu"`, not `role="dialog"` — is covered too.
      if (hasOpenLayer()) return
      event.preventDefault()
      void sendActiveRequest()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [paletteOpen])

  const createRest = () => {
    const node = {
      id: newApiTesterId(),
      type: 'request' as const,
      kind: 'rest' as const,
      name: t('development.apitester.new_request_name'),
      parentId: null,
      tags: [],
      request: defaultRequest(),
      updatedAt: Date.now(),
    }
    useApiTesterStore.getState().addNode(node)
  }

  /** The start page offers the three request kinds a new workspace can begin with. */
  const createRequest = (kind: 'graphql' | 'websocket') => {
    const base = {
      id: newApiTesterId(),
      type: 'request' as const,
      kind,
      name: t(kind === 'graphql' ? 'development.apitester.new_graphql' : 'development.apitester.new_websocket'),
      parentId: null,
      tags: [],
      updatedAt: Date.now(),
    }
    useApiTesterStore.getState().addNode(
      kind === 'graphql' ? { ...base, request: defaultRequest() } : { ...base, ws: defaultWs() },
    )
  }

  const canSendActive = Boolean(activeNode && activeNode.type === 'request' && activeNode.kind !== 'websocket' && activeNode.request)

  const paletteActions: PaletteAction[] = [
    { id: 'send', label: t('development.apitester.send'), hint: 'Ctrl/⌘ ↵', disabled: !canSendActive, run: () => { void sendActiveRequest() } },
    { id: 'focus-url', label: t('development.apitester.app.focus_url'), disabled: !canSendActive, run: () => requestAnimationFrame(requestUrlFocus) },
    { id: 'new-rest', label: t('development.apitester.new_rest'), run: createRest },
    { id: 'new-graphql', label: t('development.apitester.new_graphql'), run: () => createRequest('graphql') },
    { id: 'new-websocket', label: t('development.apitester.new_websocket'), run: () => createRequest('websocket') },
    { id: 'close-tab', label: t('development.apitester.tabs.close_tab'), disabled: !activeId, run: () => { if (activeId) useApiTesterStore.getState().closeTab(activeId) } },
    { id: 'close-others', label: t('development.apitester.tabs.close_others'), disabled: !activeId, run: () => { if (activeId) useApiTesterStore.getState().closeOtherTabs(activeId) } },
    {
      id: 'toggle-sidebar',
      label: sidebarCollapsed
        ? t('development.apitester.toolbar.show_collections')
        : t('development.apitester.toolbar.hide_collections'),
      run: () => useApiTesterStore.getState().patchSettings({ sidebarCollapsed: !sidebarCollapsed }),
    },
    { id: 'history', label: t('development.apitester.toolbar.history'), run: () => setDialog('history') },
    { id: 'docs', label: t('development.apitester.toolbar.docs'), run: () => setDialog('docs') },
    { id: 'env', label: t('development.apitester.toolbar.environments'), run: () => setDialog('env') },
    { id: 'tags', label: t('development.apitester.toolbar.tags'), run: () => setDialog('tags') },
    { id: 'cookies', label: t('development.apitester.toolbar.cookies'), run: () => setDialog('cookies') },
    { id: 'mock', label: t('development.apitester.toolbar.mock'), run: () => setDialog('mock') },
    { id: 'mocks', label: t('development.apitester.toolbar.mock_server'), run: () => setDialog('mocks') },
    { id: 'import-export', label: t('development.apitester.toolbar.io'), run: () => setDialog('io') },
    { id: 'workspaces', label: t('development.apitester.toolbar.manage_workspaces'), run: () => setDialog('workspaces') },
  ]

  return (
    <div data-testid="api-tester-app-root" className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--bg-base)]">
      <AppToolbar compact={compact} onOpen={setDialog} onOpenCollections={() => setCollectionsOpen(true)} onOpenPalette={() => setPaletteOpen(true)} />
      <TabBar
        tabs={tabs}
        activeId={activeId}
        results={results}
        loading={loadingTabs}
        saveError={saveError}
        panelId={workspacePanelId}
        onSelect={(id) => useApiTesterStore.getState().setActiveTab(id)}
        onClose={(id) => useApiTesterStore.getState().closeTab(id)}
        onCloseOthers={(id) => useApiTesterStore.getState().closeOtherTabs(id)}
        onCloseAll={() => useApiTesterStore.getState().closeAllTabs()}
        onReorder={(fromId, toId) => useApiTesterStore.getState().reorderTabs(fromId, toId)}
      />
      <ConflictBanner />
      <ReadOnlyBanner />
      <div className="relative flex min-h-0 flex-1">
        {!compact && loaded && !sidebarCollapsed && (
          <div style={{ width: collectionWidth }} className="shrink-0 overflow-hidden border-r border-[var(--border-subtle)]">
            <Suspense fallback={<LoadingBlock />}>
              <CollectionsPanel
                compact={false}
                onOpenTagManager={() => undefined}
                onRunCollection={(folder) => { setRunnerFolder(folder); setCollectionsOpen(false) }}
                onRequestClose={() => setCollectionsOpen(false)}
              />
            </Suspense>
          </div>
        )}
        {!compact && loaded && !sidebarCollapsed && (
          <Resizer
            label={t('development.apitester.collections.resize')}
            value={collectionWidth}
            min={160}
            max={420}
            onChange={(width) => {
              setCollectionWidth(width)
              try { localStorage.setItem('inkstone.development.api-tester.collections-width', String(width)) } catch { /* storage may be unavailable */ }
            }}
            onReset={() => setCollectionWidth(260)}
          />
        )}
        <div
          id={workspacePanelId}
          role="region"
          aria-label={t('development.apitester.request_workspace')}
          className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        >
          {loading || !loaded ? (
            <LoadingBlock label={t('development.apitester.loading')} />
          ) : loadError ? (
            <div className="flex h-full items-center justify-center p-6">
              <Empty
                title={t('development.apitester.load_failed', { msg: loadError })}
                action={<Button size="sm" onClick={() => void useApiTesterStore.getState().initialize()}>{t('development.apitester.retry')}</Button>}
              />
            </div>
          ) : activeNode ? (
            <Suspense fallback={<LoadingBlock />}>
              <WorkspaceView
                node={activeNode}
                result={activeId ? results[activeId] ?? null : null}
                loading={activeId ? Boolean(loadingTabs[activeId]) : false}
                testResults={activeId ? testResults[activeId] : undefined}
                onSend={() => void sendActiveRequest()}
                compact={compact}
              />
            </Suspense>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
              <p className="text-[length:var(--text-13-5)] font-medium text-[var(--text-secondary)]">
                {t('development.apitester.app.empty_title')}
              </p>
              <p className="max-w-[320px] text-[length:var(--text-12)] leading-relaxed text-[var(--text-quaternary)]">
                {t('development.apitester.app.empty_hint')}
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                <Button size="sm" className="gap-1" onClick={createRest}>
                  <Send size={14} /> {t('development.apitester.new_rest')}
                </Button>
                <Button size="sm" variant="secondary" onClick={() => createRequest('graphql')}>
                  <Webhook size={14} /> {t('development.apitester.new_graphql')}
                </Button>
                <Button size="sm" variant="secondary" onClick={() => createRequest('websocket')}>
                  <Radio size={14} /> {t('development.apitester.new_websocket')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setDialog('curl')}>
                  <Code2 size={14} /> {t('development.apitester.curl_title')}
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
      <Drawer
        open={compact && collectionsOpen}
        onClose={() => setCollectionsOpen(false)}
        side="left"
        width={340}
        title={t('development.apitester.collections')}
        bodyClassName="p-0"
      >
        <Suspense fallback={<LoadingBlock />}>
          <CollectionsPanel
            compact
            onOpenTagManager={() => { setCollectionsOpen(false); setDialog('tags') }}
            onRunCollection={(folder) => { setRunnerFolder(folder); setCollectionsOpen(false) }}
            onRequestClose={() => setCollectionsOpen(false)}
          />
        </Suspense>
      </Drawer>
      <EnvironmentDialog open={dialog === 'env'} onClose={() => setDialog(null)} />
      <WorkspaceManagerDialog open={dialog === 'workspaces'} onClose={() => setDialog(null)} />
      <HistoryDialog open={dialog === 'history'} onClose={() => setDialog(null)} />
      <ApiDocsDialog open={dialog === 'docs'} onClose={() => setDialog(null)} />
      <CookieJarDialog open={dialog === 'cookies'} onClose={() => setDialog(null)} />
      <CurlImportDialog
        open={dialog === 'curl'}
        onClose={() => setDialog(null)}
        onImport={(request, name) => {
          useApiTesterStore.getState().addNode({
            id: newApiTesterId(),
            type: 'request',
            kind: 'rest',
            name,
            parentId: null,
            tags: [],
            request,
            updatedAt: Date.now(),
          })
          setDialog(null)
        }}
      />
      <ImportExportDialog open={dialog === 'io'} onClose={() => setDialog(null)} />
      <MockGeneratorDialog open={dialog === 'mock'} onClose={() => setDialog(null)} />
      <MockServerDialog open={dialog === 'mocks'} onClose={() => setDialog(null)} />
      <TagManagerHost open={dialog === 'tags'} onClose={() => setDialog(null)} />
      <CollectionRunner open={runnerFolder !== null} folder={runnerFolder} onClose={() => setRunnerFolder(null)} />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} actions={paletteActions} />
    </div>
  )
}
