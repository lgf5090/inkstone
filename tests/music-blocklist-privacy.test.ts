// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import {
  blockArtist,
  clearBlocklist,
  hydrateBlocklist,
  isTrackBlocked,
  readBlocklist,
  toggleTrackBlocked,
} from '../src/client/features/music/blocklist'
import { BlocklistPanel } from '../src/client/features/music/components/BlocklistPanel'
import { PrivacyPanel } from '../src/client/features/music/components/PrivacyPanel'
import { musicText } from '../src/client/features/music/components/labels'
import { useMusicUi } from '../src/client/features/music/store/ui'
import { initI18n } from '../src/client/lib/i18n'
import type { MusicTrack } from '../src/shared/music/model'

function track(id: string): MusicTrack {
  return {
    id: 'netease:' + id, provider: 'netease', providerId: id, kind: 'song', title: 'Song ' + id,
    artists: [{ id: 'a', name: 'Singer' }], album: '', albumId: '', coverUrl: '', coverKey: '',
    durationMs: 120_000, format: 'mp3', bitrate: 128_000, size: 100, sha256: '', r2Key: '',
    source: 'netease', sourceQuality: 'exhigh', createdAt: 1, updatedAt: 1,
  } as MusicTrack
}

describe('FG-11 blocklist sync and FG-23 privacy panel', () => {
  beforeEach(async () => {
    await initI18n()
    localStorage.clear()
    useMusicUi.setState({ searchHistory: [] })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('keeps toggleTrackBlocked synchronous while mirroring add/remove to server', async () => {
    const addSpy = vi.spyOn(musicApi, 'addBlocklistKey').mockResolvedValue({ item: { key: 'track:netease:1' } })
    const removeSpy = vi.spyOn(musicApi, 'removeBlocklistKey').mockResolvedValue({ removed: true })
    expect(toggleTrackBlocked(track('1'))).toBe(true)
    expect(isTrackBlocked(track('1'))).toBe(true)
    await vi.waitFor(() => expect(addSpy).toHaveBeenCalledWith('track:netease:1'))
    expect(toggleTrackBlocked(track('1'))).toBe(false)
    expect(isTrackBlocked(track('1'))).toBe(false)
    await vi.waitFor(() => expect(removeSpy).toHaveBeenCalledWith('track:netease:1'))

    blockArtist('Singer')
    expect(isTrackBlocked(track('2'))).toBe(true)
  })

  it('hydrates union from server and local and upserts missing local keys', async () => {
    localStorage.setItem('inkstone.music.blocklist', JSON.stringify(['track:netease:1']))
    vi.spyOn(musicApi, 'listBlocklist').mockResolvedValue({
      items: [{ key: 'track:qq:9', scope: 'track', provider: 'qq', providerId: '9', artistKey: '', createdAt: 1 }],
    })
    const syncSpy = vi.spyOn(musicApi, 'syncBlocklist').mockResolvedValue({ items: [] })
    const merged = await hydrateBlocklist()
    expect(merged.sort()).toEqual(['track:netease:1', 'track:qq:9'])
    expect(syncSpy).toHaveBeenCalledWith(['track:netease:1'])
  })

  it('BlocklistPanel removes a single entry and clears all', async () => {
    localStorage.setItem('inkstone.music.blocklist', JSON.stringify(['track:netease:77']))
    vi.spyOn(musicApi, 'listBlocklist').mockResolvedValue({ items: [] })
    vi.spyOn(musicApi, 'removeBlocklistKey').mockResolvedValue({ removed: true })
    vi.spyOn(musicApi, 'clearServerBlocklist').mockResolvedValue({ removed: 0 })
    const view = renderElement(createElement(BlocklistPanel))
    try {
      await vi.waitFor(() => expect(view.container.textContent).toContain('track:netease:77'))
      const removeBtn = view.container.querySelector('button[aria-label="' + musicText('music.blocklist.remove_item', { key: 'track:netease:77' }) + '"]') as HTMLButtonElement
      expect(removeBtn).toBeTruthy()
      act(() => { removeBtn.click() })
      expect(readBlocklist()).toEqual([])
    } finally {
      view.unmount()
    }
  })

  it('PrivacyPanel clears search history locally and reports server history removal count', async () => {
    useMusicUi.setState({ searchHistory: ['sunny'] })
    vi.spyOn(musicApi, 'clearHistory').mockResolvedValue({ ok: true, removed: 4 })
    vi.spyOn(musicApi, 'clearServerBlocklist').mockResolvedValue({ removed: 1 })
    vi.spyOn(musicApi, 'listBlocklist').mockResolvedValue({ items: [] })
    const view = renderElement(createElement(PrivacyPanel))
    try {
      const buttons = Array.from(view.container.querySelectorAll('button'))
      const searchBtn = buttons.find((b) => b.textContent === musicText('music.privacy.search_btn'))!
      await act(async () => { searchBtn.click() })
      expect(useMusicUi.getState().searchHistory).toEqual([])
      expect(view.container.querySelector('[role="status"]')?.textContent).toContain(musicText('music.privacy.done', { detail: musicText('music.privacy.search_cleared') }))

      const historyBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent === musicText('music.privacy.history_btn'))!
      await act(async () => { historyBtn.click() })
      expect(musicApi.clearHistory).toHaveBeenCalled()
      expect(view.container.querySelector('[role="status"]')?.textContent).toContain('4')
    } finally {
      view.unmount()
    }
  })
})
