import { describe, expect, it } from 'vitest'
import { createRng } from './random'
import {
  generateCnId,
  generateHkid,
  generateIdNumber,
  generateInn,
  generateNino,
  generateNir,
  generateNric,
  generatePassportNumber,
  generateSin,
  generateSsn,
  generateTckn,
  isValidEsDni,
  isValidItCf,
  isValidKrRrn,
  isValidNlBsn,
  isValidPhilsys,
  isValidThaiId,
  isValidTwId,
  type Birthday,
} from './identity'
import { isLuhnValid } from './payment-card'
import type { IdentityRuleId, PassportRuleId } from '../data/types'

const BIRTHDAY: Birthday = { year: 1991, month: 4, day: 23 }

function luhn(value: string): boolean {
  return isLuhnValid(value)
}

describe('identity number formats', () => {
  it('generates a valid SSN', () => {
    const rng = createRng('ssn')
    for (let index = 0; index < 50; index += 1) {
      const value = generateSsn(rng)
      expect(value).toMatch(/^\d{3}-\d{2}-\d{4}$/)
      const area = Number(value.slice(0, 3))
      expect(area).not.toBe(666)
      expect(area).toBeLessThan(900)
    }
  })

  it('generates a Luhn-valid SIN', () => {
    const rng = createRng('sin')
    for (let index = 0; index < 50; index += 1) {
      expect(luhn(generateSin(rng))).toBe(true)
    }
  })

  it('generates a valid NINO', () => {
    const rng = createRng('nino')
    for (let index = 0; index < 50; index += 1) {
      expect(generateNino(rng)).toMatch(/^[ABCEGHJKLMNPRSTWXYZ]{2}\d{6}[ABCD]$/)
    }
  })

  it('generates a valid NIR', () => {
    const rng = createRng('nir')
    for (let index = 0; index < 50; index += 1) {
      const value = generateNir(rng, { country: 'fr', regionCode: 'IDF', birthday: BIRTHDAY })
      expect(value).toMatch(/^[12]9104\d{10}$/)
      const check = 97 - (Number(value.slice(0, 13)) % 97)
      expect(value.slice(13)).toBe(String(check).padStart(2, '0'))
    }
  })

  it('keeps the CN ID birthday and checksum consistent', () => {
    const rng = createRng('cnid')
    const value = generateCnId(rng, { country: 'cn', regionCode: 'GD', birthday: BIRTHDAY })
    expect(value).toMatch(/^\d{17}[\dX]$/)
    expect(value.slice(6, 14)).toBe('19910423')
    const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2]
    const checks = '10X98765432'
    let sum = 0
    for (let index = 0; index < 17; index += 1) sum += Number(value[index]) * weights[index]
    expect(value[17]).toBe(checks[sum % 11])
  })

  it('generates a valid HKID checksum', () => {
    const rng = createRng('hkid')
    for (let index = 0; index < 50; index += 1) {
      const value = generateHkid(rng)
      expect(value).toMatch(/^[A-Z]{2}\d{3} \d{3}\([0-9A]\)$/)
      const compact = value.replace(/[\s()]/g, '')
      const body = compact.slice(0, 8)
      const weights = [9, 8, 7, 6, 5, 4, 3, 2]
      let sum = 0
      for (let position = 0; position < 8; position += 1) {
        const char = body[position]
        sum += (char >= 'A' ? char.charCodeAt(0) - 55 : Number(char)) * weights[position]
      }
      const remainder = 11 - (sum % 11)
      const expected = remainder === 11 ? '0' : remainder === 10 ? 'A' : String(remainder)
      expect(compact[8]).toBe(expected)
    }
  })

  it('generates valid NRIC, TCKN and INN values', () => {
    const rng = createRng('misc')
    for (let index = 0; index < 50; index += 1) {
      expect(generateNric(rng)).toMatch(/^S\d{7}[JZIHGFEDCBA]$/)
      expect(generateTckn(rng)).toMatch(/^\d{11}$/)
      expect(generateInn(rng)).toMatch(/^\d{12}$/)
    }
  })

  it('generates checksum-valid TW, KR, IT, ES, NL, TH and PH identifiers', () => {
    const rng = createRng('new-checksums')
    for (let index = 0; index < 50; index += 1) {
      expect(isValidTwId(generateIdNumber('twid', rng, { country: 'tw', regionCode: 'TPE', birthday: BIRTHDAY }))).toBe(true)
      expect(isValidKrRrn(generateIdNumber('kr-rrn', rng, { country: 'kr', regionCode: 'SEO', birthday: BIRTHDAY, gender: 'female' }))).toBe(true)
      expect(isValidItCf(generateIdNumber('it-cf', rng, { country: 'it', regionCode: 'LOM', birthday: BIRTHDAY, gender: 'male' }))).toBe(true)
      expect(isValidEsDni(generateIdNumber('es-dni', rng, { country: 'es', regionCode: 'MAD', birthday: BIRTHDAY }))).toBe(true)
      expect(isValidNlBsn(generateIdNumber('nl-bsn', rng, { country: 'nl', regionCode: 'NH', birthday: BIRTHDAY }))).toBe(true)
      expect(isValidThaiId(generateIdNumber('th-id', rng, { country: 'th', regionCode: 'BKK', birthday: BIRTHDAY }))).toBe(true)
      expect(isValidPhilsys(generateIdNumber('ph-psn', rng, { country: 'ph', regionCode: 'NCR', birthday: BIRTHDAY }))).toBe(true)
    }
  })

  it('generates every rule without an empty value', () => {
    const rules: IdentityRuleId[] = [
      'ssn',
      'sin',
      'nino',
      'tfn',
      'steuer',
      'nir',
      'cnid',
      'hkid',
      'mynumber',
      'nric',
      'tckn',
      'inn',
      'twid',
      'kr-rrn',
      'it-cf',
      'es-dni',
      'nl-bsn',
      'mykad',
      'th-id',
      'ph-psn',
      'ar-dni',
      'vn-cccd',
    ]
    const rng = createRng('all-rules')
    for (const rule of rules) {
      const value = generateIdNumber(rule, rng, { country: 'us', regionCode: 'CA', birthday: BIRTHDAY })
      expect(value.length, rule).toBeGreaterThan(0)
    }
  })
})

