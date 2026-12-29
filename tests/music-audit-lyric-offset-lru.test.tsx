// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_MUSIC_SETTINGS, type MusicSettings } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { ConfirmHost } from '../src/client/components/overlay'
import { musicApi } from '../src/client/features/music/api'
import {
  normalizeMusicSettings,
  useMusicSettings,
} from '../src/client/features/music/store/settings'
import {
  normalizeMusicSettings as normalizeWorkerSettings,
} from '../src/worker/music/settings'
import {
  clearSavedLyricOffsets,
  saveLyricOffset,
  updateLyricOffsetMap,
} from '../src/client/features/music/lyrics/offset'
import { PrivacyPanel } from '../src/client/features/music/components/PrivacyPanel'
import { musicText } from '../src/client/features/music/components/labels'

const LIMIT = 500

function fullOffsets(): Record<string, number> {
  const map: Record<string, number> = {}
  for (let index = 0; index < LIMIT; index += 1) map[`netease:track-${index}`] = index
  return map
}

function serverKeys(): string[] {
  return Object.keys(useMusicSettings.getState().server.lyricOffsets ?? {})
}

let mounted: RenderedElement | null = null

beforeEach(async () => {
  await initI18n()
  localStorage.clear()
  document.body.innerHTML = ''
  vi.spyOn(musicApi, 'settings').mockImplementation(async (options) => ({
    settings: (options?.body as { settings?: MusicSettings } | undefined)?.settings ?? DEFAULT_MUSIC_SETTINGS,
  }))
  useMusicSettings.setState({ serverLoaded: true, server: { ...DEFAULT_MUSIC_SETTINGS }, serverStatus: 'idle' })
  await useMusicSettings.getState().flushServer()
})

afterEach(async () => {
  mounted?.unmount()
  mounted = null
  await useMusicSettings.getState().flushServer()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  localStorage.clear()
})

describe('P2-06 lyric offset map LRU capacity', () => {
  it('keeps the 501st newly written key and evicts the oldest key in both client and worker guards', () => {
    const base = fullOffsets()
    const withNew = { ...base, 'netease:track-500': 321 }

    for (const normalized of [
      normalizeMusicSettings({ lyricOffsets: withNew }).lyricOffsets ?? {},
      normalizeWorkerSettings({ lyricOffsets: withNew }).lyricOffsets ?? {},
    ]) {
      const keys = Object.keys(normalized)
      expect(keys).toHaveLength(LIMIT)
      expect(normalized['netease:track-500']).toBe(321)
      expect(normalized['netease:track-0']).toBeUndefined()
      expect(keys[0]).toBe('netease:track-1')
      expect(keys.at(-1)).toBe('netease:track-500')
    }
  })

  it('moves an updated old key to the most-recent tail so it survives normalization and JSON round-trip', () => {
    const base = fullOffsets()
    const refreshed = updateLyricOffsetMap(base, 'netease:track-0', 777)
    expect(Object.keys(refreshed)).toHaveLength(LIMIT)
    expect(Object.keys(refreshed).at(-1)).toBe('netease:track-0')
    expect(refreshed['netease:track-0']).toBe(777)
    expect(refreshed['netease:track-1']).toBe(1)

    const next = updateLyricOffsetMap(refreshed, 'netease:track-500', 888)
    expect(Object.keys(next)).toHaveLength(LIMIT)
    expect(next['netease:track-1']).toBeUndefined()

    const roundTripped = JSON.parse(JSON.stringify(next)) as Record<string, number>
    for (const normalized of [
      normalizeMusicSettings({ lyricOffsets: roundTripped }).lyricOffsets ?? {},
      normalizeWorkerSettings({ lyricOffsets: roundTripped }).lyricOffsets ?? {},
    ]) {
      expect(Object.keys(normalized)).toHaveLength(LIMIT)
      expect(normalized['netease:track-0']).toBe(777)
      expect(normalized['netease:track-500']).toBe(888)
      expect(normalized['netease:track-1']).toBeUndefined()
    }
  })

  it('survives the real saveServer optimistic update and PUT commit for the 501st track', async () => {
    const base = fullOffsets()
    useMusicSettings.setState({ server: normalizeMusicSettings({ lyricOffsets: base }) })

    saveLyricOffset('netease:track-500', 420)
    expect(useMusicSettings.getState().server.lyricOffsets?.['netease:track-500']).toBe(420)
    expect(Object.keys(useMusicSettings.getState().server.lyricOffsets ?? {})).toHaveLength(LIMIT)

    await useMusicSettings.getState().flushServer()
    expect(useMusicSettings.getState().server.lyricOffsets?.['netease:track-500']).toBe(420)
    expect(useMusicSettings.getState().server.lyricOffsets?.['netease:track-0']).toBeUndefined()
  })

  it('keeps an existing optimistic map written directly through saveServer when the new key sits last', () => {
    useMusicSettings.setState({ server: normalizeMusicSettings({ lyricOffsets: fullOffsets() }) })
    const current = useMusicSettings.getState().server.lyricOffsets ?? {}
    useMusicSettings.getState().saveServer({ lyricOffsets: { ...current, 'netease:track-501': -250 } })
    expect(useMusicSettings.getState().server.lyricOffsets?.['netease:track-501']).toBe(-250)
  })
})

describe('P2-06 offset management panel capacity and clearing', () => {
  it('shows the 500-entry capacity notice and clears local + server offsets only after overlay confirm', async () => {
    const map = fullOffsets()
    localStorage.setItem('inkstone.music.lyricOffset.netease:track-0', '120')
    useMusicSettings.setState({
      serverLoaded: true,
      server: { ...DEFAULT_MUSIC_SETTINGS, lyricOffsets: map },
    })

    mounted = renderElement(createElement('div', null,
      createElement(ConfirmHost),
      createElement(PrivacyPanel),
    ))

    expect(mounted.container.textContent).toContain(musicText('music.privacy.offset_full', { count: LIMIT, limit: LIMIT }))
    expect(mounted.container.textContent).toContain('500')

    const clearButton = Array.from(mounted.container.querySelectorAll('button'))
      .find((button) => button.textContent === musicText('music.privacy.offset_btn'))!
    expect(clearButton).toBeTruthy()
    await act(async () => { clearButton.click() })

    // Confirm dialog is open: nothing has been deleted yet.
    expect(Object.keys(useMusicSettings.getState().server.lyricOffsets ?? {})).toHaveLength(LIMIT)
    const dialogButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'))
    const confirmButton = dialogButtons.find((button) => button.textContent === musicText('music.privacy.offset_btn'))!
    expect(confirmButton).toBeTruthy()
    await act(async () => {
      confirmButton.click()
      await Promise.resolve()
    })

    expect(serverKeys()).toEqual([])
    expect(localStorage.getItem('inkstone.music.lyricOffset.netease:track-0')).toBeNull()
  })

  it('clearSavedLyricOffsets resets both localStorage entries and the account map', () => {
    localStorage.setItem('inkstone.music.lyricOffset.netease:a', '50')
    localStorage.setItem('inkstone.music.lyricOffset.upload:b', '-30')
    useMusicSettings.setState({ server: { ...DEFAULT_MUSIC_SETTINGS, lyricOffsets: { 'netease:a': 50 } } })
    const removed = clearSavedLyricOffsets()
    expect(removed).toBeGreaterThanOrEqual(2)
    expect(useMusicSettings.getState().server.lyricOffsets).toEqual({})
  })
})
