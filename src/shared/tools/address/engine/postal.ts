import type { PostalRuleId } from '../data/types'
import type { Rng } from './random'
import { randomDigits, randomLetters } from './random'

export function generatePostalCode(
  rule: PostalRuleId,
  rng: Rng,
  prefix?: string | null,
): string {
  const prefixValue = prefix || ''
  switch (rule) {
    case 'us-zip5':
      return prefixValue ? `${prefixValue}${randomDigits(rng, 2)}` : randomDigits(rng, 5)
    case 'ca-postal': {
      const letter = () => randomLetters(rng, 1)
      if (prefixValue) return `${prefixValue} ${rng.int(0, 9)}${letter()}${rng.int(0, 9)}`
      return `${letter()}${rng.int(0, 9)}${letter()} ${rng.int(0, 9)}${letter()}${rng.int(0, 9)}`
    }
    case 'gb-postal': {
      const letter = () => randomLetters(rng, 1)
      if (prefixValue) return `${prefixValue}${rng.int(0, 9)} ${rng.int(0, 9)}${letter()}${letter()}`
      return `${letter()}${letter()}${rng.int(0, 9)} ${rng.int(0, 9)}${letter()}${letter()}`
    }
    case 'au-postal4':
      return prefixValue ? prefixValue : String(rng.int(1000, 9999))
    case 'de-postal5':
    case 'fr-postal5':
      return prefixValue ? `${prefixValue}${randomDigits(rng, 3)}` : randomDigits(rng, 5)
    case 'cn-postal6':
      return prefixValue ? `${prefixValue}${randomDigits(rng, 3)}` : randomDigits(rng, 6)
    case 'hk-fixed':
      return '999077'
    case 'jp-postal':
      return `${prefixValue || String(rng.int(100, 999))}-${String(rng.int(1, 9999)).padStart(4, '0')}`
    case 'sg-postal6':
      return prefixValue ? `${prefixValue}${randomDigits(rng, 3)}` : String(rng.int(100000, 828999))
    case 'tr-postal5':
      return prefixValue ? `${prefixValue}${String(rng.int(0, 99)).padStart(2, '0')}` : String(rng.int(10000, 81999))
    case 'ru-postal6':
      return prefixValue ? `${prefixValue}${randomDigits(rng, 3)}` : String(rng.int(100000, 699999))
  }
}
