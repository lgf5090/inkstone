import { describe, expect, it } from 'vitest'
import { CMD } from '@shared/tools/calculator/contract'
import { CalculatorEngine } from '@shared/tools/calculator/engine/calc-engine'
import { acoshValue, factorialValue, powerValue, sqrtValue } from '@shared/tools/calculator/engine/bigmath'
import { Rational } from '@shared/tools/calculator/engine/rational'
import { parsePasteCommands } from '@shared/tools/calculator/engine/paste'
import { parseGraphExpression } from '@shared/tools/calculator/graphing/parser'
import { evaluateNode } from '@shared/tools/calculator/graphing/evaluate'
import { GraphVariableSchema } from '@shared/tools/calculator/schemas'
import { calendarParts, difference } from '@shared/tools/calculator/converters/date-calculator'
import { convertUnitValue, getUnitsForCategory, UnknownUnitError } from '@shared/tools/calculator/converters/unit-converter'

function press(engine: CalculatorEngine, commands: number[]): void {
  for (const command of commands) engine.send(command)
}

function digitCommands(text: string): number[] {
  return [...text].map((char) => CMD.digit0 + Number(char))
}

describe('calculator regression regressions', () => {
  it('computes asech with acosh and rejects outside its domain', () => {
    const engine = new CalculatorEngine()
    engine.setMode('scientific')
    press(engine, [CMD.digit0, CMD.decimal, CMD.digit5, CMD.asech, CMD.equals])
    const value = Number(engine.getState().primary.replace(/,/g, ''))
    expect(value).toBeCloseTo(Math.acosh(2), 5)

    for (const invalid of ['2', '0']) {
      const failed = new CalculatorEngine()
      failed.setMode('scientific')
      press(failed, [...digitCommands(invalid), CMD.asech, CMD.equals])
      expect(failed.getState().isError).toBe(true)
    }
  })

  it('fixes unary, power and factorial parsing precedence', () => {
    const negative = parseGraphExpression('-x^2')
    expect(negative.ok).toBe(true)
    if (negative.ok) expect(evaluateNode(negative.node, { x: 3, trigMode: 'rad' })).toBe(-9)

    const power = parseGraphExpression('2^3^2')
    expect(power.ok).toBe(true)
    if (power.ok) expect(evaluateNode(power.node, { x: 0, trigMode: 'rad' })).toBe(512)

    const factorial = parseGraphExpression('x!')
    expect(factorial.ok).toBe(true)
    if (factorial.ok) expect(evaluateNode(factorial.node, { x: 5, trigMode: 'rad' })).toBe(120)
  })

  it('rejects unknown functions and multi-letter graph variables', () => {
    expect(parseGraphExpression('foo(2)').ok).toBe(false)
    expect(parseGraphExpression('rate + 1').ok).toBe(false)
    expect(parseGraphExpression('sinn(x)').ok).toBe(false)
  })

  it('keeps graph variable schema aligned with reserved names', () => {
    const valid = { value: 1, min: 0, max: 2, step: 0.1 }
    expect(GraphVariableSchema.safeParse({ ...valid, name: 'z' }).success).toBe(true)
    expect(GraphVariableSchema.safeParse({ ...valid, name: 'e' }).success).toBe(false)
    expect(GraphVariableSchema.safeParse({ ...valid, name: 'x' }).success).toBe(false)
    expect(GraphVariableSchema.safeParse({ ...valid, name: 'rate' }).success).toBe(false)
  })

  it('bounds expensive big-number operations before evaluating', () => {
    const started = performance.now()
    expect(() => factorialValue(Rational.fromDecimalString('100000'))).toThrow(/too large/i)
    expect(() => powerValue(Rational.fromDecimalString('2'), Rational.fromDecimalString('100000'))).toThrow(/too large/i)
    expect(performance.now() - started).toBeLessThan(100)
    expect(acoshValue(Rational.fromDecimalString('2')).toDecimalString({ maxSignificant: 10 })).toBe('1.316957897')
    expect(sqrtValue(Rational.fromDecimalString('4')).equals(Rational.fromDecimalString('2'))).toBe(true)
  })

  it('computes far non-Gregorian differences quickly and keeps Japanese era years', () => {
    const started = performance.now()
    const far = difference('2024-01-01', '9999-12-31', 'islamic-umalqura')
    expect(far).not.toBeNull()
    expect(performance.now() - started).toBeLessThan(1000)
    expect(calendarParts('2024-01-01', 'japanese')?.year).toBe(6)
  })

  it('throws for unknown or cross-category units instead of silently returning identity', () => {
    const length = getUnitsForCategory('length')
    expect(() => convertUnitValue(1, 999999, length[0]!.id)).toThrow(UnknownUnitError)
    expect(() => convertUnitValue(1, getUnitsForCategory('length')[0]!.id, getUnitsForCategory('time')[0]!.id)).toThrow(UnknownUnitError)
    expect(Number.isNaN(convertUnitValue(Number.NaN, length[0]!.id, length[1]!.id))).toBe(true)
  })

  it('validates programmer radix pastes and exponent notation', () => {
    expect(parsePasteCommands('102', 'programmer', 2).ok).toBe(false)
    expect(parsePasteCommands('89', 'programmer', 8).ok).toBe(false)
    expect(parsePasteCommands('1f', 'programmer', 16).ok).toBe(true)
    expect(parsePasteCommands('1e3', 'standard', 10).ok).toBe(true)
    expect(parsePasteCommands('1e+', 'standard', 10).ok).toBe(false)
    expect(parsePasteCommands('((1+2)', 'standard', 10).ok).toBe(false)
  })
})
