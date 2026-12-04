import type { AddressCountryCode } from '../types'
import type { IdentityRuleId, PassportRuleId } from '../data/types'
import type { Rng } from './random'
import { pad2, randomDigits, randomLetters } from './random'
import { luhnCheckDigit } from './payment-card'

export interface Birthday {
  year: number
  month: number
  day: number
}

export interface IdentityContext {
  country: AddressCountryCode
  regionCode: string
  birthday: Birthday
}

const PASSPORT_LETTERS = 'ABCDEFGHJKLMNPRSTUVWXYZ'

const CN_AREA: Readonly<Record<string, string>> = {
  BJ: '110101',
  TJ: '120101',
  HE: '130102',
  SX: '140105',
  NM: '150102',
  LN: '210102',
  JL: '220102',
  HL: '230102',
  SH: '310101',
  JS: '320102',
  ZJ: '330106',
  AH: '340102',
  FJ: '350102',
  JX: '360102',
  SD: '370102',
  HA: '410102',
  HB: '420106',
  HN: '430102',
  GD: '440106',
  GX: '450102',
  HI: '460105',
  CQ: '500103',
  SC: '510107',
  GZ: '520102',
  YN: '530102',
  XZ: '540102',
  SN: '610113',
  GS: '620102',
  QH: '630102',
  NX: '640104',
  XJ: '650102',
  TW: '710000',
  MO: '820000',
}

const CN_AREA_FALLBACK = ['110101', '310101', '440106', '320102', '330106', '510107', '420106', '370102', '350102', '610113']

function digits(rng: Rng, count: number): string {
  return randomDigits(rng, count)
}

function luhnBody(rng: Rng, length: number): string {
  const body = digits(rng, length)
  return `${body}${luhnCheckDigit(body)}`
}

export function generateSsn(rng: Rng): string {
  let area = rng.int(1, 899)
  while (area === 666) area = rng.int(1, 899)
  return `${String(area).padStart(3, '0')}-${pad2(rng.int(1, 99))}-${String(rng.int(1, 9999)).padStart(4, '0')}`
}

export function generateSin(rng: Rng): string {
  return luhnBody(rng, 8)
}

export function generateNino(rng: Rng): string {
  const alphabet = 'ABCEGHJKLMNPRSTWXYZ'
  const prefix = `${alphabet[rng.int(0, alphabet.length - 1)]}${alphabet[rng.int(0, alphabet.length - 1)]}`
  return `${prefix}${digits(rng, 6)}${'ABCD'[rng.int(0, 3)]}`
}

export function generateNir(rng: Rng): string {
  const body = `${rng.int(1, 2)}${rng.int(70, 99)}${pad2(rng.int(1, 12))}${pad2(
    rng.int(1, 95),
  )}${digits(rng, 3)}${digits(rng, 3)}`
  const check = 97 - (Number.parseInt(body, 10) % 97)
  return `${body}${String(check).padStart(2, '0')}`
}

export function generateCnId(rng: Rng, context: IdentityContext): string {
  const area = CN_AREA[context.regionCode] ?? rng.pick(CN_AREA_FALLBACK)
  const body = `${area}${context.birthday.year}${pad2(context.birthday.month)}${pad2(context.birthday.day)}${digits(rng, 3)}`
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2]
  const checks = '10X98765432'
  let sum = 0
  for (let i = 0; i < 17; i += 1) sum += Number(body[i]) * weights[i]
  return `${body}${checks[sum % 11]}`
}

export function generateHkid(rng: Rng): string {
  const letters = randomLetters(rng, 2)
  const body = `${letters}${digits(rng, 6)}`
  const weights = [9, 8, 7, 6, 5, 4, 3, 2]
  let sum = 0
  for (let i = 0; i < 8; i += 1) {
    const char = body[i]
    sum += (char >= 'A' ? char.charCodeAt(0) - 55 : Number(char)) * weights[i]
  }
  let check = 11 - (sum % 11)
  let checkChar: string
  if (check === 11) checkChar = '0'
  else if (check === 10) checkChar = 'A'
  else checkChar = String(check)
  return `${body.slice(0, 2)}${body.slice(2, 5)} ${body.slice(5)}(${checkChar})`
}

