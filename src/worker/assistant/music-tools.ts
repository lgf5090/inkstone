/** Music tool definitions and track reference helpers for the assistant. */
import { MAX_MUSIC_EFFECT_TRACK_REF_CHARS } from '@shared/assistant'
import type { MusicTrack } from '@shared/music/model'
import { MusicStore } from '../music/store'
import { musicProviderFor } from '../music/providers/account'
import { ToolError, type ToolContext, type ToolDefinition } from './tool-contract'
import { tool } from './tool-kit'
/**
 * How many tracks one play call may name. The catalog keeps 100 as the wire limit; a turn that plays
 * more than this is a generated playlist pretending to be a single instruction.
 */
export const MUSIC_PLAY_MAX_TRACK_REFS = 50

/** The library tools' own ceiling. A model naming more tracks is building a list, not asking for one. */
export const MUSIC_TOOL_TRACK_REFS_MAX = 100

export const MUSIC_TOOL_QUERY_MAX = 200

export const MUSIC_TOOL_SEARCH_MAX = 50

export const MUSIC_TOOL_PLAYLIST_NAME_MAX = 200

export const MUSIC_TOOL_PLAYLIST_DESCRIPTION_MAX = 2_000

export type MusicToolScope = 'song' | 'album' | 'playlist' | 'artist'

export interface ResolvedMusicTrackRef {
  ref: string
  track: MusicTrack
}

export function musicTrackRefOf(track: MusicTrack): string {
  return track.provider === 'netease' ? `netease:${track.providerId}` : track.id
}

export function stringRefs(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter(Boolean))]
}

/**
 * Turn the refs a model was shown back into rows this account owns.
 *
 * An internal id is looked up directly; a `netease:<id>` ref names a provider identity that only
 * becomes a library row once the track has been played, saved or favourited. Requiring that row is
 * deliberate: a write tool may name tracks the reader has already seen, not invent library entries
 * from an id the model guessed.
 */
export async function resolveMusicTrackRefs(
  ctx: ToolContext,
  refs: readonly string[],
): Promise<ResolvedMusicTrackRef[]> {
  const store = new MusicStore(ctx.env.DB, ctx.store.userId)
  const resolved: ResolvedMusicTrackRef[] = []
  for (const ref of refs) {
    const providerId = ref.startsWith('netease:') ? ref.slice('netease:'.length).trim() : ''
    const track = providerId
      ? await store.findTrackByProviderId(providerId)
      : await store.getTrack(ref)
    if (!track) {
      throw new ToolError(providerId
        ? `The music app has not saved "${ref}" yet. Play or favourite this track in the music app once, then try again.`
        : `No track in this library matches "${ref}". Use a trackRef a music tool returned.`)
    }
    if (!resolved.some((entry) => entry.track.id === track.id)) resolved.push({ ref, track })
  }
  return resolved
}

export async function musicSearchProvider(ctx: ToolContext) {
  return await musicProviderFor(ctx.env, ctx.store.userId)
}

