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
  numbers: readonly string[]
  cvvLength: number
}

export const SANDBOX_TEST_CARDS: readonly CardBrand[] = [
  {
    name: 'Visa',
    numbers: ['4242 4242 4242 4242', '4000 0000 0000 0002'],
    cvvLength: 3,
  },
  {
    name: 'Mastercard',
    numbers: ['5555 5555 5555 4444', '2223 0000 4840 0011'],
    cvvLength: 3,
  },
  {
    name: 'American Express',
    numbers: ['3782 822463 10005'],
    cvvLength: 4,
  },
  {
    name: 'JCB',
    numbers: ['3566 0020 2036 0505'],
    cvvLength: 3,
  },
  {
    name: 'Discover',
    numbers: ['6011 1111 1111 1117'],
    cvvLength: 3,
  },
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
  const brand = rng.pick(SANDBOX_TEST_CARDS)
  const number = rng.pick(brand.numbers)
  const expiryYear = (new Date(now).getFullYear() + rng.int(1, 5)) % 100
  const expiryMonth = rng.int(1, 12)
  const cvv = randomDigits(rng, brand.cvvLength)
  return {
    brand: brand.name,
    number,
    expiry: `${pad2(expiryMonth)}/${pad2(expiryYear)}`,
    cvv,
  }
}