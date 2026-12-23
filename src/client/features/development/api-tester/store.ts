import { create } from 'zustand'
import { API_TESTER_STATE_VERSION, HISTORY_LIMIT, HISTORY_PINNED_LIMIT, MAX_RETAINED_RESPONSE_RESULTS } from '@shared/development/api-tester/limits'
import { newApiTesterId } from '@shared/development/api-tester/ids'
import { defaultState, normalizeState, stateVersionOf } from '@shared/development/api-tester/state'
import type {
  ApiTesterState,
  CollectionNode,
  EnvVariable,
  Environment,
  HistoryEntry,
  ResponseResult,
  TagNode,
  TestResult,
  ToolsSettings,
  Workspace,
} from '@shared/development/api-tester/types'
import { ApiError } from '../../../lib/api'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { errorMessage } from './api'
import * as api from './api'
import { StateSaver } from './persistence'
import type { ScriptLog } from './lib/script-vm'
import { closeAllWsSessions, closeWsSession } from './ws-session'
import { cancelAllRequests, discardRequest } from './lib/inflight'
import { canMove, childrenOf, duplicateSubtree, reordered, subtreeIds, tagDescendantIds } from './lib/tree'
import { fileIdsOfNode, fileIdReferencedByOtherNodes } from './lib/files'

const LAST_WORKSPACE_KEY = 'inkstone.development.api-tester.last-workspace'
const TABS_KEY_PREFIX = 'inkstone.development.api-tester.tabs.'

/** The tab strip a workspace was left with, so a reload lands where the reader was. */
interface StoredTabs {
  tabs: string[]
  activeId: string | null
}

