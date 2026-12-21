
import { api } from '../../lib/api'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import type { AssistantState } from './assistant-store-types'
import { toast, failureLine, reportFailure } from './assistant-store-support'
import type { AssistantStoreGet, AssistantStoreSet } from './assistant-store-types'

export function createSettingsActions(set: AssistantStoreSet, get: AssistantStoreGet) {
  return {
  loadSettings: async () => {
    try {
      const [settings, providers] = await Promise.all([api.assistant.settings(), api.assistant.providers()])
      set({ settings: settings.settings, models: settings.models, providers: providers.providers })
    } catch (error) {
      toast(error)
    }
  },

  saveSettings: async (patch) => {
    try {
      const result = await api.assistant.saveSettings(patch)
      set({ settings: result.settings })
      useUi.getState().toast({ title: t('assistant.toast.saved'), tone: 'success' })
      if (patch.timezone !== undefined) await get().loadAutomations()
    } catch (error) {
      toast(error)
    }
  },

  addProvider: async (body, report) => {
    try {
      const created = await api.assistant.createProvider(body)
      await get().loadSettings()
      return created.provider
    } catch (error) {
      reportFailure(error, report)
      return null
    }
  },

  updateProvider: async (id, body, report) => {
    try {
      await api.assistant.updateProvider(id, body)
      await get().loadSettings()
      return true
    } catch (error) {
      reportFailure(error, report)
      return false
    }
  },

  removeProvider: async (id) => {
    try {
      await api.assistant.deleteProvider(id)
      await get().loadSettings()
    } catch (error) {
      toast(error)
    }
  },

  addModel: async (body, report) => {
    try {
      await api.assistant.createModel(body)
      await get().loadSettings()
      return true
    } catch (error) {
      reportFailure(error, report)
      return false
    }
  },

  loadVendorModels: async (providerId) => {
    set({ vendorModelsLoading: true, vendorModelsError: null })
    try {
      const listing = await api.assistant.vendorModels(providerId)
      set({
        vendorModels: listing.models,
        vendorModelsError: listing.ok ? null : listing.error,
        vendorModelsLoading: false,
      })
    } catch (error) {
      // A listing that never arrived is said in the dialog, which still has its manual entry.
      set({
        vendorModels: [],
        vendorModelsError: failureLine(error, t('assistant.model.list_failed')),
        vendorModelsLoading: false,
      })
    }
  },

  loadDraftVendorModels: async (input) => {
    set({ vendorModelsLoading: true, vendorModelsError: null })
    try {
      const listing = await api.assistant.previewVendorModels(input)
      set({
        vendorModels: listing.models,
        vendorModelsError: listing.ok ? null : listing.error,
        vendorModelsLoading: false,
      })
    } catch (error) {
      // Said in the dialog, which keeps the hand-typed ids as the way forward.
      set({
        vendorModels: [],
        vendorModelsError: failureLine(error, t('assistant.model.list_failed')),
        vendorModelsLoading: false,
      })
    }
  },

  syncVendorModels: async (providerId, ids) => {
    const listed = new Set(get().vendorModels.map((entry) => entry.id))
    const wanted = new Set(ids)
    const mine = get().models.filter((model) => model.providerId === providerId)
    let added = 0
    for (const id of wanted) {
      if (mine.some((model) => model.model === id)) continue
      const entry = get().vendorModels.find((candidate) => candidate.id === id)
      try {
        await api.assistant.createModel({
          providerId,
          model: id,
          ...(entry ? { label: entry.label } : {}),
          // The vendor's own numbers, when its listing published them. A synced row should know what the
          // service said about it, not only what a bundled table guesses from its name.
          ...(entry?.contextTokens !== undefined ? { vendorContextTokens: entry.contextTokens } : {}),
          ...(entry?.maxOutputTokens !== undefined ? { vendorMaxOutputTokens: entry.maxOutputTokens } : {}),
        })
        added += 1
      } catch (error) {
        // One id the route refuses must not lose the ones the reader also ticked.
        toast(error)
      }
    }
    let removed = 0
    for (const model of mine) {
      if (!listed.has(model.model) || wanted.has(model.model)) continue
      try {
        await api.assistant.deleteModel(model.id)
        removed += 1
      } catch (error) {
        // The same rule as above: one refusal must not stop the rest of the selection.
        toast(error)
      }
    }
    if (added || removed) await get().loadSettings()
    return { added, removed }
  },

  updateModel: async (id, body, report) => {
    try {
      await api.assistant.updateModel(id, body)
      await get().loadSettings()
      return true
    } catch (error) {
      reportFailure(error, report)
      return false
    }
  },

  removeModel: async (id) => {
    try {
      await api.assistant.deleteModel(id)
      await get().loadSettings()
    } catch (error) {
      toast(error)
    }
  },

  activateModel: async (id) => {
    try {
      const result = await api.assistant.saveSettings({ activeModelId: id })
      set({ settings: result.settings })
    } catch (error) {
      toast(error)
    }
  },
  } satisfies Partial<AssistantState>
}
