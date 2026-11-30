// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicCommentPage } from '../src/shared/music/comments'
import type { MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { CommentsPane } from '../src/client/features/music/comments/CommentsPane'
import { useCommentsStore } from '../src/client/features/music/comments/store'
import { musicApi } from '../src/client/features/music/api'
import { useMusicPlayer } from '../src/client/features/music/store/player'

const track: MusicTrack = {
  id: 'track-comments', provider: 'netease', providerId: '42', kind: 'song', title: 'Song',
  artists: [{ id: 'artist', name: 'Artist' }], album: 'Album', albumId: 'album',
  coverUrl: '', coverKey: '', durationMs: 120_000, format: 'mp3', bitrate: null,
  size: null, sha256: '', r2Key: null, source: 'netease', sourceQuality: '',
  createdAt: 0, updatedAt: 0,
}

const page: MusicCommentPage = {
  hot: [],
  latest: [{
    id: 'comment-1', userId: 'user-1', nickname: 'Listener', avatarUrl: '', content: 'Nice song',
    createdAt: 1_700_000_000_000, likedCount: 0, liked: false, ipLocation: '',
  }],
  total: 1,
  hasMore: false,
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  await initI18n()
  useMusicPlayer.setState({
    queue: { tracks: [track], index: 0, mode: 'order', original: null },
    status: 'paused', positionMs: 0, durationMs: track.durationMs, volume: 1,
    muted: false, rate: 1, error: null, errorDetail: null, consecutiveFailures: 0,
    awaitingGesture: false, sourceUrl: '',
  })
  useCommentsStore.setState({ activeTrackId: track.id, buckets: {} })
  vi.spyOn(musicApi, 'account').mockResolvedValue({ account: { id: 'account' } as never })
  vi.spyOn(musicApi, 'comments').mockResolvedValue(page)
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('CommentsPane composer', () => {
  it('posts a reply through the comments store', async () => {
    vi.spyOn(musicApi, 'postComment').mockResolvedValue({ ok: true })
    rendered = renderElement(createElement(CommentsPane))
    await act(async () => {})

    const reply = [...rendered.container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === 'Reply')!
    await act(async () => { reply.click() })
    const textarea = rendered.container.querySelector('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(textarea, 'Thank you')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const submit = [...rendered.container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === 'Post comment')!
    await act(async () => { submit.click() })

    expect(musicApi.postComment).toHaveBeenCalledWith(track.id, 'Thank you', 'comment-1')
    expect(rendered.container.querySelector('textarea')?.value).toBe('')
  })

  it('offers account connection instead of a composer when disconnected', async () => {
    vi.mocked(musicApi.account).mockResolvedValue({ account: null })
    rendered = renderElement(createElement(CommentsPane))
    await act(async () => {})

    expect(rendered.container.querySelector('textarea')).toBeNull()
    expect(rendered.container.textContent).toContain('Connect account')
  })
})
