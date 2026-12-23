import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_ADDRESS_SETTINGS } from '@shared/tools/address/constants'
import { generateAddress } from '@shared/tools/address/engine/generate'
import { addressApi } from './api'
import { useAddressStore } from './store'

vi.mock('./api', () => ({
  addressApi: {
    appendHistory: vi.fn(),
  },
}))

function makeAddress(seed: string) {
  return generateAddress({
    country: 'us',
    displayMode: 'ui',
    seed,
    locale: 'en-US',
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.mocked(addressApi.appendHistory).mockReset()
  vi.mocked(addressApi.appendHistory).mockResolvedValue({ inserted: 1 })
  useAddressStore.setState({
    settings: { ...DEFAULT_ADDRESS_SETTINGS, fieldKeys: [] },
    settingsLoaded: true,
    settingsLoadFailed: false,
    error: null,
    historySyncError: false,
    options: {
      country: 'us',
      regionCode: '',
      districtCode: '',
      displayMode: 'ui',
      seed: '',
      fieldKeys: [],
    },
    current: null,
    savedRecordId: null,
  })
})

afterEach(async () => {
  await useAddressStore.getState().retryHistory()
  vi.mocked(addressApi.appendHistory).mockResolvedValue({ inserted: 1 })
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('address store history queue', () => {
  it('flushes more than twenty queued entries in request-sized batches', async () => {
    for (let index = 0; index < 45; index += 1) {
      useAddressStore.getState().enqueueHistory(makeAddress(`queue-${index}`), 'ui')
    }
    await useAddressStore.getState().flushHistory()
    const calls = vi.mocked(addressApi.appendHistory).mock.calls
    expect(calls).toHaveLength(3)
    expect(calls.map(([items]) => items.length)).toEqual([20, 20, 5])
    expect(useAddressStore.getState().historySyncError).toBe(false)
  })

  it('keeps queued entries after a failure and retries on backoff', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.mocked(addressApi.appendHistory)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ inserted: 1 })
    for (let index = 0; index < 21; index += 1) {
      useAddressStore.getState().enqueueHistory(makeAddress(`retry-${index}`), 'ui')
    }
    await useAddressStore.getState().flushHistory()
    expect(useAddressStore.getState().historySyncError).toBe(true)
    expect(vi.mocked(addressApi.appendHistory)).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(vi.mocked(addressApi.appendHistory)).toHaveBeenCalledTimes(3)
    expect(useAddressStore.getState().historySyncError).toBe(false)
    warn.mockRestore()
  })

  it('skips consecutive duplicates of the same generated address', async () => {
    const address = makeAddress('duplicate-seed')
    useAddressStore.getState().enqueueHistory(address, 'ui')
    useAddressStore.getState().enqueueHistory(address, 'ui')
    await useAddressStore.getState().flushHistory()
    expect(vi.mocked(addressApi.appendHistory)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(addressApi.appendHistory).mock.calls[0]?.[0]).toHaveLength(1)
  })

  it('runs a single flush when called concurrently', async () => {
    let release: (() => void) | null = null
    vi.mocked(addressApi.appendHistory).mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ inserted: 1 })
        }),
    )
    useAddressStore.getState().enqueueHistory(makeAddress('concurrent-seed'), 'ui')
    const first = useAddressStore.getState().flushHistory()
    const second = useAddressStore.getState().flushHistory()
    expect(release).not.toBeNull()
    release!()
    await Promise.all([first, second])
    expect(vi.mocked(addressApi.appendHistory)).toHaveBeenCalledTimes(1)
  })
})

describe('address store generator state', () => {
  it('restores the seed of a restored address and keeps the last used seed after generating', () => {
    const generated = useAddressStore.getState().generate('seed-a')
    expect(generated?.seed).toBe('seed-a')
    expect(useAddressStore.getState().options.seed).toBe('seed-a')

    const restored = makeAddress('seed-restored')
    useAddressStore.getState().restore(restored, 'native')
    expect(useAddressStore.getState().options.seed).toBe('seed-restored')
    expect(useAddressStore.getState().options.displayMode).toBe('native')
    expect(useAddressStore.getState().current?.seed).toBe('seed-restored')
  })

  it('records the failure reason when generation throws', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    useAddressStore.setState((state) => ({
      options: { ...state.options, country: 'zz' as never },
    }))
    const result = useAddressStore.getState().generate('broken')
    expect(result).toBeNull()
    expect(useAddressStore.getState().error).toBeTruthy()
    warn.mockRestore()
  })
})