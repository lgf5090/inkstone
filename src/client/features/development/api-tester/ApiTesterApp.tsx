import { Suspense, lazy, useEffect, useMemo, useState } from 'react'
import { Code2, Radio, Send, Webhook } from 'lucide-react'
import { newApiTesterId } from '@shared/development/api-tester/ids'
import { defaultRequest, defaultWs } from '@shared/development/api-tester/state'
import { t } from '../../../lib/i18n'
import { useBreakpoint } from '../../../lib/hooks'
import { Empty, LoadingBlock } from '../../../components/feedback'
import { Button } from '../../../components/primitives'
import { Drawer, hasOpenLayer } from '../../../components/overlay'
import { useApiTesterStore } from './store'
import { sendActiveRequest } from './send'
import { isSendShortcut } from './lib/shortcut'
import { closeAllWsSessions } from './ws-session'
import { disposeScriptSandbox } from './lib/script-sandbox'
import { AppToolbar, type ToolbarDialog } from './components/AppToolbar'
import { TabBar } from './components/TabBar'
import { ConflictBanner, ReadOnlyBanner } from './components/ConflictBanner'
import { Resizer } from '../../shell/Resizer'
import { EnvironmentDialog } from './components/EnvironmentDialog'
import { WorkspaceManagerDialog } from './components/WorkspaceManagerDialog'
import { HistoryDialog } from './components/HistoryDialog'
import { CookieJarDialog } from './components/CookieJarDialog'
import { CurlImportDialog } from './components/CurlImportDialog'
import { ImportExportDialog } from './components/ImportExportDialog'
import { MockGeneratorDialog } from './components/MockGeneratorDialog'
import { TagManagerHost } from './components/TagManagerHost'
import { CollectionRunner } from './components/CollectionRunner'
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
  const [collectionsOpen, setCollectionsOpen] = useState(false)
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
  const state = useApiTesterStore((s) => s.state)
  const results = useApiTesterStore((s) => s.results)
  const loadingTabs = useApiTesterStore((s) => s.loadingTabs)
  const testResults = useApiTesterStore((s) => s.testResults)
  const activeNode = state.nodes.find((node) => node.id === activeId) ?? null
  const sidebarCollapsed = state.settings.sidebarCollapsed
  const tabs = useMemo(
    () => openTabs.map((id) => state.nodes.find((node) => node.id === id)).filter((node): node is NonNullable<typeof node> => Boolean(node)),
    [openTabs, state.nodes],
  )

  useEffect(() => {
    void useApiTesterStore.getState().initialize()
    return () => {
      void useApiTesterStore.getState().flush()
      closeAllWsSessions()
      disposeScriptSandbox()
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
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
  }, [])

  const createRest = () => {
    const node = {
      id: newApiTesterId(),
      type: 'request' as const,
      kind: 'rest' as const,
      name: t('development.apitester.new_request_name'),
      parentId: null,
      order: Date.now(),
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
      order: Date.now(),
      tags: [],
      updatedAt: Date.now(),
    }
    useApiTesterStore.getState().addNode(
      kind === 'graphql' ? { ...base, request: defaultRequest() } : { ...base, ws: defaultWs() },
    )
  }

  return (
    <div data-testid="api-tester-app-root" className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--bg-base)]">
      <AppToolbar compact={compact} onOpen={setDialog} onOpenCollections={() => setCollectionsOpen(true)} />
      <TabBar
        tabs={tabs}
        activeId={activeId}
        results={results}
        loading={loadingTabs}
        saveError={saveError}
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
            order: Date.now(),
            tags: [],
            request,
            updatedAt: Date.now(),
          })
          setDialog(null)
        }}
      />
      <ImportExportDialog open={dialog === 'io'} onClose={() => setDialog(null)} />
      <MockGeneratorDialog open={dialog === 'mock'} onClose={() => setDialog(null)} />
      <TagManagerHost open={dialog === 'tags'} onClose={() => setDialog(null)} />
      <CollectionRunner open={runnerFolder !== null} folder={runnerFolder} onClose={() => setRunnerFolder(null)} />
      <span className="sr-only" data-dialog={dialog ?? ''} />
    </div>
  )
}
