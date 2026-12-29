import type { MusicMessageKey } from '@shared/music/i18n-keys'

export type MusicPlayerNoticeTone = 'default' | 'success' | 'warning' | 'danger'

export interface MusicPlayerNotice {
  key: MusicMessageKey
  tone: MusicPlayerNoticeTone
  description?: string
}

type MusicPlayerNoticeListener = (notice: MusicPlayerNotice) => void
const listeners = new Set<MusicPlayerNoticeListener>()

export function subscribeMusicPlayerNotices(listener: MusicPlayerNoticeListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function notifyMusicPlayer(key: MusicMessageKey, tone: MusicPlayerNoticeTone, description?: string): void {
  const notice: MusicPlayerNotice = { key, tone, ...(description ? { description } : {}) }
  for (const listener of [...listeners]) {
    try {
      listener(notice)
    } catch (error) {
      console.error('[inkstone] Music player notice listener failed', error)
    }
  }
}
