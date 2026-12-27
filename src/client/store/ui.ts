/** The shared UI store: layout, navigation, workspace tabs, dialogs, toasts and appearance. */
import { create } from 'zustand'
import type { AttachmentHubScope } from '@shared/attachment-hub'
import { truncateText } from '@shared/text-utils'
import { UI_STORAGE_KEY } from '../lib/runtime'
import { applyCustomAccent, clearCustomAccent } from '../lib/custom-accent'
import { t } from '../lib/i18n'
import type { ThemePref } from '@shared/types'
import { DEFAULTS } from './ui-store-defaults'
import { activatedNoteFields, dropTag, hasTag, tagFilter, validDateFilter } from './ui-store-helpers'
import { loadPersisted, serializedPersistedState } from './ui-store-persistence'
import type { OutlineCommand, TemplateInsert, ToastInput, ToastItem, UiState } from './ui-types'

export { DEFAULT_LAYOUT, PANEL_WIDTHS } from './ui-store-defaults'
export type { OutlineCommand, PanelName, TemplateInsert, ToastInput, ToastItem, UiState, WorkspacePane } from './ui-types'

const STORAGE_KEY = UI_STORAGE_KEY

let persistTimer: number | undefined
let lastPersisted = ''

function schedulePersist(): void {
  // The subscriber fires on every notification, including the ones that change nothing
  // persisted (toasts, selection). Serializing 22 keys per keystroke cost more than the
  // localStorage write the 220 ms debounce already coalesces, so serialization waits too.
  window.clearTimeout(persistTimer)
  persistTimer = window.setTimeout(() => {
    const serialized = serializedPersistedState(useUi.getState())
    if (serialized === lastPersisted) return
    // Persistence of state the store already holds: these keys are read back out of the store at runtime,
    // and `lastPersisted` only advances on a successful write, so the next change retries this one. The
    // reader's action is reflected on screen whether or not the browser accepts the quota.
    try {
      localStorage.setItem(STORAGE_KEY, serialized)
      lastPersisted = serialized
    } catch { /* Persisting UI state is best-effort; refusing a write must not break interaction. */ }
  }, 220)
}

let toastSeq = 0

