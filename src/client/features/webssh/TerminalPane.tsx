/**
 * One tab's terminal, its connection banner and its controls.
 *
 * The transport is created by the factory the workspace passes in, and the status surface never
 * claims more than the transport reports: only the server's `ready` frame lets the pane call a
 * session connected.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ISearchOptions, ISearchResultChangeEvent } from '@xterm/addon-search'
import {
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  Eraser,
  Keyboard,
  Maximize2,
  Minimize2,
  Power,
  RefreshCw,
  Search,
  ShieldAlert,
  WifiOff,
} from 'lucide-react'
import { t } from '../../lib/i18n'
import { cn } from '../../lib/cn'
import { copyText } from '../../lib/clipboard'
import { useMediaQuery } from '../../lib/hooks'
import { useUi } from '../../store/ui'
import { Button, IconButton, Spinner } from '../../components/primitives'
import { Field, Input } from '../../components/form'
import { Modal, Tooltip, confirm, useDialogFocus, useEscape, useLockScroll } from '../../components/overlay'
import { assessInput, commandFromPromptLine, detectCommandRisk, stripInputSequences, type CommandRiskMatch, type CommandRiskResult } from './command-risk'
import type { WebsshAiTerminalSource } from './WebsshAiPanel'
import { MobileKeyBar } from './MobileKeyBar'
import type { WebsshAppearance } from './appearance'
import { TERMINAL_SEARCH_DECORATIONS, resolveTerminalTheme } from './terminal-themes'
import { TerminalSearchBar } from './TerminalSearchBar'
import type { TerminalSettings } from './prefs'
import type { TerminalAuthChallenge, TerminalHostKeyRequest, TerminalTransportFactory } from './transport/types'
import { MAX_RECONNECT_ATTEMPTS } from './session-retry'
import { useTerminalSession, type TerminalSessionPhase } from './use-terminal-session'
import { useXterm, type XtermController } from './use-xterm'
import { parseOsc7Path, resolveCdCommand } from './use-terminal-cwd'

export interface TerminalPaneSession {
  id: string
  title: string
}

/** What the workspace can ask a tab to do: insert text, run text, and whether the tab can run it. */
export interface TerminalPaneController {
  insert: (text: string) => boolean
  send: (text: string) => boolean
  isOpen: () => boolean
}

const PHASE_TONE: Record<TerminalSessionPhase, string> = {
  connecting: 'text-[var(--warning)]',
  open: 'text-[var(--success)]',
  reconnecting: 'text-[var(--warning)]',
  closed: 'text-[var(--text-tertiary)]',
  failed: 'text-[var(--danger)]',
}

const PHASE_DOT: Record<TerminalSessionPhase, string> = {
  connecting: 'bg-[var(--warning)]',
  open: 'bg-[var(--success)]',
  reconnecting: 'bg-[var(--warning)]',
  closed: 'bg-[var(--text-quaternary)]',
  failed: 'bg-[var(--danger)]',
}

