import { create } from 'zustand'
import { DEFAULT_SETTINGS, mergeSettings, mergeSettingsPatch } from '@shared/constants'
import type { ProjectSettings, PublicUser, SessionInfo, SiteInfo, TotpLoginChallenge, UserSettings } from '@shared/types'
import { api, ApiError, clearBlogSettingsCache, CLIENT_ID } from '../lib/api'
import { getLocale, setLocale, t } from '../lib/i18n'
import { localDb, publishBroadcast } from '../lib/db'
import { PINNED_WINDOWS_STORAGE_KEY, UI_STORAGE_KEY } from '../lib/runtime'
import { applyThemeToDom, useUi } from './ui'

interface SessionState {
  status: 'loading' | 'anonymous' | 'authed'
  user: PublicUser | null
  site: SiteInfo | null
  settings: UserSettings
  authError: string | null
  /** Where the last settings write is: the panel shows it so a silent debounce is still visible. */
  settingsSaveState: 'idle' | 'saving' | 'saved' | 'error'

  load: () => Promise<void>
  passwordLogin: (username: string, password: string) => Promise<TotpLoginChallenge | null>
  totpLogin: (challengeToken: string, code: string) => Promise<void>
  passwordRegister: (username: string, password: string, setupToken?: string, timezone?: string) => Promise<void>
  refresh: () => Promise<void>
  refreshSettings: () => Promise<void>
  updateProfile: (patch: { name?: string; avatarUrl?: string }) => Promise<PublicUser>
  updateRegistration: (enabled: boolean, password: string) => Promise<void>
  logout: () => Promise<void>
  updateSettings: (patch: DeepPartial<UserSettings>, options?: { silent?: boolean }) => void
}

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? Partial<T[K]> : T[K] }

/**
 * How long a settings change waits before it is sent.
 *
 * A switch is one request, but a slider, a theme picker working through its options and a select
 * typed with the keyboard are each a burst of them, and every value in the burst but the last is
 * thrown away by the next. Coalescing the burst is what keeps a settings panel from writing the
 * reader's preferences to the server once per keystroke.
 */
const SETTINGS_SAVE_DEBOUNCE_MS = 420

let saveTimer: number | undefined
let pendingSettingsPatch: DeepPartial<UserSettings> | null = null
let inFlightSettingsPatch: DeepPartial<UserSettings> | null = null
let pendingSettingsShouldNotify = false
let settingsSaveInFlight = false
let settingsRetryDelay = 1_500
let settingsEpoch = 0
let settingsSaveToken = 0
let settingsSaveCompletion: Promise<void> = Promise.resolve()
let settingsUserId: string | null = null
let settingsRequestSequence = 0
let sessionRequestSequence = 0
let logoutPromise: Promise<void> | null = null
let registrationMutationSequence = 0
let sessionCacheTask: Promise<void> = Promise.resolve()
let sessionCacheEpoch = 0
const SESSION_CLEAR_KEY = 'inkstone.session-cleared'

function prepareLocalAccountClear(notifyOtherTabs: boolean): void {
  localDb.disableWrites()
  localStorage.removeItem(UI_STORAGE_KEY)
  localStorage.removeItem(PINNED_WINDOWS_STORAGE_KEY)
  if (notifyOtherTabs) {
    localStorage.setItem(SESSION_CLEAR_KEY, String(Date.now()))
    publishBroadcast({ type: 'session-cleared', clientId: CLIENT_ID })
  }
}

async function clearLocalAccountData(): Promise<void> {
  clearBlogSettingsCache()
  prepareLocalAccountClear(false)
  await localDb.clear()
  try {
    const { clearCalendarSessionCaches } = await import('../features/calendar/session-cache')
    clearCalendarSessionCaches()
  } catch (error) {
    console.warn('[inkstone] Calendar cache cleanup failed:', error instanceof Error ? error.message : error)
  }
  try {
    const { clearCalculatorLocalCaches } = await import('../features/tools/calculator/lib/local-cache')
    clearCalculatorLocalCaches()
  } catch (error) {
    console.warn('[inkstone] Calculator cache cleanup failed:', error instanceof Error ? error.message : error)
  }
  useSession.setState({ status: 'anonymous', user: null, site: null, settings: DEFAULT_SETTINGS, settingsSaveState: 'idle' })
}