export const useUi = create<UiState>((set, get) => ({
  ...DEFAULTS,
  selectedIds: [],
  navDrawerOpen: false,
  panel: null,
  outlineOpen: false,
  outlineCommand: null as { action: OutlineCommand; seq: number } | null,
  backlinksOpen: false,
  localGraphOpen: false,
  assistantDockOpen: false,
  toasts: [],
  lightbox: null,
  attachmentHub: null as AttachmentHubScope | null,
  templateInsert: null as TemplateInsert | null,
  noteInsert: null as { noteId: string; text: string } | null,
  mobilePane: 'list',
  draggerDragMode: false,
  searchList: false,
  searchQuery: '',
  searchRequest: 0,
  ...loadPersisted(),

  setLayout: (patch) => set(patch),
  setWorkspacePaneLayout: (pane, layout) => set((state) => ({
    workspacePaneLayouts: { ...state.workspacePaneLayouts, [pane]: layout },
  })),
  setWorkspaceNote: (pane, id, activate = true, revealOnMobile = true) => set((state) => {
    if (pane === 'secondary') {
      if (!id) {
        const primaryId = state.workspacePrimaryNoteId ??
          (state.activeWorkspacePane === 'primary' ? state.activeNoteId : null)
        return {
          workspacePrimaryNoteId: null,
          workspaceSecondaryNoteId: null,
          ...activatedNoteFields(state, primaryId, 'primary', revealOnMobile),
        }
      }
      const primaryId = state.workspaceSecondaryNoteId
        ? state.workspacePrimaryNoteId
        : state.activeNoteId
      return {
        workspacePrimaryNoteId: primaryId,
        workspaceSecondaryNoteId: id,
        outlineOpen: false,
        ...(activate ? activatedNoteFields(state, id, 'secondary', revealOnMobile) : {}),
      }
    }

    if (!id && state.workspaceSecondaryNoteId) {
      return {
        workspacePrimaryNoteId: null,
        workspaceSecondaryNoteId: null,
        ...activatedNoteFields(state, state.workspaceSecondaryNoteId, 'primary', revealOnMobile),
      }
    }
    if (state.workspaceSecondaryNoteId) {
      return {
        workspacePrimaryNoteId: id,
        ...(activate ? activatedNoteFields(state, id, 'primary', revealOnMobile) : {}),
      }
    }
    return activatedNoteFields(state, id, 'primary', revealOnMobile)
  }),
  activateWorkspacePane: (pane) => set((state) => {
    const targetId = pane === 'secondary'
      ? state.workspaceSecondaryNoteId
      : state.workspaceSecondaryNoteId
        ? state.workspacePrimaryNoteId
        : state.activeNoteId
    if (!targetId) return state
    return {
      ...activatedNoteFields(state, targetId, pane),
      outlineOpen: false,
    }
  }),
  closeSecondaryNote: () => set((state) => {
    if (!state.workspaceSecondaryNoteId) return state
    const primaryId = state.workspacePrimaryNoteId ??
      (state.activeWorkspacePane === 'primary' ? state.activeNoteId : null)
    return {
      workspacePrimaryNoteId: null,
      workspaceSecondaryNoteId: null,
      ...activatedNoteFields(state, primaryId, 'primary'),
    }
  }),
  removeWorkspaceNote: (id) => set((state) => {
    const primaryId = state.workspacePrimaryNoteId
    const secondaryId = state.workspaceSecondaryNoteId
    if (primaryId === id && secondaryId === id) {
      return {
        workspacePrimaryNoteId: null,
        workspaceSecondaryNoteId: null,
        ...activatedNoteFields(state, null, 'primary'),
      }
    }
    if (primaryId === id && secondaryId) {
      return {
        workspacePrimaryNoteId: null,
        workspaceSecondaryNoteId: null,
        ...activatedNoteFields(state, secondaryId, 'primary'),
      }
    }
    if (secondaryId === id) {
      const remainingId = primaryId ?? (state.activeWorkspacePane === 'primary' ? state.activeNoteId : null)
      return {
        workspacePrimaryNoteId: null,
        workspaceSecondaryNoteId: null,
        ...activatedNoteFields(state, remainingId, 'primary'),
      }
    }
    if (!secondaryId && state.activeNoteId === id) {
      return activatedNoteFields(state, null, 'primary')
    }
    return state
  }),
  toggleNav: () => set((s) => ({ navCollapsed: !s.navCollapsed })),
  toggleEmailNav: () => set((s) => ({ emailNavCollapsed: !s.emailNavCollapsed })),
  toggleEmailList: () => set((s) => ({ emailListCollapsed: !s.emailListCollapsed })),
  toggleNavDrawer: (open) => set((s) => ({ navDrawerOpen: open ?? !s.navDrawerOpen })),
  toggleList: () => set((s) => ({ listCollapsed: !s.listCollapsed })),
  openSearchList: (seed) => set((s) => ({
    view: 'all', folderId: null, tags: [], selectedIds: [], dateFilter: null,
    searchList: true, searchRequest: s.searchRequest + 1, listCollapsed: false,
    mobilePane: 'list', navDrawerOpen: false, panel: null,
    ...(seed === undefined ? {} : { searchQuery: seed }),
  })),
  // The list search box holds this string and forwards it to /api/search verbatim, so an
  // expression written from a tag menu is the same grammar a person can type by hand.
  setSearchQuery: (value) => set({ searchQuery: truncateText(value, 512) }),
  openExplorer: (folderId = null) => set({
    view: folderId ? 'folder' : 'all', folderId, tags: [],
    searchList: false, listCollapsed: true, selectedIds: [], navDrawerOpen: false,
    dateFilter: null,
  }),
  setMobilePane: (mobilePane) => set({ mobilePane }),
  setDraggerDragMode: (draggerDragMode) => set({ draggerDragMode }),

  openView: (view, options) => {
    const tags = tagFilter(options?.tags ?? (options?.tag ? [options.tag] : []))
    return set({
      view: view === 'tag' && !tags.length ? 'all' : view,
      folderId: options?.folderId ?? null,
      tags,
      selectedIds: [],
      dateFilter: null,
      mobilePane: 'list',
      listCollapsed: false,
      searchList: false,

      navDrawerOpen: false,
    })
  },

  toggleTagExclusion: (tag) => set((s) => {
    const name = tag.trim()
    if (!name) return {}
    const excludedTags = hasTag(s.excludedTags, name) ? dropTag(s.excludedTags, name) : tagFilter([...s.excludedTags, name])
    const tags = tagFilter(dropTag(s.tags, name))
    return { excludedTags, tags, view: tags.length ? 'tag' : s.view === 'tag' ? 'all' : s.view }
  }),

  toggleTagFilter: (tag, additive) => set((s) => {
    const name = tag.trim()
    if (!name) return {}
    if (!additive) return { view: 'tag', tags: [name], selectedIds: [] }
    const tags = hasTag(s.tags, name) ? dropTag(s.tags, name) : tagFilter([...s.tags, name])
    return { view: tags.length ? 'tag' : 'all', tags, selectedIds: [] }
  }),

  setSidebarTab: (tab) => set({ sidebarTab: tab }),
  setSort: (sort, order) => set((s) => ({ sort, order: order ?? s.order })),
  setDensity: (density) => set({ density }),
  // A malformed key reaches Intl.DateTimeFormat as an Invalid Date, which throws inside the list
  // header and the error boundary answers by reloading the page forever. A reversed range is not
  // an error, just a drag the other way round.
  setDateFilter: (dateFilter) => set({ dateFilter: validDateFilter(dateFilter) }),
  requestCalendarJump: (year, month) => set((s) => ({
    calendarJump: { year, month, nonce: (s.calendarJump?.nonce ?? 0) + 1 },
  })),
  // The jump is a one-shot instruction: leaving it in the store would let any later
  // remount of the calendar obey it again and overwrite what the user chose since.
  consumeCalendarJump: (nonce) => set((s) => (s.calendarJump?.nonce === nonce ? { calendarJump: null } : {})),

  toggleFolder: (id) =>
    set((s) => ({
      expandedFolders: s.expandedFolders.includes(id)
        ? s.expandedFolders.filter((f) => f !== id)
        : [...s.expandedFolders, id],
    })),

  expandFolder: (id) =>
    set((s) =>
      s.expandedFolders.includes(id) ? s : { expandedFolders: [...s.expandedFolders, id] },
    ),

  setActiveNote: (id) => {
    const state = get()
    const pane = state.workspaceSecondaryNoteId ? state.activeWorkspacePane : 'primary'
    state.setWorkspaceNote(pane, id)
  },

  setSelected: (ids) => set({ selectedIds: ids }),

  toggleSelected: (id, additive) =>
    set((s) => {
      if (!additive) return { selectedIds: [id] }
      return {
        selectedIds: s.selectedIds.includes(id)
          ? s.selectedIds.filter((x) => x !== id)
          : [...s.selectedIds, id],
      }
    }),

  openPanel: (panel) => set({ panel }),
  closePanel: () => set({ panel: null }),
  togglePanel: (panel) => set((s) => ({ panel: s.panel === panel ? null : panel })),
  toggleOutline: () => set((s) => ({ outlineOpen: !s.outlineOpen })),
  sendOutlineCommand: (action) => set((s) => ({ outlineCommand: { action, seq: (s.outlineCommand?.seq ?? 0) + 1 } })),
  toggleBacklinks: () => set((s) => ({ backlinksOpen: !s.backlinksOpen })),
  /**
   * Empty the trail behind the recent-files tab. Nothing is deleted: the list is this device's
   * reading history, and it refills from the next note the reader opens.
   */
  clearRecentNotes: () => set({ recentNoteIds: [] }),
  toggleLocalGraph: () => set((s) => ({ localGraphOpen: !s.localGraphOpen })),
  toggleAssistantDock: () => set((s) => ({ assistantDockOpen: !s.assistantDockOpen })),
  setAssistantDock: (open) => set({ assistantDockOpen: open }),
  showBacklinks: () => set({ backlinksOpen: true }),
  setLightbox: (lightbox) => set({ lightbox }),
  setAttachmentHub: (attachmentHub) => set({ attachmentHub }),

  requestTemplateInsert: (templateInsert) => set({ templateInsert }),
  clearTemplateInsert: () => set({ templateInsert: null }),
  requestNoteInsert: (noteInsert) => set({ noteInsert }),
  clearNoteInsert: () => set({ noteInsert: null }),

  toast: (input) => {
    const id = `t${++toastSeq}`
    const item: ToastItem = {
      id,
      title: input.title,
      description: input.description,
      tone: input.tone ?? 'default',
      action: input.action,
      duration: input.duration ?? (input.tone === 'danger' ? 6000 : 3800),
    }
    set((s) => ({ toasts: [...s.toasts.slice(-4), item] }))
    return id
  },

  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  applyAppearance: (patch) => {
    const current = get()
    if (Object.entries(patch).some(([key, value]) => current[key as keyof typeof patch] !== value)) {
      set(patch)
    }
    applyThemeToDom(get())
  },
}))

