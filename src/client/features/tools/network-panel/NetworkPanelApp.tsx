/**
 * The module's shell.
 *
 * Loading, visibility, deep links and paste live here rather than in each screen: the test has to keep
 * counting while the reader looks at the history, and a pasted address has to become a node whichever
 * screen is open. Leaving the module is the same question as hiding the tab — the background switch
 * answers it once.
 */
import { useEffect } from 'react'
import { NETWORK_PANEL_LIMITS } from '@shared/tools/network-panel/types'
import { Button } from '../../../components/primitives'
import { LoadingBlock } from '../../../components/feedback'
import { useSearch } from '../../../lib/app-history'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { networkPanelViewFromSearch, useToolsStore } from '../store'
import { useNetworkPanelStore } from './store'
import { SpeedTestView } from './SpeedTestView'
import { NetworkInfoView } from './NetworkInfoView'
import { HistoryView } from './HistoryView'
import { SettingsView } from './SettingsView'

export function NetworkPanelApp() {
  const view = useToolsStore((s) => s.activeNetworkPanelView)
  const search = useSearch()
  const loaded = useNetworkPanelStore((s) => s.loaded)
  const loading = useNetworkPanelStore((s) => s.loading)
  const loadError = useNetworkPanelStore((s) => s.loadError)
  const showChart = useNetworkPanelStore((s) => s.settings.showChart)
  const running = useNetworkPanelStore((s) => s.runtime.running)
  const load = useNetworkPanelStore((s) => s.load)
  const handleBackgroundPolicy = useNetworkPanelStore((s) => s.handleBackgroundPolicy)
  const enterPanel = useNetworkPanelStore((s) => s.enterPanel)
  const leavePanel = useNetworkPanelStore((s) => s.leavePanel)
  const importPastedUrl = useNetworkPanelStore((s) => s.importPastedUrl)

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    const fromSearch = networkPanelViewFromSearch(search)
    if (fromSearch && fromSearch !== useToolsStore.getState().activeNetworkPanelView) {
      useToolsStore.getState().setActiveNetworkPanelView(fromSearch)
    }
  }, [search])

  useEffect(() => {
    // The chart library is shared with note charts and is loaded lazily. Only a speed screen that will
    // draw the live chart warms it — opening the panel for its settings or history should not pull it.
    if (view !== 'speed' || (!showChart && !running)) return
    void import('chart.js/auto')
  }, [view, showChart, running])

  useEffect(() => {
    enterPanel()
    const onVisibilityChange = () => handleBackgroundPolicy(document.visibilityState === 'hidden')
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      leavePanel()
    }
  }, [enterPanel, leavePanel, handleBackgroundPolicy])

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (useToolsStore.getState().activeSubmodule !== 'network_panel') return
      const target = event.target
      if (target instanceof HTMLElement && target.closest('input, textarea, [contenteditable="true"]')) return
      const text = event.clipboardData?.getData('text/plain')?.trim() ?? ''
      if (!text || text.length > NETWORK_PANEL_LIMITS.maxUrl) return
      if (!/^(https?:\/\/|\/)/i.test(text)) return
      void importPastedUrl(text).then((result) => {
        if (!result) {
          useUi.getState().toast({ title: t('tools.network_panel.paste.invalid'), tone: 'danger' })
          return
        }
        // A failed save already surfaced the add-node toast inside the store.
        if (result.status === 'failed') return
        useUi.getState().toast({
          title: result.status === 'unreachable'
            ? t('tools.network_panel.paste.unreachable', { label: result.label })
            : result.status === 'added'
              ? t('tools.network_panel.paste.added', { label: result.label })
              : t('tools.network_panel.paste.selected', { label: result.label }),
          tone: result.status === 'unreachable' ? 'danger' : 'success',
        })
      })
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [importPastedUrl])

  return (
    <div data-testid="network-panel-app-root" className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--bg-base)]">
      {!loaded ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center p-4">
          {loadError ? (
            <div
              role="alert"
              className="w-full max-w-[420px] rounded-[var(--r-md)] border border-[var(--danger)]/40 bg-[var(--danger)]/10 p-4 text-center text-[length:var(--text-12)] text-[var(--danger)]"
            >
              <p>{t('tools.network_panel.load_failed')}</p>
              <Button
                size="sm"
                variant="secondary"
                className="mt-2"
                disabled={loading}
                onClick={() => { void load() }}
              >
                {t('common.retry')}
              </Button>
            </div>
          ) : (
            <LoadingBlock label={t('tools.network_panel.loading')} />
          )}
        </div>
      ) : (
        <>
          {view === 'speed' && <SpeedTestView />}
          {view === 'info' && <NetworkInfoView />}
          {view === 'history' && <HistoryView />}
          {view === 'settings' && <SettingsView />}
        </>
      )}
    </div>
  )
}