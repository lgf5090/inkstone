/**
 * The page store: loading, saving with retry, run snapshots, node guards and the tab title policy.
 * The API, engine and UI toast are faked so every branch is deterministic.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_NETWORK_PANEL_SETTINGS,
  DOWNLOAD_PATH,
  NETWORK_PANEL_LIMITS,
  UPLOAD_PATH,
} from '@shared/tools/network-panel/types'
import type { SpeedEngineDeps, SpeedEngineOutcome } from './speed-engine'

const mocks = vi.hoisted(() => {
  const engine = {
    start: vi.fn(),
    stop: vi.fn(),
    updateThreads: vi.fn(),
    isRunning: vi.fn(() => false),
  }
  let deps: SpeedEngineDeps | null = null
  const api = {
    getSettings: vi.fn(),
    saveSettings: vi.fn(),
    listNodes: vi.fn(),
    createNode: vi.fn(),
    deleteNode: vi.fn(),
    recordRun: vi.fn(),
    ping: vi.fn(),
  }
  return {
    engine,
    api,
    getDeps: () => deps,
    setDeps: (next: SpeedEngineDeps) => { deps = next },
    probeAddress: vi.fn(),
    samplePings: vi.fn(),
    toast: vi.fn(),
    createSpeedEngine: vi.fn((next: SpeedEngineDeps) => {
      deps = next
      return engine
    }),
  }
})

vi.mock('./api', () => ({
  networkPanelApi: mocks.api,
  probeAddress: mocks.probeAddress,
  samplePings: mocks.samplePings,
}))

vi.mock('./speed-engine', () => ({
  createSpeedEngine: mocks.createSpeedEngine,
}))

vi.mock('../../../lib/i18n', () => ({
  t: (key: string, vars?: Record<string, unknown>) => (vars ? `${key}:${JSON.stringify(vars)}` : key),
}))

vi.mock('../../../store/ui', () => ({
  useUi: { getState: () => ({ toast: mocks.toast }) },
}))

import { resetNetworkPanelRuntimeForTests, useNetworkPanelStore } from './store'

const INITIAL = useNetworkPanelStore.getState()

const settings = (overrides: Partial<typeof DEFAULT_NETWORK_PANEL_SETTINGS> = {}) => ({
  ...DEFAULT_NETWORK_PANEL_SETTINGS,
  ...overrides,
})

const outcome = (overrides: Partial<SpeedEngineOutcome> = {}): SpeedEngineOutcome => ({
  bytesUsed: 1000,
  durationMs: 1200,
  avgSpeedBps: 800,
  threads: 8,
  requests: 10,
  failedRequests: 1,
  ...overrides,
})

beforeEach(() => {
  vi.useRealTimers()
  resetNetworkPanelRuntimeForTests()
  useNetworkPanelStore.setState({ ...INITIAL, runtime: { ...INITIAL.runtime } })
  document.title = 'Inkstone'
  for (const fn of Object.values(mocks.engine)) fn.mockClear()
  for (const fn of Object.values(mocks.api)) fn.mockClear()
  mocks.createSpeedEngine.mockClear()
  mocks.probeAddress.mockReset()
  mocks.samplePings.mockReset()
  mocks.toast.mockClear()
  mocks.engine.isRunning.mockReturnValue(false)
  mocks.api.saveSettings.mockImplementation(async (patch: Partial<typeof DEFAULT_NETWORK_PANEL_SETTINGS>) => settings(patch))
  mocks.api.listNodes.mockResolvedValue([])
  mocks.api.recordRun.mockResolvedValue({})
  mocks.samplePings.mockResolvedValue([10, 20, 30, 40, 50])
})

afterEach(() => {
  vi.useRealTimers()
  resetNetworkPanelRuntimeForTests()
})

describe('network panel store loading', () => {
  it('loads settings and nodes once and exposes failures for a retry', async () => {
    mocks.api.getSettings.mockRejectedValueOnce(new Error('down'))
    await useNetworkPanelStore.getState().load()
    expect(useNetworkPanelStore.getState()).toMatchObject({ loaded: false, loading: false, loadError: true })

    mocks.api.getSettings.mockResolvedValueOnce(settings({ threads: 16 }))
    mocks.api.listNodes.mockResolvedValueOnce([])
    await useNetworkPanelStore.getState().load()
    expect(useNetworkPanelStore.getState()).toMatchObject({ loaded: true, loading: false, loadError: false })
    expect(useNetworkPanelStore.getState().settings.threads).toBe(16)
  })

  it('starts a run after loading when auto-start is on', async () => {
    mocks.api.getSettings.mockResolvedValue(settings({ autoStart: true }))
    await useNetworkPanelStore.getState().load()
    expect(mocks.createSpeedEngine).toHaveBeenCalledTimes(1)
    expect(mocks.engine.start).toHaveBeenCalledTimes(1)
    expect(useNetworkPanelStore.getState().runtime.running).toBe(true)
  })
})

describe('network panel store saving', () => {
  it('debounces a change, keeps it on failure and retries the same patch', async () => {
    vi.useFakeTimers()
    mocks.api.saveSettings.mockRejectedValueOnce(new Error('offline'))
    useNetworkPanelStore.getState().updateSettings({ threads: 12 })
    expect(useNetworkPanelStore.getState().settings.threads).toBe(12)
    await vi.advanceTimersByTimeAsync(400)
    expect(mocks.api.saveSettings).toHaveBeenCalledWith({ threads: 12 })
    expect(useNetworkPanelStore.getState()).toMatchObject({ saveError: true, saving: false })
    expect(mocks.toast).toHaveBeenCalled()

    await useNetworkPanelStore.getState().flushSettings()
    expect(mocks.api.saveSettings).toHaveBeenCalledTimes(2)
    expect(mocks.api.saveSettings).toHaveBeenLastCalledWith({ threads: 12 })
    expect(useNetworkPanelStore.getState()).toMatchObject({ saveError: false, saving: false })
    expect(useNetworkPanelStore.getState().settings.threads).toBe(12)
  })

  it('does not overwrite a newer edit with the older response', async () => {
    vi.useFakeTimers()
    let resolveFirst: (value: unknown) => void = () => {}
    let server = settings()
    mocks.api.saveSettings
      .mockImplementationOnce((patch: Partial<typeof DEFAULT_NETWORK_PANEL_SETTINGS>) => {
        server = { ...server, ...patch }
        return new Promise((resolve) => { resolveFirst = resolve })
      })
      .mockImplementationOnce(async (patch: Partial<typeof DEFAULT_NETWORK_PANEL_SETTINGS>) => {
        server = { ...server, ...patch }
        return server
      })
    useNetworkPanelStore.getState().updateSettings({ threads: 6 })
    await vi.advanceTimersByTimeAsync(400)
    expect(useNetworkPanelStore.getState().saving).toBe(true)
    useNetworkPanelStore.getState().updateSettings({ showChart: true })
    resolveFirst(server)
    await Promise.resolve()
    await Promise.resolve()
    expect(useNetworkPanelStore.getState().settings).toMatchObject({ threads: 6, showChart: true })
    await vi.advanceTimersByTimeAsync(400)
    await vi.runAllTimersAsync()
    expect(mocks.api.saveSettings).toHaveBeenLastCalledWith({ showChart: true })
    expect(useNetworkPanelStore.getState().settings).toMatchObject({ threads: 6, showChart: true })
  })

  it('resets to defaults locally and persists the defaults', async () => {
    useNetworkPanelStore.setState({ settings: settings({ threads: 40, direction: 'upload' }) })
    await useNetworkPanelStore.getState().resetSettings()
    expect(useNetworkPanelStore.getState().settings).toEqual(DEFAULT_NETWORK_PANEL_SETTINGS)
    expect(mocks.api.saveSettings).toHaveBeenCalledWith(DEFAULT_NETWORK_PANEL_SETTINGS)
  })
})

describe('network panel store runs', () => {
  it('snapshots the run, prices its quality score and records the new metrics', async () => {
    useNetworkPanelStore.setState({
      settings: settings({ durationSec: 30, saveHistory: true }),
    })
    useNetworkPanelStore.getState().start()
    expect(mocks.createSpeedEngine).toHaveBeenCalledTimes(1)
    expect(mocks.engine.start).toHaveBeenCalledWith({
      threads: DEFAULT_NETWORK_PANEL_SETTINGS.threads,
      maxBytes: 0,
      maxSpeedBps: 0,
      maxDurationMs: 30_000,
      direction: 'download',
    })
    const deps = mocks.getDeps()!
    expect(deps.buildUrl(2, 7)).toBe(`${DOWNLOAD_PATH}?bytes=${NETWORK_PANEL_LIMITS.downloadBytesPreferred}&_np=7-2`)
    expect(deps.buildUploadUrl!(2, 7)).toBe(`${UPLOAD_PATH}?_np=7-2`)
    await vi.waitFor(() => expect(useNetworkPanelStore.getState().runtime.latencyMs).toBe(30))
    expect(useNetworkPanelStore.getState().runtime.jitterMs).toBe(10)
    deps.onSample!({ speedBps: 900, bytesUsed: 1000, elapsedMs: 1100, series: [], failureRate: 0.1 })
    deps.onStop(outcome({ bytesUsed: 1200, durationMs: 5000, avgSpeedBps: 240, requests: 10, failedRequests: 1 }), 'duration')
    const state = useNetworkPanelStore.getState()
    expect(state.runtime).toMatchObject({ running: false, stopReason: 'duration', speedBps: 240, failureRate: 0.1 })
    expect(state.runtime.qualityScore).not.toBeNull()
    expect(mocks.api.recordRun).toHaveBeenCalledWith(expect.objectContaining({
      direction: 'download',
      stop_reason: 'duration',
      bytes_used: 1200,
      duration_ms: 5000,
      latency_ms: 30,
      jitter_ms: 10,
      loaded_latency_ms: 0,
      quality_score: state.runtime.qualityScore,
    }))
  })

  it('routes an upload run through the built-in upload endpoint', () => {
    useNetworkPanelStore.setState({
      settings: settings({ direction: 'upload' }),
      nodes: [{ id: 'n1', label: 'Custom', url: '/custom', created_at: 1 }],
    })
    useNetworkPanelStore.getState().start()
    expect(mocks.engine.start).toHaveBeenCalledWith(expect.objectContaining({ direction: 'upload' }))
    expect(useNetworkPanelStore.getState().runtime).toMatchObject({
      running: true,
      direction: 'upload',
      activeNodeId: 'builtin',
      activeUrl: UPLOAD_PATH,
    })
  })

  it('pushes a thread change to a running engine and clamps the value', () => {
    useNetworkPanelStore.getState().start()
    useNetworkPanelStore.getState().setThreads(200)
    expect(useNetworkPanelStore.getState().settings.threads).toBe(NETWORK_PANEL_LIMITS.maxThreads)
    expect(mocks.engine.updateThreads).toHaveBeenCalledWith(NETWORK_PANEL_LIMITS.maxThreads)
  })

  it('refuses to delete the node a run is using and resets selection for other deletions', async () => {
    useNetworkPanelStore.setState({
      nodes: [
        { id: 'n1', label: 'One', url: '/one', created_at: 1 },
        { id: 'n2', label: 'Two', url: '/two', created_at: 2 },
      ],
      settings: settings({ nodeId: 'n2' }),
      runtime: { ...INITIAL.runtime, running: true, activeNodeId: 'n1' },
    })
    await expect(useNetworkPanelStore.getState().removeNode('n1')).resolves.toBe(false)
    expect(mocks.api.deleteNode).not.toHaveBeenCalled()

    mocks.api.deleteNode.mockResolvedValue({ removed: true })
    await expect(useNetworkPanelStore.getState().removeNode('n2')).resolves.toBe(true)
    expect(useNetworkPanelStore.getState().nodes.map((node) => node.id)).toEqual(['n1'])
    expect(useNetworkPanelStore.getState().settings.nodeId).toBe('builtin')
  })

  it('dedupes paste results and preserves an existing selection', async () => {
    expect(await useNetworkPanelStore.getState().importPastedUrl('not a url')).toBeNull()

    useNetworkPanelStore.setState({
      nodes: [{ id: 'n1', label: 'One', url: 'https://example.com/file', created_at: 1 }],
    })
    expect(await useNetworkPanelStore.getState().importPastedUrl('https://example.com/file')).toEqual({
      status: 'selected',
      label: 'One',
    })
    expect(useNetworkPanelStore.getState().settings.nodeId).toBe('n1')

    mocks.probeAddress.mockResolvedValueOnce(false)
    expect(await useNetworkPanelStore.getState().importPastedUrl('https://dead.example.com/x')).toEqual({
      status: 'unreachable',
      label: 'dead.example.com',
    })

    mocks.probeAddress.mockResolvedValueOnce(true)
    mocks.api.createNode.mockRejectedValueOnce(new Error('limit'))
    expect(await useNetworkPanelStore.getState().importPastedUrl('https://new.example.com/x')).toEqual({
      status: 'failed',
      label: 'new.example.com',
    })
    expect(mocks.toast).toHaveBeenCalled()
  })
})

describe('network panel store tab title', () => {
  it('shows the live numbers while away and restores the host title when back', () => {
    useNetworkPanelStore.setState({
      settings: settings({ background: true }),
      runtime: { ...INITIAL.runtime, running: true, bytesUsed: 1024, speedBps: 2048 },
    })
    useNetworkPanelStore.getState().leavePanel()
    expect(document.title).toBe('1KB · 2.0KB/s')
    useNetworkPanelStore.getState().enterPanel()
    expect(document.title).toBe('Inkstone')
  })

  it('stops a run on leaving when background mode is off', () => {
    useNetworkPanelStore.setState({ settings: settings({ background: false }) })
    useNetworkPanelStore.getState().start()
    useNetworkPanelStore.getState().leavePanel()
    expect(mocks.engine.stop).toHaveBeenCalledWith('hidden')
  })
})