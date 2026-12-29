/** Server-side pinyin/search-index derivation using the shared key logic and pinyin-pro. */
import { pinyin } from 'pinyin-pro'
import { derivePinyinKeys, normalizePinyinQuery, type PinyinReadingFn } from '@shared/pinyin-keys'
import type { MusicArtist } from '@shared/music/model'

const readingFn = pinyin as unknown as PinyinReadingFn

export interface TrackSearchIndex {
  pinyin: string
  initials: string
}

export function buildTrackSearchIndex(title: string, artists: readonly MusicArtist[], album = ''): TrackSearchIndex {
  const text = [title, ...artists.map((artist) => artist.name), album].filter(Boolean).join(' ')
  const keys = derivePinyinKeys(readingFn, text)
  const fallback = normalizePinyinQuery(text)
  return {
    pinyin: keys?.full || fallback,
    initials: keys?.initials || fallback,
  }
}
