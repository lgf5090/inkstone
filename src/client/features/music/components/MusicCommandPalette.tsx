import { useEffect, useMemo, useState, type KeyboardEvent, type ReactElement } from 'react'
import { Input } from '../../../components/form'
import { Modal } from '../../../components/overlay'
import { isEditableTarget, prettyCombo } from '../../../lib/hotkeys'
import { navigateToPath } from '../../../lib/app-history'
import { selectCurrentTrack, useMusicPlayer } from '../store/player'
import { useMusicLibrary } from '../store/library'
import { useMusicUi } from '../store/ui'
import { musicHotkeys } from '../shortcuts'
import { musicText } from './labels'

export interface MusicCommandItem {
  id: string
  label: string
  keywords: string
  run: () => void
}

export function MusicCommandPalette({ open, onClose }: { open: boolean; onClose: () => void }): ReactElement {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const currentTrack = useMusicPlayer(selectCurrentTrack)

  useEffect(() => {
    if (open) {
      setQuery('')
      setActiveIndex(0)
      window.setTimeout(() => document.getElementById('music-command-input')?.focus(), 0)
    }
  }, [open])

  const commands = useMemo<MusicCommandItem[]>(() => {
    const player = useMusicPlayer.getState()
    const nav = (label: string, path: string): MusicCommandItem => ({
      id: 'nav-' + path,
      label,
      keywords: path,
      run: () => navigateToPath(path),
    })
    const items: MusicCommandItem[] = [
      nav(musicText('music.nav.search'), '/music/search'),
      nav(musicText('music.page.favorites'), '/music/favorites'),
      nav(musicText('music.page.toplists'), '/music/toplists'),
      nav(musicText('music.page.playlists'), '/music/playlists'),
      nav(musicText('music.page.history'), '/music/history'),
      nav(musicText('music.nav.settings'), '/music/settings'),
      {
        id: 'action-toggle',
        label: musicText('music.playbar.play'),
        keywords: 'play pause toggle',
        run: () => { void player.toggle() },
      },
      { id: 'action-prev', label: musicText('music.playbar.previous'), keywords: 'prev', run: () => { void player.prev() } },
      { id: 'action-next', label: musicText('music.playbar.next'), keywords: 'next', run: () => { void player.next('user') } },
      {
        id: 'action-lyrics',
        label: musicText('music.playbar.lyrics'),
        keywords: 'lyrics panel',
        run: () => useMusicUi.getState().toggleLyrics(),
      },
      {
        id: 'action-favorite',
        label: musicText('music.song.favorite'),
        keywords: 'favorite heart',
        run: () => { if (currentTrack) void useMusicLibrary.getState().toggleFavorite(currentTrack) },
      },
    ]
    return items
  }, [currentTrack])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return commands
    return commands.filter((item) => (item.label + ' ' + item.keywords).toLowerCase().includes(needle))
  }, [commands, query])

  const runAt = (index: number): void => {
    const item = filtered[index]
    if (!item) return
    onClose()
    item.run()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((value) => Math.min(Math.max(0, filtered.length - 1), value + 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((value) => Math.max(0, value - 1))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      runAt(activeIndex)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={musicText('music.palette.title')} width={520}>
      <div className="flex flex-col gap-[var(--sp-2)]">
        <Input
          id="music-command-input"
          value={query}
          onChange={(event) => { setQuery(event.target.value); setActiveIndex(0) }}
          onKeyDown={onKeyDown}
          placeholder={musicText('music.palette.placeholder')}
          aria-label={musicText('music.palette.title')}
          aria-controls="music-command-list"
          aria-activedescendant={filtered[activeIndex] ? 'music-cmd-' + filtered[activeIndex].id : undefined}
          role="combobox"
          aria-expanded={open}
        />
        <ul id="music-command-list" role="listbox" aria-label={musicText('music.palette.title')} className="flex max-h-80 flex-col gap-1 overflow-y-auto">
          {filtered.map((item, index) => (
            <li key={item.id} id={'music-cmd-' + item.id} role="option" aria-selected={index === activeIndex}>
              <button
                type="button"
                className={index === activeIndex
                  ? 'w-full rounded-[var(--r-sm)] border border-[var(--accent)] bg-[var(--bg-hover)] px-[var(--sp-2)] py-[var(--sp-2)] text-left text-[length:var(--text-13)] text-[var(--text-primary)]'
                  : 'w-full rounded-[var(--r-sm)] border border-transparent px-[var(--sp-2)] py-[var(--sp-2)] text-left text-[length:var(--text-13)] text-[var(--text-primary)]'}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => runAt(index)}
              >
                {item.label}
              </button>
            </li>
          ))}
          {filtered.length === 0 && (
            <li className="px-[var(--sp-2)] py-[var(--sp-3)] text-[length:var(--text-12)] text-[var(--text-tertiary)]">
              {musicText('music.palette.empty')}
            </li>
          )}
        </ul>
      </div>
    </Modal>
  )
}

export function ShortcutReferenceDialog({ open, onClose }: { open: boolean; onClose: () => void }): ReactElement {
  const rows = useMemo(() => {
    const bindings = musicHotkeys()
    return [
      ...bindings.map((item) => ({ id: item.id, label: typeof item.description === 'function' ? item.description() : item.description, keys: prettyCombo(item.combo) })),
      { id: 'palette', label: musicText('music.palette.title'), keys: prettyCombo('mod+k') },
      { id: 'cheat', label: musicText('music.shortcuts.cheat_title'), keys: ['?'] },
    ]
  }, [open])
  return (
    <Modal open={open} onClose={onClose} title={musicText('music.shortcuts.cheat_title')} width={520}>
      <dl className="flex max-h-96 flex-col gap-[var(--sp-2)] overflow-y-auto">
        {rows.map((row) => (
          <div key={row.id} className="flex items-center justify-between gap-[var(--sp-3)] text-[length:var(--text-12)]">
            <dt className="text-[var(--text-secondary)]">{row.label}</dt>
            <dd className="flex items-center gap-1">
              {row.keys.map((key) => (
                <kbd key={key} className="rounded-[var(--r-xs)] border border-[var(--border-subtle)] bg-[var(--bg-hover)] px-1.5 py-0.5 font-mono text-[length:var(--text-11)] text-[var(--text-primary)]">{key}</kbd>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </Modal>
  )
}

/** Global Ctrl/Cmd+K palette and ? shortcut cheat sheet, guarded away from text fields for '?'. */
export function MusicGlobalOverlays(): ReactElement {
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.isComposing || event.altKey) return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setHelpOpen(false)
        setPaletteOpen((value) => !value)
        return
      }
      if (event.key === '?' && !event.metaKey && !event.ctrlKey && !isEditableTarget(event.target)) {
        event.preventDefault()
        setPaletteOpen(false)
        setHelpOpen((value) => !value)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <>
      <MusicCommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      <ShortcutReferenceDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
    </>
  )
}
