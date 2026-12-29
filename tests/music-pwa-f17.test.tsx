import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicText } from '../src/client/features/music/components/labels'
import { PlaylistImportDialog } from '../src/client/features/music/components/PlaylistImportDialog'
import { parseMusicAddress } from '../src/client/features/music/music-address'
import { musicApi } from '../src/client/features/music/api'
import { UserPage } from '../src/client/features/music/pages/UserPage'
import { parsePlaylistLinkSource } from '../src/shared/music/playlist-link'

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await Promise.resolve()
  })
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  await initI18n()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  window.history.replaceState(null, '', '/music')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('PWA music file association and share target (F-17)', () => {
  it('resolves /music/local-open to the local device music page', () => {
    expect(parseMusicAddress('/music/local-open')).toEqual({ kind: 'local' })
    expect(parseMusicAddress('/music/local-open/extra').kind).toBe('notFound')
  })

  it('prefills the playlist import dialog with a shared playlist link and keeps the link id', async () => {
    const link = 'https://music.163.com/#/playlist?id=123456789'
    rendered = renderElement(createElement(PlaylistImportDialog, {
      open: true,
      initialValue: link,
      onClose: vi.fn(),
      onImported: vi.fn(),
    }))
    await flush()
    const input = document.body.querySelector<HTMLInputElement>(
      `input[placeholder="${musicText('music.import.placeholder')}"]`,
    )
    expect(input?.value).toBe(link)
    expect(parsePlaylistLinkSource(input?.value ?? '')).toEqual({ provider: 'netease', id: '123456789' })
  })

  it('opens the import dialog prefilled from the /music/user?import= share-target redirect', async () => {
    const link = 'https://y.qq.com/n/ryqq/playlist/7890123456'
    window.history.replaceState(null, '', `/music/user?import=${encodeURIComponent(link)}`)
    vi.spyOn(musicApi, 'account').mockResolvedValue({ account: null })
    vi.spyOn(musicApi, 'historySummary').mockResolvedValue({
      days: [],
      totalPlays: 0,
      activeDays: 0,
      topTracks: [],
      mostActiveDay: null,
      latest: null,
    })
    rendered = renderElement(createElement(UserPage, { page: { kind: 'me' } }))
    await flush()
    const input = document.body.querySelector<HTMLInputElement>(
      `input[placeholder="${musicText('music.import.placeholder')}"]`,
    )
    expect(input?.value).toBe(link)
    expect(parsePlaylistLinkSource(input?.value ?? '')).toEqual({ provider: 'qq', id: '7890123456' })
  })
})
