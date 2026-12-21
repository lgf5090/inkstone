
import { type AssistantMcpToolMode } from '@shared/assistant'
import { api } from '../../lib/api'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import type { AssistantState } from './assistant-store-types'
import { toast, failureLine, reportFailure, followedPopup } from './assistant-store-support'
import type { AssistantStoreGet, AssistantStoreSet } from './assistant-store-types'

export function createMcpActions(set: AssistantStoreSet, get: AssistantStoreGet) {
  return {
  loadMcp: async () => {
    set({ mcpCatalogLoading: true })
    try {
      const [servers, listing] = await Promise.all([api.assistant.mcpServers(), api.assistant.mcpTools()])
      set({ mcpServers: servers.servers, mcpCatalog: listing.servers, mcpProblems: listing.problems })
    } catch (error) {
      toast(error)
    } finally {
      set({ mcpCatalogLoading: false })
    }
  },

  addMcpServer: async (body, report) => {
    try {
      await api.assistant.createMcpServer(body)
      await get().loadMcp()
      return true
    } catch (error) {
      reportFailure(error, report)
      return false
    }
  },

  patchMcpServer: async (id, body, report) => {
    try {
      await api.assistant.patchMcpServer(id, body)
      await get().loadMcp()
      return true
    } catch (error) {
      reportFailure(error, report)
      return false
    }
  },

  setMcpToolModes: async (server, modes) => {
    // The server's own answer is the default, so a tool set back to it is not an exception and is dropped:
    // that is what keeps the map a list of the tools the reader actually disagreed about, and what makes
    // "follow the server again" reachable without a fourth option on every row.
    const next: Record<string, AssistantMcpToolMode> = { ...server.toolModes }
    for (const [remoteName, mode] of Object.entries(modes)) {
      if (mode === server.toolMode) delete next[remoteName]
      else next[remoteName] = mode
    }
    await get().patchMcpServer(server.id, { toolModes: next })
  },

  removeMcpServer: async (id) => {
    try {
      await api.assistant.removeMcpServer(id)
      await get().loadMcp()
    } catch (error) {
      toast(error)
    }
  },

  /**
   * Send the reader through the third party's own login, and come back when they have.
   *
   * The address is opened as a popup rather than navigated to: this screen holds a form somebody may be
   * half way through typing, and a page that leaves to log in and returns to nothing is the oldest complaint
   * about this kind of flow. When the popup closes the list is read again, because the answer to "did it
   * work" is on the server and nowhere else.
   */
  authorizeMcp: async (id) => {
    try {
      const { url } = await api.assistant.authorizeMcpServer(id)
      const tab = window.open(url, 'inkstone-mcp-oauth', 'popup=yes,width=520,height=720')
      if (!tab) {
        // Blocked, not failed: the reader's provider never saw them. Saying where the address went would
        // be a second way to leak a state parameter, so the answer is simply to allow the popup.
        useUi.getState().toast({ title: t('assistant.mcp.authorize_blocked'), tone: 'danger' })
        return false
      }
      await followedPopup(tab)
      await get().loadMcp()
      return true
    } catch (error) {
      toast(error)
      return false
    }
  },

  revokeMcp: async (id) => {
    try {
      await api.assistant.revokeMcpServer(id)
      await get().loadMcp()
    } catch (error) {
      toast(error)
    }
  },

  revokeMcpClient: async (id) => {
    try {
      const { revokedAtIssuer } = await api.assistant.revokeMcpClient(id)
      await get().loadMcp()
      // The difference between the two outcomes is not a failure: a client the reader registered by hand has
      // nothing at the far end to delete, and saying "withdrawn here only" is the honest answer.
      useUi.getState().toast({
        title: t(revokedAtIssuer ? 'assistant.mcp.client_revoked' : 'assistant.mcp.client_revoked_local'),
        tone: revokedAtIssuer ? 'success' : 'default',
      })
      return revokedAtIssuer
    } catch (error) {
      toast(error)
      return false
    }
  },

  loadMcpServers: async () => {
    try {
      const { servers } = await api.assistant.mcpServers()
      set({ mcpServers: servers })
    } catch (error) {
      // Naming whose call a past chip was is decoration: a thread has to open whether or not this lands.
      console.warn('[inkstone] the MCP server list could not be read', error)
    }
  },

  replayMcpTool: async (conversationId, messageId, toolId) => {
    try {
      return await api.assistant.replayMcpTool(conversationId, messageId, toolId)
    } catch (error) {
      return { ok: false, error: failureLine(error, String(error)), result: '' }
    }
  },

  loadMcpServer: async (id) => {
    try {
      return await api.assistant.mcpServer(id)
    } catch (error) {
      toast(error)
      return null
    }
  },

  testMcpServer: async (id, headers) => {
    try {
      const result = await api.assistant.testMcpServer(id, headers)
      await get().loadMcp()
      return { ok: result.ok, error: result.error, count: result.tools.length }
    } catch (error) {
      return { ok: false, error: failureLine(error, String(error)), count: 0 }
    }
  },
  } satisfies Partial<AssistantState>
}