let remoteSessionClear: Promise<void> | null = null
function clearRemoteSessionTab(): void {
  if (remoteSessionClear) return
  remoteSessionClear = clearLocalAccountData().finally(() => location.reload())
}

if (typeof window !== 'undefined') {
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel('inkstone')
    channel.onmessage = (event) => {
      const payload = event.data as { type?: string, clientId?: string, userId?: string }
      if (payload.type !== 'session-cleared' || payload.clientId === CLIENT_ID) return
      clearRemoteSessionTab()
    }
  }
  window.addEventListener('storage', (event) => {
    if (event.key === SESSION_CLEAR_KEY && event.newValue !== null)
      clearRemoteSessionTab()
  })
}

export const useSession = create<SessionState>((set, get) => ({
  status: 'loading',
  user: null,
  site: null,
  settings: DEFAULT_SETTINGS,
  authError: null,
  settingsSaveState: 'idle',
  async load() {
    const sequence = ++sessionRequestSequence
    try {
      const info = await api.session()
      if (sequence !== sessionRequestSequence) return
      await persistSession(info)
      if (sequence !== sessionRequestSequence) return
      adopt(info, set)
    } catch (err) {
      if (sequence !== sessionRequestSequence) return
      if (err instanceof ApiError && err.isAuth) {
        await clearLocalAccountData()
        return
      }
      if (err instanceof ApiError && err.isOffline) {
        const cached = await localDb.loadSession()
        if (sequence !== sessionRequestSequence) return
        if (cached?.user) {
          adopt(cached, set)
          return
        }
      }
      set({
        status: 'anonymous',
        // `ApiError.message` is the localised sentence for the *code*, which is how this field used to
        // read a refused login: the same words for a missing password, a wrong one, and a validator that
        // named the field. `failureDescription` keeps that sentence and adds the route's own line when it
        // gave one, so the field the server refused is visible on the form that asked for it.
        authError: err instanceof ApiError ? failureDescription(err) : t("session.could_not_connect_to_the_server"),
      })
    }
  },

  async passwordLogin(username, password) {
    const sequence = ++sessionRequestSequence
    const result = await api.auth.login(username, password)
    if (sequence !== sessionRequestSequence) return null
    if ('twoFactorRequired' in result) return result
    const info = result
    await persistSession(info)
    if (sequence !== sessionRequestSequence) return null
    adopt(info, set)
    return null
  },

  async totpLogin(challengeToken, code) {
    const sequence = ++sessionRequestSequence
    const info = await api.auth.totp.completeLogin(challengeToken, code)
    if (sequence !== sessionRequestSequence) return
    await persistSession(info)
    if (sequence !== sessionRequestSequence) return
    adopt(info, set)
    if (info.recoveryCodeUsed) {
      useUi.getState().toast({
        title: t('auth.recovery_code_used'),
        description: t('auth.recovery_codes_remaining', {
          count: info.recoveryCodesRemaining ?? 0,
        }),
        tone: info.recoveryCodesRemaining && info.recoveryCodesRemaining > 2 ? 'success' : 'danger',
      })
    }
  },

  async passwordRegister(username, password, setupToken, timezone) {
    const sequence = ++sessionRequestSequence
    const info = await api.auth.register(username, password, getLocale(), setupToken, timezone)
    if (sequence !== sessionRequestSequence) return
    await persistSession(info)
    if (sequence !== sessionRequestSequence) return
    adopt(info, set)
  },


  async refresh() {
    const sequence = ++sessionRequestSequence
    try {
      const info = await api.session()
      if (sequence !== sessionRequestSequence) return
      await persistSession(info)
      if (sequence !== sessionRequestSequence) return
      adopt(info, set)
    } catch (error) {
      if (error instanceof ApiError && error.isAuth) {
        await clearLocalAccountData()
        set({ authError: failureDescription(error) })
      }
      throw error
    }
  },

  async refreshSettings() {
    const epoch = settingsEpoch
    const sequence = ++settingsRequestSequence
    const remote = await api.settings.get()
    if (epoch !== settingsEpoch || sequence !== settingsRequestSequence) return
    const localPatch = outstandingSettingsPatch()
    const settings = localPatch ? mergeSettingsPatch(remote, localPatch) : remote
    set({ settings })
    syncAppearanceToDom(settings)
    cacheCurrentSession(get())
  },

  async updateProfile(patch) {
    const before = get().user
    if (before) {
      set({ user: { ...before, ...patch } })
      cacheCurrentSession(get())
    }
    try {
      const user = await api.auth.updateProfile(patch)
      const current = get().user
      if (current?.id === user.id) {
        set({
          user: {
            ...user,
            name: patch.name === undefined || current.name !== patch.name ? current.name : user.name,
            avatarUrl: patch.avatarUrl === undefined || current.avatarUrl !== patch.avatarUrl
              ? current.avatarUrl
              : user.avatarUrl,
          },
        })
        cacheCurrentSession(get())
      }
      return user
    } catch (error) {
      const current = get().user
      if (before && current?.id === before.id) {
        set({
          user: {
            ...current,
            ...(patch.name !== undefined && current.name === patch.name ? { name: before.name } : {}),
            ...(patch.avatarUrl !== undefined && current.avatarUrl === patch.avatarUrl
              ? { avatarUrl: before.avatarUrl }
              : {}),
          },
        })
        cacheCurrentSession(get())
      }
      throw error
    }
  },

  async updateRegistration(enabled, password) {
    const before = get().site
    const sequence = ++registrationMutationSequence
    if (before) {
      set({ site: { ...before, registrationOpen: enabled } })
      cacheCurrentSession(get())
    }
    try {
      const result = await api.auth.updateRegistration(enabled, password)
      if (sequence === registrationMutationSequence && get().site) {
        set({ site: { ...get().site!, registrationOpen: result.registrationOpen } })
        cacheCurrentSession(get())
      }
    } catch (error) {
      if (sequence === registrationMutationSequence && before) {
        set({ site: before })
        cacheCurrentSession(get())
      }
      throw error
    }
  },

  async logout() {
    if (logoutPromise) return logoutPromise
    const task = (async () => {
      // Push unsaved offline edits before clearing local data, otherwise
      // they would be silently dropped. Dynamic import keeps the session
      // store free of a circular dependency on the notes store.
      let pending = 0
      try {
        const { useNotes } = await import('../store/notes')
        try {
          await useNotes.getState().flush({ immediate: true })
        } catch {
          pending = Math.max(1, useNotes.getState().pendingCount)
        }
        pending = Math.max(pending, useNotes.getState().pendingCount)
      } catch {
        pending = 1
      }

      window.clearTimeout(saveTimer)
      if (settingsSaveInFlight) await settingsSaveCompletion
      window.clearTimeout(saveTimer)
      await flushSettingsPatch(set, get)
      const unsaved = pending + (pendingSettingsPatch ? 1 : 0)
      if (unsaved > 0) {
        // Loaded lazily so this store keeps depending on no component module.
        const { confirm } = await import('../components/overlay')
        const proceed = await confirm({
          title: t('common.log_out'),
          description: t('session.logout_pending_changes', { count: String(unsaved) }),
          confirmLabel: t('common.log_out'),
          tone: 'danger',
        })
        if (!proceed) return
      }

      try {
        await api.logout()
      } catch (err) {
        useUi.getState().toast({
          title: t('session.logout_failed'),
          description: failureDescription(err),
          tone: 'danger',
        })
        return
      }

      sessionRequestSequence++
      sessionCacheEpoch++
      clearBlogSettingsCache()
      const pendingSessionCache = sessionCacheTask
      resetSettingsPersistence(null)
      prepareLocalAccountClear(true)
      // Waiting only for the queue to drain, not for its answer: `localDb.clear()` on the next line wipes
      // exactly what that write would have written, and the epoch above already turned any task that has
      // not started into a no-op. Reporting its failure would describe a cache about to be destroyed.
      await pendingSessionCache.catch(() => {})
      await localDb.clear()
      navigator.serviceWorker?.controller?.postMessage({ type: 'CLEAR_EMAIL_CACHE' })
      const registration = await navigator.serviceWorker?.ready
      registration?.active?.postMessage({ type: 'CLEAR_EMAIL_CACHE' })
      try {
        const { clearEmailOfflineDrafts } = await import('../features/email/offline-outbox')
        clearEmailOfflineDrafts()
      } catch (error) {
        console.warn('[inkstone] Email offline draft cleanup failed:', error instanceof Error ? error.message : error)
      }
      try {
        const { clearCalendarSessionCaches } = await import('../features/calendar/session-cache')
        clearCalendarSessionCaches()
      } catch (error) {
        // Logout must still complete; the reload below would otherwise leave the reader signed in.
        console.warn('[inkstone] Calendar cache cleanup failed:', error instanceof Error ? error.message : error)
      }
      // Feature-owned localStorage snapshots (the music queue and preferences) belong to the account
      // that just left; the reload would otherwise reveal them to the next login on this browser.
      window.dispatchEvent(new Event('inkstone:session-cleared'))
      set({ status: 'anonymous', user: null, settings: DEFAULT_SETTINGS, settingsSaveState: 'idle' })
      location.reload()
    })()
    logoutPromise = task
    try {
      await task
    } finally {
      if (logoutPromise === task) logoutPromise = null
    }
  },

  updateSettings(patch, options) {
    const next = mergeSettingsPatch(get().settings, patch)
    set({ settings: next, settingsSaveState: 'saving' })
    syncAppearanceToDom(next)
    cacheCurrentSession(get(), { defer: true })
    pendingSettingsPatch = mergeSettingsPatches(pendingSettingsPatch, patch)
    pendingSettingsShouldNotify ||= !options?.silent


    window.clearTimeout(saveTimer)
    saveTimer = window.setTimeout(() => void flushSettingsPatch(set, get), SETTINGS_SAVE_DEBOUNCE_MS)
  },
}))

