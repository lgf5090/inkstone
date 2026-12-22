// @vitest-environment jsdom
import { act } from 'react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { YouTubeComment } from '@shared/youtube/model'
import type { YouTubeCommentPage } from '@shared/youtube/comments'
import { initI18n, t } from '../../../lib/i18n'
import { renderElement } from '../../../lib/test-render'
import { CommentList } from './CommentList'

const api = vi.hoisted(() => ({
  fetchComments: vi.fn(),
  commentAvatarUrl: (url: string) => `/api/youtube/media/avatar?url=${encodeURIComponent(url)}`,
}))
vi.mock('../api', () => api)

function comment(id: string, overrides: Partial<YouTubeComment> = {}): YouTubeComment {
  return {
    id,
    videoId: 'video-a',
    authorDisplayName: id,
    authorProfileImageUrl: '',
    textDisplay: id,
    textOriginal: id,
    likeCount: 0,
    publishedAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-01T00:00:00Z',
    replyCount: 0,
    ...overrides,
  }
}

function page(
  items: YouTubeComment[],
  nextPageToken: string | null = null,
  commentsDisabled = false,
): YouTubeCommentPage {
  return { items, total: items.length, nextPageToken, commentsDisabled }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

async function settle(): Promise<void> {
  await act(async () => { await Promise.resolve() })
}

function button(container: HTMLElement, label: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll('button')).find((node) => node.textContent?.trim() === label)
}

beforeAll(async () => {
  await initI18n()
})

beforeEach(() => {
  api.fetchComments.mockReset()
})

describe('CommentList', () => {
  it('reloads top-level comments with the selected existing sort label', async () => {
    api.fetchComments
      .mockResolvedValueOnce(page([comment('popular')]))
      .mockResolvedValueOnce(page([comment('newest')]))
    const rendered = renderElement(<CommentList videoId="video-a" commentCount={2} />)
    await settle()

    expect(api.fetchComments).toHaveBeenNthCalledWith(1, 'video-a', expect.objectContaining({ order: 'relevance' }))
    expect(rendered.container.textContent).toContain('popular')

    await act(async () => {
      button(rendered.container, t('youtube.sort.date'))?.click()
    })
    await settle()

    expect(api.fetchComments).toHaveBeenNthCalledWith(2, 'video-a', expect.objectContaining({ order: 'date' }))
    expect(rendered.container.textContent).toContain('newest')
    expect(rendered.container.textContent).not.toContain('popular')
    expect(button(rendered.container, t('youtube.sort.date'))?.getAttribute('aria-pressed')).toBe('true')
    rendered.unmount()
  })

  it('proxies author avatars through the same-origin media endpoint', async () => {
    const avatar = 'https://yt3.googleusercontent.com/ytc/avatar=s32'
    api.fetchComments.mockResolvedValue(page([comment('author', { authorProfileImageUrl: avatar })]))
    const rendered = renderElement(<CommentList videoId="video-a" commentCount={1} />)
    await settle()

    const image = rendered.container.querySelector('img')
    expect(image?.getAttribute('src')).toBe(`/api/youtube/media/avatar?url=${encodeURIComponent(avatar)}`)
    rendered.unmount()
  })

  it('shows the dedicated disabled state with the existing empty copy and no upstream error', async () => {
    api.fetchComments.mockResolvedValue(page([], null, true))
    const rendered = renderElement(<CommentList videoId="video-a" commentCount={0} />)
    await settle()

    expect(rendered.container.textContent).toContain(t('youtube.detail.comments_empty'))
    expect(rendered.container.textContent).not.toContain(t('youtube.detail.comments_error'))
    expect(rendered.container.querySelector('[role="alert"]')).toBeNull()
    rendered.unmount()
  })

  it('loads and paginates replies by parent id while sanitizing reply HTML', async () => {
    const parent = comment('parent', { replyCount: 2 })
    const firstReply = comment('reply-1', { textDisplay: '<b>safe</b><script>alert(1)</script>' })
    api.fetchComments.mockImplementation((_id: string, options: { parentId?: string; pageToken?: string }) => {
      if (options.parentId === 'parent' && !options.pageToken) return Promise.resolve(page([firstReply], 'REPLY_NEXT'))
      if (options.parentId === 'parent') return Promise.resolve(page([comment('reply-2')]))
      return Promise.resolve(page([parent]))
    })
    const rendered = renderElement(<CommentList videoId="video-a" commentCount={1} />)
    await settle()

    await act(async () => {
      button(rendered.container, t('youtube.detail.comment_replies', { count: '2' }))?.click()
    })
    await settle()

    expect(api.fetchComments).toHaveBeenCalledWith('video-a', expect.objectContaining({ parentId: 'parent' }))
    expect(rendered.container.textContent).toContain('safe')
    expect(rendered.container.querySelector('script')).toBeNull()
    expect(rendered.container.querySelector('b')?.textContent).toBe('safe')

    await act(async () => {
      button(rendered.container, t('youtube.detail.load_more_comments'))?.click()
    })
    await settle()

    expect(api.fetchComments).toHaveBeenCalledWith('video-a', expect.objectContaining({
      parentId: 'parent',
      pageToken: 'REPLY_NEXT',
    }))
    expect(rendered.container.textContent).toContain('reply-2')
    rendered.unmount()
  })

  it('retries a failed reply page without dropping the parent comment', async () => {
    const parent = comment('parent', { replyCount: 1 })
    api.fetchComments.mockImplementation((_id: string, options: { parentId?: string }) => options.parentId
      ? Promise.reject(new Error('reply failed'))
      : Promise.resolve(page([parent])))
    const rendered = renderElement(<CommentList videoId="video-a" commentCount={1} />)
    await settle()

    await act(async () => {
      button(rendered.container, t('youtube.detail.comment_replies', { count: '1' }))?.click()
    })
    await settle()
    expect(rendered.container.querySelector('[role="alert"]')?.textContent).toContain('reply failed')
    expect(rendered.container.textContent).toContain('parent')

    api.fetchComments.mockImplementation((_id: string, options: { parentId?: string }) => options.parentId
      ? Promise.resolve(page([comment('reply-1')]))
      : Promise.resolve(page([parent])))
    await act(async () => {
      button(rendered.container, t('youtube.retry'))?.click()
    })
    await settle()

    expect(rendered.container.textContent).toContain('reply-1')
    expect(rendered.container.querySelector('[role="alert"]')).toBeNull()
    rendered.unmount()
  })

  it('does not paint a late reply response under another video', async () => {
    const oldReply = deferred<YouTubeCommentPage>()
    api.fetchComments.mockImplementation((id: string, options: { parentId?: string }) => {
      if (id === 'video-a' && options.parentId) return oldReply.promise
      return Promise.resolve(page([comment(id === 'video-a' ? 'parent' : 'current', {
        videoId: id,
        replyCount: id === 'video-a' ? 1 : 0,
      })]))
    })
    const rendered = renderElement(<CommentList videoId="video-a" commentCount={1} />)
    await settle()
    await act(async () => {
      button(rendered.container, t('youtube.detail.comment_replies', { count: '1' }))?.click()
    })

    rendered.rerender(<CommentList videoId="video-b" commentCount={1} />)
    await settle()
    await act(async () => {
      oldReply.resolve(page([comment('stale-reply')]))
      await oldReply.promise
    })

    expect(rendered.container.textContent).toContain('current')
    expect(rendered.container.textContent).not.toContain('stale-reply')
    rendered.unmount()
  })
})
