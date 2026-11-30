// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicUser } from '@shared/types'
import { ApiError } from '../../lib/api'
import { useSession } from '../../store/session'
import { MEMO_QUERY_DEFAULTS, useMemos } from './state'
import { enqueueMemoOperation, flushMemoOutbox, memoOutboxCount } from './outbox'

const api = vi.hoisted(() => ({
  create: vi.fn(),
  patch: vi.fn(),
  comments: { create: vi.fn() },
}))
vi.mock('./api', () => ({ memosApi: api }))

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  useSession.setState({ user: { id: 'user-1', username: 'u', name: 'U', avatarUrl: '' } as PublicUser })
  useMemos.getState().reset()
  useMemos.setState({ items: [], status: 'ready', query: { ...MEMO_QUERY_DEFAULTS } })
  api.create.mockResolvedValue({ id: 'memo-1' })
  api.patch.mockResolvedValue({ id: 'memo-1', rev: 2 })
  api.comments.create.mockResolvedValue({ id: 'comment-1' })
})

describe('memo offline outbox', () => {
  it('coalesces patches and delivers creates, patches, and comments in order', async () => {
    enqueueMemoOperation({ kind: 'create', payload: { id: 'memo-1', content: 'first' } })
    enqueueMemoOperation({ kind: 'patch', memoId: 'memo-1', payload: { rev: 1, content: 'second' } })
    enqueueMemoOperation({ kind: 'patch', memoId: 'memo-1', payload: { rev: 1, pinned: true } })
    enqueueMemoOperation({ kind: 'comment', memoId: 'memo-1', payload: { content: 'comment' } })
    expect(memoOutboxCount('user-1')).toBe(3)
    await flushMemoOutbox('user-1')
    expect(api.create).toHaveBeenCalledWith({ id: 'memo-1', content: 'first' })
    expect(api.patch).toHaveBeenCalledTimes(1)
    expect(api.patch).toHaveBeenCalledWith('memo-1', { rev: 1, content: 'second', pinned: true })
    expect(api.comments.create).toHaveBeenCalledWith('memo-1', { content: 'comment' })
    expect(memoOutboxCount('user-1')).toBe(0)
  })

  it('keeps optimistic creates and patches when the network is unavailable', async () => {
    api.create.mockRejectedValueOnce(new ApiError(0, 'offline', 'offline'))
    const created = await useMemos.getState().create({ content: 'offline memo' })
    expect(created?.content).toBe('offline memo')
    expect(useMemos.getState().items.some((memo) => memo.id === created?.id)).toBe(true)
    api.patch.mockRejectedValueOnce(new ApiError(0, 'offline', 'offline'))
    const patched = await useMemos.getState().patch(created!.id, { rev: created!.rev, content: 'edited offline' })
    expect(patched?.content).toBe('edited offline')
    expect(memoOutboxCount('user-1')).toBe(2)
  })

  it('keeps retryable failures queued and drops rejected client errors', async () => {
    enqueueMemoOperation({ kind: 'create', payload: { id: 'memo-1', content: 'first' } })
    api.create.mockRejectedValueOnce(new ApiError(500, 'internal', 'offline'))
    await flushMemoOutbox('user-1')
    expect(memoOutboxCount('user-1')).toBe(1)
    await flushMemoOutbox('user-1')
    expect(memoOutboxCount('user-1')).toBe(0)

    enqueueMemoOperation({ kind: 'patch', memoId: 'memo-1', payload: { rev: 2, content: 'bad' } })
    api.patch.mockRejectedValueOnce(new ApiError(400, 'bad_request', 'invalid'))
    await flushMemoOutbox('user-1')
    expect(memoOutboxCount('user-1')).toBe(0)
  })
})
