// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { MusicToolboxDialog } from '../src/client/features/music/components/MusicToolboxDialog'
import { musicText } from '../src/client/features/music/components/labels'
import { useMusicSettings } from '../src/client/features/music/store/settings'
import { musicAudioEngine } from '../src/client/features/music/player/engine'

let rendered: RenderedElement | null = null
let probeAudio: HTMLAudioElement

function clickButtonByText(text: string): void {
  const button = [...document.body.querySelectorAll<HTMLButtonElement>('button')]
    .find((el) => (el.textContent ?? '').trim() === text)
  expect(button, text).toBeTruthy()
  act(() => button!.click())
}

async function setRangeValue(input: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  await act(async () => {
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await Promise.resolve()
  })
}

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  probeAudio = document.createElement('audio')
  musicAudioEngine.audio = probeAudio
  useMusicSettings.getState().setRate(1)
})

afterEach(() => {
  musicAudioEngine.audio = null
  act(() => rendered?.unmount())
  rendered = null
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('toolbox continuous playback rate slider (P2-04)', () => {
  it('offers a 0.25-4 step 0.05 slider that updates real audio.playbackRate and resets to 1x', async () => {
    rendered = renderElement(createElement(MusicToolboxDialog, { open: true, onClose: vi.fn() }))
    await act(async () => {})
    clickButtonByText(musicText('music.toolbox.tab_rate'))

    const label = musicText('music.toolbox.rate_slider')
    const slider = document.body.querySelector<HTMLInputElement>(`input[type="range"][aria-label="${label}"]`)
    expect(slider).not.toBeNull()
    expect(slider!.min).toBe('0.25')
    expect(slider!.max).toBe('4')
    expect(slider!.step).toBe('0.05')

    await setRangeValue(slider!, '1.35')
    expect(useMusicSettings.getState().local.rate).toBeCloseTo(1.35, 5)
    expect(probeAudio.playbackRate).toBeCloseTo(1.35, 5)

    await setRangeValue(slider!, '0.3')
    expect(useMusicSettings.getState().local.rate).toBeCloseTo(0.3, 5)
    expect(probeAudio.playbackRate).toBeCloseTo(0.3, 5)

    clickButtonByText(musicText('music.toolbox.rate_reset'))
    expect(useMusicSettings.getState().local.rate).toBe(1)
    expect(probeAudio.playbackRate).toBe(1)
  })
})