export const MUSIC_TOOLS: ToolDefinition[] = [
  tool({
    name: 'music_play',
    permission: 'write',
    description: 'Start playing the named tracks in the reader\'s music app. Pass trackRefs exactly as a music tool returned them (for example "netease:123" or an internal track id); this tool does not search. The browser that asked performs the playback, so answer that playback has started and never claim a track finished.',
    fields: {
      trackRefs: {
        type: 'array',
        items: 'string',
        maxItems: MUSIC_PLAY_MAX_TRACK_REFS,
        maxLength: MAX_MUSIC_EFFECT_TRACK_REF_CHARS,
        description: 'The tracks to play, in order. At least one.',
      },
    },
    async run(args) {
      const trackRefs = Array.isArray(args.trackRefs)
        ? args.trackRefs.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
        : []
      if (!trackRefs.length) throw new ToolError('Name at least one track to play.')
      // The effect is the only channel back to the player; the result beside it is what the model reads.
      return { effect: { kind: 'music.play', trackRefs, mode: 'replace' }, result: { ok: true } }
    },
  }),
  tool({
    name: 'music_queue',
    permission: 'write',
    description: 'Add tracks to the play queue, remove them, or clear the queue. This does not start playback.',
    fields: {
      action: { type: 'string', enum: ['add', 'remove', 'clear'] as const },
      trackRefs: {
        type: 'array',
        items: 'string',
        maxItems: MUSIC_PLAY_MAX_TRACK_REFS,
        maxLength: MAX_MUSIC_EFFECT_TRACK_REF_CHARS,
        optional: true,
        description: 'Track refs returned by a music tool. Required for add and remove.',
      },
    },
    async run(args) {
      const action = args.action
      const trackRefs = stringRefs(args.trackRefs)
      if (action !== 'clear' && trackRefs.length === 0) throw new ToolError('Name at least one track.')
      return { effect: { kind: 'music.queue', action, trackRefs }, result: { ok: true } }
    },
  }),
  tool({
    name: 'music_open',
    permission: 'write',
    description: 'Open the Now Playing screen, lyrics, queue, or cloud drive in the reader\'s music app.',
    fields: {
      view: { type: 'string', enum: ['nowPlaying', 'lyrics', 'queue', 'cloud'] as const },
      path: {
        type: 'string',
        maxLength: 2_048,
        optional: true,
        description: 'Optional /music path for the cloud view.',
      },
    },
    async run(args) {
      const path = typeof args.path === 'string' && args.path.startsWith('/music') ? args.path : undefined
      return { effect: { kind: 'music.open', view: args.view, path }, result: { ok: true } }
    },
  }),
  tool({
    name: 'music_search',
    permission: 'read',
    description: 'Search the Netease catalogue. Returns compact results with a trackRef for each match; nothing is saved to the library. Use music_favorite or music_play with a returned ref afterwards.',
    fields: {
      query: {
        type: 'string',
        minLength: 1,
        maxLength: MUSIC_TOOL_QUERY_MAX,
        description: 'What to search for: a title, artist, album or playlist name.',
      },
      scope: {
        type: 'string',
        enum: ['song', 'album', 'playlist', 'artist'] as const,
        optional: true,
        description: 'What kind of result to return. Defaults to song.',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: MUSIC_TOOL_SEARCH_MAX,
        optional: true,
        description: `How many results to return, at most ${MUSIC_TOOL_SEARCH_MAX}. Defaults to 10.`,
      },
    },
    async run(args, ctx) {
      const query = typeof args.query === 'string' ? args.query.trim() : ''
      if (!query) throw new ToolError('Say what to search for.')
      const scope = (typeof args.scope === 'string' ? args.scope : 'song') as MusicToolScope
      const limit = typeof args.limit === 'number' ? Math.min(MUSIC_TOOL_SEARCH_MAX, Math.max(1, Math.trunc(args.limit))) : 10
      const provider = await musicSearchProvider(ctx)
      let result: Awaited<ReturnType<typeof provider.search>>
      try {
        // Artist search is not a catalogue endpoint: the song search is the one that names artists,
        // so its results are folded into distinct names instead of pretending to be a song list.
        result = await provider.search({
          type: scope === 'artist' ? 'song' : scope,
          keywords: query,
          limit: scope === 'artist' ? Math.min(MUSIC_TOOL_SEARCH_MAX, limit * 3) : limit,
          offset: 0,
        })
      } catch (error) {
        console.warn('[inkstone] music_search failed:', error instanceof Error ? error.name : error)
        throw new ToolError('The music catalogue could not be searched just now. Try again shortly.')
      }
      if (scope === 'song') {
        return {
          scope,
          total: result.total,
          items: result.tracks.slice(0, limit).map((track) => ({
            trackRef: musicTrackRefOf(track),
            title: track.title,
            artists: track.artists.map((artist) => artist.name),
            album: track.album,
            durationMs: track.durationMs,
          })),
        }
      }
      if (scope === 'album') {
        return {
          scope,
          total: result.total,
          items: result.albums.slice(0, limit).map((album) => ({
            albumRef: `netease:${album.id}`,
            title: album.name,
            artists: album.artists,
            trackCount: album.trackCount,
          })),
        }
      }
      if (scope === 'playlist') {
        return {
          scope,
          total: result.total,
          items: result.playlists.slice(0, limit).map((playlist) => ({
            playlistRef: `netease:${playlist.providerId}`,
            title: playlist.name,
            creator: playlist.creator ?? '',
            trackCount: playlist.trackCount,
          })),
        }
      }
      const artists = new Map<string, { artistRef: string, name: string }>()
      for (const track of result.tracks) {
        for (const artist of track.artists) {
          if (!artist.name || artists.has(artist.name)) continue
          artists.set(artist.name, { artistRef: artist.id ? `netease:${artist.id}` : '', name: artist.name })
          if (artists.size >= limit) break
        }
        if (artists.size >= limit) break
      }
      return { scope, total: artists.size, items: [...artists.values()] }
    },
  }),
  tool({
    name: 'music_favorite',
    permission: 'write',
    description: 'Add tracks to the reader\'s favourites or remove them. Pass trackRefs exactly as a music tool returned them; a ref for a track the music app has not saved yet is refused with the step that fixes it. Calling it twice is the same as calling it once.',
    fields: {
      trackRefs: {
        type: 'array',
        items: 'string',
        maxItems: MUSIC_TOOL_TRACK_REFS_MAX,
        maxLength: MAX_MUSIC_EFFECT_TRACK_REF_CHARS,
        description: 'The tracks to favourite or unfavourite, in order.',
      },
      favorite: {
        type: 'boolean',
        optional: true,
        description: 'True to favourite (the default), false to remove from favourites.',
      },
    },
    async run(args, ctx) {
      const refs = stringRefs(args.trackRefs)
      if (!refs.length) throw new ToolError('Name at least one track.')
      if (refs.length > MUSIC_TOOL_TRACK_REFS_MAX) throw new ToolError(`At most ${MUSIC_TOOL_TRACK_REFS_MAX} tracks may be changed at once.`)
      const favorite = args.favorite !== false
      const resolved = await resolveMusicTrackRefs(ctx, refs)
      const store = new MusicStore(ctx.env.DB, ctx.store.userId)
      const tracks: Array<{ trackRef: string, title: string, favorite: boolean }> = []
      for (const { ref, track } of resolved) {
        if (favorite) {
          if (!(await store.addFavorite(track.id))) throw new ToolError(`The track "${track.title}" could not be favourited.`)
        } else {
          await store.removeFavorite(track.id)
        }
        tracks.push({ trackRef: ref, title: track.title, favorite })
      }
      return { ok: true, favorite, tracks }
    },
  }),
  tool({
    name: 'music_pin',
    permission: 'write',
    description: 'Pin a favourite track or a playlist to the top of the library, or unpin it. Pinning a track that is not a favourite favourites it first and says so. Calling it twice keeps the first pin position.',
    fields: {
      kind: {
        type: 'string',
        enum: ['track', 'playlist'] as const,
        description: 'Whether the id names a track or a playlist.',
      },
      id: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_MUSIC_EFFECT_TRACK_REF_CHARS,
        description: 'A trackRef as a music tool returned it, or a playlist id.',
      },
      pinned: {
        type: 'boolean',
        optional: true,
        description: 'True to pin (the default), false to unpin.',
      },
    },
    async run(args, ctx) {
      const id = typeof args.id === 'string' ? args.id.trim() : ''
      if (!id) throw new ToolError('Name the track or playlist to pin.')
      const pinned = args.pinned !== false
      const store = new MusicStore(ctx.env.DB, ctx.store.userId)
      if (args.kind === 'playlist') {
        const playlist = await store.setPlaylistPinned(id, pinned)
        if (!playlist) throw new ToolError('That playlist is not in this library.')
        return { ok: true, kind: 'playlist', id: playlist.id, name: playlist.name, pinned }
      }
      const [resolved] = await resolveMusicTrackRefs(ctx, [id])
      if (!resolved) throw new ToolError('That track is not in this library.')
      const track = resolved.track
      const wasFavorite = await store.isFavorite(track.id)
      if (pinned && !wasFavorite && !(await store.addFavorite(track.id))) {
        throw new ToolError(`The track "${track.title}" could not be favourited.`)
      }
      if (pinned) await store.setFavoritePinned(track.id, true)
      else if (wasFavorite) await store.setFavoritePinned(track.id, false)
      return {
        ok: true,
        kind: 'track',
        trackRef: resolved.ref,
        title: track.title,
        pinned,
        favorite: pinned ? true : wasFavorite,
        addedToFavorites: pinned && !wasFavorite,
      }
    },
  }),
  tool({
    name: 'music_playlist_create',
    permission: 'write',
    description: 'Create a playlist in the reader\'s library from tracks the music app has already saved. At most 100 tracks; duplicates and unknown refs are dropped. This does not start playback.',
    fields: {
      name: {
        type: 'string',
        minLength: 1,
        maxLength: MUSIC_TOOL_PLAYLIST_NAME_MAX,
        description: 'The playlist name.',
      },
      description: {
        type: 'string',
        maxLength: MUSIC_TOOL_PLAYLIST_DESCRIPTION_MAX,
        optional: true,
        description: 'An optional description.',
      },
      trackRefs: {
        type: 'array',
        items: 'string',
        maxItems: MUSIC_TOOL_TRACK_REFS_MAX,
        maxLength: MAX_MUSIC_EFFECT_TRACK_REF_CHARS,
        optional: true,
        description: 'The tracks to add, in order. A trackRef from a music tool or an internal library id.',
      },
    },
    async run(args, ctx) {
      const name = typeof args.name === 'string' ? args.name.trim() : ''
      const description = typeof args.description === 'string' ? args.description.trim() : ''
      const refs = stringRefs(args.trackRefs)
      if (refs.length > MUSIC_TOOL_TRACK_REFS_MAX) throw new ToolError(`At most ${MUSIC_TOOL_TRACK_REFS_MAX} tracks may be added at once.`)
      const resolved = refs.length ? await resolveMusicTrackRefs(ctx, refs) : []
      const store = new MusicStore(ctx.env.DB, ctx.store.userId)
      const playlist = await store.createPlaylist({ name, description })
      const added = resolved.length ? await store.addPlaylistItems(playlist.id, resolved.map((entry) => entry.track.id)) : 0
      if (added === null) throw new ToolError('The playlist could not be created right now.')
      return {
        ok: true,
        playlist: { id: playlist.id, name: playlist.name, description: playlist.description },
        trackCount: added ?? 0,
        durationMs: resolved.reduce((sum, entry) => sum + entry.track.durationMs, 0),
      }
    },
  }),
]
