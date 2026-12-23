import { create } from 'zustand'
import { CalculatorEngine } from '@shared/tools/calculator/engine/calc-engine'
import type { CalculatorCommand, CalculatorMode, CalculatorView, AngleMode } from '@shared/tools/calculator/contract'
import { DEFAULT_CALCULATOR_SETTINGS, GRAPH_DEFAULT_VIEWPORT, MAX_EQUATIONS } from '@shared/tools/calculator/contract'
import type {
  CalculatorDisplayState,
  CalculatorSettings,
  CurrencyRates,
  EngineSnapshot,
  GraphEquation,
  GraphSession,
  HistoryEntry,
  MemoryEntry,
  UnitPreference,
} from '@shared/tools/calculator/types'
import { defaultUnitPreferences } from '@shared/tools/calculator/converters/unit-converter'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { calculatorApi } from './api'
import { calculatorSnapshotStorageKey, removeLegacyCalculatorSnapshot } from './lib/local-cache'

let engine: CalculatorEngine | null = null
let lastSyncedHistoryId: string | null = null
let pendingHistoryQueue: HistoryEntry[] = []
let historySyncInFlight = false
const timers = new Map<string, number>()
const pendingJobs = new Map<string, (keepalive: boolean) => Promise<void>>()
let settingsUpdateQueue: Promise<void> = Promise.resolve()

type SyncJob = (keepalive: boolean) => Promise<void>

const SETTINGS_KEYS = [
  'defaultView',
  'angleMode',
  'graphTheme',
  'graphTrigMode',
  'graphLineWidth',
  'graphXMin',
  'graphXMax',
  'graphYMin',
  'graphYMax',
  'updatedAt',
] as const satisfies readonly (keyof CalculatorSettings)[]

function acceptSavedSettings(
  current: CalculatorSettings,
  partial: Partial<CalculatorSettings>,
  saved: CalculatorSettings,
): CalculatorSettings {
  let next = current
  for (const key of SETTINGS_KEYS) {
    if (Object.hasOwn(partial, key) && Object.is(current[key], partial[key])) {
      next = { ...next, [key]: saved[key] }
    }
  }
  return next
}

function rollbackSettings(
  current: CalculatorSettings,
  previous: CalculatorSettings,
  partial: Partial<CalculatorSettings>,
): CalculatorSettings {
  let next = current
  for (const key of SETTINGS_KEYS) {
    if (Object.hasOwn(partial, key) && Object.is(current[key], partial[key])) {
      next = { ...next, [key]: previous[key] }
    }
  }
  return next
}

function schedule(key: string, delay: number, job: SyncJob): void {
  pendingJobs.set(key, job)
  const existing = timers.get(key)
  if (existing) window.clearTimeout(existing)
  timers.set(key, window.setTimeout(() => {
    timers.delete(key)
    if (pendingJobs.get(key) === job) pendingJobs.delete(key)
    void job(false)
  }, delay))
}

async function flushPendingJobs(keepalive: boolean): Promise<void> {
  for (const timer of timers.values()) window.clearTimeout(timer)
  timers.clear()
  const jobs = [...pendingJobs.values()]
  pendingJobs.clear()
  await Promise.allSettled(jobs.map((job) => job(keepalive)))
}

function toastFailure(message: string): void {
  useUi.getState().toast({ title: message, tone: 'danger' })
}

function logSyncFailure(scope: string, error: unknown, notify: boolean): void {
  const message = t('tools.calculator.sync_failed')
  useCalculatorStore.setState({ syncError: message })
  if (notify) toastFailure(message)
  console.warn(`[inkstone] Calculator ${scope} failed:`, error instanceof Error ? error.message : error)
}

function clearSyncError(): void {
  useCalculatorStore.setState({ syncError: null })
}

function initialDisplay(): CalculatorDisplayState {
  const created = new CalculatorEngine()
  engine = created
  return created.getState()
}

function newEquation(index: number): GraphEquation {
  return {
    id: `eq_${Date.now().toString(36)}_${index}`,
    expression: '',
    colorIndex: index % 14,
    lineStyle: 'solid',
    isEnabled: true,
  }
}

function normalizeGraph(session: GraphSession | null): GraphSession {
  if (!session) return { equations: [newEquation(0)], variables: [], viewport: { ...GRAPH_DEFAULT_VIEWPORT } }
  const equations = session.equations.length > 0 ? session.equations.slice(0, MAX_EQUATIONS) : [newEquation(0)]
  return { equations, variables: session.variables ?? [], viewport: session.viewport ?? { ...GRAPH_DEFAULT_VIEWPORT } }
}

