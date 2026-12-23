import type { AddressCountryCode } from '../types'
import type { IdentityRuleId, PassportRuleId } from '../data/types'
import type { Rng } from './random'
import { pad2, randomDigits, randomLetters } from './random'
import { isLuhnValid, luhnCheckDigit } from './payment-card'

export interface Birthday {
  year: number
  month: number
  day: number
}

export interface IdentityContext {
  country: AddressCountryCode
  regionCode: string
  birthday: Birthday
  gender?: 'male' | 'female'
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
}

const CN_AREA_FALLBACK = ['110101', '310101', '440106', '320102', '330106', '510107', '420106', '370102', '350102', '610113']

const TW_LETTER_CODES: Readonly<Record<string, number>> = {
  A: 10, B: 11, C: 12, D: 13, E: 14, F: 15, G: 16, H: 17, I: 34,
  J: 18, K: 19, L: 20, M: 21, N: 22, O: 35, P: 23, Q: 24, R: 25,
  S: 26, T: 27, U: 28, V: 29, W: 32, X: 30, Y: 31, Z: 33,
}

const MY_STATE_CODES: Readonly<Record<string, string>> = {
  SGR: '10',
  KUL: '14',
  PNG: '07',
  JHR: '01',
  PRK: '08',
  SBH: '12',
  SWK: '13',
  MLK: '04',
}

const VN_PROVINCE_CODES: Readonly<Record<string, string>> = {
  HNI: '001',
  HCM: '079',
  DNG: '048',
  HPH: '031',
  CTO: '092',
  KHH: '056',
}

const ES_DNI_LETTERS = 'TRWAGMYFPDXBNJZSQVHLCKE'
const CF_MONTHS = 'ABCDEHLMPRST'
const CF_LETTERS = 'BCDFGHJKLMNPQRSTVWXYZ'
const CF_ODD: Readonly<Record<string, number>> = {
  '0': 1, '1': 0, '2': 5, '3': 7, '4': 9, '5': 13, '6': 15, '7': 17, '8': 19, '9': 21,
  A: 1, B: 0, C: 5, D: 7, E: 9, F: 13, G: 15, H: 17, I: 19, J: 21,
  K: 2, L: 4, M: 18, N: 20, O: 11, P: 3, Q: 6, R: 8, S: 12, T: 14,
  U: 16, V: 10, W: 22, X: 25, Y: 24, Z: 23,
}

function cfEvenValue(char: string): number {
  return char >= 'A' ? char.charCodeAt(0) - 65 : Number(char)
}

function cfCheckLetter(body: string): string {
  let sum = 0
  for (let i = 0; i < body.length; i += 1) {
    sum += i % 2 === 0 ? CF_ODD[body[i]] : cfEvenValue(body[i])
  }
  return String.fromCharCode(65 + (sum % 26))
}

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

