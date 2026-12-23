import { describe, expect, it } from 'vitest'
import {
  detectQrContentType,
  encodeQrData,
  parseQrPayload,
  type QrContentState,
} from '../src/shared/tools/qrcode/payload'

const blank: QrContentState = {
  textContent: '',
  urlContent: '',
  wifiContent: { ssid: '', password: '', encryption: 'WPA', hidden: false },
  vcardContent: {
    firstName: '',
    lastName: '',
    phone: '',
    mobile: '',
    email: '',
    organization: '',
    title: '',
    url: '',
    address: '',
  },
  emailContent: { to: '', subject: '', body: '' },
  phoneContent: { phone: '', message: '' },
}

describe('QR payload round trip', () => {
  it('restores a WiFi payload with escaped SSID characters', () => {
    const state: QrContentState = {
      ...blank,
      wifiContent: { ssid: 'Cafe; "Guest"\\1', password: 'p:a,ss;word', encryption: 'WPA', hidden: true },
    }
    const raw = encodeQrData('wifi', state)
    const parsed = parseQrPayload('wifi', raw)
    expect(parsed.contentType).toBe('wifi')
    expect(parsed.structured).toBe(true)
    expect(parsed.state.wifiContent).toEqual(state.wifiContent)
  })

  it('restores a vCard payload with an escaped Han name', () => {
    const state: QrContentState = {
      ...blank,
      vcardContent: {
        firstName: '三',
        lastName: '张',
        phone: '+86-10-1234',
        mobile: '+86-138-0000-0000',
        email: 'zhang@example.com',
        organization: 'Inkstone, Inc.',
        title: 'Engineer',
        url: 'https://example.com',
        address: 'Chengdu, China',
      },
    }
    const raw = encodeQrData('vcard', state)
    const parsed = parseQrPayload('vcard', raw)
    expect(parsed.contentType).toBe('vcard')
    expect(parsed.structured).toBe(true)
    expect(parsed.state.vcardContent).toEqual(state.vcardContent)
  })

  it('restores a mailto payload with encoded subject and body', () => {
    const state: QrContentState = {
      ...blank,
      emailContent: { to: 'hello@example.com', subject: '你好 世界', body: 'Line A & B' },
    }
    const raw = encodeQrData('email', state)
    const parsed = parseQrPayload('email', raw)
    expect(parsed.contentType).toBe('email')
    expect(parsed.state.emailContent).toEqual(state.emailContent)
  })

  it('restores tel and smsto payloads', () => {
    const tel = parseQrPayload('phone', encodeQrData('phone', { ...blank, phoneContent: { phone: '+8613800138000' } }))
    expect(tel.contentType).toBe('phone')
    expect(tel.state.phoneContent).toEqual({ phone: '+8613800138000' })

    const sms = parseQrPayload(
      'phone',
      encodeQrData('phone', { ...blank, phoneContent: { phone: '10086', message: 'balance' } })
    )
    expect(sms.state.phoneContent).toEqual({ phone: '10086', message: 'balance' })
  })

  it('parses iOS-style sms links with body parameter', () => {
    expect(parseQrPayload('phone', 'sms:10086?body=hello%20world').state.phoneContent).toEqual({
      phone: '10086',
      message: 'hello world',
    })
    expect(parseQrPayload('phone', 'sms:10086&body=hi+there').state.phoneContent).toEqual({
      phone: '10086',
      message: 'hi there',
    })
  })

  it('round-trips geo, event and MeCard payloads', () => {
    const geoState: QrContentState = {
      ...blank,
      geoContent: { latitude: '30.5728', longitude: '104.0668', label: '天府广场' },
    }
    const geoRaw = encodeQrData('geo', geoState)
    expect(parseQrPayload('geo', geoRaw).state.geoContent).toEqual(geoState.geoContent)
    expect(detectQrContentType(geoRaw)).toBe('geo')

    const eventState: QrContentState = {
      ...blank,
      veventContent: { title: '产品发布, 会', location: '成都', start: '2026-12-23T10:00', end: '2026-12-23T12:00', description: 'Line1\nLine2' },
    }
    const eventRaw = encodeQrData('vevent', eventState)
    const parsedEvent = parseQrPayload('vevent', eventRaw)
    expect(parsedEvent.state.veventContent).toEqual(eventState.veventContent)
    expect(detectQrContentType(eventRaw)).toBe('vevent')

    const mecardState: QrContentState = {
      ...blank,
      mecardContent: { name: 'Ada;Lovelace', phone: '13800000000', email: 'ada@example.com', url: 'https://example.com' },
    }
    const mecardRaw = encodeQrData('mecard', mecardState)
    expect(parseQrPayload('mecard', mecardRaw).state.mecardContent).toEqual(mecardState.mecardContent)
    expect(detectQrContentType(mecardRaw)).toBe('mecard')
  })

  it('keeps url and text payloads intact', () => {
    expect(parseQrPayload('url', 'https://example.com/a?b=1').state).toEqual({
      urlContent: 'https://example.com/a?b=1',
    })
    expect(parseQrPayload('text', 'plain').state).toEqual({ textContent: 'plain' })
  })

  it('degrades a malformed structured payload to plain text instead of an empty form', () => {
    const parsed = parseQrPayload('wifi', 'not a wifi string')
    expect(parsed.contentType).toBe('text')
    expect(parsed.structured).toBe(false)
    expect(parsed.state.textContent).toBe('not a wifi string')
  })

  it('detects the content type of pasted or scanned payloads', () => {
    expect(detectQrContentType('WIFI:S:Home;T:WPA;P:secret;;')).toBe('wifi')
    expect(detectQrContentType('BEGIN:VCARD\nVERSION:3.0\nFN:Ada\nEND:VCARD')).toBe('vcard')
    expect(detectQrContentType('mailto:ada@example.com')).toBe('email')
    expect(detectQrContentType('tel:+8613800138000')).toBe('phone')
    expect(detectQrContentType('https://example.com')).toBe('url')
    expect(detectQrContentType('just text')).toBe('text')
  })
})