function readStoredTabs(workspaceId: string): StoredTabs | null {
  try {
    const raw = localStorage.getItem(`${TABS_KEY_PREFIX}${workspaceId}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<StoredTabs>
    if (!Array.isArray(parsed.tabs)) return null
    return {
      tabs: parsed.tabs.filter((id): id is string => typeof id === 'string'),
      activeId: typeof parsed.activeId === 'string' ? parsed.activeId : null,
    }
  } catch (error) {
    console.warn('[inkstone] API Tester tabs could not be restored', error)
    return null
  }
}

function readLastWorkspace(): string | null {
  try {
    return localStorage.getItem(LAST_WORKSPACE_KEY)
  } catch (error) {
    console.warn('[inkstone] API Tester workspace preference could not be read', error)
    return null
  }
}

function writeLastWorkspace(id: string): void {
  try {
    localStorage.setItem(LAST_WORKSPACE_KEY, id)
  } catch (error) {
    console.warn('[inkstone] API Tester workspace preference could not be saved', error)
  }
}

export interface ApiTesterStore {
  loaded: boolean
  loading: boolean
  loadError: string | null
  saving: boolean
  saveError: string | null
  conflict: boolean
  /** The schema version that made the stored copy read-only, or `null` when this client may write. */
  readOnlyVersion: number | null
  workspaces: Workspace[]
  activeWorkspaceId: string
  state: ApiTesterState
  activeId: string | null
  openTabs: string[]
  results: Record<string, ResponseResult>
  loadingTabs: Record<string, boolean>
  testResults: Record<string, { results: TestResult[]; error?: string; logs: ScriptLog[]; logsTruncated: boolean }>
  historyLoading: boolean
  historyError: string | null

  initialize: () => Promise<void>
  reloadWorkspace: () => Promise<void>
  switchWorkspace: (id: string) => Promise<void>
  createWorkspace: (name: string, color: string) => Promise<void>
  renameWorkspace: (id: string, name: string) => Promise<void>
  setWorkspaceColor: (id: string, color: string) => Promise<void>
  deleteWorkspace: (id: string) => Promise<void>

  patchState: (updater: (state: ApiTesterState) => ApiTesterState) => void
  /** Replaces the whole workspace state, dropping tabs and results whose nodes no longer exist. */
  replaceState: (next: ApiTesterState) => void
  updateNode: (id: string, patch: Partial<CollectionNode>) => void
  addNode: (node: Omit<CollectionNode, 'order'>) => void
  deleteNode: (id: string) => void
  duplicateNode: (id: string, suffix: string) => void
  moveNode: (id: string, parentId: string | null) => void
  reorderNodes: (parentId: string | null, orderedIds: string[]) => void

  openTab: (id: string) => void
  closeTab: (id: string) => void
  closeOtherTabs: (id: string) => void
  closeAllTabs: () => void
  reorderTabs: (fromId: string, toId: string) => void
  setActiveTab: (id: string | null) => void
  setResult: (id: string, result: ResponseResult | null) => void
  setTabLoading: (id: string, loading: boolean) => void
  setTestResults: (id: string, results: { results: TestResult[]; error?: string; logs: ScriptLog[]; logsTruncated: boolean } | null) => void
  loadHistory: () => Promise<void>
  appendHistoryLocal: (entry: HistoryEntry) => void
  removeHistoryEntry: (id: string) => void
  setHistoryPinnedLocal: (id: string, pinned: boolean) => void
  clearHistoryLocal: () => void

  addTag: (name: string, color: string, parentId: string | null) => void
  updateTag: (id: string, patch: Partial<Pick<TagNode, 'name' | 'color' | 'parentId'>>) => void
  deleteTag: (id: string) => void
  addEnvironment: (name: string) => string
  updateEnvironment: (id: string, patch: Partial<Pick<Environment, 'name' | 'variables' | 'color'>>) => void
  deleteEnvironment: (id: string) => void
  setActiveEnvironment: (id: string | null) => void
  setGlobalVariables: (variables: EnvVariable[]) => void
  setCollectionVariables: (variables: EnvVariable[]) => void
  patchSettings: (patch: Partial<ToolsSettings>) => void

  dismissConflict: () => void
  keepLocalConflict: () => Promise<void>
  retrySave: () => void
  flush: () => Promise<void>
}

let saver: StateSaver | null = null
let initialization: Promise<void> | null = null
let pagehideInstalled = false
let workspaceLoadSequence = 0

function flushBeforeLeaving(): void {
  saver?.flushOnHide()
}

function installPagehide(): void {
  if (pagehideInstalled || typeof window === 'undefined') return
  pagehideInstalled = true
  window.addEventListener('pagehide', flushBeforeLeaving)
  // A page restored from bfcache never saw the answer to its keepalive write, so the revision it
  // holds may be one the server has already moved past. Reading the revision back is the only way to
  // avoid turning the next save into a conflict whose only exit is discarding the reader's work.
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted || !saver?.tookKeepaliveWrite()) return
    void resyncRevision()
  })
}

async function resyncRevision(): Promise<void> {
  const activeSaver = saver
  if (!activeSaver) return
  const workspaceId = useApiTesterStore.getState().activeWorkspaceId
  if (!workspaceId) return
  try {
    const response = await api.getState(workspaceId)
    activeSaver.setRev(response.rev)
  } catch (error) {
    // Without the revision nothing can be written safely, so stop rather than guess and overwrite.
    console.warn('[inkstone] API Tester revision could not be re-read after a restore', error)
    activeSaver.block()
    useApiTesterStore.setState({ conflict: true, saving: false })
  }
}

export const useApiTesterStore = create<ApiTesterStore>((set, get) => {
  const markDirty = () => saver?.markDirty()

  /**
   * Rewrites one parent's children to a dense `1..n`.
   *
   * Deleting or moving a node leaves a hole in the parent it left; the tree only sorts by `order`, so
   * a hole is harmless until the next copy or insert reuses the number. Renumbering at the edit keeps
   * the invariant instead of repairing it on every load.
   */
  const renumberSiblings = (parentId: string | null) => {
    const siblings = childrenOf(get().state.nodes, parentId)
    if (siblings.every((node, index) => node.order === index + 1)) return
    get().reorderNodes(parentId, siblings.map((node) => node.id))
  }

  /** Writes the tab strip for the active workspace; a reload reads it back through `readStoredTabs`. */
  const rememberTabs = () => {
    const snapshot = get()
    if (!snapshot.activeWorkspaceId) return
    try {
      localStorage.setItem(
        `${TABS_KEY_PREFIX}${snapshot.activeWorkspaceId}`,
        JSON.stringify({ tabs: snapshot.openTabs, activeId: snapshot.activeId } satisfies StoredTabs),
      )
    } catch (error) {
      console.warn('[inkstone] API Tester tabs could not be saved', error)
    }
  }

  /** Closing a tab also ends the work it owned, so the socket and request do not outlive it. */
  const releaseTabs = (ids: readonly string[]) => {
    for (const id of ids) {
      discardRequest(id)
      closeWsSession(id)
    }
  }

  const ensureSaver = () => {
    if (saver) return saver
    saver = new StateSaver({
      read: () => {
        const snapshot = get()
        return snapshot.activeWorkspaceId ? { state: snapshot.state, workspaceId: snapshot.activeWorkspaceId } : null
      },
      onSaving: () => set({ saving: true, saveError: null }),
      onSaved: () => set({ saving: false, saveError: null }),
      onConflict: () => set({ saving: false, conflict: true }),
      onError: (message) => set({ saving: false, saveError: message }),
    })
    installPagehide()
    return saver
  }

  const loadWorkspace = async (id: string) => {
    const sequence = ++workspaceLoadSequence
    set({ loading: true, loadError: null })
    const activeSaver = ensureSaver()
    try {
      if (id === get().activeWorkspaceId) await activeSaver.flush()
      if (sequence !== workspaceLoadSequence) return
      const response = await api.getState(id)
      if (sequence !== workspaceLoadSequence) return
      const state = normalizeState({ ...response.data, workspaceId: id }, id)
      activeSaver.setRev(response.rev)
      // A copy written by a newer schema may hold fields this build would drop on the next save, so the
      // saver is blocked before the reader can touch anything. Everything stays visible; only writing
      // is refused, and the banner says so.
      const storedVersion = stateVersionOf(response.data)
      const newerSchema = storedVersion > API_TESTER_STATE_VERSION
      if (newerSchema) activeSaver.block()
      set({
        state,
        activeWorkspaceId: id,
        loaded: true,
        loading: false,
        conflict: false,
        readOnlyVersion: newerSchema ? storedVersion : null,
        activeId: null,
        openTabs: [],
        results: {},
        loadingTabs: {},
        testResults: {},
        historyLoading: false,
        historyError: null,
      })
      writeLastWorkspace(id)
      // The strip the reader left is restored when its ids still exist; a pruned id just drops out.
      const stored = readStoredTabs(id)
      const requestIds = new Set(state.nodes.filter((node) => node.type === 'request').map((node) => node.id))
      const restored = (stored?.tabs ?? []).filter((tabId) => requestIds.has(tabId))
      if (restored.length > 0) {
        const restoredActive = stored?.activeId && restored.includes(stored.activeId) ? stored.activeId : restored[0]!
        set({ openTabs: restored, activeId: restoredActive })
      } else {
        const first = state.nodes.find((node) => node.type === 'request')
        if (first) set({ activeId: first.id, openTabs: [first.id] })
      }
    } catch (error) {
      if (sequence !== workspaceLoadSequence) return
      if (error instanceof ApiError && error.status === 404) {
        const state = defaultState(id)
        activeSaver.setRev(0)
        set({
          state,
          activeWorkspaceId: id,
          loaded: true,
          loading: false,
          conflict: false,
          readOnlyVersion: null,
          activeId: null,
          openTabs: [],
          results: {},
          loadingTabs: {},
          testResults: {},
          historyLoading: false,
          historyError: null,
        })
        writeLastWorkspace(id)
        return
      }
      // The switch never committed `activeWorkspaceId`, so the workspace the reader was already on is
      // still the one in the store. Taking the screen over would hide work that is still usable.
      if (get().loaded) {
        set({ loading: false })
        useUi.getState().toast({ title: t('development.apitester.load_failed', { msg: errorMessage(error) }), tone: 'danger' })
        return
      }
      set({ loading: false, loaded: true, loadError: errorMessage(error) })
    }
  }

  return {
    loaded: false,
    loading: true,
    loadError: null,
    saving: false,
    saveError: null,
    conflict: false,
    readOnlyVersion: null,
    workspaces: [],
    activeWorkspaceId: '',
    state: defaultState(''),
    activeId: null,
    openTabs: [],
    results: {},
    loadingTabs: {},
    testResults: {},
    historyLoading: false,
    historyError: null,

    initialize: () => {
      if (initialization) return initialization
      set({ loading: true, loadError: null })
      initialization = (async () => {
      try {
        const workspaces = await api.listWorkspaces()
        const remembered = readLastWorkspace()
        const active = workspaces.find((workspace) => workspace.id === remembered) ?? workspaces[0]
        if (!active) {
          set({ loading: false, loaded: true, loadError: t('development.apitester.error.no_workspace') })
          return
        }
        set({ workspaces })
        await loadWorkspace(active.id)
      } catch (error) {
        set({ loading: false, loaded: true, loadError: errorMessage(error) })
      }
      })().finally(() => {
        if (!get().loaded || get().loadError) initialization = null
      })
      return initialization
    },

    reloadWorkspace: async () => {
      const id = get().activeWorkspaceId
      if (!id) return
      await loadWorkspace(id)
    },

    switchWorkspace: async (id) => {
      if (id === get().activeWorkspaceId) return
      await saver?.flush()
      cancelAllRequests()
      closeAllWsSessions()
      // `loadWorkspace` commits the id together with the state it loaded, so a failure here leaves the
      // reader on the workspace they were already using instead of pairing one workspace's id with
      // another's state.
      await loadWorkspace(id)
    },

    createWorkspace: async (name, color) => {
      const result = await api.createWorkspace(name, color)
      set({ workspaces: result.workspaces })
      await get().switchWorkspace(result.workspace.id)
    },

    renameWorkspace: async (id, name) => {
      set({ workspaces: await api.updateWorkspace(id, { name }) })
    },

    setWorkspaceColor: async (id, color) => {
      set({ workspaces: await api.updateWorkspace(id, { color }) })
    },

    deleteWorkspace: async (id) => {
      const active = get().activeWorkspaceId === id
      // The pending edits go in before the row disappears: afterwards there is nothing to write them to.
      if (active) await saver?.flush()
      const workspaces = await api.deleteWorkspace(id)
      set({ workspaces })
      if (!active) return
      // Nothing may be written under an id that no longer exists, or the debounce and its retries would
      // spend three attempts failing against a row the server has already deleted. The next successful
      // load re-enables the saver through `setRev`.
      saver?.block()
      const next = workspaces[0]
      if (next) {
        set({ activeWorkspaceId: '' })
        await loadWorkspace(next.id)
      }
    },

    patchState: (updater) => {
      set((snapshot) => ({ state: updater(snapshot.state) }))
      markDirty()
    },

    replaceState: (next) => {
      const live = new Set(next.nodes.filter((node) => node.type === 'request').map((node) => node.id))
      const snapshot = get()
      const openTabs = snapshot.openTabs.filter((id) => live.has(id))
      const keep = <T,>(record: Record<string, T>) =>
        Object.fromEntries(Object.entries(record).filter(([id]) => live.has(id)))
      set({
        state: { ...next, history: snapshot.state.history },
        openTabs,
        activeId: snapshot.activeId && live.has(snapshot.activeId) ? snapshot.activeId : (openTabs[0] ?? null),
        results: keep(snapshot.results),
        loadingTabs: keep(snapshot.loadingTabs),
        testResults: keep(snapshot.testResults),
      })
      markDirty()
      rememberTabs()
    },

    updateNode: (id, patch) => {
      get().patchState((state) => ({
        ...state,
        nodes: state.nodes.map((node) => (node.id === id ? { ...node, ...patch, updatedAt: Date.now() } : node)),
      }))
    },

    addNode: (node) => {
      const siblings = get().state.nodes.filter((entry) => entry.parentId === node.parentId)
      const order = siblings.reduce((max, entry) => Math.max(max, entry.order), 0) + 1
      get().patchState((state) => ({ ...state, nodes: [...state.nodes, { ...node, order }] }))
      if (node.type === 'request') get().openTab(node.id)
    },

    deleteNode: (id) => {
      const before = get().state.nodes
      const removedParentId = before.find((node) => node.id === id)?.parentId ?? null
      const removed = subtreeIds(before, id)
      const removedFileIds = new Set<string>()
      for (const node of before) {
        if (removed.has(node.id)) for (const fileId of fileIdsOfNode(node)) removedFileIds.add(fileId)
      }
      for (const removedId of removed) {
        closeWsSession(removedId)
        discardRequest(removedId)
      }
      get().patchState((state) => {
        const remaining = state.nodes.filter((node) => !removed.has(node.id))
        const siblings = childrenOf(remaining, removedParentId)
        const dense = siblings.every((node, index) => node.order === index + 1)
        return {
          ...state,
          nodes: dense ? remaining : reordered(remaining, removedParentId, siblings.map((node) => node.id)),
        }
      })
      const snapshot = get()
      set({
        openTabs: snapshot.openTabs.filter((tab) => !removed.has(tab)),
        results: Object.fromEntries(Object.entries(snapshot.results).filter(([key]) => !removed.has(key))),
        loadingTabs: Object.fromEntries(Object.entries(snapshot.loadingTabs).filter(([key]) => !removed.has(key))),
        testResults: Object.fromEntries(Object.entries(snapshot.testResults).filter(([key]) => !removed.has(key))),
        activeId: snapshot.activeId && removed.has(snapshot.activeId) ? (snapshot.openTabs.find((tab) => !removed.has(tab)) ?? null) : snapshot.activeId,
      })
      for (const fileId of removedFileIds) {
        if (!fileIdReferencedByOtherNodes(snapshot.state.nodes, fileId)) {
          void api.deleteFile(fileId).catch((error) => {
            console.warn('[inkstone] API Tester node file could not be deleted', error)
          })
        }
      }
      rememberTabs()
    },

    duplicateNode: (id, suffix) => {
      const copies = duplicateSubtree(get().state.nodes, id, suffix)
      if (copies.length === 0) return
      get().patchState((state) => ({ ...state, nodes: [...state.nodes, ...copies] }))
      const root = copies[0]
      if (root?.type === 'request') get().openTab(root.id)
    },

    moveNode: (id, parentId) => {
      const nodes = get().state.nodes
      if (!canMove(nodes, id, parentId)) return
      const sourceParentId = nodes.find((node) => node.id === id)?.parentId ?? null
      const order = nodes.filter((node) => node.parentId === parentId).reduce((max, node) => Math.max(max, node.order), 0) + 1
      get().patchState((state) => {
        let next = state.nodes.map((node) =>
          node.id === id ? { ...node, parentId, order, updatedAt: Date.now() } : node,
        )
        const touched = sourceParentId !== parentId ? [sourceParentId, parentId] : [parentId]
        for (const parent of touched) {
          const siblings = childrenOf(next, parent)
          if (siblings.every((node, index) => node.order === index + 1)) continue
          next = reordered(next, parent, siblings.map((node) => node.id))
        }
        return { ...state, nodes: next }
      })
    },

    reorderNodes: (parentId, orderedIds) => {
      get().patchState((state) => ({ ...state, nodes: reordered(state.nodes, parentId, orderedIds) }))
    },

    openTab: (id) => {
      set((snapshot) => ({
        openTabs: snapshot.openTabs.includes(id) ? snapshot.openTabs : [...snapshot.openTabs, id],
        activeId: id,
      }))
      rememberTabs()
    },

    closeTab: (id) => {
      const snapshot = get()
      discardRequest(id)
      // A socket belongs to the tab that opened it: closing the tab without closing the socket left a
      // live connection counting against the account's ceiling with nothing on screen to close it.
      closeWsSession(id)
      const index = snapshot.openTabs.indexOf(id)
      const openTabs = snapshot.openTabs.filter((tab) => tab !== id)
      const activeId = snapshot.activeId === id ? (openTabs[index] ?? openTabs[index - 1] ?? openTabs[0] ?? null) : snapshot.activeId
      const results = { ...snapshot.results }
      const loadingTabs = { ...snapshot.loadingTabs }
      const testResults = { ...snapshot.testResults }
      delete results[id]
      delete loadingTabs[id]
      delete testResults[id]
      set({ openTabs, activeId, results, loadingTabs, testResults })
      rememberTabs()
    },

    closeOtherTabs: (id) => {
      const snapshot = get()
      if (!snapshot.openTabs.includes(id)) return
      releaseTabs(snapshot.openTabs.filter((tab) => tab !== id))
      const keepOnly = <T,>(record: Record<string, T>) => (record[id] === undefined ? {} : { [id]: record[id]! })
      set({
        openTabs: [id],
        activeId: id,
        results: keepOnly(snapshot.results),
        loadingTabs: keepOnly(snapshot.loadingTabs),
        testResults: keepOnly(snapshot.testResults),
      })
      rememberTabs()
    },

    closeAllTabs: () => {
      const snapshot = get()
      releaseTabs(snapshot.openTabs)
      set({ openTabs: [], activeId: null, results: {}, loadingTabs: {}, testResults: {} })
      rememberTabs()
    },

    reorderTabs: (fromId, toId) => {
      const snapshot = get()
      const from = snapshot.openTabs.indexOf(fromId)
      const to = snapshot.openTabs.indexOf(toId)
      if (from < 0 || to < 0 || from === to) return
      const openTabs = [...snapshot.openTabs]
      openTabs.splice(from, 1)
      openTabs.splice(to, 0, fromId)
      set({ openTabs })
      rememberTabs()
    },

    setActiveTab: (id) => {
      set({ activeId: id })
      rememberTabs()
    },

    setResult: (id, result) => {
      set((snapshot) => {
        const results = { ...snapshot.results }
        if (!result) {
          delete results[id]
          return { results }
        }
        delete results[id]
        results[id] = result
        const keys = Object.keys(results)
        if (keys.length > MAX_RETAINED_RESPONSE_RESULTS) {
          const protectedIds = new Set([id, snapshot.activeId].filter((key): key is string => Boolean(key)))
          const evictable = keys.filter((key) => !protectedIds.has(key))
          const excess = keys.length - MAX_RETAINED_RESPONSE_RESULTS
          for (const key of evictable.slice(0, excess)) delete results[key]
        }
        return { results }
      })
    },

    setTabLoading: (id, loading) => {
      set((snapshot) => {
        const loadingTabs = { ...snapshot.loadingTabs }
        if (loading) loadingTabs[id] = true
        else delete loadingTabs[id]
        return { loadingTabs }
      })
    },

    setTestResults: (id, results) => {
      set((snapshot) => {
        const testResults = { ...snapshot.testResults }
        if (results) testResults[id] = results
        else delete testResults[id]
        return { testResults }
      })
    },

    loadHistory: async () => {
      const workspaceId = get().activeWorkspaceId
      if (!workspaceId) return
      set({ historyLoading: true, historyError: null })
      try {
        const rows = await api.listHistory(workspaceId)
        // The workspace may have been switched while the request was in flight.
        if (get().activeWorkspaceId !== workspaceId) return
        set((snapshot) => {
          const byId = new Map(snapshot.state.history.map((entry) => [entry.id, entry]))
          for (const entry of rows) byId.set(entry.id, entry)
          const entries = [...byId.values()]
          const history = [
            ...entries.filter((entry) => entry.pinned).slice(0, HISTORY_PINNED_LIMIT),
            ...entries
              .filter((entry) => !entry.pinned)
              .sort((left, right) => right.ts - left.ts)
              .slice(0, HISTORY_LIMIT),
          ]
          return { state: { ...snapshot.state, history }, historyLoading: false, historyError: null }
        })
      } catch (error) {
        set({ historyLoading: false, historyError: errorMessage(error) })
      }
    },

    appendHistoryLocal: (entry) => {
      set((snapshot) => {
        const merged = [entry, ...snapshot.state.history]
        const pinned = merged.filter((item) => item.pinned)
        const recent = merged.filter((item) => !item.pinned).slice(0, HISTORY_LIMIT)
        return { state: { ...snapshot.state, history: [...pinned, ...recent] } }
      })
    },

    removeHistoryEntry: (id) => {
      set((snapshot) => ({
        state: { ...snapshot.state, history: snapshot.state.history.filter((entry) => entry.id !== id) },
      }))
    },

    setHistoryPinnedLocal: (id, pinned) => {
      set((snapshot) => ({
        state: {
          ...snapshot.state,
          history: snapshot.state.history
            .map((entry) => (entry.id === id ? { ...entry, pinned } : entry))
            .sort((left, right) => Number(Boolean(right.pinned)) - Number(Boolean(left.pinned)) || right.ts - left.ts),
        },
      }))
    },

    clearHistoryLocal: () => {
      set((snapshot) => ({ state: { ...snapshot.state, history: [] } }))
    },

    addTag: (name, color, parentId) => {
      get().patchState((state) => ({
        ...state,
        tags: [
          ...state.tags,
          {
            id: newApiTesterId(),
            name,
            color,
            parentId,
            sortOrder: state.tags.length,
            createdAt: Math.floor(Date.now() / 1000),
          },
        ],
      }))
    },

    updateTag: (id, patch) => {
      get().patchState((state) => ({
        ...state,
        tags: state.tags.map((tag) => (tag.id === id ? { ...tag, ...patch } : tag)),
      }))
    },

    deleteTag: (id) => {
      get().patchState((state) => {
        const removed = tagDescendantIds(state.tags, id)
        return {
          ...state,
          tags: state.tags.filter((tag) => !removed.has(tag.id)),
          nodes: state.nodes.map((node) =>
            node.tags.some((tagId) => removed.has(tagId))
              ? { ...node, tags: node.tags.filter((tagId) => !removed.has(tagId)), updatedAt: Date.now() }
              : node,
          ),
        }
      })
    },

    addEnvironment: (name) => {
      const id = newApiTesterId()
      get().patchState((state) => ({
        ...state,
        environments: [...state.environments, { id, name, variables: [] }],
        activeEnvId: state.activeEnvId ?? id,
      }))
      return id
    },

    updateEnvironment: (id, patch) => {
      get().patchState((state) => ({
        ...state,
        environments: state.environments.map((environment) => (environment.id === id ? { ...environment, ...patch } : environment)),
      }))
    },

    deleteEnvironment: (id) => {
      get().patchState((state) => {
        const environments = state.environments.filter((environment) => environment.id !== id)
        return {
          ...state,
          environments,
          activeEnvId: state.activeEnvId === id ? (environments[0]?.id ?? null) : state.activeEnvId,
        }
      })
    },

    setActiveEnvironment: (id) => {
      get().patchState((state) => ({ ...state, activeEnvId: id }))
    },

    setGlobalVariables: (variables) => {
      get().patchState((state) => ({ ...state, globalVariables: variables }))
    },

    setCollectionVariables: (variables) => {
      get().patchState((state) => ({ ...state, collectionVariables: variables }))
    },

    patchSettings: (patch) => {
      get().patchState((state) => ({ ...state, settings: { ...state.settings, ...patch } }))
    },

    dismissConflict: () => {
      set({ conflict: false })
      void get().reloadWorkspace()
    },

    keepLocalConflict: async () => {
      const workspaceId = get().activeWorkspaceId
      if (!workspaceId) return
      const activeSaver = ensureSaver()
      try {
        // The revision the server holds now is the only safe base for the local copy; without reading
        // it back, "keep mine" would just be the same conflict again.
        const response = await api.getState(workspaceId)
        activeSaver.rebase(response.rev)
        set({ conflict: false })
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
          activeSaver.rebase(0)
          set({ conflict: false })
          return
        }
        useUi.getState().toast({ title: t('development.apitester.load_failed', { msg: errorMessage(error) }), tone: 'danger' })
      }
    },

    retrySave: () => {
      ensureSaver().retryNow()
    },

    flush: async () => {
      await saver?.flush()
    },
  }
})
