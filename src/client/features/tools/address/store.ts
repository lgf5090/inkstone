import { create } from 'zustand'
import type {
  AddressCountryCode,
  AddressDisplayMode,
  AddressFieldKey,
  AddressHistoryInput,
  AddressSettings,
  GeneratedAddress,
} from '@shared/tools/address/types'
import { DEFAULT_ADDRESS_SETTINGS, ADDRESS_LIMITS } from '@shared/tools/address/constants'
import { DEFAULT_ADDRESS_FIELD_KEYS, resolveFieldKeys } from '@shared/tools/address/fields'
import { generateAddress } from '@shared/tools/address/engine/generate'
import { randomSeed } from '@shared/tools/address/engine/random'
import { getLocale } from '../../../lib/i18n'
import { addressApi } from './api'

interface AddressOptions {
  country: AddressCountryCode
  regionCode: string
  districtCode: string
  displayMode: AddressDisplayMode
  seed: string
  fieldKeys: AddressFieldKey[]
}

export interface AddressUiState {
  settings: AddressSettings
  settingsLoaded: boolean
  settingsLoadFailed: boolean
  settingsReloadKey: number
  options: AddressOptions
  current: GeneratedAddress | null
  savedRecordId: string | null
  error: string | null
  historySyncError: boolean

  applySettings: (settings: AddressSettings) => void
  setSettingsLoaded: (loaded: boolean) => void
  setSettingsLoadFailed: (failed: boolean) => void
  retrySettings: () => void
  setCountry: (country: AddressCountryCode) => void
  setRegion: (region: string) => void
  setDistrict: (districtCode: string) => void
  setDisplayMode: (mode: AddressDisplayMode) => void
  setSeed: (seed: string) => void
  setFieldKeys: (keys: AddressFieldKey[]) => void
  generate: (seedOverride?: string) => GeneratedAddress | null
  restore: (address: GeneratedAddress, displayMode?: AddressDisplayMode) => void
  markSaved: (recordId: string) => void
  enqueueHistory: (address: GeneratedAddress, displayMode: AddressDisplayMode) => void
  flushHistory: () => Promise<void>
  retryHistory: () => Promise<void>
}

const initialOptions: AddressOptions = {
  country: DEFAULT_ADDRESS_SETTINGS.defaultCountry,
  regionCode: DEFAULT_ADDRESS_SETTINGS.defaultRegion,
  districtCode: '',
  displayMode: DEFAULT_ADDRESS_SETTINGS.displayMode,
  seed: '',
  fieldKeys: [...DEFAULT_ADDRESS_FIELD_KEYS],
}

const MAX_PENDING_HISTORY = ADDRESS_LIMITS.maxHistory
const HISTORY_FLUSH_DELAY_MS = 2000
const HISTORY_RETRY_DELAY_MS = 10_000

let pendingHistory: AddressHistoryInput[] = []
let flushTimer: ReturnType<typeof setTimeout> | null = null
let flushing = false
let lastHistoryKey: string | null = null

function scheduleFlush(delay = HISTORY_FLUSH_DELAY_MS): void {
  if (flushTimer) return
  flushTimer = setTimeout(() => {
    flushTimer = null
    void useAddressStore.getState().flushHistory().then(() => {
      if (pendingHistory.length > 0) scheduleFlush()
    })
  }, delay)
}

