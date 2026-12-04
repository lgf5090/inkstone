import { describe, expect, it } from 'vitest'
import { holdRemoteImages } from './remote-images'

describe('holdRemoteImages', () => {
  it('turns an off-site picture into a link the reader chooses', () => {
    const html = holdRemoteImages('<p><img src="https://tracker.example/pixel.gif" alt="x"></p>', 'Remote image')

    expect(html).not.toContain('<img')
    expect(html).toContain('https://tracker.example/pixel.gif')
    expect(html).toContain('rel="noopener noreferrer"')
    expect(html).toContain('data-remote-image')
    expect(html).toContain('Remote image')
  })

  it('leaves pictures this server serves alone', () => {
    const html = holdRemoteImages('<p><img src="/api/files/a.png"></p>', 'Remote image')

    expect(html).toContain('<img')
    expect(html).not.toContain('data-remote-image')
  })
})
