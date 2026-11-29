// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { initI18n } from '../../lib/i18n'
import { renderElement, type RenderedElement } from '../../lib/test-render'
import { MarkdownBody } from './MarkdownBody'

let rendered: RenderedElement | null = null

beforeEach(async () => {
  await initI18n()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
})

describe('remote images in read-only Markdown', () => {
  it('replaces a remote image with an explicit link before the browser can fetch it', () => {
    rendered = renderElement(<MarkdownBody source={'![chart](https://images.example.org/chart.png)'} remoteImages="click" />)
    expect(document.querySelector('img')).toBeNull()
    const link = document.querySelector<HTMLAnchorElement>('a[data-remote-image]')
    expect(link?.href).toBe('https://images.example.org/chart.png')
    expect(link?.target).toBe('_blank')
    expect(link?.rel).toContain('noopener')
    expect(link?.textContent).toBeTruthy()
  })

  it('keeps local and inline images available', () => {
    rendered = renderElement(<MarkdownBody source={'![local](/chat/images/one.png) ![inline](data:image/png;base64,AA==)'} remoteImages="click" />)
    expect(document.querySelectorAll('img')).toHaveLength(2)
    expect(document.querySelector('a[data-remote-image]')).toBeNull()
  })
})
