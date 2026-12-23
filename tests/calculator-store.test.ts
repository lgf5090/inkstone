// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CMD, DEFAULT_CALCULATOR_SETTINGS, GRAPH_DEFAULT_VIEWPORT } from '@shared/tools/calculator/contract'

const api = vi.hoisted(() => ({
  getSettings: vi.fn(),
  updateSettings: vi.fn(),
  listHistory: vi.fn(),
  appendHistory: vi.fn(),
  deleteHistory: vi.fn(),
  clearHistory: vi.fn(),
  listMemory: vi.fn(),
  replaceMemory: vi.fn(),
  getGraph: vi.fn(),
  updateGraph: vi.fn(),
  listUnitPreferences: vi.fn(),
  replaceUnitPreferences: vi.fn(),
  getCurrencyRates: vi.fn(),
  uploadAsset: vi.fn(),
  importBackup: vi.fn(),
}))

vi.mock('../src/client/features/tools/calculator/api', () => ({ calculatorApi: api }))

const HISTORY_ENTRY = {
  id: 'h1',
  mode: 'standard' as const,
  expression: '1 + 1 =',
  result: '2',
  tokens: [],
  commands: [],
  radix: 10,
  createdAt: 1,
}

function resetApi(): void {
  for (const value of Object.values(api)) value.mockReset()
  api.getSettings.mockResolvedValue({ ...DEFAULT_CALCULATOR_SETTINGS })
  api.updateSettings.mockImplementation(async (partial: Record<string, unknown>) => ({ ...DEFAULT_CALCULATOR_SETTINGS, ...partial }))
  api.listHistory.mockResolvedValue([])
  api.appendHistory.mockResolvedValue(undefined)
  api.deleteHistory.mockResolvedValue({ ok: true })
  api.clearHistory.mockResolvedValue({ ok: true })
  api.listMemory.mockResolvedValue([])
  api.replaceMemory.mockResolvedValue(undefined)
  api.getGraph.mockResolvedValue({ equations: [], variables: [], viewport: { ...GRAPH_DEFAULT_VIEWPORT } })
  api.updateGraph.mockResolvedValue(undefined)
  api.listUnitPreferences.mockResolvedValue([])
  api.replaceUnitPreferences.mockResolvedValue(undefined)
  api.getCurrencyRates.mockResolvedValue({ base: 'EUR', rates: { EUR: 1 }, fetchedAt: 1, cachedAt: Date.now(), stale: false, source: 'ECB' })
  api.importBackup.mockResolvedValue({ ok: true })
}

async function loadStore() {
  vi.resetModules()
  const module = await import('../src/client/features/tools/calculator/store')
  return module.useCalculatorStore
}

describe('calculator client store lifecycle', () => {
  beforeEach(() => {
    localStorage.clear()
    resetApi()
  })

  it('marks graph sync blocked on boot failure and allows retry without overwriting data', async () => {
    const store = await loadStore()
    api.getGraph.mockRejectedValueOnce(new Error('offline'))
    await store.getState().boot()
    expect(store.getState().graphSyncBlocked).toBe(true)
    expect(store.getState().syncError).not.toBeNull()

    store.getState().updateGraph({ viewport: { xMin: -5, xMax: 5, yMin: -5, yMax: 5 } })
    expect(api.updateGraph).not.toHaveBeenCalled()
    expect(store.getState().graph.viewport.xMax).toBe(5)

    await store.getState().retrySync()
    expect(store.getState().graphSyncBlocked).toBe(false)
    expect(store.getState().syncError).toBeNull()
    store.getState().updateGraph({ viewport: { xMin: -4, xMax: 4, yMin: -4, yMax: 4 } })
    store.getState().flush()
    await vi.waitFor(() => expect(api.updateGraph).toHaveBeenCalledTimes(1))
  })

  it('rolls back a failed history deletion', async () => {
    const store = await loadStore()
    api.listHistory.mockResolvedValue([HISTORY_ENTRY])
    await store.getState().boot()
    expect(store.getState().display.history).toHaveLength(1)

    api.deleteHistory.mockRejectedValueOnce(new Error('offline'))
    await store.getState().deleteHistory('h1')
    expect(store.getState().display.history.map((entry) => entry.id)).toEqual(['h1'])
    expect(store.getState().syncError).not.toBeNull()
  })

  it('rolls back settings and the engine angle mode when saving fails', async () => {
    const store = await loadStore()
    await store.getState().boot()
    api.updateSettings.mockRejectedValueOnce(new Error('offline'))
    expect(store.getState().settings.angleMode).toBe('deg')
    await store.getState().updateSettings({ angleMode: 'grad' })
    expect(store.getState().settings.angleMode).toBe('deg')
    expect(store.getState().display.angleMode).toBe('deg')
    expect(store.getState().syncError).not.toBeNull()
  })

  it('flushes pending graph and unit-preference writes', async () => {
    const store = await loadStore()
    await store.getState().boot()
    store.getState().updateGraph({ viewport: { xMin: -2, xMax: 2, yMin: -2, yMax: 2 } })
    store.getState().setUnitPreferences([{ categoryId: 'length', fromUnitId: 30, toUnitId: 32 }])
    store.getState().flush()
    await vi.waitFor(() => {
      expect(api.updateGraph).toHaveBeenCalledTimes(1)
      expect(api.replaceUnitPreferences).toHaveBeenCalledTimes(1)
    })
  })

  it('queues every generated history entry for sync', async () => {
    const store = await loadStore()
    await store.getState().boot()
    for (const digit of ['1', '2', '3']) {
      store.getState().send(CMD.digit0 + Number(digit))
      store.getState().send(CMD.add)
      store.getState().send(CMD.digit1)
      store.getState().send(CMD.equals)
    }
    await vi.waitFor(() => expect(api.appendHistory).toHaveBeenCalledTimes(3))
    expect(new Set(api.appendHistory.mock.calls.map((call) => (call[0] as { id: string }).id)).size).toBe(3)
  })
})
