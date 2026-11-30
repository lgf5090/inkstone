// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { RemotePlaybackButton } from '../src/client/features/music/components/RemotePlaybackButton'
import { musicText } from '../src/client/features/music/components/labels'
import { musicAudioEngine } from '../src/client/features/music/player/engine'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import { useUi } from '../src/client/store/ui'

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  await initI18n()
  useMusicPlayer.setState({
    queue: {
      tracks: [{
        id: 'track-remote', provider: 'netease', providerId: '1', kind: 'song', title: 'Song',
        artists: [{ id: 'artist', name: 'Artist' }], album: 'Album', albumId: 'album',
        coverUrl: '', coverKey: '', durationMs: 120_000, format: 'mp3', bitrate: null,
        size: null, sha256: '', r2Key: null, source: 'netease', sourceQuality: '',
        createdAt: 0, updatedAt: 0,
      }],
      index: 0, mode: 'order', original: null,
    },
    status: 'paused',
  })
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('RemotePlaybackButton', () => {
  it('stays hidden when the audio element has no remote playback API', () => {
    vi.spyOn(musicAudioEngine, 'remotePlaybackAvailable').mockReturnValue(false)
    rendered = renderElement(createElement(RemotePlaybackButton))
    expect(rendered.container.querySelector('button')).toBeNull()
  })

  it('shows a busy connecting state', () => {
    vi.spyOn(musicAudioEngine, 'remotePlaybackAvailable').mockReturnValue(true)
    vi.spyOn(musicAudioEngine, 'remotePlaybackState').mockReturnValue('connecting')
    rendered = renderElement(createElement(RemotePlaybackButton))
    const button = rendered.container.querySelector<HTMLButtonElement>('button')!

    expect(button.getAttribute('aria-label')).toBe(musicText('music.player.remote_playback_connecting'))
    expect(button.disabled).toBe(true)
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(button.getAttribute('aria-pressed')).toBe('true')
  })

  it('shows an active state when a remote device is connected', () => {
    vi.spyOn(musicAudioEngine, 'remotePlaybackAvailable').mockReturnValue(true)
    vi.spyOn(musicAudioEngine, 'remotePlaybackState').mockReturnValue('connected')
    rendered = renderElement(createElement(RemotePlaybackButton))
    const button = rendered.container.querySelector<HTMLButtonElement>('button')!

    expect(button.getAttribute('aria-label')).toBe(musicText('music.player.remote_playback_active'))
    expect(button.disabled).toBe(false)
    expect(button.getAttribute('aria-pressed')).toBe('true')
  })

  it('blocks duplicate prompts and treats dismissal as cancellation', async () => {
    let finish!: (error: Error) => void
    const prompt = vi.spyOn(musicAudioEngine, 'remotePlaybackAvailable').mockReturnValue(true)
    vi.spyOn(musicAudioEngine, 'promptRemotePlayback').mockImplementation(() => new Promise<void>((_resolve, reject) => {
      finish = reject
    }))
    const toast = vi.spyOn(useUi.getState(), 'toast')
    rendered = renderElement(createElement(RemotePlaybackButton))
    const button = rendered.container.querySelector<HTMLButtonElement>('button')!

    await act(async () => { button.click() })
    expect(prompt).toHaveBeenCalledOnce()
    expect(button.disabled).toBe(true)
    expect(button.getAttribute('aria-busy')).toBe('true')

    await act(async () => {
      finish(new DOMException('The prompt was dismissed.', 'NotAllowedError'))
    })
    expect(toast).not.toHaveBeenCalled()
    expect(button.disabled).toBe(false)
    expect(button.getAttribute('aria-busy')).toBe('false')
  })

  it('shows a localized hint without exposing raw browser errors', async () => {
    vi.spyOn(musicAudioEngine, 'remotePlaybackAvailable').mockReturnValue(true)
    vi.spyOn(musicAudioEngine, 'promptRemotePlayback').mockRejectedValue(new Error('internal browser detail'))
    const toast = vi.spyOn(useUi.getState(), 'toast')
    rendered = renderElement(createElement(RemotePlaybackButton))
    const button = rendered.container.querySelector<HTMLButtonElement>('button')!

    await act(async () => { button.click() })
    expect(toast).toHaveBeenCalledWith({
      title: musicText('music.player.remote_playback_failed'),
      description: musicText('music.player.remote_playback_failed_hint'),
      tone: 'danger',
    })
    expect(JSON.stringify(toast.mock.calls)).not.toContain('internal browser detail')
    expect(button.disabled).toBe(false)
  })
})
