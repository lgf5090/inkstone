// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, describe, expect, it } from 'vitest'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement } from '../src/client/lib/test-render'
import { useUi } from '../src/client/store/ui'
import { ReadmeBody } from '../src/client/features/development/github/components/ReadmeBody'

beforeEach(async () => {
  await initI18n()
  useUi.setState({ lightbox: null })
})

describe('README image keyboard access', () => {
  it('focuses standalone images, opens them from the keyboard and leaves linked images alone', () => {
    const view = renderElement(
      <ReadmeBody html={'<p><img src="https://example.com/a.png" alt="Shot"><a href="https://example.com/a.png"><img src="https://example.com/a.png" alt="Linked"></a></p>'} />,
    )
    const images = view.container.querySelectorAll('img')
    expect(images).toHaveLength(2)
    expect(images[0]!.getAttribute('role')).toBe('button')
    expect(images[0]!.getAttribute('tabindex')).toBe('0')
    expect(images[0]!.getAttribute('aria-label')).toBe(`${t('development.github.repos.open_image')}: Shot`)
    expect(images[1]!.getAttribute('role')).toBeNull()
    expect(images[1]!.getAttribute('tabindex')).toBeNull()

    act(() => images[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    expect(useUi.getState().lightbox).toEqual({ src: 'https://example.com/a.png', alt: 'Shot' })
    act(() => images[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })))
    expect(useUi.getState().lightbox).toEqual({ src: 'https://example.com/a.png', alt: 'Shot' })
    view.unmount()
  })
})