export function generateNric(rng: Rng): string {
  const body = digits(rng, 7)
  const weights = [2, 7, 6, 5, 4, 3, 2]
  let sum = 0
  for (let i = 0; i < 7; i += 1) sum += Number(body[i]) * weights[i]
  return `S${body}${'JZIHGFEDCBA'[sum % 11]}`
}

export function generateTckn(rng: Rng): string {
  const values: number[] = [rng.int(1, 9)]
  for (let i = 1; i < 9; i += 1) values.push(rng.int(0, 9))
  const odd = values[0] + values[2] + values[4] + values[6] + values[8]
  const even = values[1] + values[3] + values[5] + values[7]
  let tenth = (odd * 7 - even) % 10
  if (tenth < 0) tenth += 10
  const eleventh = (odd + even + tenth) % 10
  return `${values.join('')}${tenth}${eleventh}`
}

export function generateInn(rng: Rng): string {
  const base = digits(rng, 10)
  const weights1 = [7, 2, 4, 10, 3, 5, 9, 4, 6, 8]
  const weights2 = [3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8]
  let sum1 = 0
  for (let i = 0; i < 10; i += 1) sum1 += Number(base[i]) * weights1[i]
  const first = String((sum1 % 11) % 10)
  const withFirst = `${base}${first}`
  let sum2 = 0
  for (let i = 0; i < 11; i += 1) sum2 += Number(withFirst[i]) * weights2[i]
  return `${withFirst}${String((sum2 % 11) % 10)}`
}

export function generateIdNumber(rule: IdentityRuleId, rng: Rng, context: IdentityContext): string {
  switch (rule) {
    case 'ssn':
      return generateSsn(rng)
    case 'sin':
      return generateSin(rng)
    case 'nino':
      return generateNino(rng)
    case 'tfn':
      return digits(rng, 9)
    case 'steuer':
      return digits(rng, 11)
    case 'nir':
      return generateNir(rng)
    case 'cnid':
      return generateCnId(rng, context)
    case 'hkid':
      return generateHkid(rng)
    case 'mynumber':
      return digits(rng, 12)
    case 'nric':
      return generateNric(rng)
    case 'tckn':
      return generateTckn(rng)
    case 'inn':
      return generateInn(rng)
  }
}

export function resolveIdLabel(rule: IdentityRuleId): string {
  switch (rule) {
    case 'ssn':
      return 'SSN'
    case 'sin':
      return 'SIN'
    case 'nino':
      return 'NINO'
    case 'tfn':
      return 'TFN'
    case 'steuer':
      return 'Steuer-ID'
    case 'nir':
      return 'NIR'
    case 'cnid':
      return 'ID Card'
    case 'hkid':
      return 'HKID'
    case 'mynumber':
      return 'My Number'
    case 'nric':
      return 'NRIC'
    case 'tckn':
      return 'TCKN'
    case 'inn':
      return 'ИНН'
  }
}

export function generatePassportNumber(rule: PassportRuleId, rng: Rng): string {
  const letter = () => PASSPORT_LETTERS[rng.int(0, PASSPORT_LETTERS.length - 1)]
  switch (rule) {
    case 'us':
    case 'gb':
      return digits(rng, 9)
    case 'ca':
      return `${letter()}${letter()}${digits(rng, 6)}`
    case 'au':
      return `${letter()}${digits(rng, 7)}`
    case 'de':
      return `C${digits(rng, 8)}`
    case 'fr':
      return `${digits(rng, 2)}${letter()}${letter()}${digits(rng, 5)}`
    case 'cn':
      return `E${digits(rng, 8)}`
    case 'hk':
      return `H${digits(rng, 8)}`
    case 'jp':
      return `${letter()}${letter()}${digits(rng, 7)}`
    case 'sg':
      return `E${digits(rng, 7)}${letter()}`
    case 'tr':
      return `U${digits(rng, 8)}`
    case 'ru':
      return `${digits(rng, 2)} ${digits(rng, 7)}`
  }
}