lastPersisted = serializedPersistedState(useUi.getState())
useUi.subscribe(schedulePersist)

export function applyThemeToDom(state: Pick<UiState, 'theme' | 'accent' | 'accentColor' | 'background' | 'fontScale'>): void {
  const root = document.documentElement
  const dark =
    state.theme === 'dark' ||
    (state.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  const theme = dark ? 'dark' : 'light'
  if (root.dataset.theme !== theme) root.dataset.theme = theme
  if (root.dataset.accent !== state.accent) root.dataset.accent = state.accent
  // A named accent is a selector; a custom one is four properties written over the cascade, refreshed on
  // every theme change because the lightness it needs is different in each.
  if (state.accent === 'custom' && state.accentColor) applyCustomAccent(root, state.accentColor, theme)
  else clearCustomAccent(root)
  if (root.dataset.background !== state.background) root.dataset.background = state.background
}

let themeTransitionTimer: number | undefined

export function switchThemeWithTransition(
  next: ThemePref,
  origin?: { x: number; y: number },
  commit?: () => void,
): void {
  const ui = useUi.getState()
  const apply = commit ?? (() => ui.applyAppearance({ theme: next }))
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { ready: Promise<void> }
  }
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const root = document.documentElement
  window.clearTimeout(themeTransitionTimer)
  themeTransitionTimer = undefined
  root.classList.remove('theme-transition')

  if (!doc.startViewTransition || reduced || !origin) {
    root.classList.add('theme-transition')
    apply()
    themeTransitionTimer = window.setTimeout(() => {
      root.classList.remove('theme-transition')
      themeTransitionTimer = undefined
    }, 300)
    return
  }

  const transition = doc.startViewTransition(() => {
    apply()
  })

  // The reveal is decoration over a change already made: `apply()` ran inside the transition callback, so
  // the theme is on screen. `ready` rejects when the browser skips or supersedes the transition, and the
  // only thing a reader loses then is the circle growing from the button they pressed.
  void transition.ready.then(() => {
    const radius = Math.hypot(
      Math.max(origin.x, innerWidth - origin.x),
      Math.max(origin.y, innerHeight - origin.y),
    )
    document.documentElement.animate(
      {
        clipPath: [`circle(0px at ${origin.x}px ${origin.y}px)`, `circle(${radius}px at ${origin.x}px ${origin.y}px)`],
      },
      {
        duration: 460,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        pseudoElement: '::view-transition-new(root)',
      },
    )
  }).catch(() => {})
}

/**
 * A notice that offers to take the action back. The undo is a closure over the state to put back,
 * so this has to be called from wherever that closure still exists — a board that dropped a card
 * hands over the patch that restores it, and nothing here remembers the board.
 */
export function toastWithUndo(title: string, undo: () => void, options?: { duration?: number }): void {
  const input: ToastInput = { title, action: { label: t('common.undo'), run: undo } }
  if (options?.duration !== undefined) input.duration = options.duration
  useUi.getState().toast(input)
}