function writeLocalSnapshot(): void {
  if (!engine) return
  try {
    window.localStorage.setItem(calculatorSnapshotStorageKey(), JSON.stringify(engine.snapshot()))
  } catch (error) {
    console.warn('[inkstone] Calculator local snapshot failed:', error instanceof Error ? error.message : error)
  }
}

export interface CalculatorClientState {
  ready: boolean
  syncing: boolean
  syncError: string | null
  graphSyncBlocked: boolean
  display: CalculatorDisplayState
  settings: CalculatorSettings
  graph: GraphSession
  unitPreferences: UnitPreference[]
  currencyRates: CurrencyRates | null
  currencyRatesLoading: boolean
  currencyRatesError: boolean
  historyOpen: boolean
  memoryOpen: boolean
  shift: boolean
  hyp: boolean
  boot: () => Promise<void>
  retrySync: () => Promise<void>
  setView: (view: CalculatorView) => void
  setMode: (mode: CalculatorMode) => void
  send: (command: CalculatorCommand) => void
  setAngleMode: (mode: AngleMode) => void
  toggleShift: () => void
  toggleHyp: () => void
  toggleHistory: (open?: boolean) => void
  toggleMemory: (open?: boolean) => void
  remember: () => void
  recallMemory: (index: number) => void
  addMemory: (index: number) => void
  subtractMemory: (index: number) => void
  clearMemory: (index?: number) => void
  clearHistory: (mode?: 'standard' | 'scientific') => Promise<void>
  deleteHistory: (id: string) => Promise<void>
  recallHistory: (index: number) => void
  updateSettings: (partial: Partial<CalculatorSettings>) => Promise<void>
  updateGraph: (patch: Partial<GraphSession>) => void
  addEquation: () => void
  updateEquation: (id: string, patch: Partial<GraphEquation>) => void
  removeEquation: (id: string) => void
  setUnitPreferences: (prefs: UnitPreference[]) => void
  fetchCurrencyRates: (force?: boolean) => Promise<void>
  flush: () => void
}

