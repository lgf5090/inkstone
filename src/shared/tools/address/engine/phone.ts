import type { PhoneRuleId } from '../data/types'
import type { Rng } from './random'

const DIAL_CODES: Readonly<Record<PhoneRuleId, string>> = {
  us: '+1',
  ca: '+1',
  gb: '+44',
  au: '+61',
  de: '+49',
  fr: '+33',
  cn: '+86',
  hk: '+852',
  jp: '+81',
  sg: '+65',
  tr: '+90',
  ru: '+7',
}

export function generatePhoneNumber(rule: PhoneRuleId, rng: Rng, areaCodes: readonly string[]): string {
  const dial = DIAL_CODES[rule]
  const areaCode = areaCodes.length > 0 ? rng.pick(areaCodes) : ''
  switch (rule) {
    case 'cn':
      return `${dial}-${areaCode}-${String(rng.int(1000, 9999))}${String(rng.int(1000, 9999))}`
    case 'hk':
      return `${dial}-${rng.int(5000, 9999)}${String(rng.int(1000, 9999))}`
    case 'jp':
      return `${dial}-${areaCode}-${String(rng.int(1000, 9999))}-${String(rng.int(1000, 9999))}`
    case 'sg':
      return `${dial}-${rng.int(8000, 9999)} ${String(rng.int(1000, 9999))}`
    case 'tr':
      return `${dial}-${areaCode}-${rng.int(100, 999)}-${String(rng.int(1000, 9999))}`
    case 'ru':
      return `${dial}-${areaCode}-${rng.int(100, 999)}-${String(rng.int(10, 99))}-${String(rng.int(10, 99))}`
    default:
      return `${dial}-${areaCode}-${String(rng.int(1000000, 9999999))}`
  }
}
