/**
 * The music app's own keys, registered only while the music container is mounted.
 *
 * They go through the shared hotkey registry rather than a second window listener, so the shortcut
 * reference lists them and the registry's input/IME guards apply. Transport keys keep `allowInOverlay`
 * on so a reader in the full-screen lyric dialog still has playback control; non-transport actions
 * (favorite, lyrics panel, queue panel) set `allowInOverlay: false` so open dialogs never trigger them.
 *
 * Play/pause is `k` rather than a bare space: the registry formats a chord as named key parts, and a
 * space would render as an empty key cap in the reference. A focused button already answers Space.
 */
import { useEffect } from 'react'
import { registerAll, type Hotkey } from '../../lib/hotkeys'
import { useMusicLibrary } from './store/library'
import { selectCurrentTrack, useMusicPlayer } from './store/player'
import { useMusicUi } from './store/ui'
import { musicText } from './components/labels'
import { MUSIC_SHORTCUT_DEFAULTS, loadMusicShortcutBindings } from './player/shortcut-bindings'

export const MUSIC_SHORTCUTS = MUSIC_SHORTCUT_DEFAULTS
export const MUSIC_SHORTCUTS_CHANGED_EVENT = 'inkstone:music-shortcuts-changed'

export const MUSIC_VOLUME_STEP = 0.05
export const MUSIC_SEEK_STEP_MS = 5_000

function hasTrack(): boolean {
  return Boolean(selectCurrentTrack(useMusicPlayer.getState()))
}

export function musicHotkeys(): Hotkey[] {
  const group = (): string => musicText('music.shortcuts.group')
  const bindings = loadMusicShortcutBindings()
  return [
    {
      id: 'music-play-pause',
      combo: bindings.playPause,
      description: () => musicText('music.playbar.play'),
      group,
      allowInOverlay: true,
      enabled: hasTrack,
      handler: () => { void useMusicPlayer.getState().toggle() },
    },
    {
      id: 'music-previous',
      combo: bindings.previous,
      description: () => musicText('music.playbar.previous'),
      group,
      allowInOverlay: true,
      enabled: hasTrack,
      handler: () => { void useMusicPlayer.getState().prev() },
    },
    {
      id: 'music-next',
      combo: bindings.next,
      description: () => musicText('music.playbar.next'),
      group,
      allowInOverlay: true,
      enabled: hasTrack,
      handler: () => { void useMusicPlayer.getState().next('user') },
    },
    {
      id: 'music-volume-up',
      combo: bindings.volumeUp,
      description: () => musicText('music.shortcuts.volume_up'),
      group,
      allowInOverlay: true,
      handler: () => {
        const player = useMusicPlayer.getState()
        player.setVolume(player.volume + MUSIC_VOLUME_STEP)
      },
    },
    {
      id: 'music-volume-down',
      combo: bindings.volumeDown,
      description: () => musicText('music.shortcuts.volume_down'),
      group,
      allowInOverlay: true,
      handler: () => {
        const player = useMusicPlayer.getState()
        player.setVolume(player.volume - MUSIC_VOLUME_STEP)
      },
    },
    {
      id: 'music-seek-back',
      combo: bindings.seekBack,
      description: () => musicText('music.shortcuts.seek_back'),
      group,
      allowInOverlay: true,
      enabled: hasTrack,
      handler: () => useMusicPlayer.getState().seekBy(-MUSIC_SEEK_STEP_MS),
    },
    {
      id: 'music-seek-forward',
      combo: bindings.seekForward,
      description: () => musicText('music.shortcuts.seek_forward'),
      group,
      allowInOverlay: true,
      enabled: hasTrack,
      handler: () => useMusicPlayer.getState().seekBy(MUSIC_SEEK_STEP_MS),
    },
    {
      id: 'music-mute',
      combo: bindings.mute,
      description: () => musicText('music.shortcuts.mute'),
      group,
      allowInOverlay: true,
      enabled: hasTrack,
      handler: () => useMusicPlayer.getState().toggleMute(),
    },
    {
      id: 'music-favorite',
      combo: bindings.favorite,
      description: () => musicText('music.song.favorite'),
      group,
      allowInOverlay: false,
      enabled: hasTrack,
      handler: () => {
        const track = selectCurrentTrack(useMusicPlayer.getState())
        if (track) void useMusicLibrary.getState().toggleFavorite(track)
      },
    },
    {
      id: 'music-lyrics',
      combo: bindings.lyrics,
      description: () => musicText('music.playbar.lyrics'),
      group,
      allowInOverlay: false,
      enabled: hasTrack,
      handler: () => useMusicUi.getState().toggleLyrics(),
    },
    {
      id: 'music-queue',
      combo: bindings.queue,
      description: () => musicText('music.playbar.queue'),
      group,
      allowInOverlay: false,
      handler: () => useMusicUi.getState().toggleQueue(),
    },
  ]
}

/** Register the keys and return the disposer, for a mount effect or a test. */
export function registerMusicShortcuts(): () => void {
  return registerAll(musicHotkeys())
}

/** Mount-time registration for the music container. */
export function useMusicShortcuts(): void {
  useEffect(() => {
    let dispose = registerMusicShortcuts()
    const refresh = (): void => {
      dispose()
      dispose = registerMusicShortcuts()
    }
    window.addEventListener(MUSIC_SHORTCUTS_CHANGED_EVENT, refresh)
    return () => {
      window.removeEventListener(MUSIC_SHORTCUTS_CHANGED_EVENT, refresh)
      dispose()
    }
  }, [])
}
