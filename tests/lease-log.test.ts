// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sha256Hex } from '../src/worker/lib/encoding'
import { acquireLease } from '../src/worker/lib/lease'

afterEach(() => vi.unstubAllGlobals())

describe('lease failure logging', () => {
  it('hashes the lease key so account identifiers do not reach logs', async () => {
    const warn = vi.fn()
    vi.stubGlobal('console', { ...console, warn })
    const key = 'inknote-save:0123456789abcdefghjkmnpqrs:01m61bvqvcd7dxe3337x8pxwhz'
    const run = vi.fn()
      .mockResolvedValueOnce({ meta: { changes: 1 } })
      .mockRejectedValueOnce(new Error('delete failed'))
    const statement = { bind: () => statement, run }
    const db = { prepare: () => statement } as unknown as D1Database

    const release = await acquireLease(db, key, 1000, 'busy')
    await release()

    expect(warn).toHaveBeenCalledTimes(1)
    const message = String(warn.mock.calls[0]?.[0])
    expect(message).not.toContain('0123456789abcdefghjkmnpqrs')
    expect(message).not.toContain('01m61bvqvcd7dxe3337x8pxwhz')
    expect(message).toContain(await sha256Hex(key))
  })
})
