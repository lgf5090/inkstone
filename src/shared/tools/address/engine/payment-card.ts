import type { Rng } from './random'
import { pad2, randomDigits } from './random'

export interface PaymentCard {
  brand: string
  number: string
  expiry: string
  cvv: string
}

interface CardBrand {
  name: string
  prefixes: readonly string[]
  length: number
}

const CARD_BRANDS: readonly CardBrand[] = [
  { name: 'Visa', prefixes: ['4'], length: 16 },
  { name: 'Mastercard', prefixes: ['51', '52', '53', '54', '55'], length: 16 },
  { name: 'American Express', prefixes: ['34', '37'], length: 15 },
  { name: 'JCB', prefixes: ['3528', '3530', '3560'], length: 16 },
  { name: 'Discover', prefixes: ['6011', '6440', '6500'], length: 16 },
]

/** The Luhn check digit that makes `body` a valid test card number. */
export function luhnCheckDigit(body: string): number {
  let sum = 0
  let alternate = true
  for (let i = body.length - 1; i >= 0; i -= 1) {
    let digit = Number(body[i])
    if (alternate) {
      digit *= 2
      if (digit > 9) digit -= 9
    }
    sum += digit
    alternate = !alternate
  }
  return (10 - (sum % 10)) % 10
}

export function isLuhnValid(value: string): boolean {
  const digits = value.replace(/\D/g, '')
  if (digits.length < 2) return false
  return luhnCheckDigit(digits.slice(0, -1)) === Number(digits[digits.length - 1])
}

export function generatePaymentCard(rng: Rng, now = Date.now()): PaymentCard {
  const brand = rng.pick(CARD_BRANDS)
  const prefix = rng.pick(brand.prefixes)
  const body = prefix + randomDigits(rng, brand.length - 1 - prefix.length)
  const number = `${body}${luhnCheckDigit(body)}`.replace(/(.{4})/g, '$1 ').trim()
  const expiryYear = (new Date(now).getFullYear() + rng.int(1, 5)) % 100
  const expiryMonth = rng.int(1, 12)
  const cvv = randomDigits(rng, brand.name === 'American Express' ? 4 : 3)
  return {
    brand: brand.name,
    number,
    expiry: `${pad2(expiryMonth)}/${pad2(expiryYear)}`,
    cvv,
  }
}
