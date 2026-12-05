import { create } from 'zustand'
import type {
  AddressCountryCode,
  AddressDisplayMode,
  AddressFieldKey,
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
  options: AddressOptions
  current: GeneratedAddress | null
  savedRecordId: string | null
  generating: boolean
  error: boolean
  historySyncError: boolean

  applySettings: (settings: AddressSettings) => void
  setSettingsLoaded: (loaded: boolean) => void
  setCountry: (country: AddressCountryCode) => void
  setRegion: (region: string) => void
  setDistrict: (districtCode: string) => void
  setDisplayMode: (mode: AddressDisplayMode) => void
  setSeed: (seed: string) => void
  setFieldKeys: (keys: AddressFieldKey[]) => void
  generate: (seedOverride?: string) => GeneratedAddress | null
  restore: (address: GeneratedAddress, displayMode?: AddressDisplayMode) => void
  markSaved: (recordId: string) => void
  enqueueHistory: (address: GeneratedAddress) => void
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

let pendingHistory: GeneratedAddress[] = []
let flushTimer: ReturnType<typeof setTimeout> | null = null

function scheduleFlush(): void {
  if (flushTimer) return
  flushTimer = setTimeout(() => {
    flushTimer = null
    void useAddressStore.getState().flushHistory()
  }, 2000)
}

export const useAddressStore = create<AddressUiState>((set, get) => ({
  settings: { ...DEFAULT_ADDRESS_SETTINGS, fieldKeys: [...DEFAULT_ADDRESS_FIELD_KEYS] },
  settingsLoaded: false,
  options: initialOptions,
  current: null,
  savedRecordId: null,
  generating: false,
  error: false,
  historySyncError: false,

  applySettings: (settings) => {
    const fieldKeys = resolveFieldKeys(settings.fieldKeys)
    set({
      settings: { ...settings, fieldKeys },
      settingsLoaded: true,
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
    set({ generating: true, error: false })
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
      set({ current: address, savedRecordId: null, generating: false })
      get().enqueueHistory(address)
      return address
    } catch {
      set({ generating: false, error: true })
      return null
    }
  },

  restore: (address, displayMode) => {
    set((state) => ({
      current: address,
      savedRecordId: null,
      error: false,
      options: {
        ...state.options,
        country: address.country,
        regionCode: address.regionCode,
        districtCode: '',
        displayMode: displayMode ?? state.options.displayMode,
      },
    }))
  },

  markSaved: (recordId) => set({ savedRecordId: recordId }),

  enqueueHistory: (address) => {
    if (!get().settings.autoSaveHistory) return
    pendingHistory.push(address)
    scheduleFlush()
  },

  flushHistory: async () => {
    if (pendingHistory.length === 0) return
    const items = pendingHistory.splice(0, ADDRESS_LIMITS.maxHistoryItemsPerRequest)
    try {
      await addressApi.appendHistory(items)
      set({ historySyncError: pendingHistory.length > 0 ? get().historySyncError : false })
    } catch {
      pendingHistory = [...items, ...pendingHistory]
      set({ historySyncError: true })
    }
  },

  retryHistory: async () => {
    set({ historySyncError: false })
    await get().flushHistory()
  },
}))

export { randomSeed }