export function generateNir(rng: Rng, context: IdentityContext): string {
  const sex = context.gender === 'female' ? 2 : 1
  const year = pad2(context.birthday.year % 100)
  const month = pad2(context.birthday.month)
  const body = `${sex}${year}${month}${pad2(rng.int(1, 95))}${digits(rng, 3)}${digits(rng, 3)}`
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

export function generateTwId(rng: Rng): string {
  const letter = randomLetters(rng, 1)
  const body = `${rng.int(1, 2)}${digits(rng, 7)}`
  const numeric = TW_LETTER_CODES[letter]
  let sum = Math.floor(numeric / 10) + (numeric % 10) * 9
  const weights = [8, 7, 6, 5, 4, 3, 2, 1]
  for (let i = 0; i < 8; i += 1) sum += Number(body[i]) * weights[i]
  return `${letter}${body}${(10 - (sum % 10)) % 10}`
}

export function isValidTwId(value: string): boolean {
  const match = /^([A-Z])(\d{9})$/.exec(value)
  if (!match) return false
  const numeric = TW_LETTER_CODES[match[1]]
  if (numeric === undefined) return false
  let sum = Math.floor(numeric / 10) + (numeric % 10) * 9
  const weights = [8, 7, 6, 5, 4, 3, 2, 1, 1]
  for (let i = 0; i < 9; i += 1) sum += Number(match[2][i]) * weights[i]
  return sum % 10 === 0
}

export function generateKrRrn(rng: Rng, context: IdentityContext): string {
  const female = context.gender === 'female'
  const centuryDigit = context.birthday.year < 2000 ? (female ? 2 : 1) : (female ? 4 : 3)
  const body = `${pad2(context.birthday.year % 100)}${pad2(context.birthday.month)}${pad2(
    context.birthday.day,
  )}${centuryDigit}${digits(rng, 5)}`
  const weights = [2, 3, 4, 5, 6, 7, 8, 9, 2, 3, 4, 5]
  let sum = 0
  for (let i = 0; i < 12; i += 1) sum += Number(body[i]) * weights[i]
  const check = (11 - (sum % 11)) % 10
  return `${body.slice(0, 6)}-${body.slice(6)}${check}`
}

export function isValidKrRrn(value: string): boolean {
  const normalized = value.replace('-', '')
  if (!/^\d{13}$/.test(normalized)) return false
  const weights = [2, 3, 4, 5, 6, 7, 8, 9, 2, 3, 4, 5]
  let sum = 0
  for (let i = 0; i < 12; i += 1) sum += Number(normalized[i]) * weights[i]
  return (11 - (sum % 11)) % 10 === Number(normalized[12])
}

export function generateItCf(rng: Rng, context: IdentityContext): string {
  const letter = () => CF_LETTERS[rng.int(0, CF_LETTERS.length - 1)]
  const day = context.birthday.day + (context.gender === 'female' ? 40 : 0)
  const placeLetter = /^[A-Z]/.test(context.regionCode)
    ? context.regionCode[0]
    : randomLetters(rng, 1)
  const body = `${letter()}${letter()}${letter()}${letter()}${letter()}${letter()}${pad2(
    context.birthday.year % 100,
  )}${CF_MONTHS[context.birthday.month - 1]}${pad2(day)}${placeLetter}${digits(rng, 3)}`
  return `${body}${cfCheckLetter(body)}`
}

export function isValidItCf(value: string): boolean {
  const normalized = value.toUpperCase()
  if (!/^[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z]$/.test(normalized)) return false
  return cfCheckLetter(normalized.slice(0, 15)) === normalized[15]
}

export function generateEsDni(rng: Rng): string {
  const body = digits(rng, 8)
  return `${body}${ES_DNI_LETTERS[Number(body) % 23]}`
}

export function isValidEsDni(value: string): boolean {
  const match = /^(\d{8})([A-Z])$/.exec(value)
  if (!match) return false
  return ES_DNI_LETTERS[Number(match[1]) % 23] === match[2]
}

export function generateNlBsn(rng: Rng): string {
  for (;;) {
    const body = Array.from({ length: 8 }, () => rng.int(0, 9))
    const sum = body.reduce((total, digit, index) => total + digit * (9 - index), 0)
    const check = sum % 11
    if (check === 10) continue
    return `${body.join('')}${check}`
  }
}

export function isValidNlBsn(value: string): boolean {
  if (!/^\d{9}$/.test(value)) return false
  let sum = 0
  for (let i = 0; i < 8; i += 1) sum += Number(value[i]) * (9 - i)
  sum -= Number(value[8])
  return sum % 11 === 0
}

export function generateMyKad(rng: Rng, context: IdentityContext): string {
  const state = MY_STATE_CODES[context.regionCode] ?? String(rng.int(1, 16)).padStart(2, '0')
  return `${pad2(context.birthday.year % 100)}${pad2(context.birthday.month)}${pad2(
    context.birthday.day,
  )}${state}${digits(rng, 4)}`
}

export function isValidMyKad(value: string): boolean {
  return /^\d{12}$/.test(value)
}

export function generateThaiId(rng: Rng): string {
  const body = digits(rng, 12)
  let sum = 0
  for (let i = 0; i < 12; i += 1) sum += Number(body[i]) * (13 - i)
  return `${body}${(11 - (sum % 11)) % 10}`
}

export function isValidThaiId(value: string): boolean {
  if (!/^\d{13}$/.test(value)) return false
  let sum = 0
  for (let i = 0; i < 12; i += 1) sum += Number(value[i]) * (13 - i)
  return (11 - (sum % 11)) % 10 === Number(value[12])
}

export function generatePhilsys(rng: Rng): string {
  const body = digits(rng, 15)
  const full = `${body}${luhnCheckDigit(body)}`
  return `${full.slice(0, 4)}-${full.slice(4, 8)}-${full.slice(8, 12)}-${full.slice(12)}`
}

export function isValidPhilsys(value: string): boolean {
  return isLuhnValid(value.replace(/-/g, ''))
}

export function generateArDni(rng: Rng): string {
  return String(rng.int(10_000_000, 99_999_999))
}

export function isValidArDni(value: string): boolean {
  return /^\d{7,8}$/.test(value)
}

export function generateVnCccd(rng: Rng, context: IdentityContext): string {
  const province = VN_PROVINCE_CODES[context.regionCode] ?? String(rng.int(1, 96)).padStart(3, '0')
  const female = context.gender === 'female'
  const centuryDigit = context.birthday.year < 2000 ? (female ? 1 : 0) : (female ? 3 : 2)
  return `${province}${centuryDigit}${pad2(context.birthday.year % 100)}${digits(rng, 6)}`
}

export function isValidVnCccd(value: string): boolean {
  return /^\d{12}$/.test(value)
}

function cpfCheck(value: string): number {
  let sum = 0
  for (let i = 0; i < value.length; i += 1) sum += Number(value[i]) * (value.length + 1 - i)
  const check = (sum * 10) % 11
  return check === 10 ? 0 : check
}

export function generateCpf(rng: Rng): string {
  const base = digits(rng, 9)
  const first = cpfCheck(base)
  const second = cpfCheck(`${base}${first}`)
  return `${base.slice(0, 3)}.${base.slice(3, 6)}.${base.slice(6)}-${first}${second}`
}

export function generateInPan(rng: Rng): string {
  return `${randomLetters(rng, 5)}${digits(rng, 4)}${randomLetters(rng, 1)}`
}

export function generateIdNik(rng: Rng, context: IdentityContext): string {
  return `${digits(rng, 6)}${pad2(context.birthday.day)}${pad2(context.birthday.month)}${pad2(
    context.birthday.year % 100,
  )}${digits(rng, 4)}`
}

export function generateMxCurp(rng: Rng, context: IdentityContext): string {
  const state = /^[A-Z]{2}$/.test(context.regionCode) ? context.regionCode : 'DF'
  const sex = context.gender === 'female' ? 'M' : 'H'
  return `${randomLetters(rng, 4)}${pad2(context.birthday.year % 100)}${pad2(
    context.birthday.month,
  )}${pad2(context.birthday.day)}${sex}${state}${randomLetters(rng, 3)}${randomLetters(rng, 1)}${rng.int(0, 9)}`
}

export function generateZaId(rng: Rng, context: IdentityContext): string {
  const sex = context.gender === 'female' ? '0' : '1'
  return `${pad2(context.birthday.year % 100)}${pad2(context.birthday.month)}${pad2(
    context.birthday.day,
  )}${digits(rng, 4)}${sex}8${rng.int(0, 9)}`
}

export function generateIePps(rng: Rng): string {
  return `${digits(rng, 7)}${randomLetters(rng, 1)}`
}

export function generateChAhv(rng: Rng): string {
  return `756.${digits(rng, 4)}.${digits(rng, 4)}.${digits(rng, 2)}`
}

export function generateSePnr(rng: Rng, context: IdentityContext): string {
  return `${pad2(context.birthday.year % 100)}${pad2(context.birthday.month)}${pad2(
    context.birthday.day,
  )}-${digits(rng, 4)}`
}

export function generateNoFnr(rng: Rng, context: IdentityContext): string {
  return `${pad2(context.birthday.day)}${pad2(context.birthday.month)}${pad2(
    context.birthday.year % 100,
  )}${digits(rng, 5)}`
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
      return generateNir(rng, context)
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
    case 'twid':
      return generateTwId(rng)
    case 'kr-rrn':
      return generateKrRrn(rng, context)
    case 'it-cf':
      return generateItCf(rng, context)
    case 'es-dni':
      return generateEsDni(rng)
    case 'nl-bsn':
      return generateNlBsn(rng)
    case 'mykad':
      return generateMyKad(rng, context)
    case 'th-id':
      return generateThaiId(rng)
    case 'ph-psn':
      return generatePhilsys(rng)
    case 'ar-dni':
      return generateArDni(rng)
    case 'vn-cccd':
      return generateVnCccd(rng, context)
    case 'br-id':
      return generateCpf(rng)
    case 'in-id':
      return generateInPan(rng)
    case 'id-id':
      return generateIdNik(rng, context)
    case 'mx-id':
      return generateMxCurp(rng, context)
    case 'za-id':
      return generateZaId(rng, context)
    case 'nz-id':
      return digits(rng, 8)
    case 'ie-id':
      return generateIePps(rng)
    case 'ch-id':
      return generateChAhv(rng)
    case 'se-id':
      return generateSePnr(rng, context)
    case 'no-id':
      return generateNoFnr(rng, context)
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
    case 'twid':
      return 'TWID'
    case 'kr-rrn':
      return 'RRN'
    case 'it-cf':
      return 'Codice Fiscale'
    case 'es-dni':
      return 'DNI'
    case 'nl-bsn':
      return 'BSN'
    case 'mykad':
      return 'MyKad'
    case 'th-id':
      return 'Thai ID'
    case 'ph-psn':
      return 'PhilSys'
    case 'ar-dni':
      return 'DNI'
    case 'vn-cccd':
      return 'CCCD'
    case 'br-id':
      return 'CPF'
    case 'in-id':
      return 'PAN'
    case 'id-id':
      return 'NIK'
    case 'mx-id':
      return 'CURP'
    case 'za-id':
      return 'ID Number'
    case 'nz-id':
      return 'IRD Number'
    case 'ie-id':
      return 'PPSN'
    case 'ch-id':
      return 'AHV Number'
    case 'se-id':
      return 'Personnummer'
    case 'no-id':
      return 'Fødselsnummer'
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
    case 'tw':
      return digits(rng, 9)
    case 'kr':
      return `M${digits(rng, 8)}`
    case 'it':
    case 'es':
    case 'nl':
    case 'th':
    case 'ph':
      return `${letter()}${letter()}${digits(rng, 7)}`
    case 'my':
      return `A${digits(rng, 8)}`
    case 'ar':
      return `${letter()}${letter()}${letter()}${digits(rng, 6)}`
    case 'vn':
      return `B${digits(rng, 7)}`
    case 'br':
    case 'in':
    case 'id':
    case 'mx':
    case 'za':
    case 'nz':
    case 'ie':
    case 'ch':
    case 'se':
    case 'no':
      return `${letter()}${digits(rng, 8)}`
  }
}
