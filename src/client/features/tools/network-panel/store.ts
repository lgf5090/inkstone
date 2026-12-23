/**
 * The network panel's page state: the saved settings, the address list and the running test.
 *
 * The engine lives outside React on purpose. The sidebar opens four screens over one panel, and a
 * measurement that stopped every time the reader looked at the history would be the reference project's
 * one behaviour this port does not need; leaving the panel is handled by the background setting instead.
 */
import { create } from 'zustand'
import {
  BUILTIN_NODE_ID,
  DEFAULT_NETWORK_PANEL_SETTINGS,
  DOWNLOAD_PATH,
  NETWORK_PANEL_LIMITS,
  UPLOAD_PATH,
  type NetworkPanelNode,
  type NetworkPanelRunInput,
  type NetworkPanelSettings,
  type SpeedSeriesPoint,
  type StopReason,
  type TransferDirection,
} from '@shared/tools/network-panel/types'
import type { SettingsPatch } from '@shared/tools/network-panel/schemas'
import {
  formatBytes,
  formatSpeed,
  nodeLabelFromUrl,
  parseNodeUrl,
} from '@shared/tools/network-panel/engine'
import { qualityScore, summarizeRtt } from '@shared/tools/network-panel/metrics'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { networkPanelApi, probeAddress, samplePings } from './api'
import { createSpeedEngine, type SpeedEngineError } from './speed-engine'

export type NetworkPanelView = 'speed' | 'info' | 'history' | 'settings'

export interface NetworkPanelRuntime {
  running: boolean
  direction: TransferDirection
  bytesUsed: number
  speedBps: number
  elapsedMs: number
  series: SpeedSeriesPoint[]
  stopReason: StopReason | null
  error: SpeedEngineError | null
  activeLabel: string | null
  activeUrl: string | null
  activeNodeId: string | null
  latencyMs: number | null
  jitterMs: number | null
  loadedLatencyMs: number | null
  failureRate: number
  qualityScore: number | null
}

export interface PasteImportResult {
  status: 'added' | 'selected' | 'unreachable' | 'failed'
  label: string
}

const EMPTY_RUNTIME: NetworkPanelRuntime = {
  running: false,
  direction: 'download',
  bytesUsed: 0,
  speedBps: 0,
  elapsedMs: 0,
  series: [],
  stopReason: null,
  error: null,
  activeLabel: null,
  activeUrl: null,
  activeNodeId: null,
  latencyMs: null,
  jitterMs: null,
  loadedLatencyMs: null,
  failureRate: 0,
  qualityScore: null,
}

const BASELINE_PING_SAMPLES = 5
const LOADED_LATENCY_INTERVAL_MS = 3_000
const SAVE_DEBOUNCE_MS = 400

export interface NetworkPanelState {
  settings: NetworkPanelSettings
  nodes: NetworkPanelNode[]
  loaded: boolean
  loading: boolean
  loadError: boolean
  saveError: boolean
  saving: boolean
  runtime: NetworkPanelRuntime
  load: () => Promise<void>
  updateSettings: (patch: SettingsPatch) => void
  flushSettings: () => Promise<void>
  resetSettings: () => Promise<void>
  addNode: (label: string, url: string) => Promise<NetworkPanelNode | null>
  removeNode: (id: string) => Promise<boolean>
  importPastedUrl: (text: string) => Promise<PasteImportResult | null>
  selectNode: (id: string) => void
  setThreads: (threads: number) => void
  start: () => void
  stop: (reason?: StopReason) => void
  handleBackgroundPolicy: (hidden: boolean) => void
  enterPanel: () => void
  leavePanel: () => void
  clearError: () => void
}

let engine: ReturnType<typeof createSpeedEngine> | null = null
let titleBeforeRun: string | null = null
let panelMounted = false
let loadInFlight = false
let runSeq = 0
let latencyTimer = 0
let saveTimer = 0
let savePending: SettingsPatch = {}
let saveFailed: SettingsPatch = {}
let saveInFlight: Promise<void> | null = null

const hasKeys = (value: SettingsPatch): boolean => Object.keys(value).length > 0

