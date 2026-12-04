import type { AddressCountryCode } from '../types'
import type { Rng } from './random'
import { randomDigits } from './random'
import {
  BLOOD_TYPES,
  COMPANY_NAMES,
  COMPANY_SIZES,
  CURRENCY_BY_COUNTRY,
  EDUCATION_LEVELS,
  EMPLOYMENT_STATUSES,
  HAIR_COLORS,
  HOMEPAGE_WORDS,
  OCCUPATIONS,
  OPERATING_SYSTEMS,
  SECURITY_ANSWERS,
  SECURITY_QUESTIONS,
  USER_AGENTS,
} from './profile-data'

export interface ExtendedProfile {
  title: string
  hairColor: string
  occupation: string
  companyName: string
  companySize: string
  employmentStatus: string
  monthlySalary: string
  username: string
  password: string
  personalHomepage: string
  securityQuestion: string
  securityAnswer: string
  height: string
  weight: string
  bloodType: string
  os: string
  guid: string
  userAgent: string
  educationLevel: string
}

function generateGuid(rng: Rng): string {
  const hex = '0123456789abcdef'
  const run = (count: number) => Array.from({ length: count }, () => hex[rng.int(0, 15)]).join('')
  return `${run(8)}-${run(4)}-4${run(3)}-${'89ab'[rng.int(0, 3)]}${run(3)}-${run(12)}`
}

function generatePassword(rng: Rng): string {
  const lower = 'abcdefghijkmnopqrstuvwxyz'
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  const digits = '23456789'
  const symbols = '!@#$%&*'
  const length = rng.int(12, 16)
  const chars = [
    lower[rng.int(0, lower.length - 1)],
    upper[rng.int(0, upper.length - 1)],
    digits[rng.int(0, digits.length - 1)],
    symbols[rng.int(0, symbols.length - 1)],
  ]
  const pool = lower + upper + digits + symbols
  while (chars.length < length) chars.push(pool[rng.int(0, pool.length - 1)])
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = rng.int(0, i)
    const temp = chars[i]
    chars[i] = chars[j]
    chars[j] = temp
  }
  return chars.join('')
}

function formatSalary(country: AddressCountryCode, rng: Rng): string {
  const currency = CURRENCY_BY_COUNTRY[country] ?? CURRENCY_BY_COUNTRY.us
  const low = rng.int(currency.min, currency.max - 500)
  const high = low + rng.int(300, 1600)
  return `${currency.symbol}${low.toLocaleString('en-US')} — ${currency.symbol}${high.toLocaleString('en-US')}`
}

function formatHeight(rng: Rng): string {
  const cm = rng.int(150, 196)
  const totalInches = Math.round(cm / 2.54)
  const feet = Math.floor(totalInches / 12)
  const inches = totalInches % 12
  return `${cm} cm (${feet}' ${inches}")`
}

function formatWeight(rng: Rng): string {
  const kg = rng.int(45, 110)
  const lbs = Math.round(kg * 2.20462)
  return `${kg} kg (${lbs} lbs)`
}

export function generateExtendedProfile(
  rng: Rng,
  country: AddressCountryCode,
  firstName: string,
  lastName: string,
  gender: 'male' | 'female',
): ExtendedProfile {
  const title = gender === 'female' ? rng.pick(['Ms.', 'Mrs.', 'Dr.']) : rng.pick(['Mr.', 'Dr.'])
  const usernameSeed = `${firstName}${lastName}`.toLowerCase().replace(/[^a-z0-9]/g, '') || 'user'
  const username = `${usernameSeed.slice(0, 12)}${randomDigits(rng, 2)}`
  const homepageWord = rng.pick(HOMEPAGE_WORDS)

  return {
    title,
    hairColor: rng.pick(HAIR_COLORS),
    occupation: rng.pick(OCCUPATIONS),
    companyName: rng.pick(COMPANY_NAMES),
    companySize: rng.pick(COMPANY_SIZES),
    employmentStatus: rng.pick(EMPLOYMENT_STATUSES),
    monthlySalary: formatSalary(country, rng),
    username,
    password: generatePassword(rng),
    personalHomepage: `https://www.${homepageWord}.example.com`,
    securityQuestion: rng.pick(SECURITY_QUESTIONS),
    securityAnswer: rng.pick(SECURITY_ANSWERS),
    height: formatHeight(rng),
    weight: formatWeight(rng),
    bloodType: rng.pick(BLOOD_TYPES),
    os: rng.pick(OPERATING_SYSTEMS),
    guid: generateGuid(rng),
    userAgent: rng.pick(USER_AGENTS),
    educationLevel: rng.pick(EDUCATION_LEVELS),
  }
}
