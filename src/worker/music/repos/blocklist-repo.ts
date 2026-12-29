/**
 * Account-scoped track and artist blocklist stored in D1, mirrored into localStorage on clients.
 *
 * Every statement binds `user_id` so one account can never read or mutate another's entries.
 */
import type { MusicTrack } from '@shared/music/model'
import type { MusicStoreContract as MusicStore } from '../store-contract'

export type BlocklistScope = 'track' | 'artist'

export const BLOCKLIST_MAX_ROWS = 5000

export interface BlocklistRow {
  user_id?: string
  scope: string
  provider: string
  provider_id: string
  artist_key: string
  created_at: number
}

export interface BlocklistItem {
  /** Local cache key: `track:{provider}:{providerId}` or `artist:{lowercaseName}`. */
  key: string
  scope: BlocklistScope
  provider: string
  providerId: string
  artistKey: string
  createdAt: number
}

export function blocklistItemKey(item: Pick<BlocklistItem, 'scope' | 'provider' | 'providerId' | 'artistKey'>): string {
  return item.scope === 'track' ? `track:${item.provider}:${item.providerId}` : `artist:${item.artistKey}`
}

function toItem(row: BlocklistRow): BlocklistItem {
  const scope: BlocklistScope = row.scope === 'artist' ? 'artist' : 'track'
  const item: BlocklistItem = {
    key: '',
    scope,
    provider: row.provider,
    providerId: row.provider_id,
    artistKey: row.artist_key,
    createdAt: row.created_at,
  }
  return { ...item, key: blocklistItemKey(item) }
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

export function parseBlocklistKey(key: string):
  | { scope: 'track'; provider: string; providerId: string; artistKey: string }
  | { scope: 'artist'; provider: string; providerId: string; artistKey: string } {
  const value = key.trim()
  if (!value || CONTROL_CHARS.test(value)) throw new Error('Invalid blocklist entry')
  if (value.startsWith('track:')) {
    const rest = value.slice('track:'.length)
    const sep = rest.indexOf(':')
    const provider = sep > 0 ? rest.slice(0, sep).trim() : ''
    const providerId = sep > 0 ? rest.slice(sep + 1).trim() : ''
    if (provider.length >= 1 && provider.length <= 64 && providerId.length >= 1 && providerId.length <= 256) {
      return { scope: 'track', provider, providerId, artistKey: '' }
    }
  }
  if (value.startsWith('artist:')) {
    const artistKey = value.slice('artist:'.length).trim().toLocaleLowerCase()
    if (artistKey.length >= 1 && artistKey.length <= 200) {
      return { scope: 'artist', provider: '', providerId: '', artistKey }
    }
  }
  throw new Error('Invalid blocklist entry')
}

export async function listBlocklistRows(store: MusicStore): Promise<BlocklistItem[]> {
  const { results } = await store.db.prepare(
    `SELECT scope, provider, provider_id, artist_key, created_at
       FROM music_blocklist WHERE user_id = ?1 ORDER BY created_at ASC`,
  ).bind(store.userId).all<BlocklistRow>()
  return (results ?? []).map(toItem)
}

async function blocklistRowCount(store: MusicStore): Promise<number> {
  const row = await store.db.prepare('SELECT COUNT(*) AS count FROM music_blocklist WHERE user_id = ?1')
    .bind(store.userId).first<{ count: number }>()
  return Number(row?.count ?? 0)
}

/** Insert many keys in one bounded statement; the caller must validate every key first. */
export async function addBlocklistKeys(store: MusicStore, keys: readonly string[]): Promise<void> {
  const parsed = keys.map((key) => parseBlocklistKey(key))
  if (!parsed.length) return
  const existing = await blocklistRowCount(store)
  if (existing >= BLOCKLIST_MAX_ROWS) throw new Error('BLOCKLIST_LIMIT')
  const rows = parsed.map((entry) => ({
    scope: entry.scope,
    provider: entry.provider,
    providerId: entry.providerId,
    artistKey: entry.artistKey,
  }))
  const statement = store.db.prepare(
    `INSERT INTO music_blocklist (user_id, scope, provider, provider_id, artist_key, created_at)
     SELECT ?1,
            json_extract(value, '$.scope'),
            json_extract(value, '$.provider'),
            json_extract(value, '$.providerId'),
            json_extract(value, '$.artistKey'),
            ?2
       FROM json_each(?3)
     WHERE true
     ON CONFLICT(user_id, scope, provider, provider_id, artist_key) DO NOTHING`,
  ).bind(store.userId, Date.now(), JSON.stringify(rows))
  await store.db.batch([statement])
}

export async function addBlocklistKey(store: MusicStore, key: string): Promise<BlocklistItem> {
  const parsed = parseBlocklistKey(key)
  const existing = await blocklistRowCount(store)
  if (existing >= BLOCKLIST_MAX_ROWS) throw new Error('BLOCKLIST_LIMIT')
  await store.db.prepare(
    `INSERT INTO music_blocklist (user_id, scope, provider, provider_id, artist_key, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)
     ON CONFLICT(user_id, scope, provider, provider_id, artist_key) DO NOTHING`,
  ).bind(store.userId, parsed.scope, parsed.provider, parsed.providerId, parsed.artistKey, Date.now()).run()
  const row = await store.db.prepare(
    `SELECT scope, provider, provider_id, artist_key, created_at
       FROM music_blocklist
      WHERE user_id = ?1 AND scope = ?2 AND provider = ?3 AND provider_id = ?4 AND artist_key = ?5`,
  ).bind(store.userId, parsed.scope, parsed.provider, parsed.providerId, parsed.artistKey).first<BlocklistRow>()
  if (!row) throw new Error('Blocklist entry could not be read back')
  return toItem(row)
}

export async function removeBlocklistKey(store: MusicStore, key: string): Promise<boolean> {
  const parsed = parseBlocklistKey(key)
  const result = await store.db.prepare(
    `DELETE FROM music_blocklist
      WHERE user_id = ?1 AND scope = ?2 AND provider = ?3 AND provider_id = ?4 AND artist_key = ?5`,
  ).bind(store.userId, parsed.scope, parsed.provider, parsed.providerId, parsed.artistKey).run()
  return (result.meta.changes ?? 0) > 0
}

export async function clearBlocklistRows(store: MusicStore): Promise<number> {
  const result = await store.db.prepare('DELETE FROM music_blocklist WHERE user_id = ?1').bind(store.userId).run()
  return result.meta.changes ?? 0
}

/** Read only the blocklist entries that can match the candidate tracks, without a full table read. */
export async function listBlocklistKeysForTracks(
  store: MusicStore,
  tracks: readonly Pick<MusicTrack, 'provider' | 'providerId' | 'artists'>[],
): Promise<BlocklistItem[]> {
  if (!tracks.length) return []
  const trackKeys = [...new Set(tracks.map((track) => `${track.provider}:${track.providerId}`))]
  const artistKeys = [...new Set(tracks.flatMap((track) =>
    track.artists.map((artist) => artist.name.trim().toLocaleLowerCase()).filter(Boolean)))]
  const { results } = await store.db.prepare(
    `SELECT scope, provider, provider_id, artist_key, created_at
       FROM music_blocklist
      WHERE user_id = ?1
        AND (
          (scope = 'track' AND (provider || ':' || provider_id) IN (SELECT value FROM json_each(?2)))
          OR (scope = 'artist' AND artist_key IN (SELECT value FROM json_each(?3)))
        )
      ORDER BY created_at ASC`,
  ).bind(store.userId, JSON.stringify(trackKeys), JSON.stringify(artistKeys)).all<BlocklistRow>()
  return (results ?? []).map(toItem)
}

/** Filter FM/daily/recommended tracks against an account's track and artist blocks. */
export function filterBlockedTracks<T extends Pick<MusicTrack, 'provider' | 'providerId' | 'artists'>>(
  tracks: readonly T[],
  items: readonly Pick<BlocklistItem, 'key'>[],
): T[] {
  if (!items.length) return [...tracks]
  const keys = new Set(items.map((item) => item.key))
  return tracks.filter((track) => {
    if (keys.has(`track:${track.provider}:${track.providerId}`)) return false
    return !track.artists.some((artist) => keys.has(`artist:${artist.name.trim().toLocaleLowerCase()}`))
  })
}