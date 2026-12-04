import { describe, expect, it } from 'vitest'
import { generateAddress } from './generate'
import { serializeAddresses } from './export'

const addresses = [
  generateAddress({ country: 'us', displayMode: 'ui', seed: 'export-1', locale: 'en-US' }),
  generateAddress({ country: 'de', displayMode: 'native', seed: 'export-2', locale: 'zh-CN' }),
]

function decode(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(bytes)
}

describe('address export serialization', () => {
  it('writes a UTF-8 BOM CSV with stable headers', () => {
    const output = serializeAddresses('csv', addresses, ['firstName', 'lastName', 'fullAddress'])
    const text = decode(output.bytes)
    expect(output.extension).toBe('csv')
    expect(output.contentType).toContain('text/csv')
    expect(text.charCodeAt(0)).toBe(0xfeff)
    const lines = text.slice(1).split('\n')
    expect(lines[0]).toBe('"first_name","last_name","full_address"')
    expect(text).toContain(addresses[0].firstName)
    expect(text).toContain(addresses[1].firstName)
    expect(lines[1].startsWith('"')).toBe(true)
  })

  it('writes JSON with metadata and selected fields only', () => {
    const output = serializeAddresses('json', addresses, ['city', 'zip'])
    const parsed = JSON.parse(decode(output.bytes)) as {
      meta: { count: number; fieldKeys: string[] }
      addresses: Array<Record<string, string>>
    }
    expect(parsed.meta.count).toBe(2)
    expect(parsed.meta.fieldKeys).toEqual(['city', 'zip'])
    expect(Object.keys(parsed.addresses[0]).sort()).toEqual(['city', 'zip'])
  })

  it('writes numbered text blocks', () => {
    const output = serializeAddresses('txt', addresses, ['firstName', 'country'])
    const text = decode(output.bytes)
    expect(output.contentType).toContain('text/plain')
    expect(text.startsWith('#1\n')).toBe(true)
    expect(text).toContain('\n\n#2\n')
    expect(text).toContain('first_name:')
    expect(text).toContain('country:')
  })
})
