import { describe, expect, it } from 'vitest'
import { emailAuthenticationStatus, emailSenderNameMismatch, emailSenderRisk, EMAIL_TRUSTED_AUTH_HEADER, sanitizeStoredRawHeaders } from '../../src/shared/email/authentication'

describe('email authentication results', () => {
  it('ignores sender supplied verdict headers and reads only server written results', () => {
    expect(emailAuthenticationStatus([
      { key: 'Authentication-Results', value: 'mx.example; spf=pass smtp.mailfrom=example.com; dkim=pass header.d=example.com' },
      { key: 'authentication-results', value: 'dmarc=fail header.from=example.com' },
      { key: 'Received-SPF', value: 'pass' },
    ])).toEqual({})
    expect(emailAuthenticationStatus([
      { key: EMAIL_TRUSTED_AUTH_HEADER, value: 'mx.example; spf=pass; dkim=pass; dmarc=fail' },
    ])).toEqual({ spf: 'pass', dkim: 'pass', dmarc: 'fail' })
  })

  it('strips untrusted authentication and internal headers from stored raw headers', () => {
    expect(sanitizeStoredRawHeaders(JSON.stringify([
      { key: 'Authentication-Results', value: 'spf=pass' },
      { key: 'Received-SPF', value: 'pass' },
      { key: 'ARC-Authentication-Results', value: 'dkim=pass' },
      { key: EMAIL_TRUSTED_AUTH_HEADER, value: 'spf=pass' },
      { key: 'Subject', value: 'Hello' },
    ]))).toBe(JSON.stringify([{ key: 'Subject', value: 'Hello' }]))
    expect(sanitizeStoredRawHeaders('not json')).toBeNull()
  })

  it('returns no status when the provider did not authenticate the message', () => {
    expect(emailAuthenticationStatus([{ key: 'Subject', value: 'Hello' }])).toEqual({})
  })
})

describe('email sender risk', () => {
  it('flags a display name that wraps another address, with or without quotes', () => {
    expect(emailSenderNameMismatch('"Billing <billing@paypa1.com>" <notice@paypal.com>')).toBe('billing@paypa1.com')
    expect(emailSenderNameMismatch('Billing <billing@paypa1.com> <notice@paypal.com>')).toBe('billing@paypa1.com')
    expect(emailSenderNameMismatch('PayPal <notice@paypal.com>')).toBeNull()
    expect(emailSenderNameMismatch('notice@paypal.com')).toBeNull()
  })

  it('prefers the display-name signal over an authentication failure', () => {
    expect(emailSenderRisk({ spf: 'fail' }, 'Billing <billing@paypa1.com> <notice@paypal.com>')).toBe('display-name')
    expect(emailSenderRisk({ spf: 'fail' }, 'Billing <notice@paypal.com>')).toBe('authentication')
    expect(emailSenderRisk({ dmarc: 'fail' }, 'Billing <notice@paypal.com>')).toBe('authentication')
    expect(emailSenderRisk({ spf: 'pass', dkim: 'pass' }, 'Billing <notice@paypal.com>')).toBeNull()
  })
})
