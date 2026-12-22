import { useEffect, useState, useCallback, useRef } from 'react'
import { Sparkles, X } from 'lucide-react'
import type { WebsshAiHandoffView } from '@shared/webssh/ai'
import type { WebsshHost } from '@shared/webssh/types'
import { t } from '../../lib/i18n'
import { useBreakpoint, useThemeDark } from '../../lib/hooks'
import { Button, IconButton } from '../../components/primitives'
import { confirm } from '../../components/overlay'
import { assessInput } from './command-risk'
import { websshAiApi } from './ai-client'
import { Empty } from '../../components/feedback'
import { useUi } from '../../store/ui'
import { TerminalTabs, type TerminalTabView } from './TerminalTabs'
import { TerminalPane, type TerminalPaneController } from './TerminalPane'
import { SftpPanel } from './SftpPanel'
import { WebsshAiPanel, type WebsshAiTerminalSource } from './WebsshAiPanel'
import { RecordingPlayerDialog } from './RecordingPlayerDialog'
import { RecordingSettingsDialog } from './RecordingSettingsDialog'
import { SnippetsPanel } from './SnippetsPanel'
import { ForwardPanel } from './ForwardPanel'
import { TerminalSettingsDialog } from './TerminalSettingsDialog'
import { TerminalShortcutsDialog } from './TerminalShortcutsDialog'
import { MonitorPanel } from './MonitorPanel'
import { DashboardGrid } from './DashboardGrid'
import { QuickCommandsPanel, type SendTarget } from './QuickCommandsPanel'
import { appearanceStyle, type WebsshAppearance } from './appearance'
import { loadTerminalSettingsWithStatus, saveTerminalSettings, type TerminalSettings } from './prefs'
import { WebSocketTerminalTransport } from './transport/websocket-transport'
import type { TerminalTransportFactory } from './transport/types'
import type { TerminalSessionPhase } from './use-terminal-session'

const PANEL_ID = 'webssh-sessions'

/** What the global assistant is told about the terminal on screen: labels and state, never a secret. */
export interface WebsshActiveSessionView {
  sessionId: string | null
  hostId: string
  hostName: string
  status: TerminalSessionPhase | null
}

interface WorkspaceTab extends TerminalTabView {
  sessionId: string | null
}