export const useAddressStore = create<AddressUiState>((set, get) => ({
  settings: { ...DEFAULT_ADDRESS_SETTINGS, fieldKeys: [...DEFAULT_ADDRESS_FIELD_KEYS] },
  settingsLoaded: false,
  settingsLoadFailed: false,
  settingsReloadKey: 0,
  options: initialOptions,
  current: null,
  savedRecordId: null,
  error: null,
  historySyncError: false,

  applySettings: (settings) => {
    const fieldKeys = resolveFieldKeys(settings.fieldKeys)
    set({
      settings: { ...settings, fieldKeys },
      settingsLoaded: true,
      settingsLoadFailed: false,
      options: {
        ...get().options,
        country: settings.defaultCountry,
        regionCode: settings.defaultRegion,
        districtCode: '',
        displayMode: settings.displayMode,
        fieldKeys,
      },
    })
  },

  setSettingsLoaded: (loaded) => set({ settingsLoaded: loaded }),

  setSettingsLoadFailed: (failed) => set({ settingsLoadFailed: failed }),

  retrySettings: () =>
    set((state) => ({
      settingsLoadFailed: false,
      settingsReloadKey: state.settingsReloadKey + 1,
    })),

  setCountry: (country) =>
    set((state) => ({ options: { ...state.options, country, regionCode: '', districtCode: '' } })),

  setRegion: (regionCode) =>
    set((state) => ({ options: { ...state.options, regionCode, districtCode: '' } })),

  setDistrict: (districtCode) => set((state) => ({ options: { ...state.options, districtCode } })),

  setDisplayMode: (displayMode) => set((state) => ({ options: { ...state.options, displayMode } })),

  setSeed: (seed) => set((state) => ({ options: { ...state.options, seed: seed.slice(0, ADDRESS_LIMITS.maxSeedLength) } })),

  setFieldKeys: (fieldKeys) => set((state) => ({ options: { ...state.options, fieldKeys } })),

  generate: (seedOverride) => {
    const { options } = get()
    set({ error: null })
    try {
      const seed = (seedOverride ?? options.seed).trim()
      const address = generateAddress({
        country: options.country,
        regionCode: options.regionCode || null,
        districtCode: options.districtCode || null,
        displayMode: options.displayMode,
        seed: seed || undefined,
        locale: getLocale(),
      })
      set({
        current: address,
        savedRecordId: null,
        options: { ...options, seed: address.seed },
      })
      get().enqueueHistory(address, options.displayMode)
      return address
    } catch (error) {
      console.warn('[address] generate failed', error)
      set({ error: error instanceof Error ? error.message : String(error) })
      return null
    }
  },

  restore: (address, displayMode) => {
    set((state) => ({
      current: address,
      savedRecordId: null,
      error: null,
      options: {
        ...state.options,
        country: address.country,
        regionCode: address.regionCode,
        districtCode: '',
        displayMode: displayMode ?? state.options.displayMode,
        seed: address.seed,
      },
    }))
  },

  markSaved: (recordId) => set({ savedRecordId: recordId }),

  enqueueHistory: (address, displayMode) => {
    if (!get().settings.autoSaveHistory) return
    const key = `${displayMode}:${address.country}:${address.seed}:${address.fullAddress}:${address.firstName}:${address.lastName}`
    if (key === lastHistoryKey) return
    lastHistoryKey = key
    pendingHistory.push({ address, displayMode })
    if (pendingHistory.length > MAX_PENDING_HISTORY) {
      pendingHistory.splice(0, pendingHistory.length - MAX_PENDING_HISTORY)
    }
    scheduleFlush()
  },

  flushHistory: async () => {
    if (flushing || pendingHistory.length === 0) return
    flushing = true
    try {
      while (pendingHistory.length > 0) {
        const items = pendingHistory.slice(0, ADDRESS_LIMITS.maxHistoryItemsPerRequest)
        await addressApi.appendHistory(items)
        pendingHistory.splice(0, items.length)
      }
      set({ historySyncError: false })
    } catch (error) {
      console.warn('[address] history sync failed', error)
      set({ historySyncError: true })
      scheduleFlush(HISTORY_RETRY_DELAY_MS)
    } finally {
      flushing = false
    }
  },

  retryHistory: async () => {
    if (flushTimer) {
      clearTimeout(flushTimer)
      flushTimer = null
    }
    set({ historySyncError: false })
    await get().flushHistory()
  },
}))

export { randomSeed }
