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
  tw: '+886',
  kr: '+82',
  it: '+39',
  es: '+34',
  nl: '+31',
  my: '+60',
  th: '+66',
  ph: '+63',
  ar: '+54',
  vn: '+84',
  br: '+55',
  in: '+91',
  id: '+62',
  mx: '+52',
  za: '+27',
  nz: '+64',
  ie: '+353',
  ch: '+41',
  se: '+46',
  no: '+47',
}

export function generatePhoneNumber(rule: PhoneRuleId, rng: Rng, areaCodes: readonly string[]): string {
  const dial = DIAL_CODES[rule]
  const areaCode = areaCodes.length > 0 ? rng.pick(areaCodes) : ''
  switch (rule) {
    case 'us':
    case 'ca':
      return `${dial}-${areaCode}-555-01${String(rng.int(0, 99)).padStart(2, '0')}`
    case 'gb':
      return `${dial}-7700-900${String(rng.int(0, 999)).padStart(3, '0')}`
    case 'au':
      return `${dial}-2-5550-${String(rng.int(0, 9999)).padStart(4, '0')}`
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
    case 'tw':
      return `${dial}-${areaCode}-${String(rng.int(1000, 9999))}-${String(rng.int(1000, 9999))}`
    case 'kr':
      return `${dial}-${areaCode}-${String(rng.int(1000, 9999))}-${String(rng.int(1000, 9999))}`
    case 'it':
      return `${dial}-${areaCode}-${String(rng.int(1000, 9999))}-${String(rng.int(1000, 9999))}`
    case 'es':
      return `${dial}-${areaCode}-${String(rng.int(100, 999))}-${String(rng.int(1000, 9999))}`
    case 'nl':
      return `${dial}-${areaCode}-${String(rng.int(100, 999))}-${String(rng.int(1000, 9999))}`
    case 'my':
      return `${dial}-${areaCode}-${String(rng.int(1000, 9999))}-${String(rng.int(1000, 9999))}`
    case 'th':
      return `${dial}-${areaCode}-${String(rng.int(100, 999))}-${String(rng.int(1000, 9999))}`
    case 'ph':
      return `${dial}-${areaCode}-${String(rng.int(1000, 9999))}-${String(rng.int(1000, 9999))}`
    case 'ar':
      return `${dial}-${areaCode}-${String(rng.int(1000, 9999))}-${String(rng.int(1000, 9999))}`
    case 'vn':
      return `${dial}-${areaCode}-${String(rng.int(1000, 9999))}-${String(rng.int(1000, 9999))}`
    case 'br':
      return `${dial}-${areaCode}-${rng.int(90000, 99999)}-${String(rng.int(1000, 9999))}`
    case 'in':
      return `${dial}-${areaCode}-${String(rng.int(10000, 99999))}-${String(rng.int(10000, 99999))}`
    case 'id':
    case 'mx':
      return `${dial}-${areaCode}-${String(rng.int(1000, 9999))}-${String(rng.int(1000, 9999))}`
    case 'za':
      return `${dial}-${areaCode}-${String(rng.int(100, 999))}-${String(rng.int(1000, 9999))}`
    case 'nz':
      return `${dial}-${areaCode}-${String(rng.int(100, 999))}-${String(rng.int(1000, 9999))}`
    case 'ie':
    case 'ch':
    case 'se':
      return `${dial}-${areaCode}-${String(rng.int(100, 999))}-${String(rng.int(1000, 9999))}`
    case 'no':
      return `${dial}-${String(rng.int(100, 999))}-${String(rng.int(100, 999))}-${String(rng.int(10, 99))}`
    default:
      return `${dial}-${areaCode}-${String(rng.int(1000000, 9999999))}`
  }
}
