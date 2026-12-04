// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EmailAttachment } from '@shared/email/model'
import { renderElement, type RenderedElement } from '../../src/client/lib/test-render'
import { EmailFrame } from '../../src/client/features/email/EmailFrame'

const inlineImage: EmailAttachment = {
  id: 'a1',
  filename: 'logo.png',
  mime: 'image/png',
  size: 128,
  width: 16,
  height: 16,
  contentId: 'logo@example.com',
  disposition: 'inline',
  url: '/api/email/files/a1',
  createdAt: '2026-10-24T00:00:00.000Z',
}

let view: RenderedElement | null = null

afterEach(() => {
  view?.unmount()
  view = null
  document.body.innerHTML = ''
  document.documentElement.dataset.theme = 'light'
  vi.useRealTimers()
})

function documentOf(): string {
  const frame = document.querySelector<HTMLIFrameElement>('iframe')
  if (!frame) throw new Error('no email frame')
  return frame.getAttribute('srcdoc') ?? ''
}

describe('the email reading frame', () => {
  it('uses the note reading measure, typography and light palette', () => {
    document.documentElement.dataset.theme = 'light'
    view = renderElement(createElement(EmailFrame, {
      body: '<p>Hello there</p>',
      attachments: [],
      subject: 'Hello',
    }))
    const doc = documentOf()
    expect(doc).toContain('class="email-reading"')
    expect(doc).toContain('max-width:72ch')
    expect(doc).toContain('font-size:16px')
    expect(doc).toContain('line-height:1.65')
    expect(doc).toContain('color-scheme:light')
    expect(doc).toContain('background:#ffffff')
    expect(doc).toContain("script-src 'none'")
    expect(document.querySelector('iframe')!.getAttribute('sandbox')).not.toContain('allow-scripts')
  })

  it('follows the dark theme instead of forcing a white page', () => {
    document.documentElement.dataset.theme = 'dark'
    view = renderElement(createElement(EmailFrame, {
      body: '<p>Hello there</p>',
      attachments: [],
      subject: 'Hello',
    }))
    const doc = documentOf()
    expect(doc).toContain('color-scheme:dark')
    expect(doc).toContain('background:#1b1d1f')
  })

  it('blocks remote images until the reader explicitly loads them through the proxy', () => {
    view = renderElement(createElement(EmailFrame, {
      body: '<img src="https://images.example.com/pixel.png" alt="pixel">',
      attachments: [],
      subject: 'Remote image',
    }))
    expect(documentOf()).toContain("img-src 'self' data: blob:")
    expect(documentOf()).not.toContain('img-src *')
    expect(documentOf()).not.toContain('/api/email/images?url=')
    const button = view.container.querySelector('button')
    expect(button).not.toBeNull()
    act(() => { button!.click() })
    const doc = documentOf()
    expect(doc).toContain('/api/email/images?url=')
    expect(doc).toContain(encodeURIComponent('https://images.example.com/pixel.png'))
    expect(doc).toContain("img-src 'self' data: blob:")
  })

  it('loads remote images without asking for a sender the reader trusts', () => {
    view = renderElement(createElement(EmailFrame, {
      body: '<img src="https://images.example.com/pixel.png" alt="pixel">',
      attachments: [],
      subject: 'Trusted sender',
      trustRemoteImages: true,
    }))
    expect(documentOf()).toContain('/api/email/images?url=')
    expect(view.container.querySelector('button')).toBeNull()
  })

  it('ignores delayed measurements after the frame document is torn down', () => {
    vi.useFakeTimers()
    view = renderElement(createElement(EmailFrame, {
      body: '<p>Hello there</p>',
      attachments: [],
      subject: 'Hello',
    }))
    const frame = document.querySelector<HTMLIFrameElement>('iframe')!
    Object.defineProperty(frame, 'contentDocument', {
      configurable: true,
      get: () => ({ documentElement: null, body: null }),
    })
    expect(() => act(() => { vi.advanceTimersByTime(2500) })).not.toThrow()
  })

  it('rewrites cid images to the attachment URL', () => {
    view = renderElement(createElement(EmailFrame, {
      body: '<p>Logo</p><img src="cid:logo@example.com" alt="Logo">',
      attachments: [inlineImage],
      subject: 'Logo',
    }))
    expect(documentOf()).toContain('src="/api/email/files/a1"')
  })

  it('folds a long quoted tail behind a closed details element', () => {
    const quote = `<p>${'quoted '.repeat(40)}</p>`
    view = renderElement(createElement(EmailFrame, {
      body: `<p>My reply</p><blockquote>${quote}</blockquote>`,
      attachments: [],
      subject: 'Quoted',
    }))
    const doc = documentOf()
    expect(doc).toContain('class="email-quote"')
    expect(doc).toContain('<summary>')
    expect(doc).not.toContain('<details class="email-quote" open')
    expect(doc).toContain('My reply')
  })

  it('leaves a short quote in place', () => {
    view = renderElement(createElement(EmailFrame, {
      body: '<p>My reply</p><blockquote><p>short</p></blockquote>',
      attachments: [],
      subject: 'Short quote',
    }))
    expect(documentOf()).not.toContain('<details class="email-quote"')
  })
})
