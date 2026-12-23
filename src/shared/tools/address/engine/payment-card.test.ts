import { describe, expect, it } from 'vitest'
import { createRng } from './random'
import { generatePaymentCard, isLuhnValid, luhnCheckDigit, SANDBOX_TEST_CARDS } from './payment-card'

describe('test payment cards', () => {
  it('computes the Luhn check digit', () => {
    expect(luhnCheckDigit('424242424242424')).toBe(2)
    expect(isLuhnValid('4242 4242 4242 4242')).toBe(true)
    expect(isLuhnValid('4242 4242 4242 4243')).toBe(false)
  })

  it('generates Luhn-valid cards from the public sandbox pool', () => {
    const rng = createRng('cards')
    for (let index = 0; index < 200; index += 1) {
      const card = generatePaymentCard(rng, Date.UTC(2026, 0, 1))
      expect(isLuhnValid(card.number), card.number).toBe(true)
      const brand = SANDBOX_TEST_CARDS.find((entry) => entry.name === card.brand)
      expect(brand, card.brand).toBeTruthy()
      expect(brand?.numbers, card.number).toContain(card.number)
      expect(card.cvv).toHaveLength(brand?.cvvLength ?? 0)
      expect(card.expiry).toMatch(/^(0[1-9]|1[0-2])\/\d{2}$/)
      const [month, year] = card.expiry.split('/').map(Number)
      const expiry = new Date(2000 + year, month, 0).getTime()
      expect(expiry).toBeGreaterThan(Date.UTC(2026, 0, 1))
    }
  })
})