export const useCalculatorStore = create<CalculatorClientState>((set, get) => {
  const drainHistoryQueue = async (keepalive: boolean): Promise<void> => {
    if (historySyncInFlight) return
    historySyncInFlight = true
    try {
      while (pendingHistoryQueue.length > 0) {
        const entry = pendingHistoryQueue[0]
        try {
          await calculatorApi.appendHistory(entry, keepalive)
          pendingHistoryQueue.shift()
          lastSyncedHistoryId = entry.id
          clearSyncError()
        } catch (error) {
          logSyncFailure('history sync', error, true)
          break
        }
      }
    } finally {
      historySyncInFlight = false
      if (pendingHistoryQueue.length === 0) pendingJobs.delete('history')
    }
  }

  const enqueueHistory = (entry: HistoryEntry): void => {
    if (pendingHistoryQueue.some((queued) => queued.id === entry.id)) return
    pendingHistoryQueue.push(entry)
    pendingJobs.set('history', drainHistoryQueue)
    void drainHistoryQueue(false)
  }

  const refresh = () => {
    if (!engine) return
    set({ display: engine.getState() })
    const newest = engine.getHistory()[0]
    if (newest && newest.id !== lastSyncedHistoryId && !pendingHistoryQueue.some((entry) => entry.id === newest.id)) {
      lastSyncedHistoryId = newest.id
      enqueueHistory(newest)
    }
    schedule('snapshot', 250, async () => {
      writeLocalSnapshot()
    })
  }

  const persistMemory = () => {
    if (!engine) return
    schedule('memory', 350, async (keepalive) => {
      if (!engine) return
      try {
        await calculatorApi.replaceMemory(engine.snapshot().memory, keepalive)
      } catch (error) {
        logSyncFailure('memory sync', error, !keepalive)
      }
    })
  }

  return {
    ready: false,
    syncing: false,
    syncError: null,
    graphSyncBlocked: false,
    display: initialDisplay(),
    settings: { ...DEFAULT_CALCULATOR_SETTINGS },
    graph: normalizeGraph(null),
    unitPreferences: defaultUnitPreferences(),
    currencyRates: null,
    currencyRatesLoading: false,
    currencyRatesError: false,
    historyOpen: false,
    memoryOpen: false,
    shift: false,
    hyp: false,

    boot: async () => {
      if (!engine) engine = new CalculatorEngine()
      let snapshot: EngineSnapshot | null = null
      try {
        const raw = window.localStorage.getItem(calculatorSnapshotStorageKey())
        if (raw) snapshot = JSON.parse(raw) as EngineSnapshot
      } catch (error) {
        console.warn('[inkstone] Calculator snapshot could not be restored:', error instanceof Error ? error.message : error)
      }
      removeLegacyCalculatorSnapshot()
      if (snapshot) {
        try {
          engine.restore(snapshot)
          lastSyncedHistoryId = snapshot.history[0]?.id ?? null
          set({ display: engine.getState() })
        } catch (error) {
          console.warn('[inkstone] Calculator snapshot was invalid:', error instanceof Error ? error.message : error)
          snapshot = null
        }
      }
      set({ syncing: true })
      const results = await Promise.allSettled([
        calculatorApi.getSettings(),
        calculatorApi.listHistory(),
        calculatorApi.listMemory(),
        calculatorApi.getGraph(),
        calculatorApi.listUnitPreferences(),
      ])
      const failed = results.some((result) => result.status === 'rejected')
      for (const result of results) {
        if (result.status === 'rejected') {
          console.warn('[inkstone] Calculator boot sync partially failed:', result.reason instanceof Error ? result.reason.message : result.reason)
        }
      }
      const [settingsResult, historyResult, memoryResult, graphResult, prefsResult] = results
      const settings = settingsResult.status === 'fulfilled' ? settingsResult.value : get().settings
      const history = historyResult.status === 'fulfilled' ? historyResult.value : engine.getHistory()
      const memory = memoryResult.status === 'fulfilled' ? memoryResult.value : engine.snapshot().memory
      const graphFetched = graphResult.status === 'fulfilled'
      const graph = graphFetched ? normalizeGraph(graphResult.value) : get().graph
      const prefs = prefsResult.status === 'fulfilled' ? prefsResult.value : get().unitPreferences
      const mode: CalculatorMode = settings.defaultView === 'scientific' || settings.defaultView === 'programmer' ? settings.defaultView : 'standard'
      engine.setAngleMode(settings.angleMode)
      engine.restore({
        version: 1,
        mode,
        history,
        memory,
        displayCommands: snapshot?.displayCommands ?? [],
        radix: snapshot?.radix ?? 10,
        wordSize: snapshot?.wordSize ?? 64,
        angleMode: settings.angleMode,
      })
      lastSyncedHistoryId = history[0]?.id ?? null
      set({
        ready: true,
        syncing: false,
        settings,
        graph,
        graphSyncBlocked: !graphFetched,
        unitPreferences: prefs,
        syncError: failed ? t('tools.calculator.sync_failed') : null,
        display: engine.getState(),
      })
    },

    retrySync: async () => {
      await get().boot()
    },

    setView: (view) => {
      if (!engine) return
      if (view === 'standard' || view === 'scientific' || view === 'programmer') engine.setMode(view)
      set({ display: engine.getState() })
    },

    setMode: (mode) => {
      if (!engine) return
      engine.setMode(mode)
      refresh()
    },

    send: (command) => {
      if (!engine) return
      engine.send(command)
      refresh()
    },

    setAngleMode: (mode) => {
      void get().updateSettings({ angleMode: mode })
    },

    toggleShift: () => set((state) => ({ shift: !state.shift })),
    toggleHyp: () => set((state) => ({ hyp: !state.hyp })),
    toggleHistory: (open) => set((state) => ({ historyOpen: open ?? !state.historyOpen, memoryOpen: false })),
    toggleMemory: (open) => set((state) => ({ memoryOpen: open ?? !state.memoryOpen, historyOpen: false })),

    remember: () => {
      engine?.rememberMemory()
      refresh()
      persistMemory()
    },
    recallMemory: (index) => {
      engine?.recallMemory(index)
      refresh()
    },
    addMemory: (index) => {
      if (!engine) return
      if (engine.snapshot().memory.length === 0) engine.rememberMemory()
      else engine.addMemory(index)
      refresh()
      persistMemory()
    },
    subtractMemory: (index) => {
      if (!engine) return
      if (engine.snapshot().memory.length === 0) engine.rememberMemory()
      else engine.subtractMemory(index)
      refresh()
      persistMemory()
    },
    clearMemory: (index) => {
      engine?.clearMemory(index)
      refresh()
      persistMemory()
    },

    clearHistory: async (mode) => {
      if (!engine) return
      const previous = engine.getHistory()
      engine.clearHistory(mode)
      refresh()
      try {
        await calculatorApi.clearHistory(mode)
        pendingHistoryQueue = pendingHistoryQueue.filter((entry) => entry.mode !== (mode ?? entry.mode))
        clearSyncError()
      } catch (error) {
        engine.replaceHistory(previous)
        refresh()
        logSyncFailure('history clear', error, true)
      }
    },

    deleteHistory: async (id) => {
      if (!engine) return
      const previous = engine.getHistory()
      const existing = previous.find((entry) => entry.id === id)
      if (!existing) return
      engine.removeHistoryEntry(id)
      refresh()
      try {
        await calculatorApi.deleteHistory(id)
        pendingHistoryQueue = pendingHistoryQueue.filter((entry) => entry.id !== id)
        clearSyncError()
      } catch (error) {
        engine.replaceHistory(previous)
        refresh()
        logSyncFailure('history delete', error, true)
      }
    },

    recallHistory: (index) => {
      engine?.recallHistory(index)
      refresh()
    },

    updateSettings: (partial) => {
      const previousSettings = get().settings
      if (partial.angleMode && engine) {
        engine.setAngleMode(partial.angleMode)
        set({ display: engine.getState() })
      }
      set({ settings: { ...get().settings, ...partial } })
      settingsUpdateQueue = settingsUpdateQueue.then(async () => {
        try {
          const saved = await calculatorApi.updateSettings(partial)
          set((state) => ({ settings: acceptSavedSettings(state.settings, partial, saved) }))
          clearSyncError()
        } catch (error) {
          set((state) => ({ settings: rollbackSettings(state.settings, previousSettings, partial) }))
          const restoredAngle = get().settings.angleMode
          if (engine) engine.setAngleMode(restoredAngle)
          if (partial.angleMode) set({ display: engine?.getState() ?? get().display })
          logSyncFailure('settings sync', error, true)
        }
      })
      return settingsUpdateQueue
    },

    updateGraph: (patch) => {
      const graph = { ...get().graph, ...patch }
      set({ graph })
      if (get().graphSyncBlocked) {
        set({ syncError: t('tools.calculator.sync_failed') })
        return
      }
      schedule('graph', 700, async (keepalive) => {
        try {
          await calculatorApi.updateGraph(graph, keepalive)
          clearSyncError()
        } catch (error) {
          logSyncFailure('graph sync', error, !keepalive)
        }
      })
    },

    addEquation: () => {
      const graph = get().graph
      if (graph.equations.length >= MAX_EQUATIONS) return
      const equation = newEquation(graph.equations.length)
      get().updateGraph({ equations: [...graph.equations, equation] })
    },

    updateEquation: (id, patch) => {
      const graph = get().graph
      get().updateGraph({ equations: graph.equations.map((equation) => equation.id === id ? { ...equation, ...patch } : equation) })
    },

    removeEquation: (id) => {
      const graph = get().graph
      const remaining = graph.equations.filter((equation) => equation.id !== id)
      get().updateGraph({ equations: remaining.length ? remaining : [newEquation(0)] })
    },

    fetchCurrencyRates: async (force = false) => {
      if (get().currencyRatesLoading) return
      const existing = get().currencyRates
      const fresh = existing !== null && Date.now() - existing.cachedAt < 24 * 60 * 60 * 1000
      if (!force && fresh) return
      set({ currencyRatesLoading: true, currencyRatesError: false })
      try {
        const rates = await calculatorApi.getCurrencyRates(force)
        set({ currencyRates: rates, currencyRatesLoading: false, currencyRatesError: false })
      } catch (error) {
        console.warn('[inkstone] Currency rates load failed:', error instanceof Error ? error.message : error)
        set((state) => ({
          currencyRatesLoading: false,
          currencyRatesError: true,
          currencyRates: state.currencyRates ? { ...state.currencyRates, stale: true } : null,
        }))
      }
    },

    setUnitPreferences: (prefs) => {
      const current = get().unitPreferences
      const merged = [
        ...current.filter((entry) => !prefs.some((next) => next.categoryId === entry.categoryId)),
        ...prefs,
      ]
      set({ unitPreferences: merged })
      schedule('unit-preferences', 350, async (keepalive) => {
        try {
          await calculatorApi.replaceUnitPreferences(merged, keepalive)
          clearSyncError()
        } catch (error) {
          logSyncFailure('unit preferences sync', error, !keepalive)
        }
      })
    },

    flush: () => {
      writeLocalSnapshot()
      void flushPendingJobs(true)
    },
  }
})

export function getCalculatorEngine(): CalculatorEngine | null {
  return engine
}

export type { HistoryEntry, MemoryEntry }