type SessionSetter = (partial: Partial<SessionState>) => void

/**
 * What a toast says about a session write that was refused.
 *
 * The title is this screen's own line — "Could not sign out" — and the description has always been the app's
 * sentence for the route's code. That sentence is deliberately generic: `bad_request` covers an unset name,
 * an over-long one and a body that is not JSON alike, which is why a route that refused one field is asked
 * for here as well. A toast holds one description, so the two lines are joined rather than nested, and the
 * reason is added only when there is one: a failure the route explained with a bare status stays exactly the
 * single notice it has always been, instead of gaining an empty line under the headline.
 */
function failureDescription(error: unknown): string {
  const headline = error instanceof ApiError ? error.message : String(error)
  const said = error instanceof ApiError ? error.serverMessage : undefined
  return said && said !== headline ? `${headline} — ${said}` : headline
}

async function flushSettingsPatch(set: SessionSetter, get: () => SessionState): Promise<void> {
  saveTimer = undefined
  if (settingsSaveInFlight || !pendingSettingsPatch) return

  const outgoing = pendingSettingsPatch
  const shouldNotify = pendingSettingsShouldNotify
  pendingSettingsPatch = null
  pendingSettingsShouldNotify = false
  inFlightSettingsPatch = outgoing
  settingsSaveInFlight = true
  const { promise: completion, resolve: resolveCompletion } = Promise.withResolvers<void>()
  settingsSaveCompletion = completion
  const epoch = settingsEpoch
  const token = ++settingsSaveToken
  const responseSequence = ++settingsRequestSequence
  try {
    const saved = await api.settings.save(outgoing as Partial<UserSettings>)
    if (epoch !== settingsEpoch || token !== settingsSaveToken) return
    settingsRetryDelay = 1_500
    if (responseSequence === settingsRequestSequence) {
      const settings = pendingSettingsPatch
        ? mergeSettingsPatch(saved, pendingSettingsPatch)
        : saved
      // A patch that arrived while this request was in flight is still unsaved, so the panel keeps
      // saying "saving" until the follow-up write settles.
      set({ settings, settingsSaveState: pendingSettingsPatch ? 'saving' : 'saved' })
      syncAppearanceToDom(settings)
      cacheCurrentSession(get())
    }
  } catch (err) {
    if (epoch !== settingsEpoch || token !== settingsSaveToken) return

    pendingSettingsPatch = mergeSettingsPatches(outgoing, pendingSettingsPatch)
    set({ settingsSaveState: 'error' })
    if (shouldNotify) {
      useUi.getState().toast({
        title: t("session.could_not_save_settings"),
        description: failureDescription(err),
        tone: 'danger',
      })
    }
    window.clearTimeout(saveTimer)
    saveTimer = window.setTimeout(
      () => void flushSettingsPatch(set, get),
      settingsRetryDelay,
    )
    settingsRetryDelay = Math.min(30_000, settingsRetryDelay * 2)
  } finally {
    if (epoch === settingsEpoch && token === settingsSaveToken) {
      inFlightSettingsPatch = null
      settingsSaveInFlight = false
      if (pendingSettingsPatch && saveTimer === undefined) {
        saveTimer = window.setTimeout(() => void flushSettingsPatch(set, get), 0)
      }
    }
    resolveCompletion()
  }
}

