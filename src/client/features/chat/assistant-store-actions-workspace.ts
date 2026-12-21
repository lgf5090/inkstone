
import { api } from '../../lib/api'
import type { AssistantState } from './assistant-store-types'
import { toast } from './assistant-store-support'

let notificationsRequest: Promise<void> | null = null
import type { AssistantStoreGet, AssistantStoreSet } from './assistant-store-types'

export function createWorkspaceActions(set: AssistantStoreSet, get: AssistantStoreGet) {
  return {
  loadProjects: async () => {
    try {
      const result = await api.assistant.projects()
      set({ projects: result.projects })
    } catch (error) {
      toast(error)
    }
  },

  addProject: async (name) => {
    try {
      await api.assistant.createProject({ name })
      await get().loadProjects()
    } catch (error) {
      toast(error)
    }
  },

  removeProject: async (id) => {
    try {
      await api.assistant.deleteProject(id)
      await get().loadProjects()
    } catch (error) {
      toast(error)
    }
  },

  loadKnowledgeBases: async () => {
    try {
      const result = await api.assistant.knowledgeBases()
      set({ knowledgeBases: result.knowledgeBases })
    } catch (error) {
      toast(error)
    }
  },

  createKnowledgeBase: async (body) => {
    try {
      const result = await api.assistant.createKnowledgeBase(body)
      await get().loadKnowledgeBases()
      return result.knowledgeBase
    } catch (error) {
      toast(error)
      return null
    }
  },

  updateKnowledgeBase: async (id, body) => {
    try {
      const result = await api.assistant.updateKnowledgeBase(id, body)
      await get().loadKnowledgeBases()
      return result.knowledgeBase
    } catch (error) {
      toast(error)
      return null
    }
  },

  deleteKnowledgeBase: async (id) => {
    try {
      await api.assistant.deleteKnowledgeBase(id)
      await get().loadKnowledgeBases()
    } catch (error) {
      toast(error)
    }
  },

  loadAutomations: async () => {
    try {
      const result = await api.assistant.automations()
      set({ automations: result.automations, runs: result.runs })
    } catch (error) {
      toast(error)
    }
  },

  addAutomation: async (body) => {
    try {
      await api.assistant.createAutomation(body)
      await get().loadAutomations()
      return true
    } catch (error) {
      toast(error)
      return false
    }
  },

  toggleAutomation: async (automation) => {
    try {
      await api.assistant.updateAutomation(automation.id, { enabled: !automation.enabled })
      await get().loadAutomations()
    } catch (error) {
      toast(error)
    }
  },

  updateAutomation: async (id, body) => {
    try {
      await api.assistant.updateAutomation(id, body)
      await get().loadAutomations()
    } catch (error) {
      toast(error)
    }
  },

  removeAutomation: async (id) => {
    try {
      await api.assistant.deleteAutomation(id)
      await get().loadAutomations()
    } catch (error) {
      toast(error)
    }
  },

  loadNotifications: async () => {
    if (notificationsRequest) return notificationsRequest
    notificationsRequest = (async () => {
      try {
        const result = await api.assistant.notifications()
        set({ notifications: result.notifications, unread: result.unread })
      } catch (error) {
        toast(error)
      } finally {
        notificationsRequest = null
      }
    })()
    return notificationsRequest
  },

  markRead: async (id) => {
    try {
      const result = await api.assistant.markNotificationsRead(id)
      set({ unread: result.unread })
      await get().loadNotifications()
    } catch (error) {
      toast(error)
    }
  },

  removeNotification: async (id) => {
    try {
      const result = await api.assistant.deleteNotification(id)
      set({ unread: result.unread })
      await get().loadNotifications()
    } catch (error) {
      toast(error)
    }
  },
  } satisfies Partial<AssistantState>
}
