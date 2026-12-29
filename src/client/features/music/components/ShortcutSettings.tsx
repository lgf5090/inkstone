import { useEffect, useState, type ReactElement } from 'react'
import type { MessageKey } from '@shared/locales/en-US'
import { Button } from '../../../components/primitives'
import { t } from '../../../lib/i18n'
import { SectionHeader } from './SectionHeader'
import {
  MUSIC_SHORTCUT_DEFAULTS,
  MUSIC_SHORTCUT_IDS,
  resetMusicShortcutBinding,
  loadMusicShortcutBindings,
  saveMusicShortcutBindings,
  setMusicShortcutBinding,
  type MusicShortcutBindings,
  type MusicShortcutId,
} from '../player/shortcut-bindings'
import { MUSIC_SHORTCUTS_CHANGED_EVENT } from '../shortcuts'

const SHORTCUT_LABEL_KEYS: Record<MusicShortcutId, MessageKey> = {
  playPause: 'music.playbar.play',
  previous: 'music.playbar.previous',
  next: 'music.playbar.next',
  volumeUp: 'music.shortcuts.volume_up',
  volumeDown: 'music.shortcuts.volume_down',
  seekBack: 'music.shortcuts.seek_back',
  seekForward: 'music.shortcuts.seek_forward',
  mute: 'music.shortcuts.mute',
  favorite: 'music.song.favorite',
  lyrics: 'music.playbar.lyrics',
  queue: 'music.playbar.queue',
}

interface ShortcutError {
  id: MusicShortcutId
  key: MessageKey
  action?: string
}

export function ShortcutSettings(): ReactElement {
  const [bindings, setBindings] = useState<MusicShortcutBindings>(() => loadMusicShortcutBindings())
  const [recording, setRecording] = useState<MusicShortcutId | null>(null)
  const [error, setError] = useState<ShortcutError | null>(null)

  useEffect(() => {
    if (!recording) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return
      if (event.key === 'Tab') {
        // Never trap focus while recording: Tab cancels recording and keeps normal focus traversal.
        setRecording(null)
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') {
        setRecording(null)
        return
      }
      const key = event.key === ' ' ? 'space' : event.key.toLowerCase()
      const modifiers = [
        event.ctrlKey ? 'ctrl' : '',
        event.altKey ? 'alt' : '',
        event.shiftKey ? 'shift' : '',
        event.metaKey ? 'meta' : '',
      ].filter(Boolean)
      const combo = [...modifiers, key].join('+')
      const result = setMusicShortcutBinding(bindings, recording, combo)
      if (!result.ok) {
        setError({
          id: recording,
          key: result.reason === 'conflict'
            ? 'music.settings.shortcuts.conflict'
            : result.reason === 'empty'
              ? 'music.settings.shortcuts.empty'
              : result.reason === 'reserved'
                ? 'music.settings.shortcuts.reserved'
                : result.reason === 'global_conflict'
                  ? 'music.settings.shortcuts.global_conflict'
                  : 'music.settings.shortcuts.invalid',
          action: result.conflictId ? t(SHORTCUT_LABEL_KEYS[result.conflictId]) : undefined,
        })
        setRecording(null)
        return
      }
      if (!saveMusicShortcutBindings(result.bindings)) {
        setError({ id: recording, key: 'music.settings.shortcuts.save_failed' })
        setRecording(null)
        return
      }
      setBindings(result.bindings)
      setError(null)
      setRecording(null)
      window.dispatchEvent(new Event(MUSIC_SHORTCUTS_CHANGED_EVENT))
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [bindings, recording])

  const resetBinding = (id: MusicShortcutId): void => {
    const next = resetMusicShortcutBinding(bindings, id)
    if (!saveMusicShortcutBindings(next)) {
      setError({ id, key: 'music.settings.shortcuts.save_failed' })
      return
    }
    setBindings(next)
    setError(null)
    setRecording(null)
    window.dispatchEvent(new Event(MUSIC_SHORTCUTS_CHANGED_EVENT))
  }

  return (
    <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4">
      <SectionHeader title={t('music.settings.shortcuts.title')} description={t('music.settings.shortcuts.description')} className="pt-4" />
      <div className="divide-y divide-[var(--border-subtle)]">
        {MUSIC_SHORTCUT_IDS.map((id) => (
          <div key={id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0">
              <div className="text-[length:var(--text-13)] text-[var(--text-primary)]">{t(SHORTCUT_LABEL_KEYS[id])}</div>
              {error?.id === id && (
                <div role="alert" className="mt-1 text-[length:var(--text-12)] text-[var(--danger)]">
                  {t(error.key, error.action ? { action: error.action } : undefined)}
                </div>
              )}
            </div>
            <div className="flex items-center gap-2">
              <kbd className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-2 py-1 text-[length:var(--text-12)] text-[var(--text-secondary)]">
                {recording === id ? t('music.settings.shortcuts.recording') : bindings[id]}
              </kbd>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setError(null)
                  setRecording((current) => (current === id ? null : id))
                }}
              >
                {t(recording === id ? 'music.settings.shortcuts.cancel' : 'music.settings.shortcuts.change')}
              </Button>
              {bindings[id] !== MUSIC_SHORTCUT_DEFAULTS[id] && (
                <Button size="sm" variant="ghost" onClick={() => resetBinding(id)}>
                  {t('music.settings.shortcuts.reset')}
                </Button>
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}