export const useNetworkPanelStore = create<NetworkPanelState>((set, get) => {
  /**
   * The tab title while the reader is in another tab or has left the panel, the reference panel's own
   * signal. A running test borrows the title for its two numbers; a stopped one says why it stopped.
   * While the panel is visible the host application keeps its title.
   */
  const applyTitle = () => {
    if (typeof document === 'undefined') return
    const { runtime, settings } = get()
    const away = document.hidden || !panelMounted
    const hasOutcome = runtime.running || runtime.stopReason !== null
    if (settings.background && away && hasOutcome) {
      titleBeforeRun ??= document.title
      document.title = runtime.running
        ? `${formatBytes(runtime.bytesUsed)} · ${formatSpeed(runtime.speedBps)}`
        : runtime.stopReason === 'data_cap' || runtime.stopReason === 'duration'
          ? t('tools.network_panel.title.completed')
          : t('tools.network_panel.title.paused')
      return
    }
    if (titleBeforeRun !== null) {
      document.title = titleBeforeRun
      titleBeforeRun = null
    }
  }

  const flush = (): Promise<void> => {
    if (typeof window !== 'undefined') window.clearTimeout(saveTimer)
    if (saveInFlight) {
      return saveInFlight.then(() => (hasKeys(savePending) ? flush() : Promise.resolve()))
    }
    const patch: SettingsPatch = { ...saveFailed, ...savePending }
    savePending = {}
    saveFailed = {}
    if (!hasKeys(patch)) {
      if (get().saveError) set({ saveError: false })
      return Promise.resolve()
    }
    set({ saving: true })
    const task = (async () => {
      try {
        const saved = await networkPanelApi.saveSettings(patch)
        // Changes typed while the request was in flight stay optimistic until their own save lands.
        set({
          settings: { ...saved, ...savePending },
          saveError: false,
        })
      } catch {
        saveFailed = { ...patch, ...saveFailed }
        set({ saveError: true })
        useUi.getState().toast({ title: t('tools.network_panel.settings.save_failed'), tone: 'danger' })
      } finally {
        saveInFlight = null
        set({ saving: false })
      }
    })()
    saveInFlight = task
    return task.then(() => (hasKeys(savePending) ? flush() : Promise.resolve()))
  }

  const queueSave = (patch: SettingsPatch) => {
    savePending = { ...savePending, ...patch }
    window.clearTimeout(saveTimer)
    saveTimer = window.setTimeout(() => {
      void flush()
    }, SAVE_DEBOUNCE_MS)
  }

  const resolveNode = (settings: NetworkPanelSettings, nodes: NetworkPanelNode[]) => {
    if (settings.nodeId !== BUILTIN_NODE_ID) {
      const saved = nodes.find((node) => node.id === settings.nodeId)
      if (saved) return { label: saved.label, url: saved.url, id: saved.id }
    }
    return {
      label: t('tools.network_panel.node.builtin'),
      url: DOWNLOAD_PATH,
      id: BUILTIN_NODE_ID,
    }
  }

  const recordRun = async (input: NetworkPanelRunInput) => {
    try {
      await networkPanelApi.recordRun(input)
    } catch {
      useUi.getState().toast({ title: t('tools.network_panel.history.save_failed'), tone: 'danger' })
    }
  }

  const start = () => {
    const state = get()
    if (state.runtime.running) return
    const direction = state.settings.direction
    const resolved = direction === 'upload'
      ? { id: BUILTIN_NODE_ID, label: t('tools.network_panel.node.builtin'), url: UPLOAD_PATH }
      : resolveNode(state.settings, state.nodes)
    const node = { id: resolved.id, label: resolved.label, url: resolved.url }
    const runId = ++runSeq
    const durationSec = state.settings.durationSec
    const maxDurationMs = durationSec > 0 ? durationSec * 1000 : 0
    const failedHistory = state.settings.saveHistory
    const chunk = NETWORK_PANEL_LIMITS.downloadBytesPreferred

    const applyLatency = (summary: ReturnType<typeof summarizeRtt>) => {
      if (!summary || runId !== runSeq) return
      const latencyMs = Math.round(summary.median)
      const jitterMs = Math.round(summary.jitter * 10) / 10
      set((current) => ({
        runtime: {
          ...current.runtime,
          latencyMs,
          jitterMs,
        },
      }))
      const current = get()
      if (!current.runtime.running && current.runtime.stopReason) {
        const score = qualityScore({
          downloadBps: current.runtime.direction === 'download' ? current.runtime.speedBps : 0,
          uploadBps: current.runtime.direction === 'upload' ? current.runtime.speedBps : 0,
          latencyMs: current.runtime.loadedLatencyMs ?? latencyMs,
          jitterMs,
        })
        set((latest) => ({ runtime: { ...latest.runtime, qualityScore: score } }))
      }
    }

    void samplePings(BASELINE_PING_SAMPLES)
      .then((samples) => applyLatency(summarizeRtt(samples)))
      .catch(() => {
        // A deployment may not answer /ping from this browser; the speed reading still stands without
        // latency samples, and the quality score leaves the missing weight out.
      })

    window.clearInterval(latencyTimer)
    latencyTimer = window.setInterval(() => {
      void networkPanelApi.ping()
        .then((ms) => {
          if (runId !== runSeq || !get().runtime.running) return
          set((current) => ({ runtime: { ...current.runtime, loadedLatencyMs: ms } }))
        })
        .catch(() => {
          // Loaded latency is best-effort while the link is saturated; a failed probe leaves the last sample.
        })
    }, LOADED_LATENCY_INTERVAL_MS)

    const currentEngine = createSpeedEngine({
      buildUrl: (thread, nonce) => {
        if (node.url === DOWNLOAD_PATH) {
          return `${DOWNLOAD_PATH}?bytes=${chunk}&_np=${nonce}-${thread}`
        }
        const url = new URL(node.url, location.origin)
        url.searchParams.set('_np', `${nonce}-${thread}`)
        return url.toString()
      },
      buildUploadUrl: (thread, nonce) => `${UPLOAD_PATH}?_np=${nonce}-${thread}`,
      onProgress: (bytesUsed, elapsedMs) => {
        set((current) => ({ runtime: { ...current.runtime, bytesUsed, elapsedMs } }))
        applyTitle()
      },
      onSample: (sample) => {
        set((current) => ({
          runtime: {
            ...current.runtime,
            bytesUsed: sample.bytesUsed,
            elapsedMs: sample.elapsedMs,
            speedBps: sample.speedBps,
            series: sample.series,
            failureRate: sample.failureRate,
          },
        }))
        applyTitle()
      },
      onError: (error) => {
        set((current) => ({ runtime: { ...current.runtime, error } }))
      },
      onStop: (outcome, reason) => {
        if (engine !== currentEngine) return
        engine = null
        window.clearInterval(latencyTimer)
        latencyTimer = 0
        const snapshot = get()
        const latencyMs = snapshot.runtime.latencyMs
        const jitterMs = snapshot.runtime.jitterMs
        const loadedLatencyMs = snapshot.runtime.loadedLatencyMs
        const score = qualityScore({
          downloadBps: direction === 'download' ? outcome.avgSpeedBps : 0,
          uploadBps: direction === 'upload' ? outcome.avgSpeedBps : 0,
          latencyMs: loadedLatencyMs ?? latencyMs,
          jitterMs,
        })
        set((current) => ({
          runtime: {
            ...current.runtime,
            running: false,
            bytesUsed: outcome.bytesUsed,
            elapsedMs: outcome.durationMs,
            speedBps: outcome.avgSpeedBps,
            stopReason: reason,
            failureRate: outcome.requests > 0 ? outcome.failedRequests / outcome.requests : 0,
            qualityScore: score,
          },
        }))
        applyTitle()
        // A failed run that never received a byte is still a real outcome; it belongs in the ledger with
        // its true status and zero bytes rather than disappearing into a toast.
        const worthRecording = outcome.bytesUsed > 0 || reason === 'failed'
        if (failedHistory && worthRecording && outcome.durationMs >= 500) {
          void recordRun({
            node_label: node.label.slice(0, NETWORK_PANEL_LIMITS.maxLabel),
            node_url: node.url.slice(0, NETWORK_PANEL_LIMITS.maxUrl),
            bytes_used: Math.round(outcome.bytesUsed),
            avg_speed_bps: Math.round(outcome.avgSpeedBps),
            duration_ms: Math.round(outcome.durationMs),
            threads: Math.max(1, Math.min(NETWORK_PANEL_LIMITS.maxThreads, Math.floor(outcome.threads))),
            stop_reason: reason,
            direction,
            latency_ms: latencyMs ?? 0,
            jitter_ms: jitterMs ?? 0,
            loaded_latency_ms: loadedLatencyMs ?? 0,
            quality_score: score,
          })
        }
      },
    })
    engine = currentEngine
    set({
      runtime: {
        ...EMPTY_RUNTIME,
        running: true,
        direction,
        activeLabel: node.label,
        activeUrl: node.url,
        activeNodeId: node.id,
      },
    })
    currentEngine.start({
      threads: state.settings.threads,
      maxBytes: state.settings.maxDataBytes,
      maxSpeedBps: state.settings.maxSpeedBps,
      maxDurationMs,
      direction,
    })
  }

  return {
    settings: DEFAULT_NETWORK_PANEL_SETTINGS,
    nodes: [],
    loaded: false,
    loading: false,
    loadError: false,
    saveError: false,
    saving: false,
    runtime: EMPTY_RUNTIME,

    load: async () => {
      if (get().loaded || loadInFlight) return
      loadInFlight = true
      set({ loading: true, loadError: false })
      try {
        const [settings, nodes] = await Promise.all([
          networkPanelApi.getSettings(),
          networkPanelApi.listNodes(),
        ])
        set({ settings, nodes, loaded: true, loading: false, loadError: false })
        if (settings.autoStart) start()
      } catch {
        set({ loading: false, loadError: true })
      } finally {
        loadInFlight = false
      }
    },

    updateSettings: (patch) => {
      set((current) => ({ settings: { ...current.settings, ...patch } }))
      queueSave(patch)
      if (patch.background !== undefined) applyTitle()
    },

    flushSettings: () => flush(),

    resetSettings: async () => {
      window.clearTimeout(saveTimer)
      savePending = {}
      saveFailed = { ...DEFAULT_NETWORK_PANEL_SETTINGS }
      set({ settings: DEFAULT_NETWORK_PANEL_SETTINGS })
      applyTitle()
      await flush()
    },

    addNode: async (label, url) => {
      const parsed = parseNodeUrl(url)
      if (!parsed.ok) return null
      try {
        const node = await networkPanelApi.createNode(label.trim().slice(0, NETWORK_PANEL_LIMITS.maxLabel), parsed.url)
        set((current) => ({
          nodes: [node, ...current.nodes],
          settings: { ...current.settings, nodeId: node.id },
        }))
        queueSave({ nodeId: node.id })
        return node
      } catch {
        useUi.getState().toast({ title: t('tools.network_panel.nodes.add_failed'), tone: 'danger' })
        return null
      }
    },

    removeNode: async (id) => {
      if (get().runtime.running && get().runtime.activeNodeId === id) return false
      const wasSelected = get().settings.nodeId === id
      try {
        await networkPanelApi.deleteNode(id)
      } catch {
        useUi.getState().toast({ title: t('tools.network_panel.nodes.remove_failed'), tone: 'danger' })
        return false
      }
      set((current) => ({
        nodes: current.nodes.filter((node) => node.id !== id),
        settings: wasSelected ? { ...current.settings, nodeId: BUILTIN_NODE_ID } : current.settings,
      }))
      if (wasSelected) queueSave({ nodeId: BUILTIN_NODE_ID })
      return true
    },

    importPastedUrl: async (text) => {
      const parsed = parseNodeUrl(text)
      if (!parsed.ok) return null
      const existing = get().nodes.find((node) => node.url === parsed.url)
      if (existing) {
        get().selectNode(existing.id)
        return { status: 'selected', label: existing.label }
      }
      const label = nodeLabelFromUrl(parsed.url).slice(0, NETWORK_PANEL_LIMITS.maxLabel)
      // The reference checked a pasted address before using it; saving a dead address would only move
      // the failure to the next Start.
      const reachable = await probeAddress(parsed.url)
      if (!reachable) return { status: 'unreachable', label }
      const node = await get().addNode(label, parsed.url)
      return node ? { status: 'added', label } : { status: 'failed', label }
    },

    selectNode: (id) => {
      set((current) => ({ settings: { ...current.settings, nodeId: id } }))
      queueSave({ nodeId: id })
    },

    setThreads: (threads) => {
      const clamped = Math.max(
        NETWORK_PANEL_LIMITS.minThreads,
        Math.min(NETWORK_PANEL_LIMITS.maxThreads, Math.floor(threads)),
      )
      set((current) => ({ settings: { ...current.settings, threads: clamped } }))
      queueSave({ threads: clamped })
      engine?.updateThreads(clamped)
    },

    start,

    stop: (reason = 'manual') => {
      const hadEngine = Boolean(engine)
      engine?.stop(reason)
      if (!hadEngine) {
        set((current) => ({ runtime: { ...current.runtime, running: false } }))
        applyTitle()
      }
    },

    handleBackgroundPolicy: (hidden) => {
      const state = get()
      if (hidden && state.runtime.running && !state.settings.background) {
        state.stop('hidden')
      }
      applyTitle()
    },

    enterPanel: () => {
      panelMounted = true
      applyTitle()
    },

    leavePanel: () => {
      panelMounted = false
      const state = get()
      if (state.runtime.running && !state.settings.background) state.stop('hidden')
      applyTitle()
    },

    clearError: () => {
      set((current) => ({ runtime: { ...current.runtime, error: null } }))
    },
  }
})

/** Test seam: resets the module-level queues between store tests. */
export function resetNetworkPanelRuntimeForTests(): void {
  if (typeof window !== 'undefined') {
    window.clearTimeout(saveTimer)
    window.clearInterval(latencyTimer)
  }
  engine = null
  titleBeforeRun = null
  panelMounted = false
  loadInFlight = false
  runSeq = 0
  latencyTimer = 0
  saveTimer = 0
  savePending = {}
  saveFailed = {}
  saveInFlight = null
}