/** Playlist link parsers shared by the client import dialog and the Worker share target. */
export interface MusicPlaylistLink {
  provider: 'netease' | 'qq'
  id: string
}

export function parseNeteasePlaylistId(input: string): string | null {
  const value = input.trim()
  if (/^\d{3,20}$/.test(value)) return value
  const match = value.match(/[?&#](?:id|playlistId)=(\d{3,20})/i)
    ?? value.match(/\/playlist\/(\d{3,20})/i)
  return match?.[1] ?? null
}

/** Extract a QQ playlist numeric id from a y.qq.com or music.qq.com URL. */
export function parseQqPlaylistId(input: string): string | null {
  const value = input.trim()
  if (!/qq\.com/i.test(value)) return null
  const match = value.match(/[?&#]id=(\d{4,20})/i) ?? value.match(/\/playlist\/(\d{4,20})/i)
  return match?.[1] ?? null
}

export function parsePlaylistLinkSource(input: string): MusicPlaylistLink | null {
  const qqId = parseQqPlaylistId(input)
  if (qqId) return { provider: 'qq', id: qqId }
  const neteaseId = parseNeteasePlaylistId(input)
  return neteaseId ? { provider: 'netease', id: neteaseId } : null
}

/** Pick the first Netease or QQ playlist link from share-target text and URL fields. */
export function extractMusicPlaylistLink(fields: { text?: string; url?: string }): string | null {
  const candidates: string[] = []
  const url = fields.url?.trim() ?? ''
  if (url) candidates.push(url)
  const text = fields.text ?? ''
  for (const match of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    candidates.push(match[0].replace(/[),.;!?]+$/u, ''))
  }
  const trimmedText = text.trim()
  if (trimmedText) candidates.push(trimmedText)
  return candidates.find((candidate) => candidate.length > 0 && parsePlaylistLinkSource(candidate) !== null) ?? null
}