function resetSettingsPersistence(userId: string | null): void {
  window.clearTimeout(saveTimer)
  saveTimer = undefined
  pendingSettingsPatch = null
  inFlightSettingsPatch = null
  pendingSettingsShouldNotify = false
  settingsSaveInFlight = false
  settingsSaveCompletion = Promise.resolve()
  settingsRetryDelay = 1_500
  settingsUserId = userId
  settingsEpoch++
  settingsSaveToken++
  settingsRequestSequence++
}

function outstandingSettingsPatch(): DeepPartial<UserSettings> | null {
  return mergeSettingsPatches(inFlightSettingsPatch, pendingSettingsPatch)
}

function mergeSettingsPatches(
  first: DeepPartial<UserSettings> | null,
  second: DeepPartial<UserSettings> | null,
): DeepPartial<UserSettings> | null {
  if (!first) return second
  if (!second) return first
  // Every group has to survive the merge. This used to list them by hand, and a group missing from
  // the list was dropped when a second write arrived inside the debounce window — the queued PATCH
  // went out as `{}`, and the server's stale value overwrote what the reader had just set.
  const merged: Record<string, unknown> = { ...first }
  for (const [key, value] of Object.entries(second)) {
    const base = merged[key]
    if (key === 'project' && isPlainObject(base) && isPlainObject(value)) {
      const baseProject = base as Partial<ProjectSettings>
      const valueProject = value as Partial<ProjectSettings>
      const project = { ...baseProject, ...valueProject }
      if (isPlainObject(baseProject.personalViews) && isPlainObject(valueProject.personalViews)) {
        project.personalViews = { ...baseProject.personalViews, ...valueProject.personalViews }
      }
      merged[key] = project
    } else {
      merged[key] = isPlainObject(base) && isPlainObject(value) ? { ...base, ...value } : value
    }
  }
  return merged as DeepPartial<UserSettings>
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function adopt(info: SessionInfo, set: (partial: Partial<SessionState>) => void): void {
  const nextUserId = info.user?.id ?? null
  if (settingsUserId !== nextUserId) {
    const previousUserId = settingsUserId
    clearBlogSettingsCache()
    resetSettingsPersistence(nextUserId)
    if (previousUserId !== null && nextUserId !== null) {
      void import('../features/calendar/session-cache')
        .then(({ clearCalendarLocalData }) => { clearCalendarLocalData(previousUserId) })
        .catch((error: unknown) => {
          console.warn('[inkstone] Previous account calendar cache cleanup failed:', error instanceof Error ? error.message : error)
        })
    }
  }
  const remote = mergeSettings(info.settings ?? {})
  const localPatch = outstandingSettingsPatch()
  const settings = localPatch ? mergeSettingsPatch(remote, localPatch) : remote
  set({
    status: info.user ? 'authed' : 'anonymous',
    user: info.user,
    site: info.site,
    settings,
    authError: null,
    settingsSaveState: 'idle',
  })
  if (info.user) syncAppearanceToDom(settings)
}

async function persistSession(info: SessionInfo): Promise<void> {
  if (info.user) await queueSessionCache(info)
  else {
    sessionCacheEpoch++
    // Same as the sign-out path: this await exists so no queued write lands after the `clearSession`
    // below, and the epoch above makes any write that has not started do nothing.
    await sessionCacheTask.catch(() => {})
    await localDb.clearSession()
  }
}

let sessionCacheTimer: number | undefined

function cacheCurrentSession(state: SessionState, options?: { defer?: boolean }): void {
  const user = state.user
  const site = state.site
  if (!user || !site) return
  const info: SessionInfo = { user, site, settings: state.settings }
  if (!options?.defer) {
    void queueSessionCache(info)
    return
  }
  window.clearTimeout(sessionCacheTimer)
  sessionCacheTimer = window.setTimeout(() => {
    sessionCacheTimer = undefined
    if (useSession.getState().user?.id !== user.id) return
    void queueSessionCache(info)
  }, 500)
}

function queueSessionCache(info: SessionInfo): Promise<void> {
  const epoch = sessionCacheEpoch
  const task = sessionCacheTask.then(async () => {
    if (epoch === sessionCacheEpoch) await localDb.saveSession(info)
  })
  // The chain's own copy of this link. `task` is what the caller above awaits, so a real failure still
  // reaches it; this handler is what keeps the next queued write chained to a settled promise instead of
  // to one that already reported, and it is also the handler that marks `task` observed.
  sessionCacheTask = task.catch(() => {})
  return task
}


export function syncAppearanceToDom(settings: UserSettings): void {
  const { appearance, preview } = settings
  const root = document.documentElement
  const setStyle = (name: string, value: string) => {
    if (root.style.getPropertyValue(name) !== value) root.style.setProperty(name, value)
  }
  setStyle('--prose-size', `${appearance.proseSize}px`)
  setStyle('--prose-line', String(appearance.proseLineHeight))
  setStyle(
    '--prose-width',
    { narrow: '58ch', normal: '72ch', wide: '88ch', full: '100%' }[appearance.proseWidth] ?? '72ch',
  )
  setStyle('--editor-size', `${settings.editor.fontSize}px`)
  const guides = settings.editor.outliner && settings.editor.outlinerGuides ? 'on' : 'off'
  if (root.dataset.outlinerGuides !== guides) root.dataset.outlinerGuides = guides
  // The density the reader picked has to be on the document, not only in the store: `tokens.css` answers
  // it with a `[data-density]` selector, and a setting that never reaches the cascade moves nothing the
  // reader is reading. Written from the stored settings, so it survives a reload the same way the sizes do.
  if (root.dataset.density !== appearance.density) root.dataset.density = appearance.density
  if (root.dataset.preview !== preview.layout) root.dataset.preview = preview.layout
  if (getLocale() !== appearance.language) setLocale(appearance.language)

  useUi.getState().applyAppearance({
    theme: appearance.theme,
    accent: appearance.accent,
    accentColor: appearance.accentColor,
    background: appearance.background,
    fontScale: appearance.proseSize,
  })
  if (useUi.getState().density !== appearance.density) useUi.setState({ density: appearance.density })
}

export function watchSystemTheme(): () => void {
  const media = window.matchMedia('(prefers-color-scheme: dark)')
  const onChange = () => {
    if (useSession.getState().settings.appearance.theme === 'system') {
      applyThemeToDom(useUi.getState())
    }
  }
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}
