import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, mergeSettingsPatch } from '@shared/constants'
import type { UserSettings } from '@shared/types'
import { initI18n } from '../lib/i18n'
import { api } from '../lib/api'
import { syncAppearanceToDom, useSession } from './session'
import { useUi } from './ui'

beforeEach(async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  await initI18n()
  syncAppearanceToDom(DEFAULT_SETTINGS)
})

afterEach(() => vi.unstubAllGlobals())

describe('appearance synchronization', () => {
  it('does not rewrite the document or notify UI subscribers for unchanged appearance', () => {
    const observer = new MutationObserver(() => {})
    observer.observe(document.documentElement, { attributes: true, subtree: true, childList: true })
    const changed = vi.fn()
    const unsubscribe = useUi.subscribe(changed)
    try {
      syncAppearanceToDom(DEFAULT_SETTINGS)
      syncAppearanceToDom(mergeSettingsPatch(DEFAULT_SETTINGS, {
        editor: { spellcheck: !DEFAULT_SETTINGS.editor.spellcheck },
      }))
      expect(observer.takeRecords()).toHaveLength(0)
      expect(changed).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
      observer.disconnect()
    }
  })

  it('applies changed typography immediately without rewriting unrelated root attributes', () => {
    const observer = new MutationObserver(() => {})
    observer.observe(document.documentElement, { attributes: true })
    try {
      syncAppearanceToDom(mergeSettingsPatch(DEFAULT_SETTINGS, { appearance: { proseSize: 20 } }))
      expect(document.documentElement.style.getPropertyValue('--prose-size')).toBe('20px')
      expect(observer.takeRecords().map((record) => record.attributeName)).toEqual(['style'])
    } finally {
      observer.disconnect()
    }
  })

  /**
   * The density the reader picked has to arrive on the document, not only in the store.
   *
   * `--chat-line` and the dense rows are answered by a `[data-density]` selector, so a density that lives
   * only in `useUi` is a setting with no effect on anything the reader is reading — and a reload is exactly
   * the moment that shows whether the attribute is written from the stored settings or only from the
   * screen the reader changed it on.
   */
  it('carries the stored density onto the document element', () => {
    syncAppearanceToDom(mergeSettingsPatch(DEFAULT_SETTINGS, { appearance: { density: 'compact' } }))
    expect(document.documentElement.dataset.density).toBe('compact')
    syncAppearanceToDom(DEFAULT_SETTINGS)
    expect(document.documentElement.dataset.density).toBe(DEFAULT_SETTINGS.appearance.density)
  })
})

describe('settings patch queue', () => {
  const flush = () => new Promise((resolve) => {
    window.setTimeout(resolve, 700)
  })

  it('sends every group written inside one debounce window', async () => {
    const original = useSession.getState().settings
    const bodies: Partial<UserSettings>[] = []
    vi.spyOn(api.settings, 'save').mockImplementation(async (body) => {
      bodies.push(body)
      return mergeSettingsPatch(original, body)
    })
    try {
      useSession.getState().updateSettings({ appearance: { proseSize: 19 } })
      useSession.getState().updateSettings({ search: { maxIndexedNotes: 5400 } })
      await flush()
      expect(bodies).toHaveLength(1)
      expect(bodies[0]).toEqual({ appearance: { proseSize: 19 }, search: { maxIndexedNotes: 5400 } })
      expect(useSession.getState().settings.search.maxIndexedNotes).toBe(5400)
    } finally {
      useSession.setState({ settings: original })
    }
  })

  it('reports a write as saving until the server has it, and a refusal as failed', async () => {
    const original = useSession.getState().settings
    const save = vi.spyOn(api.settings, 'save').mockImplementation(async (body) => mergeSettingsPatch(original, body))
    try {
      useSession.getState().updateSettings({ appearance: { proseSize: 20 } })
      expect(useSession.getState().settingsSaveState).toBe('saving')
      await flush()
      expect(useSession.getState().settingsSaveState).toBe('saved')

      save.mockRejectedValueOnce(new Error('offline'))
      useSession.getState().updateSettings({ appearance: { proseSize: 21 } }, { silent: true })
      await flush()
      expect(useSession.getState().settingsSaveState).toBe('error')

      // The failure keeps the patch and schedules a retry by design; a later write supersedes that
      // timer, so the queue is emptied here rather than left to fire inside the next case.
      useSession.getState().updateSettings({ appearance: { proseSize: 22 } }, { silent: true })
      await flush()
      expect(useSession.getState().settingsSaveState).toBe('saved')
    } finally {
      useSession.setState({ settings: original, settingsSaveState: 'idle' })
      save.mockRestore()
    }
  })

  it('keeps personal view patches for different views inside one debounce window', async () => {
    const original = useSession.getState().settings
    const bodies: Partial<UserSettings>[] = []
    vi.spyOn(api.settings, 'save').mockImplementation(async (body) => {
      bodies.push(body)
      return mergeSettingsPatch(original, body)
    })
    try {
      useSession.getState().updateSettings({ project: { personalViews: { 'b1:v1': { groupById: 'p1' } } } })
      useSession.getState().updateSettings({ project: { personalViews: { 'b1:v2': { cardSize: 'compact' } } } })
      await flush()
      expect(bodies).toHaveLength(1)
      expect(bodies[0]?.project?.personalViews).toEqual({ 'b1:v1': { groupById: 'p1' }, 'b1:v2': { cardSize: 'compact' } })
      expect(useSession.getState().settings.project.personalViews).toMatchObject({ 'b1:v1': { groupById: 'p1' }, 'b1:v2': { cardSize: 'compact' } })
    } finally {
      useSession.setState({ settings: original })
    }
  })

  it('keeps a write that lands while the previous patch is still in flight', async () => {
    const original = useSession.getState().settings
    const pending: (() => void)[] = []
    const bodies: Partial<UserSettings>[] = []
    const settle = () => {
      for (const resolve of pending.splice(0, pending.length)) resolve()
    }
    vi.spyOn(api.settings, 'save').mockImplementation((body) => {
      bodies.push(body)
      return new Promise<UserSettings>((resolve) => {
        pending.push(() => resolve(mergeSettingsPatch(original, body)))
      })
    })
    try {
      useSession.getState().updateSettings({ search: { maxIndexedNotes: 5500 } })
      await flush()
      expect(bodies).toEqual([{ search: { maxIndexedNotes: 5500 } }])
      useSession.getState().updateSettings({ search: { maxIndexedNotes: 5600 } })
      settle()
      await flush()
      expect(bodies).toEqual([{ search: { maxIndexedNotes: 5500 } }, { search: { maxIndexedNotes: 5600 } }])
      expect(useSession.getState().settings.search.maxIndexedNotes).toBe(5600)
    } finally {
      settle()
      useSession.setState({ settings: original })
    }
  })
})
