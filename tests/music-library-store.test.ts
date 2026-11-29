// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MUSIC_LIMITS } from '../src/shared/music/constants'
import type { MusicFavoriteTrack, MusicPlaylist, MusicPlaylistInvite } from '../src/shared/music/model'
import {
  MUSIC_LIBRARY_ERROR_KEYS,
  useMusicLibrary,
} from '../src/client/features/music/store/library'

function favorite(index: number): MusicFavoriteTrack {
  return {
    id: `track-${index}`,
    provider: 'netease',
    providerId: String(index),
    kind: 'song',
    title: `Song ${index}`,
    artists: [{ id: 'artist', name: 'Artist' }],
    album: 'Album',
    albumId: 'album',
    coverUrl: '',
    coverKey: '',
    durationMs: 1_000,
    format: 'mp3',
    bitrate: null,
    size: null,
    sha256: '',
    r2Key: null,
    source: 'netease',
    sourceQuality: '',
    createdAt: 0,
    updatedAt: 0,
    pinnedAt: null,
  }
}

function playlist(folderId: string | null): MusicPlaylist {
  return {
    id: 'playlist-1', ownerId: 'owner-1', role: 'owner', name: 'Work', description: '', coverUrl: '', provider: 'local', providerId: '',
    kind: 'manual', folderId, sortOrder: 0, pinnedAt: null, shareSlug: null, trackCount: 0, createdAt: 1, updatedAt: 1,
  }
}

function answer(items: unknown[], total = items.length): Response {
  return Response.json({ items, total })
}

const empty = (): Response => Response.json({ items: [] })

beforeEach(() => {
  useMusicLibrary.getState().reset()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('music library playlist folders', () => {
  it('clears pending collaboration invitations when the account resets', () => {
    useMusicLibrary.setState({
      playlistInvites: [{
        playlistId: 'playlist-1', playlistName: 'Shared', ownerId: 'owner', ownerName: 'Owner', createdAt: 1,
      }],
    })
    useMusicLibrary.getState().reset()
    expect(useMusicLibrary.getState().playlistInvites).toEqual([])
  })

  it('loads folders with the playlist shelf', async () => {
    const folder = { id: 'folder-1', name: 'Focus', sortOrder: 0, createdAt: 1, updatedAt: 1 }
    vi.stubGlobal('fetch', async (input: URL | string) => {
      const url = String(input)
      if (url.startsWith('/api/music/library/favorites?')) return answer([])
      if (url === '/api/music/library/playlists') return Response.json({ items: [], folders: [folder] })
      if (url === '/api/music/downloads') return Response.json({ items: [] })
      return empty()
    })

    await useMusicLibrary.getState().load()
    expect(useMusicLibrary.getState().playlistFolders).toEqual([folder])
  })

  it('creates and renames folders with rollback on a rejected write', async () => {
    const folder = { id: 'folder-1', name: 'Focus', sortOrder: 0, createdAt: 1, updatedAt: 1 }
    let rejectRename = false
    vi.stubGlobal('fetch', async (_input: URL | string, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return rejectRename ? new Response('no', { status: 500 }) : Response.json({ ...folder, name: 'Deep focus' })
      }
      return Response.json(folder)
    })

    await useMusicLibrary.getState().createPlaylistFolder('Focus')
    expect(useMusicLibrary.getState().playlistFolders).toEqual([folder])
    rejectRename = true
    await expect(useMusicLibrary.getState().updatePlaylistFolder(folder.id, 'Deep focus')).resolves.toBe(false)
    expect(useMusicLibrary.getState().playlistFolders).toEqual([folder])
  })

  it('sends playlist folder moves and restores the previous folder on failure', async () => {
    useMusicLibrary.setState({ status: 'ready', playlists: [playlist(null)] })
    const bodies: unknown[] = []
    let rejectMove = false
    vi.stubGlobal('fetch', async (_input: URL | string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? '{}')))
      return rejectMove ? new Response('no', { status: 500 }) : Response.json(playlist('folder-1'))
    })

    await expect(useMusicLibrary.getState().updatePlaylist('playlist-1', { folderId: 'folder-1' })).resolves.toBe(true)
    expect(useMusicLibrary.getState().playlists[0]?.folderId).toBe('folder-1')
    rejectMove = true
    await expect(useMusicLibrary.getState().updatePlaylist('playlist-1', { folderId: null })).resolves.toBe(false)
    expect(useMusicLibrary.getState().playlists[0]?.folderId).toBe('folder-1')
    expect(bodies).toEqual([{ folderId: 'folder-1' }, { folderId: null }])
  })

  it('moves playlists back to root when a folder is deleted', async () => {
    const folder = { id: 'folder-1', name: 'Focus', sortOrder: 0, createdAt: 1, updatedAt: 1 }
    useMusicLibrary.setState({
      status: 'ready',
      playlistFolders: [folder],
      playlists: [playlist(folder.id)],
    })
    vi.stubGlobal('fetch', async () => Response.json({ ok: true }))

    await expect(useMusicLibrary.getState().deletePlaylistFolder(folder.id)).resolves.toBe(true)
    expect(useMusicLibrary.getState().playlistFolders).toEqual([])
    expect(useMusicLibrary.getState().playlists[0]?.folderId).toBeNull()
  })
})

