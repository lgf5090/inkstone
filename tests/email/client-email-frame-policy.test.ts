// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  applyEmailRemoteImagePolicy,
  buildEmailDocument,
  emailHasRemoteImages,
  readingTheme,
} from '../../src/client/features/email/EmailFrame'

const PROXY = '/api/email/images?url='
const BLOCKED = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='

function proxy(url: string): string {
  return `${PROXY}${encodeURIComponent(url)}`
}

function parseImages(html: string): string[] {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  return [...doc.querySelectorAll('img')].map((img) => img.getAttribute('src') ?? '')
}

describe('email remote image policy', () => {
  it('rewrites protocol-relative, single-quoted, unquoted and uppercase attributes', () => {
    const html = [
      `<img src=//cdn.example.com/a.png alt=a>`,
      `<IMG SRC='http://cdn.example.com/b.png' ALT=b>`,
      `<img SRC="https://cdn.example.com/c.png" alt=c>`,
    ].join('')
    const trusted = applyEmailRemoteImagePolicy(html, true)
    expect(trusted).toContain(proxy('https://cdn.example.com/a.png'))
    expect(trusted).toContain(proxy('http://cdn.example.com/b.png'))
    expect(trusted).toContain(proxy('https://cdn.example.com/c.png'))
    expect(trusted).not.toMatch(/src=["']?(?:https?:)?\/\//i)
    expect(trusted).not.toContain('src="https://cdn.example.com')
    expect(trusted).not.toContain("src='https://cdn.example.com")

    const blocked = parseImages(applyEmailRemoteImagePolicy(html, false))
    expect(blocked).toHaveLength(3)
    expect(blocked.every((src) => src === BLOCKED)).toBe(true)
  })

  it('rewrites remote srcset candidates when trusted and removes srcset when blocked', () => {
    const html = '<img src="//cdn.example.com/a.png" srcset="//cdn.example.com/a.png 1x, https://cdn.example.com/a@2x.png 2x, data:image/png;base64,AAAA 3x" alt=a>'
    const trusted = applyEmailRemoteImagePolicy(html, true)
    expect(trusted).toContain(proxy('https://cdn.example.com/a.png'))
    expect(trusted).toContain(`${proxy('https://cdn.example.com/a@2x.png')} 2x`)
    expect(trusted).toContain('data:image/png;base64,AAAA 3x')
    expect(trusted).not.toMatch(/srcset="[^"]*(?:https?:)?\/\//i)

    const blocked = applyEmailRemoteImagePolicy(html, false)
    expect(blocked).not.toContain('srcset')
    expect(blocked).not.toContain('cdn.example.com')
    expect(blocked).toContain(BLOCKED)
  })

  it('detects remote images regardless of quoting, case and srcset', () => {
    expect(emailHasRemoteImages('<img src=//cdn.example.com/a.png>')).toBe(true)
    expect(emailHasRemoteImages("<IMG SRC='https://cdn.example.com/a.png'>")).toBe(true)
    expect(emailHasRemoteImages('<img src="data:image/png;base64,AAAA" alt=a>')).toBe(false)
    expect(emailHasRemoteImages('<img src="/api/email/images?url=x" alt=a>')).toBe(false)
  })

  it('locks the reading document CSP to same-origin images and no media', () => {
    const html = buildEmailDocument('<p>Body</p><img src="//cdn.example.com/a.png">', [], 'Subject', readingTheme(false), { loadRemoteImages: true })
    expect(html).toContain("default-src 'none'")
    expect(html).toContain("img-src 'self' data: blob:")
    expect(html).toContain("media-src 'none'")
    expect(html).toContain("script-src 'none'")
    expect(html).not.toMatch(/img-src[^;]*(?:http:|\*)/)
    expect(html).toContain(encodeURIComponent('https://cdn.example.com/a.png'))
    expect(html).not.toContain('src="https://cdn.example.com')
  })
})