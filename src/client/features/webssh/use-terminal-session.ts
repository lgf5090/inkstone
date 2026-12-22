/**
 * Connects, hears drops, and runs the retry ladder. It owns no terminal and writes nothing except
 * the short ANSI status notes it puts in the scrollback, so the transport and the xterm surface stay
 * independent of each other.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { MAX_RECONNECT_ATTEMPTS, nextRetryDecision } from './session-retry'
import { appendPendingInput } from './transport/pending-input'
import type { TerminalTransport, TerminalTransportFactory, TerminalAuthChallenge, TerminalHostKeyRequest } from './transport/types'

export type TerminalSessionPhase = 'connecting' | 'open' | 'reconnecting' | 'closed' | 'failed'

export interface TerminalSessionView {
  phase: TerminalSessionPhase
  attempt: number
  error: string | null
  manual: boolean
}

export interface TerminalSessionController extends TerminalSessionView {
  cols: number
  rows: number
  send: (data: string) => void
  resize: (cols: number, rows: number) => void
  reconnectNow: () => void
  disconnect: () => void
  simulateDrop: () => void
}

export interface UseTerminalSessionOptions {
  createTransport: TerminalTransportFactory
  initialCols: number
  initialRows: number
  onOutput: (data: string, ack: () => void) => void
  onSessionId?: (sessionId: string) => void
  onHostKey?: (request: TerminalHostKeyRequest) => Promise<boolean> | boolean
  onAuthChallenge?: (challenge: TerminalAuthChallenge) => Promise<string[]> | string[]
}

const RETRY_NOTE = (attempt: number, reason?: string) =>
  `\r\n\x1b[33m[inkstone] Connection lost${reason ? ` (${reason})` : ''}. ` +
  `Reconnecting (attempt ${attempt}/${MAX_RECONNECT_ATTEMPTS})…\x1b[0m\r\n`

const RECONNECTED_NOTE = '\r\n\x1b[32m[inkstone] Reconnected (session preserved).\x1b[0m\r\n'

const RECONNECTED_NEW_SESSION_NOTE = '\r\n\x1b[33m[inkstone] Reconnected with a new session.\x1b[0m\r\n'

const INPUT_OVERFLOW_NOTE = '\r\n\x1b[33m[inkstone] Reconnect input buffer is full; extra keystrokes were dropped.\x1b[0m\r\n'

const FAILED_NOTE = '\r\n\x1b[31m[inkstone] Connection failed after the final retry.\x1b[0m\r\n'

const VIEW_INITIAL: TerminalSessionView = { phase: 'connecting', attempt: 0, error: null, manual: false }

export function useTerminalSession(options: UseTerminalSessionOptions): TerminalSessionController {
  const optionsRef = useRef(options)
  optionsRef.current = options

  const [view, setView] = useState<TerminalSessionView>(VIEW_INITIAL)
  const [dimensions, setDimensions] = useState({ cols: options.initialCols, rows: options.initialRows })

  const transportRef = useRef<TerminalTransport | null>(null)
  const generationRef = useRef(0)
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const sessionIdRef = useRef<string | null>(null)
  const regionRetryUsedRef = useRef(false)
  const attemptRef = useRef(0)
  const pendingInputRef = useRef('')
  const inputOverflowNotifiedRef = useRef(false)
  const phaseRef = useRef<TerminalSessionPhase>('connecting')
  const viewRef = useRef(view)
  viewRef.current = view
  const dimensionsRef = useRef(dimensions)
  dimensionsRef.current = dimensions

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current)
      retryTimerRef.current = null
    }
  }, [])

  const clearPendingInput = useCallback(() => {
    pendingInputRef.current = ''
    inputOverflowNotifiedRef.current = false
  }, [])

  const connect = useCallback((attempt: number) => {
    const generation = ++generationRef.current
    attemptRef.current = attempt
    transportRef.current?.dispose()
    const size = dimensionsRef.current
    const transport = optionsRef.current.createTransport({
      onPhase: (event) => {
        if (generation !== generationRef.current) return
        if (event.phase === 'open') {
          attemptRef.current = 0
          phaseRef.current = 'open'
          setView({ phase: 'open', attempt: 0, error: null, manual: false })
          transport.resize(dimensionsRef.current.cols, dimensionsRef.current.rows)
          if (attempt > 0) {
            optionsRef.current.onOutput(event.resumed ? RECONNECTED_NOTE : RECONNECTED_NEW_SESSION_NOTE, () => {})
          }
          const queued = pendingInputRef.current
          clearPendingInput()
          if (queued) transport.send(queued)
          return
        }
        if (event.phase === 'error') {
          scheduleFailure(event.message ?? event.reason ?? 'transport error', event.terminal, 'failed')
          return
        }
        if (event.phase === 'closed') {
          // `close()` is deliberate and already reflected in state; anything else is a drop.
          if (viewRef.current.manual) return
          if (event.terminal) {
            scheduleFailure(event.message ?? event.reason, true, 'closed')
            return
          }
          scheduleFailure(event.message ?? event.reason)
        }
      },
      onOutput: (data, ack) => {
        if (generation !== generationRef.current) return
        optionsRef.current.onOutput(data, ack)
      },
      onSession: (sessionId) => {
        if (generation !== generationRef.current) return
        sessionIdRef.current = sessionId
        optionsRef.current.onSessionId?.(sessionId)
      },
      onHostKey: (request) => optionsRef.current.onHostKey?.(request) ?? false,
      onAuthChallenge: (challenge) => optionsRef.current.onAuthChallenge?.(challenge) ?? [],
      onRegionRetry: () => {
        regionRetryUsedRef.current = true
      },
    }, {
      ...(attempt > 0 && sessionIdRef.current ? { resumeSessionId: sessionIdRef.current } : {}),
      regionRetryUsed: regionRetryUsedRef.current,
    })
    transportRef.current = transport
    phaseRef.current = attempt > 0 ? 'reconnecting' : 'connecting'
    setView({ phase: phaseRef.current, attempt, error: null, manual: false })
    transport.connect(size)

    function scheduleFailure(reason: string | undefined, terminal = false, phase: 'failed' | 'closed' = 'failed'): void {
      if (terminal) {
        clearRetryTimer()
        const current = transportRef.current
        transportRef.current = null
        current?.dispose()
        sessionIdRef.current = null
        regionRetryUsedRef.current = false
        clearPendingInput()
        phaseRef.current = phase
        setView({ phase, attempt: 0, error: reason ?? null, manual: false })
        if (phase === 'failed') optionsRef.current.onOutput(FAILED_NOTE, () => {})
        return
      }
      if (retryTimerRef.current !== null) return
      const current = transportRef.current
      transportRef.current = null
      current?.dispose()
      const decision = nextRetryDecision(attemptRef.current + 1)
      if (decision.action === 'exhausted') {
        sessionIdRef.current = null
        regionRetryUsedRef.current = false
        clearPendingInput()
        phaseRef.current = 'failed'
        setView({ phase: 'failed', attempt: MAX_RECONNECT_ATTEMPTS, error: reason ?? null, manual: false })
        optionsRef.current.onOutput(FAILED_NOTE, () => {})
        return
      }
      attemptRef.current = decision.attempt
      phaseRef.current = 'reconnecting'
      setView({ phase: 'reconnecting', attempt: decision.attempt, error: reason ?? null, manual: false })
      optionsRef.current.onOutput(RETRY_NOTE(decision.attempt, reason), () => {})
      retryTimerRef.current = setTimeout(() => {
        retryTimerRef.current = null
        connect(decision.attempt)
      }, decision.delayMs)
    }
  }, [clearPendingInput, clearRetryTimer])

  useEffect(() => {
    connect(0)
    return () => {
      generationRef.current += 1
      clearRetryTimer()
      const transport = transportRef.current
      transportRef.current = null
      transport?.close()
      transport?.dispose()
      clearPendingInput()
    }
  }, [clearPendingInput, clearRetryTimer, connect])

  const send = useCallback((data: string) => {
    const phase = phaseRef.current
    if (phase === 'open') {
      transportRef.current?.send(data)
      return
    }
    if (phase !== 'connecting' && phase !== 'reconnecting') return
    const next = appendPendingInput(pendingInputRef.current, data)
    pendingInputRef.current = next.pending
    if (next.overflow && !inputOverflowNotifiedRef.current) {
      inputOverflowNotifiedRef.current = true
      optionsRef.current.onOutput(INPUT_OVERFLOW_NOTE, () => {})
    }
  }, [])

  const resize = useCallback((cols: number, rows: number) => {
    setDimensions((current) => (current.cols === cols && current.rows === rows ? current : { cols, rows }))
    dimensionsRef.current = { cols, rows }
    transportRef.current?.resize(cols, rows)
  }, [])

  const reconnectNow = useCallback(() => {
    const phase = viewRef.current.phase
    if (phase === 'open' || phase === 'connecting') return
    clearRetryTimer()
    let nextAttempt = Math.min(attemptRef.current + 1, MAX_RECONNECT_ATTEMPTS)
    if (phase === 'failed' || phase === 'closed') {
      nextAttempt = 1
      sessionIdRef.current = null
      regionRetryUsedRef.current = false
      clearPendingInput()
    }
    connect(nextAttempt)
  }, [clearPendingInput, clearRetryTimer, connect])

  const disconnect = useCallback(() => {
    clearRetryTimer()
    generationRef.current += 1
    sessionIdRef.current = null
    regionRetryUsedRef.current = false
    clearPendingInput()
    const transport = transportRef.current
    transportRef.current = null
    transport?.close()
    transport?.dispose()
    phaseRef.current = 'closed'
    setView({ phase: 'closed', attempt: 0, error: null, manual: true })
  }, [clearPendingInput, clearRetryTimer])

  const simulateDrop = useCallback(() => {
    transportRef.current?.simulateDrop?.()
  }, [])

  return {
    ...view,
    cols: dimensions.cols,
    rows: dimensions.rows,
    send,
    resize,
    reconnectNow,
    disconnect,
    simulateDrop,
  }
}