describe('passport formats', () => {
  const patterns: Record<PassportRuleId, RegExp> = {
    us: /^\d{9}$/,
    ca: /^[A-Z]{2}\d{6}$/,
    gb: /^\d{9}$/,
    au: /^[A-Z]\d{7}$/,
    de: /^C\d{8}$/,
    fr: /^\d{2}[A-Z]{2}\d{5}$/,
    cn: /^E\d{8}$/,
    hk: /^H\d{8}$/,
    jp: /^[A-Z]{2}\d{7}$/,
    sg: /^E\d{7}[A-Z]$/,
    tr: /^U\d{8}$/,
    ru: /^\d{2} \d{7}$/,
    tw: /^\d{9}$/,
    kr: /^M\d{8}$/,
    it: /^[A-Z]{2}\d{7}$/,
    es: /^[A-Z]{2}\d{7}$/,
    nl: /^[A-Z]{2}\d{7}$/,
    my: /^A\d{8}$/,
    th: /^[A-Z]{2}\d{7}$/,
    ph: /^[A-Z]{2}\d{7}$/,
    ar: /^[A-Z]{3}\d{6}$/,
    vn: /^B\d{7}$/,
    br: /^[A-Z]\d{8}$/,
    in: /^[A-Z]\d{8}$/,
    id: /^[A-Z]\d{8}$/,
    mx: /^[A-Z]\d{8}$/,
    za: /^[A-Z]\d{8}$/,
    nz: /^[A-Z]\d{8}$/,
    ie: /^[A-Z]\d{8}$/,
    ch: /^[A-Z]\d{8}$/,
    se: /^[A-Z]\d{8}$/,
    no: /^[A-Z]\d{8}$/,
  }

  it('matches every country passport shape', () => {
    const rng = createRng('passports')
    for (const [rule, pattern] of Object.entries(patterns) as Array<[PassportRuleId, RegExp]>) {
      for (let index = 0; index < 20; index += 1) {
        expect(generatePassportNumber(rule, rng), rule).toMatch(pattern)
      }
    }
  })
})
