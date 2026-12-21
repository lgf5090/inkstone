
import { MAX_TURN_SCOPES, MAX_TURN_TOOLS } from '@shared/assistant'
import { api } from '../../lib/api'
import { downloadSkillBundle } from './skill-bundle'
import type { AssistantState } from './assistant-store-types'
import { replaceDraft, toast } from './assistant-store-support'
import type { AssistantStoreGet, AssistantStoreSet } from './assistant-store-types'

export function createSkillsActions(set: AssistantStoreSet, get: AssistantStoreGet) {
  return {
  loadSkills: async (query) => {
    try {
      const { skills } = await api.assistant.skills(query)
      set({ skills })
    } catch (error) {
      toast(error)
    }
  },

  createSkill: async (input) => {
    try {
      const { skill } = await api.assistant.createSkill(input)
      set((state) => ({ skills: [skill, ...state.skills] }))
      return skill
    } catch (error) {
      toast(error)
      return null
    }
  },

  importGithubSkill: async (url) => {
    try {
      const { skill } = await api.assistant.importGithubSkill(url)
      set((state) => ({ skills: [skill, ...state.skills] }))
      return skill
    } catch (error) {
      toast(error)
      return null
    }
  },

  saveSkill: async (id, input) => {    try {
      const { skill } = await api.assistant.updateSkill(id, input)
      set((state) => ({ skills: state.skills.map((entry) => (entry.id === id ? skill : entry)) }))
    } catch (error) {
      toast(error)
    }
  },

  removeSkill: async (id) => {
    set((state) => ({ skills: state.skills.filter((entry) => entry.id !== id) }))
    try {
      await api.assistant.removeSkill(id)
    } catch (error) {
      toast(error)
    }
  },

  loadCursorCommands: async () => {
    try {
      const { commands } = await api.assistant.cursorCommands()
      set({ cursorCommands: commands })
    } catch (error) {
      toast(error)
    }
  },

  createCursorCommand: async (input) => {
    try {
      const { command } = await api.assistant.createCursorCommand(input)
      set((state) => ({ cursorCommands: [...state.cursorCommands, command] }))
      return true
    } catch (error) {
      toast(error)
      return false
    }
  },

  updateCursorCommand: async (id, patch) => {
    try {
      const { command } = await api.assistant.updateCursorCommand(id, patch)
      set((state) => ({ cursorCommands: state.cursorCommands.map((entry) => (entry.id === id ? command : entry)) }))
      return true
    } catch (error) {
      toast(error)
      return false
    }
  },

  removeCursorCommand: async (id) => {
    set((state) => ({ cursorCommands: state.cursorCommands.filter((entry) => entry.id !== id) }))
    try {
      await api.assistant.removeCursorCommand(id)
    } catch (error) {
      toast(error)
    }
  },

  exportSkills: async () => {
    try {
      const { bundle } = await api.assistant.exportSkills()
      downloadSkillBundle(bundle)
    } catch (error) {
      toast(error)
    }
  },

  importSkills: async (entries) => {
    try {
      return await api.assistant.importSkills(entries)
    } catch (error) {
      toast(error)
      return null
    }
  },

  applySkill: (skill) => {
    // The pins a skill names replace this turn's rather than joining them: the two rows of chips, and the
    // model chip beside them, then say exactly what the skill promised, which is the point of saving one.
    replaceDraft(get().activeId, {
      turnTools: [...skill.tools].slice(0, MAX_TURN_TOOLS),
      turnScopes: [...skill.scopes].slice(0, MAX_TURN_SCOPES),
    })
    if (skill.modelId && skill.modelId !== get().settings?.activeModelId) void get().activateModel(skill.modelId)
  },

  addTurnTool: (name) => {
    const state = get()
    if (state.turnTools.includes(name)) return
    replaceDraft(state.activeId, { turnTools: [...state.turnTools, name].slice(0, MAX_TURN_TOOLS) })
  },

  dropTurnTool: (name) => replaceDraft(get().activeId, { turnTools: get().turnTools.filter((entry) => entry !== name) }),

  addTurnScope: (scope) => {
    const state = get()
    if (state.turnScopes.some((entry) => entry.id === scope.id)) return
    replaceDraft(state.activeId, { turnScopes: [...state.turnScopes, scope].slice(0, MAX_TURN_SCOPES) })
  },

  dropTurnScope: (id) => replaceDraft(get().activeId, { turnScopes: get().turnScopes.filter((entry) => entry.id !== id) }),

  setWebSearch: (value) => set({ webSearch: value }),

  /**
   * Arming, or unarming, the comparison for this thread.
   *
   * Switching it off drops the second model too: the pair is one decision, and a remembered half of it
   * would be there waiting for the next time the reader turns the switch on.
   */
  setNoteContext: (on) => set({ noteContextOn: on }),
  setSubscriptionContext: (value) => set({ subscriptionContext: value }),
  setDockSurface: (surface) => set({ dockSurface: surface }),
  setPageContext: (value) => set({ pageContext: value }),
  setPageContextOn: (on) => set({ pageContextOn: on }),
  setTodoContext: (value) => set({ todoContext: value }),
  setTodoContextOn: (on) => set({ todoContextOn: on }),
  setProjectContext: (value) => set({ projectContext: value }),
  setEmailContext: (value) => set({ emailContext: value }),
  setEmailContextOn: (on) => set({ emailContextOn: on }),
  setNavContext: (value) => set({ navContext: value }),
  setNavContextOn: (on) => set({ navContextOn: on }),
  setDatabaseContext: (value) => set({ databaseContext: value }),
  setDatabaseContextOn: (on) => set({ databaseContextOn: on }),
  setMusicContext: (value) => set({ musicContext: value }),
  setMusicContextOn: (on) => set({ musicContextOn: on }),
  setInknoteContext: (value) => set({ inknoteContext: value }),
  setInknoteContextOn: (on) => set({ inknoteContextOn: on }),
  setFolderContext: (on) => set({ folderContextOn: on }),

  setCanvasContext: (on) => set({ canvasContextOn: on }),

  seedComposer: (text) => set((state) => ({ composerSeed: text, composerSeedId: state.composerSeedId + 1 })),

  clearComposerSeed: () => set({ composerSeed: null }),
  } satisfies Partial<AssistantState>
}
