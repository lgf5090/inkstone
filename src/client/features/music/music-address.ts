/**
 * The music app's address space, parsed into the screen it names.
 *
 * The shell owns this shape rather than the tab table: `/music` is one tab, and every screen under it
 * — a playlist, an album, a podcast — is the container's own sub-address. Keeping the parse pure means
 * a deep link can be read in a test, and the back button works without a router.
 */
export type MusicPage =
  | { kind: 'home' }
  | { kind: 'daily' }
  | { kind: 'search'; query: string; type?: string; page?: number; sources?: string }
  | { kind: 'playlist'; id: string; source?: string }
  | { kind: 'album'; id: string; source?: string }
  | { kind: 'artist'; id: string; source?: string }
  | { kind: 'toplists' }
  | { kind: 'playlists' }
  | { kind: 'albums' }
  | { kind: 'toplist'; id: string; source?: string }
  | { kind: 'mv' }
  | { kind: 'mvDetail'; id: string }
  | { kind: 'podcast' }
  | { kind: 'podcastDetail'; id: string }
  | { kind: 'podcastStats' }
  | { kind: 'favorites' }
  | { kind: 'history' }
  | { kind: 'uploads' }
  | { kind: 'downloads' }
  | { kind: 'cloud' }
  | { kind: 'local' }
  | { kind: 'me' }
  | { kind: 'user'; id: string }
  | { kind: 'login' }
  | { kind: 'settings' }
  | { kind: 'notFound'; path: string }

const BASE = '/music'

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    // A malformed escape is not an id this app produced; the raw segment is the most useful answer
    // for a not-found screen, and the API will reject it as unknown anyway.
    return value
  }
}

function segmentsOf(pathname: string): string[] {
  return pathname.split('/').filter(Boolean).map(decodeSegment)
}

/**
 * Read a `/music` address.
 *
 * A missing id on a detail screen is not a detail screen with an empty id; it is an address this app
 * never links to, so it answers `notFound` rather than asking the server for `/albums/`.
 */
export function parseMusicAddress(pathname: string, search = ''): MusicPage {
  const segments = segmentsOf(pathname)
  const base = segments[0]
  if (base !== 'music') return { kind: 'notFound', path: pathname }
  const rest = segments.slice(1)
  if (rest.length === 0) return { kind: 'home' }

  const [head, id] = rest
  switch (head) {
    case 'daily':
      return rest.length === 1 ? { kind: 'daily' } : { kind: 'notFound', path: pathname }
    case 'search': {
      if (rest.length > 1) return { kind: 'notFound', path: pathname }
      const params = new URLSearchParams(search)
      const type = params.get('type') || undefined
      const pageRaw = Number(params.get('page'))
      const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.trunc(pageRaw) : undefined
      const sources = params.get('sources') || undefined
      return {
        kind: 'search',
        query: params.get('q') ?? '',
        ...(type ? { type } : {}),
        ...(page && page > 1 ? { page } : {}),
        ...(sources ? { sources } : {}),
      }
    }
    case 'playlist': {
      if (!id) return { kind: 'notFound', path: pathname }
      const source = new URLSearchParams(search).get('source') || undefined
      return { kind: 'playlist', id, ...(source ? { source } : {}) }
    }
    case 'album': {
      if (!id) return { kind: 'notFound', path: pathname }
      const source = new URLSearchParams(search).get('source') || undefined
      return { kind: 'album', id, ...(source ? { source } : {}) }
    }
    case 'artist': {
      if (!id) return { kind: 'notFound', path: pathname }
      const source = new URLSearchParams(search).get('source') || undefined
      return { kind: 'artist', id, ...(source ? { source } : {}) }
    }
    case 'toplists':
      return rest.length === 1 ? { kind: 'toplists' } : { kind: 'notFound', path: pathname }
    case 'playlists':
      return rest.length === 1 ? { kind: 'playlists' } : { kind: 'notFound', path: pathname }
    case 'albums':
      return rest.length === 1 ? { kind: 'albums' } : { kind: 'notFound', path: pathname }
    case 'toplist': {
      if (!id) return { kind: 'notFound', path: pathname }
      const source = new URLSearchParams(search).get('source') || undefined
      return { kind: 'toplist', id, ...(source ? { source } : {}) }
    }
    case 'mv':
      if (rest.length === 1) return { kind: 'mv' }
      return rest.length === 2 && id ? { kind: 'mvDetail', id } : { kind: 'notFound', path: pathname }
    case 'podcast':
      if (rest.length === 1) return { kind: 'podcast' }
      if (rest.length === 2 && id === 'stats') return { kind: 'podcastStats' }
      return rest.length === 2 && id ? { kind: 'podcastDetail', id } : { kind: 'notFound', path: pathname }
    case 'favorites':
      return rest.length === 1 ? { kind: 'favorites' } : { kind: 'notFound', path: pathname }
    case 'history':
      return rest.length === 1 ? { kind: 'history' } : { kind: 'notFound', path: pathname }
    // Deprecated since 2026-11-28; remove after 2027-03-31 once external bookmark telemetry is clear.
    // The standalone page folded into history; old bookmarks land on the cards that replaced it.
    case 'heatmap':
      return rest.length === 1 ? { kind: 'history' } : { kind: 'notFound', path: pathname }
    case 'uploads':
      return rest.length === 1 ? { kind: 'uploads' } : { kind: 'notFound', path: pathname }
    case 'downloads':
      return rest.length === 1 ? { kind: 'downloads' } : { kind: 'notFound', path: pathname }
    case 'cloud':
      return rest.length === 1 ? { kind: 'cloud' } : { kind: 'notFound', path: pathname }
    case 'local':
      return rest.length === 1 ? { kind: 'local' } : { kind: 'notFound', path: pathname }
    case 'local-open':
      return rest.length === 1 ? { kind: 'local' } : { kind: 'notFound', path: pathname }
    case 'login':
      return rest.length === 1 ? { kind: 'login' } : { kind: 'notFound', path: pathname }
    case 'settings':
      return rest.length === 1 ? { kind: 'settings' } : { kind: 'notFound', path: pathname }
    case 'user':
      return id ? { kind: 'user', id } : { kind: 'me' }
    default:
      return { kind: 'notFound', path: pathname }
  }
}