export function TerminalPane({
  session,
  active,
  settings,
  appearance,
  isDark,
  createTransport,
  panelId,
  homePath,
  onPhaseChange,
  onSessionId,
  onCwd,
  onController,
  onSourceReady,
  insertRequest,
}: {
  session: TerminalPaneSession
  active: boolean
  settings: TerminalSettings
  appearance: WebsshAppearance
  isDark: boolean
  createTransport: TerminalTransportFactory
  panelId: string
  homePath: string
  onPhaseChange?: (id: string, phase: TerminalSessionPhase) => void
  onSessionId?: (sessionId: string) => void
  onCwd?: (path: string) => void
  onController?: (id: string, controller: TerminalPaneController | null) => void
  /** Hand the AI panel a way to read this tab's tail without copying it on every keystroke. */
  onSourceReady?: (id: string, source: WebsshAiTerminalSource) => void
  /** A snippet the workspace asked to type into this tab; `token` makes repeats distinguishable. */
  insertRequest?: { text: string; token: number } | null
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const paneRef = useRef<HTMLDivElement | null>(null)
  const writeRef = useRef<(data: string, callback?: () => void) => void>(() => {})
  const apiRef = useRef<XtermController | null>(null)
  const insertTokenRef = useRef(0)
  const cwdRef = useRef(homePath)
  const inputLineRef = useRef('')
  const lastCommandRef = useRef('')
  const outputSinceCommandRef = useRef('')
  const hintId = useId()
  const [hasSelection, setHasSelection] = useState(false)
  const [dimensions, setDimensions] = useState({ cols: 80, rows: 24 })
  const [keysOverride, setKeysOverride] = useState<boolean | null>(null)
  const [fullscreen, setFullscreen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchTerm, setSearchTerm] = useState('')
  const [searchCaseSensitive, setSearchCaseSensitive] = useState(false)
  const [searchRegex, setSearchRegex] = useState(false)
  const [searchResults, setSearchResults] = useState({ resultIndex: -1, resultCount: 0 })
  const [riskNotice, setRiskNotice] = useState<CommandRiskResult>({ level: 'safe', matches: [] })
  const [pendingDanger, setPendingDanger] = useState<{ command: string; matches: CommandRiskMatch[]; sendOnConfirm: string } | null>(null)
  const [hostKeyRequest, setHostKeyRequest] = useState<TerminalHostKeyRequest | null>(null)
  const hostKeyResolverRef = useRef<((accepted: boolean) => void) | null>(null)
  const [authChallenge, setAuthChallenge] = useState<TerminalAuthChallenge | null>(null)
  const [authResponses, setAuthResponses] = useState<string[]>([])
  const authResolverRef = useRef<((responses: string[]) => void) | null>(null)

  const coarsePointer = useMediaQuery('(pointer: coarse)')
  const narrow = useMediaQuery('(max-width: 767px)')
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const showKeys = keysOverride ?? (coarsePointer || narrow)

  useEscape(fullscreen, () => setFullscreen(false))
  useLockScroll(fullscreen)
  useDialogFocus(fullscreen, paneRef)

  const theme = useMemo(
    () => resolveTerminalTheme(settings.theme, isDark, appearance.terminalColors, appearance.surfaceOpacity),
    [settings.theme, isDark, appearance.terminalColors, appearance.surfaceOpacity],
  )

  const requestHostKey = (request: TerminalHostKeyRequest): Promise<boolean> => {
    hostKeyResolverRef.current?.(false)
    return new Promise((resolve) => {
      hostKeyResolverRef.current = resolve
      setHostKeyRequest(request)
    })
  }

  const settleHostKey = (accepted: boolean) => {
    hostKeyResolverRef.current?.(accepted)
    hostKeyResolverRef.current = null
    setHostKeyRequest(null)
    apiRef.current?.focus()
  }

  const requestAuthChallenge = (challenge: TerminalAuthChallenge): Promise<string[]> => {
    authResolverRef.current?.([])
    return new Promise((resolve) => {
      authResolverRef.current = resolve
      setAuthResponses(challenge.prompts.map(() => ''))
      setAuthChallenge(challenge)
    })
  }

  const settleAuthChallenge = (responses: string[] | null) => {
    authResolverRef.current?.(responses ?? [])
    authResolverRef.current = null
    setAuthChallenge(null)
    setAuthResponses([])
    apiRef.current?.focus()
  }

  useEffect(() => () => {
    hostKeyResolverRef.current?.(false)
    authResolverRef.current?.([])
  }, [])

  const connection = useTerminalSession({
    createTransport,
    initialCols: dimensions.cols,
    initialRows: dimensions.rows,
    onOutput: (data, ack) => {
      const oscPath = parseOsc7Path(data)
      if (oscPath) {
        cwdRef.current = oscPath
        onCwd?.(oscPath)
      }
      writeRef.current(data, ack)
      // The last command's output is what a diagnosis needs; keep a bounded tail so a noisy build
      // cannot grow the buffer without limit.
      outputSinceCommandRef.current = (outputSinceCommandRef.current + data).slice(-20000)
    },
    onSessionId,
    onHostKey: requestHostKey,
    onAuthChallenge: requestAuthChallenge,
  })

  useEffect(() => {
    if (connection.phase !== 'closed' && connection.phase !== 'failed') return
    hostKeyResolverRef.current?.(false)
    authResolverRef.current?.([])
    hostKeyResolverRef.current = null
    authResolverRef.current = null
    setHostKeyRequest(null)
    setAuthChallenge(null)
    setAuthResponses([])
  }, [connection.phase])

  /**
   * Typed input, with the line tracker, the cwd tracker and the danger gate on the way through.
   *
   * A full-screen program owns the alternate buffer and its keys are not shell commands, so the gate
   * steps aside there. Everywhere else, a line that matches a destructive rule stops before the
   * Enter reaches the host and asks in a dialog; cancelling leaves the command at the prompt to edit.
   */
  const handleInput = (data: string) => {
    if (pendingDanger) return
    const updateLine = (chunk: string) => {
      for (const char of stripInputSequences(chunk)) {
        if (char === '\x7f') inputLineRef.current = inputLineRef.current.slice(0, -1)
        else if (char === '\x15' || char === '\x03') inputLineRef.current = ''
        else if (char >= ' ' && char !== '\x7f') inputLineRef.current += char
      }
    }
    const enterAt = data.search(/[\r\n]/)
    if (enterAt < 0 || apiRef.current?.isAlternateScreen()) {
      updateLine(data)
      setRiskNotice(detectCommandRisk(commandFromPromptLine(inputLineRef.current)))
      connection.send(data)
      return
    }

    updateLine(data.slice(0, enterAt))
    const typed = commandFromPromptLine(inputLineRef.current)
    // The visible line also carries a command recalled from history, which the tracker never saw.
    const visible = commandFromPromptLine(apiRef.current?.getCurrentLine() ?? '')
    const command = visible.length >= typed.length ? visible : typed
    const pieces = data.split(/(\r\n|\r|\n)/)
    const submitted = [command, ...pieces.filter((_, index) => index % 2 === 0).slice(1)]
    const assessment = assessInput(submitted.join('\n'))
    const dangerous = assessment.dangerousLines[0]
    const nextPath = resolveCdCommand(command, cwdRef.current, homePath)
    if (nextPath) {
      cwdRef.current = nextPath
      onCwd?.(nextPath)
    }
    if (dangerous) {
      const dangerousIndex = dangerous.lineNumber - 1
      const beforeDanger = dangerousIndex === 0
        ? data.slice(0, enterAt)
        : pieces.slice(0, dangerousIndex * 2).join('')
      if (beforeDanger) connection.send(beforeDanger)
      inputLineRef.current = ''
      lastCommandRef.current = dangerous.command
      outputSinceCommandRef.current = ''
      setRiskNotice(dangerous.risk)
      setPendingDanger({
        command: dangerous.command,
        matches: dangerous.risk.matches,
        sendOnConfirm: dangerousIndex === 0 ? '\r' : `${dangerous.command}\r`,
      })
      return
    }

    inputLineRef.current = ''
    lastCommandRef.current = command
    outputSinceCommandRef.current = ''
    // The line has left the prompt: the notice about what it would do is no longer a decision.
    setRiskNotice({ level: 'safe', matches: [] })
    connection.send(data)
  }

  const toast = (title: string, tone: 'success' | 'warning' | 'danger' = 'success') => {
    useUi.getState().toast({ title, tone })
  }

  const copySelection = () => {
    const api = apiRef.current
    const text = api?.getSelection() ?? ''
    if (!text) {
      toast(t('webssh.toast.copy_empty'), 'warning')
      return
    }
    void copyText(text).then((ok) => {
      toast(ok ? t('webssh.toast.copied') : t('webssh.toast.copy_failed'), ok ? 'success' : 'danger')
    })
  }

  const copyAll = () => {
    const api = apiRef.current
    if (!api) return
    api.selectAll()
    const text = api.getSelection()
    api.clearSelection()
    if (!text) {
      toast(t('webssh.toast.copy_empty'), 'warning')
      return
    }
    void copyText(text).then((ok) => {
      toast(ok ? t('webssh.toast.copied') : t('webssh.toast.copy_failed'), ok ? 'success' : 'danger')
    })
  }

  const pasteFromClipboard = () => {
    const api = apiRef.current
    if (!api) return
    const clipboard = navigator.clipboard
    if (!clipboard?.readText) {
      toast(t('webssh.toast.paste_failed'), 'danger')
      return
    }
    void clipboard.readText().then(
      (text) => {
        if (!text) {
          toast(t('webssh.toast.paste_empty'), 'warning')
          return
        }
        api.paste(text)
        api.focus()
      },
      () => toast(t('webssh.toast.paste_failed'), 'danger'),
    )
  }

  const clearTerminal = () => {
    apiRef.current?.clear()
    apiRef.current?.focus()
  }

  const searchOptions = (): ISearchOptions => ({
    caseSensitive: searchCaseSensitive,
    regex: searchRegex,
    incremental: true,
    decorations: isDark ? TERMINAL_SEARCH_DECORATIONS.dark : TERMINAL_SEARCH_DECORATIONS.light,
  })

  const find = (direction: 'next' | 'previous') => {
    if (!searchTerm) {
      apiRef.current?.clearSearch()
      setSearchResults({ resultIndex: -1, resultCount: 0 })
      return
    }
    if (direction === 'next') apiRef.current?.findNext(searchTerm, searchOptions())
    else apiRef.current?.findPrevious(searchTerm, searchOptions())
  }

  const closeSearch = () => {
    setSearchOpen(false)
    setSearchResults({ resultIndex: -1, resultCount: 0 })
    apiRef.current?.clearSearch()
    apiRef.current?.focus()
  }

  const sendText = (text: string): boolean => {
    if (connection.phase !== 'open') return false
    const normalized = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '')
    if (!normalized.trim()) return false
    connection.send(normalized.split('\n').join('\r') + '\r')
    apiRef.current?.focus()
    return true
  }

  const insertText = (text: string): boolean => {
    if (!text) return false
    apiRef.current?.paste(text.replace(/\r?\n$/, ''))
    apiRef.current?.focus()
    return true
  }

  const paneController = useMemo<TerminalPaneController>(
    () => ({
      insert: insertText,
      send: sendText,
      isOpen: () => connection.phase === 'open',
    }),
    [connection.phase, connection.send],
  )

  const xterm = useXterm(containerRef, {
    theme,
    fontSize: settings.fontSize,
    cursorBlink: !reducedMotion,
    onInput: handleInput,
    onResize: (cols, rows) => {
      setDimensions({ cols, rows })
      connection.resize(cols, rows)
    },
    onSelectionChange: setHasSelection,
    onCopyRequest: copySelection,
    onPasteRequest: pasteFromClipboard,
    onClearRequest: clearTerminal,
    onSearchRequest: () => setSearchOpen(true),
    onFullscreenRequest: () => setFullscreen((value) => !value),
    onLinkRequest: (url) => {
      void confirm({ title: url, confirmLabel: t('common.open') }).then((approved) => {
        if (approved) window.open(url, '_blank', 'noopener,noreferrer')
      })
    },
    onSearchResults: (event: ISearchResultChangeEvent) => setSearchResults(event),
  })
  writeRef.current = xterm.write
  apiRef.current = xterm

  const reportSource = onSourceReady
  useEffect(() => {
    if (!reportSource) return
    reportSource(session.id, {
      transcript: () => apiRef.current?.getTranscript() ?? '',
      currentLine: () => commandFromPromptLine(apiRef.current?.getCurrentLine() ?? '') || commandFromPromptLine(inputLineRef.current),
      lastCommand: () => lastCommandRef.current,
      lastOutput: () => outputSinceCommandRef.current,
    })
  }, [reportSource, session.id])

  const notifyPhase = onPhaseChange
  useEffect(() => {
    notifyPhase?.(session.id, connection.phase)
  }, [notifyPhase, session.id, connection.phase])

  useEffect(() => {
    if (!onController) return
    onController(session.id, paneController)
    return () => onController(session.id, null)
  }, [onController, paneController, session.id])

  useEffect(() => {
    if (!searchOpen || !searchTerm) return
    // A fresh search each edit: the addon keeps its own cursor, and after an option change (case or
    // regex) an incremental search from the old cursor can keep answering "no match" for a term that
    // is there. Clearing first makes the first match the answer again.
    apiRef.current?.clearSearch()
    apiRef.current?.findNext(searchTerm, {
      caseSensitive: searchCaseSensitive,
      regex: searchRegex,
      incremental: true,
      decorations: isDark ? TERMINAL_SEARCH_DECORATIONS.dark : TERMINAL_SEARCH_DECORATIONS.light,
    })
  }, [searchOpen, searchTerm, searchCaseSensitive, searchRegex, isDark])

  useEffect(() => {
    if (!fullscreen) return
    const restored: Array<{ element: HTMLElement; inert: boolean; ariaHidden: string | null }> = []
    const hide = (element: HTMLElement) => {
      restored.push({ element, inert: element.hasAttribute('inert'), ariaHidden: element.getAttribute('aria-hidden') })
      element.setAttribute('inert', '')
      element.setAttribute('aria-hidden', 'true')
    }
    let branch: HTMLElement | null = paneRef.current
    while (branch?.parentElement && branch.parentElement !== document.body) {
      const parent = branch.parentElement
      for (const sibling of parent.children) {
        if (sibling !== branch && sibling instanceof HTMLElement) hide(sibling)
      }
      branch = parent
    }
    if (branch?.parentElement === document.body) {
      for (const sibling of document.body.children) {
        if (sibling !== branch && sibling instanceof HTMLElement) hide(sibling)
      }
    }
    return () => {
      for (const entry of restored) {
        if (!entry.inert) entry.element.removeAttribute('inert')
        if (entry.ariaHidden === null) entry.element.removeAttribute('aria-hidden')
        else entry.element.setAttribute('aria-hidden', entry.ariaHidden)
      }
    }
  }, [fullscreen])

  useEffect(() => {
    if (!fullscreen) return
    const frame = requestAnimationFrame(() => {
      apiRef.current?.fit()
      apiRef.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [fullscreen])

  useEffect(() => {
    if (!active) {
      setFullscreen(false)
      return
    }
    const frame = requestAnimationFrame(() => {
      apiRef.current?.fit()
      apiRef.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [active])

  /**
   * Pasting keeps a snippet from running on arrival: a trailing newline is dropped and xterm's
   * bracketed-paste path leaves the command at the prompt for the user to submit.
   */
  useEffect(() => {
    if (!active || !insertRequest || insertRequest.token === insertTokenRef.current) return
    insertTokenRef.current = insertRequest.token
    apiRef.current?.paste(insertRequest.text.replace(/\r?\n$/, ''))
    apiRef.current?.focus()
  }, [active, insertRequest])

  const phaseLabel = () => {
    if (connection.phase === 'open') return t('webssh.status.connected')
    if (connection.phase === 'connecting') return t('webssh.status.connecting')
    if (connection.phase === 'reconnecting') {
      return t('webssh.status.reconnecting', { attempt: connection.attempt, max: MAX_RECONNECT_ATTEMPTS })
    }
    if (connection.phase === 'failed') return t('webssh.status.failed')
    return connection.manual ? t('webssh.status.closed_by_user') : t('webssh.status.disconnected')
  }

  const banner = () => {
    if (connection.phase === 'open') return null
    if (connection.phase === 'connecting') {
      return (
        <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-2">
          <Spinner size={13} />
          <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{t('webssh.banner.connecting')}</span>
        </div>
      )
    }
    const reconnecting = connection.phase === 'reconnecting'
    const failed = connection.phase === 'failed'
    return (
      <div
        className={cn(
          'flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2',
          failed ? 'border-[var(--danger)]/30 bg-[var(--danger-soft)]' : 'border-[var(--warning)]/30 bg-[var(--warning-softer)]',
        )}
      >
        <WifiOff size={14} aria-hidden="true" className={failed ? 'text-[var(--danger)]' : 'text-[var(--warning)]'} />
        <span className="min-w-0 flex-1 text-[length:var(--text-12)] text-[var(--text-secondary)]">
          {reconnecting
            ? t('webssh.banner.reconnecting', { attempt: connection.attempt, max: MAX_RECONNECT_ATTEMPTS })
            : failed
              ? t('webssh.banner.failed', { reason: connection.error ?? t('webssh.banner.unknown_reason') })
              : connection.manual
                ? t('webssh.banner.closed_by_user')
                : t('webssh.banner.disconnected')}
        </span>
        <Button size="sm" variant="secondary" onClick={() => connection.reconnectNow()}>
          {t('webssh.banner.retry')}
        </Button>
      </div>
    )
  }

  return (
    <div
      ref={paneRef}
      role={fullscreen ? 'dialog' : 'tabpanel'}
      id={`${panelId}-panel-${session.id}`}
      aria-modal={fullscreen || undefined}
      aria-label={fullscreen ? t('webssh.fullscreen.label', { name: session.title }) : undefined}
      aria-labelledby={fullscreen ? undefined : `${panelId}-tab-${session.id}`}
      aria-hidden={!active}
      className={cn(
        'flex min-h-0 min-w-0 flex-col overflow-hidden',
        fullscreen
          ? 'fixed inset-0 z-[var(--z-top)] bg-[var(--bg-base)]'
          : cn('absolute inset-0', appearance.background ? 'bg-transparent' : 'bg-[var(--bg-editor)]'),
        active || fullscreen ? 'visible' : 'pointer-events-none invisible',
        !fullscreen && active && 'z-[var(--z-menu)]',
      )}
    >
      {banner()}
      <TerminalSearchBar
        open={searchOpen}
        term={searchTerm}
        caseSensitive={searchCaseSensitive}
        regex={searchRegex}
        resultIndex={searchResults.resultIndex}
        resultCount={searchResults.resultCount}
        onTermChange={setSearchTerm}
        onCaseSensitiveChange={setSearchCaseSensitive}
        onRegexChange={setSearchRegex}
        onNext={() => find('next')}
        onPrevious={() => find('previous')}
        onClose={closeSearch}
      />
      <div className="webssh-terminal-host relative min-h-0 flex-1 overflow-hidden" onClick={() => apiRef.current?.focus()}>
        <div
          ref={containerRef}
          role="region"
          aria-label={t('webssh.terminal.label', { name: session.title })}
          aria-describedby={hintId}
          className="webssh-terminal h-full w-full px-2 py-1"
        />
      </div>
      {riskNotice.level !== 'safe' && (
        <div
          role="status"
          aria-live="polite"
          className={cn(
            'flex shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 border-t px-3 py-1 text-[length:var(--text-11-5)]',
            riskNotice.level === 'danger'
              ? 'border-[var(--danger)]/30 bg-[var(--danger-soft)] text-[var(--danger)]'
              : 'border-[var(--warning)]/30 bg-[var(--warning-softer)] text-[var(--warning)]',
          )}
        >
          <ShieldAlert size={13} aria-hidden="true" className="shrink-0" />
          <span className="shrink-0 font-medium">
            {t(riskNotice.level === 'danger' ? 'webssh.ai.risk.banner_danger' : 'webssh.ai.risk.banner_caution')}
          </span>
          <span className="min-w-0 flex-1 truncate">
            {riskNotice.matches.map((match) => t(match.messageKey)).join(' · ')}
          </span>
        </div>
      )}
      <p id={hintId} className="sr-only">
        {t('webssh.terminal.hint')}
      </p>
      {showKeys && (
        <MobileKeyBar disabled={connection.phase !== 'open'} onKey={(data) => {
          apiRef.current?.input(data)
          apiRef.current?.focus()
        }} />
      )}
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1">
        <span
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className={cn('inline-flex min-w-0 items-center gap-1.5 text-[length:var(--text-11-5)] font-medium', PHASE_TONE[connection.phase])}
        >
          <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', PHASE_DOT[connection.phase])} />
          <span className="truncate">{phaseLabel()}</span>
        </span>
        <span className="min-w-0 truncate text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{session.title}</span>
        <span className="tabular text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
          {t('webssh.status.size_value', { cols: dimensions.cols, rows: dimensions.rows })}
        </span>
        <div className="ms-auto flex items-center gap-0.5">
          <Tooltip label={t('webssh.action.search')} combo="mod+f">
            <IconButton label={t('webssh.action.search')} size="sm" active={searchOpen} onClick={() => setSearchOpen(true)}>
              <Search size={14} aria-hidden="true" />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('webssh.action.copy')} combo="mod+shift+c">
            <IconButton label={t('webssh.action.copy')} size="sm" onClick={copySelection} disabled={!hasSelection}>
              <Copy size={14} aria-hidden="true" />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('webssh.action.copy_all')}>
            <IconButton label={t('webssh.action.copy_all')} size="sm" onClick={copyAll}>
              <ClipboardCopy size={14} aria-hidden="true" />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('webssh.action.paste')} combo="mod+shift+v">
            <IconButton label={t('webssh.action.paste')} size="sm" onClick={pasteFromClipboard} disabled={connection.phase !== 'open'}>
              <ClipboardPaste size={14} aria-hidden="true" />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('webssh.action.clear')} combo="mod+shift+k">
            <IconButton label={t('webssh.action.clear')} size="sm" onClick={clearTerminal}>
              <Eraser size={14} aria-hidden="true" />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('webssh.action.keyboard')}>
            <IconButton
              label={t('webssh.action.keyboard')}
              size="sm"
              active={showKeys}
              onClick={() => setKeysOverride(!showKeys)}
            >
              <Keyboard size={14} aria-hidden="true" />
            </IconButton>
          </Tooltip>
          <Tooltip
            label={fullscreen ? t('webssh.action.exit_fullscreen') : t('webssh.action.fullscreen')}
            combo="mod+shift+f"
          >
            <IconButton
              label={fullscreen ? t('webssh.action.exit_fullscreen') : t('webssh.action.fullscreen')}
              size="sm"
              active={fullscreen}
              onClick={() => setFullscreen((value) => !value)}
            >
              {fullscreen ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
            </IconButton>
          </Tooltip>
          {connection.phase === 'open' && (
            <Tooltip label={t('webssh.action.disconnect')}>
              <IconButton label={t('webssh.action.disconnect')} size="sm" onClick={() => connection.disconnect()}>
                <Power size={14} aria-hidden="true" />
              </IconButton>
            </Tooltip>
          )}
          {(connection.phase === 'closed' || connection.phase === 'failed') && (
            <Tooltip label={t('webssh.action.reconnect')}>
              <IconButton label={t('webssh.action.reconnect')} size="sm" onClick={() => connection.reconnectNow()}>
                <RefreshCw size={14} aria-hidden="true" />
              </IconButton>
            </Tooltip>
          )}
        </div>
      </div>
      <Modal
        open={authChallenge !== null}
        onClose={() => settleAuthChallenge(null)}
        title={t('webssh.auth.title')}
        description={t('webssh.auth.description')}
        width={520}
        footer={
          <>
            <Button variant="ghost" data-autofocus onClick={() => settleAuthChallenge(null)}>
              {t('webssh.actions.cancel')}
            </Button>
            <Button variant="primary" onClick={() => settleAuthChallenge(authResponses)}>
              {t('webssh.auth.submit')}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {authChallenge?.name && <p className="text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">{authChallenge.name}</p>}
          {authChallenge?.instruction && <p className="whitespace-pre-wrap text-[length:var(--text-12-5)] text-[var(--text-secondary)]">{authChallenge.instruction}</p>}
          {authChallenge?.prompts.map((prompt, index) => (
            <Field key={`${index}-${prompt.text}`} label={prompt.text || t('webssh.auth.prompt', { index: index + 1 })}>
              <Input
                type={prompt.echo ? 'text' : 'password'}
                value={authResponses[index] ?? ''}
                maxLength={4096}
                autoComplete="off"
                onChange={(event) => setAuthResponses((current) => current.map((value, position) => position === index ? event.target.value : value))}
              />
            </Field>
          ))}
        </div>
      </Modal>
      <Modal
        open={hostKeyRequest !== null}
        onClose={() => settleHostKey(false)}
        title={t('webssh.fingerprint.title')}
        description={t('webssh.fingerprint.description')}
        width={540}
        footer={
          <>
            <Button variant="ghost" data-autofocus onClick={() => settleHostKey(false)}>
              {t('webssh.actions.cancel')}
            </Button>
            <Button variant="primary" onClick={() => settleHostKey(true)}>
              {t('webssh.fingerprint.trust')}
            </Button>
          </>
        }
      >
        <dl className="space-y-3 text-[length:var(--text-12-5)]">
          <div>
            <dt className="text-[var(--text-tertiary)]">{t('webssh.fingerprint.algorithm')}</dt>
            <dd className="font-mono text-[var(--text-primary)]">{hostKeyRequest?.keyType}</dd>
          </div>
          <div>
            <dt className="text-[var(--text-tertiary)]">{t('webssh.fingerprint.value')}</dt>
            <dd className="break-all font-mono text-[var(--text-primary)]">{hostKeyRequest?.fingerprint}</dd>
          </div>
          {hostKeyRequest?.expectedFingerprint && (
            <div>
              <dt className="text-[var(--text-tertiary)]">{t('webssh.fingerprint.trusted_fingerprint', { fingerprint: '' })}</dt>
              <dd className="break-all font-mono text-[var(--text-danger)]">{hostKeyRequest.expectedFingerprint}</dd>
            </div>
          )}
        </dl>
      </Modal>
      <Modal
        open={pendingDanger !== null}
        onClose={() => {
          setPendingDanger(null)
          apiRef.current?.focus()
        }}
        title={t('webssh.ai.risk.confirm_title')}
        description={t('webssh.ai.risk.confirm_description')}
        width={540}
        footer={
          <>
            <Button
              variant="ghost"
              data-autofocus
              onClick={() => {
                setPendingDanger(null)
                apiRef.current?.focus()
              }}
            >
              {t('webssh.ai.risk.cancel')}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                if (pendingDanger) connection.send(pendingDanger.sendOnConfirm)
                setPendingDanger(null)
                setRiskNotice({ level: 'safe', matches: [] })
                apiRef.current?.focus()
              }}
            >
              {t('webssh.ai.risk.confirm_run')}
            </Button>
          </>
        }
      >
        <div className="space-y-2">
          <pre className="whitespace-pre-wrap break-all rounded-[var(--r-sm)] bg-[var(--bg-inset)] p-2 font-mono text-[length:var(--text-12)] text-[var(--text-primary)]">{pendingDanger?.command}</pre>
          {pendingDanger && pendingDanger.matches.length > 0 && (
            <ul className="list-inside list-disc space-y-0.5 text-[length:var(--text-12)] text-[var(--text-danger)]">
              {pendingDanger.matches.map((match) => <li key={match.ruleId}>{t(match.messageKey)}</li>)}
            </ul>
          )}
        </div>
      </Modal>
    </div>
  )
}
