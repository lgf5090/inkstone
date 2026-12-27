import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  activeUser: 'user-a' as string | null,
  maps: new Map<string, Map<string, unknown>>(),
}))

vi.mock('idb-keyval', () => ({
  createStore: (database: string, name: string) => ({ key: `${database}/${name}` }),
  get: async (key: string, store: { key: string }) => state.maps.get(store.key)?.get(key),
  set: async (key: string, value: unknown, store: { key: string }) => {
    const map = state.maps.get(store.key) ?? new Map<string, unknown>()
    state.maps.set(store.key, map)
    map.set(key, value)
  },
  del: async (key: string, store: { key: string }) => {
    state.maps.get(store.key)?.delete(key)
  },
  clear: async (store: { key: string }) => {
    state.maps.get(store.key)?.clear()
  },
}))

vi.mock('../src/client/lib/db-storage', () => ({
  dbState: {
    get activeUserId() {
      return state.activeUser
    },
  },
  userScopedKey: (key: string, userId?: string | null) => `user:${userId ?? state.activeUser}:${key}`,
  entries: async (store: { key: string }) => [...(state.maps.get(store.key) ?? new Map()).entries()],
}))

import {
  captureLocalSnapshot,
  clearLocalSnapshots,
  deleteLocalSnapshots,
  listLocalSnapshots,
} from '../src/client/lib/local-snapshots'

const NOTE = 'n'.repeat(26)
const DAY = 86_400_000
const base = {
  noteId: NOTE,
  title: 'Note',
  encrypted: false,
  intervalMinutes: 5,
  retentionDays: 7,
}

beforeEach(() => {
  state.activeUser = 'user-a'
  state.maps.clear()
})

describe('local note snapshots', () => {
  it('stores a snapshot only after the interval passes and the content changed', async () => {
    const start = 1_000_000
    expect(await captureLocalSnapshot({ ...base, content: 'one', now: start })).toBe(true)
    expect(await captureLocalSnapshot({ ...base, content: 'one', now: start + 10 * 60_000 })).toBe(false)
    expect(await captureLocalSnapshot({ ...base, content: 'two', now: start + 2 * 60_000 })).toBe(false)
    expect(await captureLocalSnapshot({ ...base, content: 'two', now: start + 5 * 60_000 })).toBe(true)
    const snapshots = await listLocalSnapshots(NOTE, 7, start + 5 * 60_000)
    expect(snapshots.map((snapshot) => snapshot.content)).toEqual(['two', 'one'])
  })

  it('skips encrypted notes and callers without an account', async () => {
    expect(await captureLocalSnapshot({ ...base, content: 'secret', encrypted: true, now: 1 })).toBe(false)
    state.activeUser = null
    expect(await captureLocalSnapshot({ ...base, content: 'orphan', now: 1 })).toBe(false)
    state.activeUser = 'user-a'
    expect(await listLocalSnapshots(NOTE, 7)).toEqual([])
  })

  it('prunes snapshots older than the retention window while capturing', async () => {
    const start = 1_000_000
    await captureLocalSnapshot({ ...base, content: 'old', now: start })
    await captureLocalSnapshot({ ...base, content: 'new', now: start + 8 * DAY })
    expect(await listLocalSnapshots(NOTE, 7, start + 8 * DAY)).toHaveLength(1)
    expect(await listLocalSnapshots(NOTE, 7, start + 8 * DAY).then((list) => list[0]!.content)).toBe('new')
    const map = [...state.maps.values()][0]!
    expect([...map.keys()]).toHaveLength(1)
  })

  it('forces a pre-restore snapshot even inside the interval', async () => {
    const start = 1_000_000
    await captureLocalSnapshot({ ...base, content: 'current', now: start })
    expect(await captureLocalSnapshot({ ...base, content: 'current', now: start + 1000, force: true })).toBe(true)
    expect(await listLocalSnapshots(NOTE, 7, start + 1000)).toHaveLength(2)
  })

  it('isolates accounts and clears only the requested note on delete', async () => {
    await captureLocalSnapshot({ ...base, content: 'a', now: 1 })
    state.activeUser = 'user-b'
    expect(await listLocalSnapshots(NOTE, 7, 2)).toEqual([])
    await captureLocalSnapshot({ ...base, content: 'b', now: 2 })
    expect(await listLocalSnapshots(NOTE, 7, 2)).toHaveLength(1)
    state.activeUser = 'user-a'
    expect(await listLocalSnapshots(NOTE, 7, 2)).toHaveLength(1)
    await deleteLocalSnapshots(NOTE)
    expect(await listLocalSnapshots(NOTE, 7, 2)).toEqual([])
    await clearLocalSnapshots()
    expect(state.maps.get([...state.maps.keys()][0]!)?.size ?? 0).toBe(0)
  })
})