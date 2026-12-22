/** Programmer mode radix, bitwise, and word-size methods. */
import { CMD } from '../contract'
import type { Radix, WordSize } from '../contract'
import { Rational } from './rational'
import { opText } from './calc-engine-support'
import type { SciToken } from './calc-engine-support'
import { CalculatorEngineScientific } from './calc-engine-scientific'
export abstract class CalculatorEngineProgrammer extends CalculatorEngineScientific {

  applyProgrammerBinary(command: number): void {
    const op = opText(command)
    if (!op) return
    const operand = this.programmerValue()
    this.tokens.push({ kind: 'number', value: new Rational(operand), text: this.programmerTokenText(operand), commandIndex: -1 })
    if (this.pendingOperator) {
      const result = this.evaluateProgrammerBinary(this.accumulator.n / this.accumulator.d, operand, this.pendingOperator)
      this.accumulator = new Rational(result)
    } else {
      this.accumulator = new Rational(this.signedProgrammerValue(this.maskValue(operand)))
    }
    this.input = ''
    this.pendingOperator = op
    this.tokens.push({ kind: 'operator', value: op, commandIndex: command })
    this.updateBinaryDigits()
  }

  programmerEquals(): void {
    this.displayEquals = false
    if (this.input) {
      const typed = this.programmerValue()
      this.tokens.push({ kind: 'number', value: new Rational(typed), text: this.programmerTokenText(typed), commandIndex: -1 })
    }
    const operand = this.programmerValue()
    if (this.pendingOperator) {
      const result = this.evaluateProgrammerBinary(this.accumulator.n / this.accumulator.d, operand, this.pendingOperator)
      this.accumulator = new Rational(result)
      this.pendingOperator = null
      this.input = ''
      this.updateBinaryDigits()
    } else {
      this.accumulator = new Rational(this.signedProgrammerValue(this.maskValue(operand)))
      this.input = ''
      this.updateBinaryDigits()
    }
    this.displayEquals = true
    this.lastDisplayTokens = this.renderExpressionTokens(this.tokens, true)
  }

  programmerTokenText(value: bigint): string {
    const masked = this.maskValue(value)
    if (this.radix === 10) return this.signedProgrammerValue(masked).toString()
    return masked.toString(this.radix).toUpperCase()
  }

  applyProgrammerNot(): void {
    const operand = this.programmerValue()
    const fnToken: SciToken = { kind: 'function', value: 'not', commandIndex: CMD.not }
    const group: SciToken[] = [
      fnToken,
      { kind: 'number', value: new Rational(operand), text: this.programmerTokenText(operand), commandIndex: -1 },
      { kind: 'rparen', commandIndex: CMD.not },
    ]
    this.tokens = this.tokens.length > 0 && !this.input ? [...this.tokens, ...group] : group
    this.accumulator = new Rational(this.signedProgrammerValue(~this.maskValue(operand)))
    this.input = ''
    this.updateBinaryDigits()
  }

  evaluateProgrammerBinary(left: bigint, right: bigint, op: string): bigint {
    const bits = BigInt(this.wordSize)
    const mask = (1n << bits) - 1n
    const shift = (value: bigint): number => Number(this.maskValue(value) % bits)
    let result: bigint
    switch (op) {
      case '+':
        result = left + right
        break
      case '-':
        result = left - right
        break
      case '×':
        result = left * right
        break
      case '÷':
        if (right === 0n) throw new RangeError('Division by zero')
        result = left / right
        break
      case 'Mod':
        result = right === 0n ? left : left % right
        break
      case 'AND':
        result = left & right
        break
      case 'OR':
        result = left | right
        break
      case 'XOR':
        result = left ^ right
        break
      case 'NAND':
        result = ~(left & right)
        break
      case 'NOR':
        result = ~(left | right)
        break
      case 'Lsh':
        result = left << BigInt(shift(right))
        break
      case 'Rsh':
        result = left >> BigInt(shift(right))
        break
      case 'RoL':
      case 'RoR':
      case 'RoLC':
      case 'RoRC': {
        const amount = shift(right) % this.wordSize
        if (amount === 0) return this.maskValue(left)
        if (op === 'RoL') result = (left << BigInt(amount)) | (left >> BigInt(this.wordSize - amount))
        else if (op === 'RoR') result = (left >> BigInt(amount)) | (left << BigInt(this.wordSize - amount))
        else result = left
        break
      }
      default:
        result = left
    }
    const masked = result & mask
    return this.signedProgrammerValue(masked)
  }

  rotateProgrammer(direction: 1 | -1, carry: boolean): void {
    const operand = this.programmerValue()
    const value = this.maskValue(operand)
    const bits = BigInt(this.wordSize)
    const mask = (1n << bits) - 1n
    const signBit = bits - 1n
    let rotated: bigint
    if (direction === 1) {
      const msb = (value >> signBit) & 1n
      rotated = (value << 1n) & mask
      rotated |= carry ? BigInt(this.carryBit) : msb
      if (carry) this.carryBit = Number(msb)
    } else {
      const lsb = value & 1n
      rotated = value >> 1n
      rotated |= carry ? BigInt(this.carryBit) << signBit : lsb << signBit
      if (carry) this.carryBit = Number(lsb)
    }
    const fnToken: SciToken = { kind: 'function', value: direction === 1 ? (carry ? 'rolc' : 'rol') : (carry ? 'rorc' : 'ror'), commandIndex: direction === 1 ? CMD.rotateLeft : CMD.rotateRight }
    const numberToken: SciToken = { kind: 'number', value: new Rational(operand), text: this.programmerTokenText(operand), commandIndex: -1 }
    const group: SciToken[] = this.input || this.tokens.length === 0
      ? [fnToken, numberToken, { kind: 'rparen', commandIndex: fnToken.commandIndex }]
      : [fnToken, ...this.tokens, { kind: 'rparen', commandIndex: fnToken.commandIndex }]
    this.tokens = group
    this.accumulator = new Rational(this.signedProgrammerValue(rotated))
    this.input = ''
    this.justEvaluated = true
    this.displayEquals = true
    this.lastDisplayTokens = this.renderExpressionTokens(this.tokens, true)
    this.updateBinaryDigits()
  }

  setRadix(radix: Radix): void {
    if (this.radix === radix) return
    const value = this.maskValue(this.programmerValue())
    this.radix = radix
    this.input = ''
    this.accumulator = new Rational(this.signedProgrammerValue(value))
    this.updateBinaryDigits()
  }

  setWordSize(wordSize: WordSize): void {
    const value = this.maskValue(this.programmerValue())
    this.wordSize = wordSize
    this.accumulator = new Rational(this.signedProgrammerValue(this.maskValue(value)))
    this.input = ''
    this.updateBinaryDigits()
  }

  toggleBit(bit: number): void {
    if (bit < 0 || bit >= this.wordSize) return
    const value = this.maskValue(this.programmerValue()) ^ (1n << BigInt(bit))
    this.accumulator = new Rational(this.signedProgrammerValue(value))
    this.input = ''
    this.tokens = []
    this.lastDisplayTokens = []
    this.updateBinaryDigits()
  }
}
