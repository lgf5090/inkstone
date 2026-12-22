import { describe, expect, it } from 'vitest'
import { isPublicRemoteHost, publicRemoteHttpsUrl, resolvePublicRemoteUrl, type PublicAddressLookup } from '../../src/worker/email/public-url'

function lookupReturning(ipv4: string[], ipv6: string[] = []): PublicAddressLookup {
  return async (_hostname, type) => (type === 'A' ? ipv4 : ipv6)
}

describe('email remote URL guard', () => {
  it('accepts only https URLs on the default port without credentials or private hosts', () => {
    expect(publicRemoteHttpsUrl('https://images.example.com/a.png')?.href).toBe('https://images.example.com/a.png')
    expect(publicRemoteHttpsUrl('https://images.example.com:443/a.png')?.href).toBe('https://images.example.com/a.png')
    for (const target of [
      'http://images.example.com/a.png',
      'https://images.example.com:8443/a.png',
      'https://user:pass@images.example.com/a.png',
      'https://127.0.0.1/a.png',
      'https://[::1]/a.png',
      'https://localhost/a.png',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://127.0.0.1.sslip.io/a.png',
      'https://intranet/a.png',
    ]) {
      expect(publicRemoteHttpsUrl(target), target).toBeNull()
    }
    expect(isPublicRemoteHost('cdn.example.com.')).toBe(true)
    expect(isPublicRemoteHost('2130706433')).toBe(false)
  })

  it('rejects loopback, private, link-local, metadata and malformed DNS answers', async () => {
    for (const address of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      'fe80::1',
      'fc00::1',
      'fd00:ec2::254',
      '::ffff:127.0.0.1',
      'not-an-address',
    ]) {
      expect(await resolvePublicRemoteUrl('https://images.example.com/a.png', lookupReturning([address])), address).toBeNull()
    }
    expect(await resolvePublicRemoteUrl('https://images.example.com/a.png', lookupReturning([]))).toBeNull()
    expect(await resolvePublicRemoteUrl('https://images.example.com/a.png', lookupReturning(['93.184.216.34', '10.0.0.1']))).toBeNull()
    expect(await resolvePublicRemoteUrl('https://images.example.com/a.png', async () => {
      throw new Error('dns unavailable')
    })).toBeNull()
  })

  it('accepts a host whose every answer is public', async () => {
    const resolved = await resolvePublicRemoteUrl(
      'https://images.example.com/a.png',
      lookupReturning(['93.184.216.34'], ['2606:2800:220:1:248:1893:25c8:1946']),
    )
    expect(resolved?.href).toBe('https://images.example.com/a.png')
  })
})