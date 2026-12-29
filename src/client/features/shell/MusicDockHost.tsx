/** The single global assistant dock instance for the music app, mounted by the app shell. */
import type { ReactElement } from 'react'
import { usePathname, useSearch } from '../../lib/app-history'
import { useMusicAssistantContext } from '@/features/music/assistant-surface'
import { parseMusicAddress } from '@/features/music/music-address'
import { AssistantDock } from '@/features/chat/AssistantDock'

export function MusicDockHost(): ReactElement {
  const pathname = usePathname()
  const search = useSearch()
  const page = parseMusicAddress(pathname, search)
  const music = useMusicAssistantContext(page)
  return <AssistantDock surface="music" music={music} />
}
