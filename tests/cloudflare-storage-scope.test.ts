import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PublicUser } from '@shared/types'
import { useSession } from '../src/client/store/session'
import { favoriteIds, isFavorite, toggleFavorite } from '../src/client/features/cloudflare/lib/favorites'
import { readPins, writePins } from '../src/client/features/cloudflare/screens/dashboard/PinnedPanel'
import { scopedStorageKey, storageScope } from '../src/client/features/cloudflare/lib/storage-scope'

beforeEach(() => {
  useSession.setState({ user: null })
  localStorage.clear()
})

afterEach(() => {
  useSession.setState({ user: null })
  localStorage.clear()
})

describe('Cloudflare browser storage scope', () => {
  it('namespaces keys by reader and falls back to one fixed scope when signed out', () => {
    expect(storageScope('user-a')).toBe('user-a')
    expect(storageScope(null)).toBe('anonymous')
    expect(storageScope('   ')).toBe('anonymous')
    expect(scopedStorageKey('inkstone:cloudflare:favorites', 'user-a'))
      .toBe('inkstone:cloudflare:favorites:user-a')
  })

  it('keeps one reader’s template favourites out of another reader’s list', () => {
    useSession.setState({ user: { id: 'user-a' } as PublicUser })
    expect(toggleFavorite('tpl-1')).toBe(true)
    expect(isFavorite('tpl-1')).toBe(true)
    expect(favoriteIds()).toEqual(['tpl-1'])

    useSession.setState({ user: { id: 'user-b' } as PublicUser })
    expect(isFavorite('tpl-1')).toBe(false)
    expect(favoriteIds()).toEqual([])
    expect(toggleFavorite('tpl-2')).toBe(true)

    useSession.setState({ user: { id: 'user-a' } as PublicUser })
    expect(favoriteIds()).toEqual(['tpl-1'])
  })

  it('keeps one reader’s dashboard pins out of another reader’s list', () => {
    useSession.setState({ user: { id: 'user-a' } as PublicUser })
    writePins([{ accountId: 'acc-1', resource: 'workers_requests' }])
    expect(readPins()).toEqual([{ accountId: 'acc-1', resource: 'workers_requests' }])
    expect(localStorage.getItem('cloudflare:dashboard:pins:user-a')).not.toBeNull()

    useSession.setState({ user: { id: 'user-b' } as PublicUser })
    expect(readPins()).toEqual([])
    expect(localStorage.getItem('cloudflare:dashboard:pins')).toBeNull()
  })
})