/** The address a screen is linked with, so a rail button and a pasted URL say the same thing. */
export function musicPathFor(page: MusicPage): string {
  switch (page.kind) {
    case 'home':
      return BASE
    case 'daily':
      return `${BASE}/daily`
    case 'search': {
      const params = new URLSearchParams()
      if (page.query) params.set('q', page.query)
      if (page.type && page.type !== 'song') params.set('type', page.type)
      if (page.page && page.page > 1) params.set('page', String(page.page))
      if (page.sources) params.set('sources', page.sources)
      const suffix = params.toString()
      return suffix ? `${BASE}/search?${suffix}` : `${BASE}/search`
    }
    case 'playlist':
      return `${BASE}/playlist/${encodeURIComponent(page.id)}${page.source ? `?source=${encodeURIComponent(page.source)}` : ''}`
    case 'user':
      return `${BASE}/user/${encodeURIComponent(page.id)}`
    case 'toplist':
      return `${BASE}/toplist/${encodeURIComponent(page.id)}${page.source ? `?source=${encodeURIComponent(page.source)}` : ''}`
    case 'album':
    case 'artist':
      return `${BASE}/${page.kind}/${encodeURIComponent(page.id)}${page.source ? `?source=${encodeURIComponent(page.source)}` : ''}`
    case 'me':
      return `${BASE}/user`
    case 'mv':
      return `${BASE}/mv`
    case 'mvDetail':
      return `${BASE}/mv/${encodeURIComponent(page.id)}`
    case 'podcast':
      return `${BASE}/podcast`
    case 'podcastDetail':
      return `${BASE}/podcast/${encodeURIComponent(page.id)}`
    case 'podcastStats':
      return `${BASE}/podcast/stats`
    case 'toplists':
    case 'playlists':
    case 'albums':
    case 'favorites':
    case 'history':
    case 'uploads':
    case 'downloads':
    case 'cloud':
    case 'local':
    case 'login':
    case 'settings':
      return `${BASE}/${page.kind}`
    case 'notFound':
      return BASE
  }
}

/** Whether an address belongs to the music container at all. */
export function isMusicAddress(pathname: string): boolean {
  return pathname === BASE || pathname.startsWith(`${BASE}/`)
}
