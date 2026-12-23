import { useEffect, useState } from 'react'
import { t } from '../../../lib/i18n'
import type { MenuItem } from '../../../components/overlay'

export type PanelName = 'toc' | 'search' | 'marks' | 'highlights' | 'appearance' | 'shortcuts' | 'stats' | 'speech' | null

/** What the narrow bar's single menu holds: the same actions, one tap deeper. */
export function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia?.(query).matches ?? false)
  useEffect(() => {
    const list = window.matchMedia?.(query)
    if (!list) return
    const onChange = () => setMatches(list.matches)
    onChange()
    list.addEventListener('change', onChange)
    return () => list.removeEventListener('change', onChange)
  }, [query])
  return matches
}

/** A title that fits the bar without hiding the controls that share it. */
export function shortTitle(title: string): string {
  const characters = Array.from(title)
  return characters.length > 18 ? `${characters.slice(0, 18).join('')}…` : title
}

export function panelTitle(panel: PanelName): string {
  if (panel === 'toc') return t('reading.contents')
  if (panel === 'search') return t('reading.search_book')
  if (panel === 'highlights') return t('reading.highlights')
  if (panel === 'marks') return t('reading.location_marks')
  if (panel === 'shortcuts') return t('reading.shortcuts')
  if (panel === 'stats') return t('reading.stats_title')
  if (panel === 'speech') return t('reading.speech_title')
  return t('reading.reading_settings')
}

export function formatPercentNumber(fraction: number): number {
  return Math.round(Math.min(1, Math.max(0, fraction)) * 100)
}

/** The narrow bar's single menu: the same actions the wide bar shows as buttons, one tap deeper. */
export function readerMoreItems(
  panel: PanelName,
  open: (name: Exclude<PanelName, null>) => () => void,
  openNote: () => void,
): MenuItem[] {
  return [
    { id: 'note', label: t('reading.open_note'), onSelect: openNote },
    { id: 'toc', label: t('reading.contents'), checked: panel === 'toc', onSelect: open('toc') },
    { id: 'search', label: t('reading.search_book'), checked: panel === 'search', onSelect: open('search') },
    { id: 'highlights', label: t('reading.highlights'), checked: panel === 'highlights', onSelect: open('highlights') },
    { id: 'marks', label: t('reading.location_marks'), checked: panel === 'marks', onSelect: open('marks') },
    { id: 'appearance', label: t('reading.reading_settings'), checked: panel === 'appearance', onSelect: open('appearance') },
    { id: 'shortcuts', label: t('reading.shortcuts'), checked: panel === 'shortcuts', onSelect: open('shortcuts') },
    { id: 'stats', label: t('reading.stats_title'), checked: panel === 'stats', onSelect: open('stats') },
  ]
}
