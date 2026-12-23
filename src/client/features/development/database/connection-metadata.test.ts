// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import type { DatabaseConnectionView } from '@shared/development/database/types'
import { forgetConnectionMetadata, metadataFor, readConnectionMetadata, recordConnectionHealth } from './connection-metadata'

function connection(id: string, production = false): DatabaseConnectionView {
  return {
    id,
    name: id,
    type: 'd1',
    d1AccountId: 'acct',
    d1DatabaseId: id,
    d1DatabaseName: id,
    tursoUrl: '',
    hasSecret: true,
    sort: 0,
    isFavorite: false,
    isPinned: false,
    readOnly: false,
    production,
    unlockedUntil: 0,
    createdAt: 1,
    updatedAt: 1,
  }
}

afterEach(() => {
  localStorage.clear()
})

describe('connection metadata', () => {
  it('records the last test outcome without dropping the stored preferences', () => {
    recordConnectionHealth('c1', { ok: true, latencyMs: 120 })
    const metadata = readConnectionMetadata()
    expect(metadata.c1?.health).toMatchObject({ ok: true, latencyMs: 120 })
    expect(metadata.c1?.health?.at).toBeGreaterThan(0)

    recordConnectionHealth('c1', { ok: false, latencyMs: null })
    expect(readConnectionMetadata().c1?.health).toMatchObject({ ok: false, latencyMs: null })
  })

  it('falls back to the connection environment and forgets deleted connections', () => {
    const view = connection('c2', true)
    expect(metadataFor(view, readConnectionMetadata()).environment).toBe('production')
    recordConnectionHealth('c2', { ok: true, latencyMs: 30 })
    forgetConnectionMetadata('c2')
    expect(readConnectionMetadata().c2).toBeUndefined()
  })

  it('keeps a bounded health history for trend display', () => {
    recordConnectionHealth('c4', { ok: true, latencyMs: 40 })
    recordConnectionHealth('c4', { ok: false, latencyMs: null })
    recordConnectionHealth('c4', { ok: true, latencyMs: 55 })
    const history = readConnectionMetadata().c4?.health?.history ?? []
    expect(history).toHaveLength(3)
    expect(history.map((point) => point.ok)).toEqual([true, false, true])
  })

  it('ignores malformed health entries', () => {
    localStorage.setItem('inkstone.development.database.connection-metadata.v1', JSON.stringify({
      c3: { group: 'prod', health: { ok: 'yes', at: 1 } },
    }))
    const metadata = readConnectionMetadata()
    expect(metadata.c3?.group).toBe('prod')
    expect(metadata.c3?.health).toBeNull()
  })
})
