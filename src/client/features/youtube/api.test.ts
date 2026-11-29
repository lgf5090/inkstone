import { beforeEach, describe, expect, it, vi } from 'vitest'

const request = vi.hoisted(() => vi.fn())
vi.mock('../../lib/api', () => ({ request }))

import { fetchComments } from './api'

beforeEach(() => {
  request.mockReset()
})

describe('fetchComments', () => {
  it('encodes reply pagination and maps the date label to the upstream time order', async () => {
    const controller = new AbortController()
    request.mockResolvedValue({ items: [], total: 0, nextPageToken: null, commentsDisabled: false })

    await fetchComments('video/id', {
      parentId: 'parent id',
      pageToken: 'a+b',
      order: 'date',
      signal: controller.signal,
    })

    expect(request).toHaveBeenCalledWith(
      '/api/youtube/videos/video%2Fid/comments?parentId=parent+id&order=time&pageToken=a%2Bb',
      { signal: controller.signal },
    )
  })
})