describe('music library playlist collaboration', () => {
  const invite: MusicPlaylistInvite = {
    playlistId: 'playlist-1', playlistName: 'Work', ownerId: 'owner-1', ownerName: 'Owner', createdAt: 1,
  }

  it('loads pending invitations with the playlist shelf', async () => {
    vi.stubGlobal('fetch', async (input: URL | string) => {
      const url = String(input)
      if (url === '/api/music/library/playlists') return Response.json({ items: [], folders: [], invites: [invite] })
      if (url === '/api/music/downloads') return Response.json({ items: [] })
      return empty()
    })

    await useMusicLibrary.getState().load()
    expect(useMusicLibrary.getState().playlistInvites).toEqual([invite])
  })

  it('rolls an invitation response back when the server rejects it', async () => {
    useMusicLibrary.setState({ playlistInvites: [invite] })
    vi.stubGlobal('fetch', async () => new Response('no', { status: 500 }))

    await expect(useMusicLibrary.getState().respondToPlaylistInvite(invite.playlistId, 'accepted')).resolves.toBe(false)
    expect(useMusicLibrary.getState().playlistInvites).toEqual([invite])
    expect(useMusicLibrary.getState().error).toBe(MUSIC_LIBRARY_ERROR_KEYS.collaboration)
  })

  it('removes an accepted playlist and restores it when leaving fails', async () => {
    const shared = { ...playlist(null), ownerId: 'owner-1', role: 'editor' as const }
    useMusicLibrary.setState({ playlists: [shared], playlistInvites: [invite] })
    let rejectLeave = true
    vi.stubGlobal('fetch', async () => rejectLeave ? new Response('no', { status: 500 }) : Response.json({ ok: true }))

    await expect(useMusicLibrary.getState().leavePlaylist(shared.id)).resolves.toBe(false)
    expect(useMusicLibrary.getState().playlists).toEqual([shared])
    expect(useMusicLibrary.getState().playlistInvites).toEqual([invite])
    rejectLeave = false
    await expect(useMusicLibrary.getState().leavePlaylist(shared.id)).resolves.toBe(true)
    expect(useMusicLibrary.getState().playlists).toEqual([])
    expect(useMusicLibrary.getState().playlistInvites).toEqual([])
  })

  it('reports failed member invitations and removals as collaboration errors', async () => {
    vi.stubGlobal('fetch', async () => new Response('no', { status: 500 }))
    await expect(useMusicLibrary.getState().invitePlaylistMember('playlist-1', 'bobby')).resolves.toBe(false)
    await expect(useMusicLibrary.getState().removePlaylistMember('playlist-1', 'member-1')).resolves.toBe(false)
    expect(useMusicLibrary.getState().error).toBe(MUSIC_LIBRARY_ERROR_KEYS.collaboration)
  })
})

describe('music library favourites sync', () => {
  it('loads every page up to the sync ceiling and reports a short list honestly', async () => {
    const all = Array.from({ length: MUSIC_LIMITS.favoriteSyncLimit + 50 }, (_, index) => favorite(index))
    vi.stubGlobal('fetch', async (input: URL | string) => {
      const url = String(input)
      if (url.startsWith('/api/music/library/favorites?')) {
        const parsed = new URL(url, 'http://localhost')
        const page = Number(parsed.searchParams.get('page') ?? '1')
        const limit = Number(parsed.searchParams.get('limit') ?? '100')
        const offset = (page - 1) * limit
        return answer(all.slice(offset, offset + limit), all.length)
      }
      if (url === '/api/music/downloads') return Response.json({ items: [] })
      return empty()
    })

    await useMusicLibrary.getState().load()
    let state = useMusicLibrary.getState()
    expect(state.favorites).toHaveLength(MUSIC_LIMITS.libraryPageSize * 2)
    expect(state.favoritesTotal).toBe(all.length)
    expect(state.favoritesComplete).toBe(false)

    await state.loadAllFavorites()
    state = useMusicLibrary.getState()
    expect(state.favorites).toHaveLength(MUSIC_LIMITS.favoriteSyncLimit)
    expect(state.favoritesComplete).toBe(false)
    expect(state.favorites[0]?.id).toBe('track-0')
  })

  it('does not roll back a concurrent favourite when another write fails', async () => {
    useMusicLibrary.setState({ status: 'ready', favorites: [favorite(0)], favoritesTotal: 1, favoritesComplete: true })
    let rejectFirst: ((reason: Error) => void) | undefined
    vi.stubGlobal('fetch', async (_input: URL | string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { track?: { id?: string } }
      if (body.track?.id === 'track-1') {
        return await new Promise<Response>((_resolve, reject) => { rejectFirst = reject })
      }
      return Response.json({ ok: true })
    })
    const first = useMusicLibrary.getState().toggleFavorite(favorite(1))
    await useMusicLibrary.getState().toggleFavorite(favorite(2))
    rejectFirst?.(new Error('first write failed'))
    await first
    expect(useMusicLibrary.getState().favorites.map((entry) => entry.id)).toEqual(['track-2', 'track-0'])
  })

  it('keeps the shelves that answered and names the partial failure', async () => {
    const all = Array.from({ length: 3 }, (_, index) => favorite(index))
    vi.stubGlobal('fetch', async (input: URL | string) => {
      const url = String(input)
      if (url.startsWith('/api/music/library/favorites')) return answer(all)
      if (url === '/api/music/library/playlists') return new Response('server exploded', { status: 500 })
      if (url === '/api/music/downloads') return Response.json({ items: [] })
      return empty()
    })

    await useMusicLibrary.getState().load()
    const state = useMusicLibrary.getState()
    expect(state.status).toBe('ready')
    expect(state.favorites).toHaveLength(3)
    expect(state.error).toBe(MUSIC_LIBRARY_ERROR_KEYS.partial)
    expect(state.errorDetail).toContain('server exploded')
  })
})