export function TerminalWorkspace({
  host,
  newTabToken = 0,
  appearance,
  active: workspaceActive = true,
  onActiveSession,
}: {
  host: WebsshHost
  newTabToken?: number
  appearance: WebsshAppearance
  active?: boolean
  onActiveSession?: (view: WebsshActiveSessionView | null) => void
}) {
  const isMobile = useBreakpoint() === 'mobile'
  const [tabs, setTabs] = useState<WorkspaceTab[]>(() => [{ id: 'session-1', title: host.name, sessionId: null }])
  const [activeId, setActiveId] = useState<string | null>('session-1')
  const [statuses, setStatuses] = useState<Record<string, TerminalSessionPhase>>({})
  const sequenceRef = useRef(1)
  const lastNewTabToken = useRef(newTabToken)
  const [settingsLoad] = useState(loadTerminalSettingsWithStatus)
  const [settings, setSettings] = useState<TerminalSettings>(settingsLoad.settings)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [filesOpen, setFilesOpen] = useState(false)
  const [filesFullscreen, setFilesFullscreen] = useState(false)
  const [cwdPath, setCwdPath] = useState<string | null>(null)
  const [cwdToken, setCwdToken] = useState(0)
  const [quickOpen, setQuickOpen] = useState(false)
  const [aiOpen, setAiOpen] = useState(false)
  const [aiInitialTab, setAiInitialTab] = useState<'command' | 'session'>('command')
  const [handoff, setHandoff] = useState<WebsshAiHandoffView | null>(null)
  const [handoffDismissed, setHandoffDismissed] = useState(false)
  const [sources, setSources] = useState<Record<string, WebsshAiTerminalSource>>({})
  const [replayOpen, setReplayOpen] = useState(false)
  const [recordingOpen, setRecordingOpen] = useState(false)
  const [snippetsOpen, setSnippetsOpen] = useState(false)
  const [monitorOpen, setMonitorOpen] = useState(false)
  const [view, setView] = useState<'terminal' | 'dashboard'>('terminal')
  const [forwardOpen, setForwardOpen] = useState(false)
  const [insertRequest, setInsertRequest] = useState<{ text: string; token: number } | null>(null)
  const insertTokenRef = useRef(0)
  const controllersRef = useRef(new Map<string, TerminalPaneController>())
  const isDark = useThemeDark()

  useEffect(() => {
    if (settingsLoad.canPersist) saveTerminalSettings(settings)
  }, [settings, settingsLoad.canPersist])

  useEffect(() => {
    setTabs([{ id: 'session-1', title: host.name, sessionId: null }])
    setActiveId('session-1')
    setStatuses({})
    sequenceRef.current = 1
    setFilesOpen(false)
    setFilesFullscreen(false)
    setSettingsOpen(false)
    setShortcutsOpen(false)
    setRecordingOpen(false)
    setCwdPath(null)
    setCwdToken(0)
    setQuickOpen(false)
    setAiOpen(false)
    setAiInitialTab('command')
    setReplayOpen(false)
    setSnippetsOpen(false)
    setForwardOpen(false)
    setInsertRequest(null)
    insertTokenRef.current = 0
    setMonitorOpen(false)
    setView('terminal')
    controllersRef.current.clear()
    setSources({})
    setHandoff(null)
    setHandoffDismissed(false)
    setDetectedHome(null)
  }, [host.id, host.name])

  useEffect(() => {
    if (newTabToken === 0 || newTabToken === lastNewTabToken.current) return
    lastNewTabToken.current = newTabToken
    const nextSequence = sequenceRef.current + 1
    sequenceRef.current = nextSequence
    const next: WorkspaceTab = {
      id: `session-${nextSequence}`,
      title: `${host.name} (${nextSequence})`,
      sessionId: null,
    }
    setTabs((current) => [...current, next])
    setActiveId(next.id)
  }, [newTabToken, host.name])

  // The last handoff is a database read, not a model call: reconnecting to a host shows what the
  // previous session left unfinished without spending the reader's quota to say so.
  useEffect(() => {
    let cancelled = false
    websshAiApi.handoff(host.id)
      .then((next) => {
        if (!cancelled) setHandoff(next)
      })
      .catch((error: unknown) => {
        // The card is a convenience; a failed read must not keep the terminal from opening, and the
        // assistant panel surfaces the same failure when the reader asks there.
        console.warn('[inkstone] WebSSH handoff read failed:', error instanceof Error ? error.message : error)
      })
    return () => {
      cancelled = true
    }
  }, [host.id])

  const insertSnippet = (text: string) => {
    insertTokenRef.current += 1
    setInsertRequest({ text, token: insertTokenRef.current })
  }

  const registerController = useCallback((id: string, controller: TerminalPaneController | null) => {
    if (controller) controllersRef.current.set(id, controller)
    else controllersRef.current.delete(id)
  }, [])

  const sendCommand = async (text: string, target: SendTarget) => {
    const ids = target === 'all'
      ? tabs.filter((tab) => statuses[tab.id] === 'open').map((tab) => tab.id)
      : activeId ? [activeId] : []
    const assessment = assessInput(text)
    const dangerous = assessment.dangerousLines[0]
    if (dangerous || target === 'all') {
      const approved = await confirm({
        title: dangerous
          ? t('webssh.ai.risk.confirm_title')
          : t('webssh.quick.target_all', { count: ids.length }),
        description: dangerous
          ? assessment.dangerousLines.map((line) => line.command).join('\n')
          : text,
        confirmLabel: dangerous ? t('webssh.ai.risk.confirm_run') : t('webssh.quick.send_all'),
        tone: dangerous ? 'danger' : 'default',
      })
      if (!approved) return
    }
    let sent = 0
    for (const id of ids) {
      if (controllersRef.current.get(id)?.send(text)) sent += 1
    }
    if (sent === 0) {
      useUi.getState().toast({ title: t('webssh.quick.no_session'), tone: 'warning' })
      return
    }
    useUi.getState().toast({ title: t('webssh.quick.sent', { count: sent }), tone: 'success' })
  }

  const insertCommand = (text: string) => {
    if (!activeId || !controllersRef.current.get(activeId)?.insert(text)) {
      useUi.getState().toast({ title: t('webssh.quick.no_session'), tone: 'warning' })
      return
    }
    useUi.getState().toast({ title: t('webssh.quick.inserted'), tone: 'success' })
  }

  const reportPhase = useCallback((id: string, phase: TerminalSessionPhase) => {
    setStatuses((current) => (current[id] === phase ? current : { ...current, [id]: phase }))
  }, [])

  const reportSession = useCallback((id: string, sessionId: string) => {
    setTabs((current) => current.map((tab) => (tab.id === id ? { ...tab, sessionId } : tab)))
  }, [])

  const reportSource = useCallback((id: string, source: WebsshAiTerminalSource) => {
    setSources((current) => (current[id] === source ? current : { ...current, [id]: source }))
  }, [])

  const createSession = () => {
    const nextSequence = sequenceRef.current + 1
    sequenceRef.current = nextSequence
    const next: WorkspaceTab = {
      id: `session-${nextSequence}`,
      title: nextSequence === 1 ? host.name : `${host.name} (${nextSequence})`,
      sessionId: null,
    }
    setTabs((current) => [...current, next])
    setActiveId(next.id)
  }

  const closeSession = (id: string) => {
    const index = tabs.findIndex((tab) => tab.id === id)
    const remaining = tabs.filter((tab) => tab.id !== id)
    setTabs(remaining)
    setStatuses((current) => {
      const next = { ...current }
      delete next[id]
      return next
    })
    if (activeId === id) {
      const neighbour = remaining[Math.max(0, index - 1)]
      setActiveId(neighbour?.id ?? remaining[0]?.id ?? null)
    }
  }

  const activeTab = tabs.find((tab) => tab.id === activeId) ?? null
  const activeSessionId = activeTab?.sessionId ?? null
  const activeSource = activeId ? sources[activeId] : undefined

  const reportActiveSession = onActiveSession
  useEffect(() => {
    if (!reportActiveSession) return
    reportActiveSession(workspaceActive && activeId
      ? {
        sessionId: activeSessionId,
        hostId: host.id,
        hostName: host.name,
        status: statuses[activeId] ?? null,
      }
      : null)
  }, [reportActiveSession, workspaceActive, activeId, activeSessionId, host.id, host.name, statuses])

  const [detectedHome, setDetectedHome] = useState<string | null>(null)
  const reportCwd = useCallback((path: string, fromShell = false) => {
    setCwdPath(path)
    setCwdToken((value) => value + 1)
    // The shell's first OSC 7 report is the login directory. It is more trustworthy than guessing
    // `/root` or `/home/<user>`, which breaks for accounts whose home lives elsewhere.
    if (fromShell) setDetectedHome((current) => current ?? path)
  }, [])

  const homePath = detectedHome ?? (host.username === 'root'
    ? '/root'
    : host.username
      ? `/home/${host.username}`
      : '/')
  const factoryFor = (): TerminalTransportFactory => (handlers, context) =>
    new WebSocketTerminalTransport(handlers, {
      hostId: host.id,
      cols: 80,
      rows: 24,
      ...(context.resumeSessionId ? { resumeSessionId: context.resumeSessionId } : {}),
      ...(context.regionRetryUsed ? { regionRetryUsed: context.regionRetryUsed } : {}),
    })
  const activeConnected = activeId ? statuses[activeId] === 'open' : false
  const connectedCount = tabs.filter((tab) => statuses[tab.id] === 'open').length

  // On mobile every side panel is a full-screen overlay; only the topmost one is visible, so opening
  // one closes the rest instead of leaving hidden overlays stacked under it.
  const closeMobileOverlaysExcept = (keep: 'files' | 'quick' | 'ai' | 'monitor') => {
    if (!isMobile) return
    if (keep !== 'files') {
      setFilesOpen(false)
      setFilesFullscreen(false)
    }
    if (keep !== 'quick') setQuickOpen(false)
    if (keep !== 'ai') setAiOpen(false)
    if (keep !== 'monitor') setMonitorOpen(false)
  }

  const toggleFiles = () => {
    const next = !filesOpen
    setFilesOpen(next)
    if (!next) setFilesFullscreen(false)
    setAiOpen(false)
    if (next) closeMobileOverlaysExcept('files')
  }

  const toggleQuick = () => {
    const next = !quickOpen
    setQuickOpen(next)
    if (next) closeMobileOverlaysExcept('quick')
  }

  const showAi = (tab: 'command' | 'session') => {
    setAiInitialTab(tab)
    setAiOpen(true)
    setFilesOpen(false)
    closeMobileOverlaysExcept('ai')
  }

  const toggleAi = () => {
    if (aiOpen) setAiOpen(false)
    else showAi('command')
  }

  const toggleMonitor = () => {
    const next = !monitorOpen
    setMonitorOpen(next)
    if (next) closeMobileOverlaysExcept('monitor')
  }

  return (
    <div className="webssh-shell relative flex min-h-0 flex-1 flex-col" style={appearanceStyle(appearance)}>
      <TerminalTabs
        tabs={tabs}
        activeId={activeId}
        statuses={statuses}
        onSelect={setActiveId}
        onClose={closeSession}
        onNew={createSession}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenFiles={toggleFiles}
        filesOpen={filesOpen}
        filesDisabled={!activeSessionId}
        onOpenQuickCommands={toggleQuick}
        quickOpen={quickOpen}
        onOpenAi={toggleAi}
        aiOpen={aiOpen}
        aiDisabled={!activeSessionId}
        onOpenSnippets={() => setSnippetsOpen(true)}
        snippetsDisabled={!activeSessionId}
        onOpenReplay={() => setReplayOpen(true)}
        replayDisabled={!activeSessionId}
        onOpenForward={() => setForwardOpen(true)}
        forwardDisabled={!activeSessionId}
        onOpenRecordingSettings={() => setRecordingOpen(true)}
        onOpenMonitor={toggleMonitor}
        monitorOpen={monitorOpen}
        monitorDisabled={!activeSessionId}
        onOpenDashboard={() => setView((value) => (value === 'terminal' ? 'dashboard' : 'terminal'))}
        dashboardActive={view === 'dashboard'}
        panelId={PANEL_ID}
      />
      {handoff && !handoffDismissed && (
        <aside
          aria-label={t('webssh.ai.handoff.banner_title')}
          className="flex shrink-0 flex-wrap items-start gap-x-2 gap-y-1 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-1.5"
        >
          <Sparkles size={13} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--accent)]" />
          <div className="min-w-0 flex-1">
            <p className="text-[length:var(--text-11-5)] font-medium text-[var(--text-secondary)]">
              {t('webssh.ai.handoff.banner_title')}
            </p>
            <p className="line-clamp-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{handoff.summary}</p>
            {handoff.openIssues.length > 0 && (
              <p className="text-[length:var(--text-10-5)] text-[var(--warning)]">
                {t('webssh.ai.handoff.open_issues_count', { count: handoff.openIssues.length })}
              </p>
            )}
          </div>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => showAi('session')}
          >
            {t('webssh.ai.handoff.view')}
          </Button>
          <IconButton label={t('webssh.ai.handoff.dismiss')} size="xs" onClick={() => setHandoffDismissed(true)}>
            <X size={12} aria-hidden="true" />
          </IconButton>
        </aside>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col md:flex-row">
        {view === 'dashboard' && <DashboardGrid sessionId={activeSessionId} />}
        {quickOpen && (
          <div className={isMobile ? 'absolute inset-0 z-[var(--z-workspace)] bg-[var(--bg-surface)]' : 'flex min-h-0 w-[300px] shrink-0 border-e border-[var(--border-subtle)]'}>
            <QuickCommandsPanel
              open={quickOpen}
              onClose={() => setQuickOpen(false)}
              activeConnected={activeConnected}
              connectedCount={connectedCount}
              onSend={sendCommand}
              onInsert={insertCommand}
            />
          </div>
        )}
        <div className={view === 'dashboard' ? 'hidden' : 'relative min-h-0 min-w-0 flex-1'}>
          {tabs.length === 0 ? (
            <Empty
              art="select"
              title={t('webssh.app.empty_title')}
              description={t('webssh.app.empty_description')}
              action={
                <Button variant="primary" onClick={createSession}>
                  {t('webssh.session.create')}
                </Button>
              }
            />
          ) : (
            tabs.map((tab) => (
              <TerminalPane
                key={tab.id}
                session={tab}
                active={workspaceActive && tab.id === activeId}
                settings={settings}
                appearance={appearance}
                isDark={isDark}
                createTransport={factoryFor()}
                panelId={PANEL_ID}
                homePath={homePath}
                insertRequest={workspaceActive && tab.id === activeId ? insertRequest : null}
                onPhaseChange={reportPhase}
                onSessionId={(sessionId) => reportSession(tab.id, sessionId)}
                onCwd={workspaceActive && tab.id === activeId ? reportCwd : undefined}
                onController={registerController}
                onSourceReady={reportSource}
              />
            ))
          )}
        </div>
        {filesOpen && activeSessionId && (
          <div className={filesFullscreen ? 'contents' : isMobile ? 'absolute inset-0 z-[var(--z-workspace)] bg-[var(--bg-surface)]' : 'flex min-h-0'}>
            <SftpPanel
              sessionId={activeSessionId}
              hostId={host.id}
              homePath={homePath}
              followPath={cwdPath ? { path: cwdPath, token: cwdToken } : null}
              fullscreen={filesFullscreen}
              onToggleFullscreen={() => setFilesFullscreen((value) => !value)}
              onClose={() => {
                setFilesOpen(false)
                setFilesFullscreen(false)
              }}
            />
          </div>
        )}
        {view === 'terminal' && monitorOpen && activeSessionId && (
          <div className={isMobile ? 'absolute inset-0 z-[var(--z-workspace)] bg-[var(--bg-surface)]' : 'flex min-h-0'}>
            <MonitorPanel sessionId={activeSessionId} onClose={() => setMonitorOpen(false)} />
          </div>
        )}
        {aiOpen && activeSessionId && activeSource && (
          <div className={isMobile ? 'absolute inset-0 z-[var(--z-workspace)] bg-[var(--bg-surface)]' : 'flex min-h-0'}>
            <WebsshAiPanel
              host={host}
              sessionId={activeSessionId}
              source={activeSource}
              onInsert={insertSnippet}
              onClose={() => setAiOpen(false)}
              initialTab={aiInitialTab}
            />
          </div>
        )}
      </div>
      <TerminalSettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onChange={setSettings}
      />
      <TerminalShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} demo={false} />
      <RecordingSettingsDialog open={recordingOpen} onClose={() => setRecordingOpen(false)} />
      <RecordingPlayerDialog open={replayOpen} sessionId={activeSessionId} onClose={() => setReplayOpen(false)} />
      <SnippetsPanel
        open={snippetsOpen}
        onClose={() => setSnippetsOpen(false)}
        onInsert={activeSessionId ? insertSnippet : undefined}
      />
      <ForwardPanel
        open={forwardOpen}
        sessionId={activeSessionId}
        hostId={host.id}
        onClose={() => setForwardOpen(false)}
      />
    </div>
  )
}
