import type { AddressCountryCode } from '../types'
import type { Rng } from './random'

const EMAIL_DOMAINS = [
  'gmail.com',
  'yahoo.com',
  'outlook.com',
  'hotmail.com',
  'icloud.com',
  'aol.com',
  'protonmail.com',
] as const

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

export function generateEmail(
  rng: Rng,
  country: AddressCountryCode,
  firstName: string,
  lastName: string,
): string {
  const domain = rng.pick(EMAIL_DOMAINS)
  const numeric = rng.int(1, 99)
  if (country === 'cn' || country === 'hk' || country === 'jp' || country === 'ru') {
    return `user${rng.int(1000, 9999)}@${domain}`
  }
  const localPart = slug(firstName)
  const localDomain = slug(lastName)
  const local = localPart && localDomain
    ? `${localPart}.${localDomain}${numeric}`
    : `user${rng.int(1000, 9999)}`
  return `${local}@${domain}`
}

export function generateTempEmail(rng: Rng): string {
  return `user${rng.int(1000, 9999)}@example.com`
}
