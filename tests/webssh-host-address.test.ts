import { describe, expect, it } from 'vitest'
import { normalizeHostAddress } from '../src/worker/webssh/hosts-normalize'

describe('normalizeHostAddress', () => {
  it('accepts bare hostnames and IPv4 literals', () => {
    expect(normalizeHostAddress('  example.com  ')).toBe('example.com')
    expect(normalizeHostAddress('10.0.0.8')).toBe('10.0.0.8')
  })

  it('accepts IPv6 literals with or without brackets', () => {
    expect(normalizeHostAddress('2001:db8::1')).toBe('2001:db8::1')
    expect(normalizeHostAddress('[2001:db8::1]')).toBe('[2001:db8::1]')
  })

  it('rejects host:port mixing, port suffixes on brackets and malformed IPv6', () => {
    expect(() => normalizeHostAddress('example.com:22')).toThrow('without a port')
    expect(() => normalizeHostAddress('[2001:db8::1]:22')).toThrow('both brackets')
    expect(() => normalizeHostAddress('[not-v6]')).toThrow('invalid IPv6')
    expect(() => normalizeHostAddress('[2001:db8::1')).toThrow('both brackets')
  })
})