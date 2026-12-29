/**
 * The single navigation manifest for the music frame: desktop rail groups and the mobile strip are
 * rendered from these entries so routes, icons and labels cannot drift between them.
 */
import type { ComponentType } from 'react'
import type { MusicMessageKey } from '@shared/music/i18n-keys'
import { Cloud, Compass, Download, HardDrive, History, Library, ListMusic, ListOrdered, Radio, Search, Settings, Sparkles, Upload, UserRound, Video } from 'lucide-react'

export interface MusicNavItem {
  path: string
  labelKey: MusicMessageKey
  icon: ComponentType<{ size?: number; className?: string }>
}

export interface MusicNavSection {
  id: 'primary' | 'shelf' | 'account'
  labelKey?: MusicMessageKey
  items: readonly MusicNavItem[]
}

export const MUSIC_NAV_SECTIONS: readonly MusicNavSection[] = [
  {
    id: 'primary',
    items: [
      { path: '/music', labelKey: 'music.nav.discover', icon: Compass },
      { path: '/music/search', labelKey: 'music.nav.search', icon: Search },
      { path: '/music/playlists', labelKey: 'music.page.playlists', icon: ListMusic },
      { path: '/music/albums', labelKey: 'music.page.albums', icon: Library },
      { path: '/music/toplists', labelKey: 'music.page.toplists', icon: ListOrdered },
      { path: '/music/mv', labelKey: 'music.page.mv', icon: Video },
      { path: '/music/podcast', labelKey: 'music.page.podcast', icon: Radio },
    ],
  },
  {
    id: 'shelf',
    labelKey: 'music.nav.library',
    items: [
      { path: '/music/favorites', labelKey: 'music.page.favorites', icon: ListMusic },
      { path: '/music/history', labelKey: 'music.page.history', icon: History },
      { path: '/music/downloads', labelKey: 'music.page.downloads', icon: Download },
      { path: '/music/uploads', labelKey: 'music.page.uploads', icon: Upload },
      { path: '/music/cloud', labelKey: 'music.nav.drive', icon: Cloud },
      { path: '/music/local', labelKey: 'music.page.local', icon: HardDrive },
    ],
  },
  {
    id: 'account',
    items: [
      { path: '/music/user', labelKey: 'music.user.me', icon: UserRound },
      { path: '/music/settings', labelKey: 'music.nav.settings', icon: Settings },
    ],
  },
]

/** Every addressable music destination in display order. */
export const MUSIC_NAV_ITEMS: readonly MusicNavItem[] = MUSIC_NAV_SECTIONS.flatMap((section) => section.items)

export const MUSIC_ASSISTANT_NAV = { labelKey: 'music.nav.assistant', icon: Sparkles } as const

export function normalizeMusicNavPath(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname
}

export function isMusicNavActive(pathname: string, path: string): boolean {
  const current = normalizeMusicNavPath(pathname)
  if (path === '/music') return current === '/music'
  return current === path || current.startsWith(`${path}/`)
}