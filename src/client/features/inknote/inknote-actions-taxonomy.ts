
import { inknoteApi } from './api'
import { sanitizeInknoteSettings } from '@shared/inknote/settings'
import { DEFAULT_INKNOTE_SETTINGS } from '@shared/inknote/constants'
import type { InknoteState } from './store-types'
import type { InknoteActionContext } from './inknote-actions-context'

/** Build one domain slice of the Inknote client store. */
export function createInknoteTaxonomyActions(ctx: InknoteActionContext): Pick<InknoteState, 'createSubject' | 'updateSubject' | 'deleteSubject' | 'createNotebook' | 'updateNotebook' | 'deleteNotebook' | 'updateSettings' | 'resetSettings' | 'refreshTemplates' | 'addTemplate' | 'removeTemplate'> {
  const { set, get, runAction, scheduleSettings } = ctx
  return {
    async createSubject(name) {
      return await runAction(false, async () => {
        await inknoteApi.createSubject({ name })
        await get().refreshLibrary()
        return true
      })
    },
    async updateSubject(id, patch) {
      return await runAction(false, async () => {
        await inknoteApi.updateSubject(id, patch)
        await get().refreshLibrary()
        return true
      })
    },
    async deleteSubject(id) {
      return await runAction(false, async () => {
        await inknoteApi.deleteSubject(id)
        await get().refreshLibrary()
        return true
      })
    },
    async createNotebook(subjectId, name, coverColor, emoji) {
      return await runAction(false, async () => {
        await inknoteApi.createNotebook({ subjectId, name, coverColor, emoji })
        await get().refreshLibrary()
        return true
      })
    },
    async updateNotebook(id, patch) {
      return await runAction(false, async () => {
        await inknoteApi.updateNotebook(id, patch)
        await get().refreshLibrary()
        return true
      })
    },
    async deleteNotebook(id) {
      return await runAction(false, async () => {
        await inknoteApi.deleteNotebook(id)
        await get().refreshLibrary()
        return true
      })
    },
    async updateSettings(patch) {
      const current = get().library?.settings ?? DEFAULT_INKNOTE_SETTINGS
      const next = sanitizeInknoteSettings({ ...current, ...patch })
      set((state) => ({
        library: state.library ? { ...state.library, settings: next } : state.library,
      }))
      scheduleSettings(next)
    },
    async resetSettings() {
      set((state) => ({
        library: state.library ? { ...state.library, settings: sanitizeInknoteSettings(DEFAULT_INKNOTE_SETTINGS) } : state.library,
      }))
      await get().updateSettings(DEFAULT_INKNOTE_SETTINGS)
    },
    async refreshTemplates() {
      return await runAction(false, async () => {
        const templates = await inknoteApi.templates()
        set((state) => ({
          library: state.library ? { ...state.library, templates: templates.templates } : state.library,
        }))
        return true
      })
    },
    async addTemplate(input) {
      return await runAction(false, async () => {
        await inknoteApi.createTemplate(input)
        await get().refreshTemplates()
        return true
      })
    },
    async removeTemplate(id) {
      return await runAction(false, async () => {
        await inknoteApi.deleteTemplate(id)
        await get().refreshTemplates()
        return true
      })
    },
  }
}
