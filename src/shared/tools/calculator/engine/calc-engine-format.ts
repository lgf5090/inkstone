/** Calculator display text and state formatting methods. */
import { CMD } from '../contract'
import type { CalculatorMode } from '../contract'
import type { CalculatorDisplayState, ExpressionToken } from '../types'
import { Rational } from './rational'
import { groupProgrammerDigits } from './calc-engine-support'
import type { SciToken } from './calc-engine-support'
import { CalculatorEngineBase } from './calc-engine-base'
export abstract class CalculatorEngineFormat extends CalculatorEngineBase {

  emitInitialHistory(): void {
    this.lastDisplayTokens = []
  }

  setMode(mode: CalculatorMode): void {
    if (this.mode === mode) return
    this.mode = mode
    this.resetExpression()
    this.errorKey = null
    if (mode === 'programmer') {
      this.radix = 10
      this.wordSize = 64
      this.bitFlip = false
      this.updateBinaryDigits()
    }
  }

  getMode(): CalculatorMode {
    return this.mode
  }

  getState(): CalculatorDisplayState {
    const primary = this.primaryText()
    return {
      primary,
      isError: this.errorKey !== null,
      isBinaryOperatorPending: this.pendingOperator !== null,
      expressionTokens: this.expressionTokens(),
      parenthesisCount: this.parenCount,
      memory: this.memory.map((entry) => this.formatMemory(Rational.fromRationalValue(entry.value))),
      history: this.history.slice(),
      mode: this.mode,
      radix: this.radix,
      wordSize: this.wordSize,
      programmer: this.programmerDisplays(),
      bitFlip: this.bitFlip,
      binaryDigits: this.binaryDigits.slice(),
      isFToEEnabled: this.fToE,
      angleMode: this.angleMode,
      shift: this.shift,
      hyp: this.hyp,
    }
  }

  primaryText(): string {
    if (this.errorKey) return this.errorKey
    if (this.mode === 'programmer') return this.programmerPrimary()
    if (this.input) {
      if (this.fToE) {
        try {
          return this.formatValue(Rational.fromDecimalString(this.input))
        } catch {
          return this.formatInput(this.input)
        }
      }
      return this.formatInput(this.input)
    }
    return this.formatValue(this.value)
  }

  formatInput(input: string): string {
    const [whole, fraction] = input.split('.')
    const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    return fraction === undefined ? grouped : `${grouped}.${fraction}`
  }

  formatValue(value: Rational): string {
    return value.toDecimalString({
      maxSignificant: this.mode === 'standard' ? 16 : 32,
      forceScientific: this.fToE,
      group: true,
      groupSeparator: ',',
      decimalSeparator: '.',
    })
  }

  formatMemory(value: Rational): string {
    return value.toDecimalString({
      maxSignificant: this.mode === 'standard' ? 16 : 32,
      group: true,
      groupSeparator: ',',
      decimalSeparator: '.',
    })
  }

  expressionTokens(): ExpressionToken[] {
    if (this.tokens.length === 0) return this.lastDisplayTokens
    return this.renderExpressionTokens(this.tokens, this.displayEquals)
  }

  expressionNumberText(value: Rational): string {
    return value.toDecimalString({
      maxSignificant: this.mode === 'standard' ? 16 : 32,
      forceScientific: this.fToE,
      group: false,
      decimalSeparator: '.',
    })
  }

  functionLabel(name: string): string {
    const angle = this.angleMode === 'rad' ? 'ᵣ' : this.angleMode === 'grad' ? '₉' : '₀'
    const angleName = this.angleMode === 'rad' ? 'Rad' : this.angleMode === 'grad' ? 'Grad' : 'Deg'
    const inverseAngle = '⁻¹'
    switch (name) {
      case 'sin': return `sin${angle}(`
      case 'cos': return `cos${angle}(`
      case 'tan': return `tan${angle}(`
      case 'asin': return `sin${angle}${inverseAngle}(`
      case 'acos': return `cos${angle}${inverseAngle}(`
      case 'atan': return `tan${angle}${inverseAngle}(`
      case 'sec': return `Sec${angleName}(`
      case 'csc': return `Csc${angleName}(`
      case 'cot': return `Cot${angleName}(`
      case 'asec': return `InverseSec${angleName}(`
      case 'acsc': return `InverseCsc${angleName}(`
      case 'acot': return `InverseCot${angleName}(`
      case 'sinh': return 'sinh('
      case 'cosh': return 'cosh('
      case 'tanh': return 'tanh('
      case 'asinh': return 'sinh⁻¹('
      case 'acosh': return 'cosh⁻¹('
      case 'atanh': return 'tanh⁻¹('
      case 'sech': return 'Sech('
      case 'csch': return 'Csch('
      case 'coth': return 'Coth('
      case 'asech': return 'InverseSech('
      case 'acsch': return 'InverseCsch('
      case 'acoth': return 'InverseCoth('
      case 'not': return 'NOT('
      case 'rol':
      case 'rolc': return 'RoL('
      case 'ror':
      case 'rorc': return 'RoR('
      case 'ln': return 'ln('
      case 'log': return 'log('
      case 'sqrt': return '√('
      case 'square': return 'sqr('
      case 'cube': return 'cube('
      case 'cbrt': return 'CubeRoot('
      case 'reciprocal': return '1/('
      case 'fact': return 'fact('
      case 'dms': return 'dms('
      case 'degrees': return 'degrees('
      case 'tenPower': return '10^('
      case 'twoPower': return 'TwoPowX('
      case 'exp': return 'e^('
      case 'abs': return 'Abs('
      case 'floor': return 'Floor('
      case 'ceil': return 'Ceil('
      default: return `${name}(`
    }
  }

  renderExpressionTokens(tokens: SciToken[], withEquals: boolean): ExpressionToken[] {
    const result: ExpressionToken[] = []
    for (const token of tokens) {
      switch (token.kind) {
        case 'number':
          result.push({ text: token.text, commandIndex: token.commandIndex, type: 'operand', editable: true })
          break
        case 'operator':
          result.push({ text: ' ', commandIndex: -1, type: 'separator', editable: false })
          result.push({ text: token.value, commandIndex: token.commandIndex, type: 'operator', editable: false })
          result.push({ text: ' ', commandIndex: -1, type: 'separator', editable: false })
          break
        case 'lparen':
        case 'rparen':
          result.push({ text: token.kind === 'lparen' ? '(' : ')', commandIndex: token.commandIndex, type: 'separator', editable: false })
          break
        case 'function':
          result.push({ text: this.functionLabel(token.value), commandIndex: token.commandIndex, type: 'operator', editable: false })
          break
      }
    }
    if (withEquals && result.length > 0) {
      result.push({ text: '=', commandIndex: -1, type: 'operator', editable: false })
    }
    return result
  }

  expressionText(tokens: SciToken[], withEquals: boolean): string {
    return this.renderExpressionTokens(tokens, withEquals).map((token) => token.text).join(' ')
  }

  programmerPrimary(): string {
    const value = this.programmerValue()
    if (this.radix === 10) return this.formatValue(new Rational(this.signedProgrammerValue(this.maskValue(value))))
    return groupProgrammerDigits(this.maskValue(value).toString(this.radix).toUpperCase(), this.radix)
  }

  programmerDisplays(): { hex: string; dec: string; oct: string; bin: string } {
    const value = this.maskValue(this.programmerValue())
    const signed = this.signedProgrammerValue(value)
    return {
      hex: groupProgrammerDigits(value.toString(16).toUpperCase(), 16),
      dec: signed.toString(),
      oct: groupProgrammerDigits(value.toString(8), 8),
      bin: groupProgrammerDigits(value.toString(2), 2),
    }
  }

  programmerValue(): bigint {
    if (this.input) {
      try {
        return this.parseProgrammerInput(this.input)
      } catch {
        return 0n
      }
    }
    return this.accumulator.n / this.accumulator.d
  }

  parseProgrammerInput(input: string): bigint {
    if (!input) return 0n
    const negative = input.startsWith('-')
    const digits = negative ? input.slice(1) : input
    let value = 0n
    const base = BigInt(this.radix)
    for (const char of digits) {
      const digit = parseInt(char, this.radix)
      if (!Number.isInteger(digit) || digit < 0 || digit >= this.radix) throw new RangeError('Invalid digit')
      value = value * base + BigInt(digit)
    }
    return negative ? -value : value
  }

  maskValue(value: bigint): bigint {
    const bits = BigInt(this.wordSize)
    const mask = (1n << bits) - 1n
    return value & mask
  }

  signedProgrammerValue(masked: bigint): bigint {
    const bits = BigInt(this.wordSize)
    const signBit = 1n << (bits - 1n)
    return (masked & signBit) !== 0n ? masked - (1n << bits) : masked
  }

  updateBinaryDigits(): void {
    const masked = this.maskValue(this.programmerValue())
    const bits = this.wordSize
    this.binaryDigits = new Array(64).fill(false)
    for (let index = 0; index < bits; index++) {
      this.binaryDigits[index] = ((masked >> BigInt(index)) & 1n) === 1n
    }
  }

  maxProgrammerDigits(): number {
    return Math.max(1, Math.floor(this.wordSize / Math.log2(this.radix)))
  }

  unaryName(command: number): string | null {
    switch (command) {
      case CMD.sin:
        return 'sin'
      case CMD.cos:
        return 'cos'
      case CMD.tan:
        return 'tan'
      case CMD.sec:
        return 'sec'
      case CMD.csc:
        return 'csc'
      case CMD.cot:
        return 'cot'
      case CMD.asin:
        return 'asin'
      case CMD.acos:
        return 'acos'
      case CMD.atan:
        return 'atan'
      case CMD.asec:
        return 'asec'
      case CMD.acsc:
        return 'acsc'
      case CMD.acot:
        return 'acot'
      case CMD.sinh:
        return 'sinh'
      case CMD.cosh:
        return 'cosh'
      case CMD.tanh:
        return 'tanh'
      case CMD.sech:
        return 'sech'
      case CMD.csch:
        return 'csch'
      case CMD.coth:
        return 'coth'
      case CMD.asinh:
        return 'asinh'
      case CMD.acosh:
        return 'acosh'
      case CMD.atanh:
        return 'atanh'
      case CMD.asech:
        return 'asech'
      case CMD.acsch:
        return 'acsch'
      case CMD.acoth:
        return 'acoth'
      case CMD.ln:
        return 'ln'
      case CMD.log:
        return 'log'
      case CMD.sqrt:
        return 'sqrt'
      case CMD.square:
        return 'square'
      case CMD.cube:
        return 'cube'
      case CMD.cubeRoot:
        return 'cbrt'
      case CMD.reciprocal:
        return 'reciprocal'
      case CMD.factorial:
        return 'fact'
      case CMD.dms:
        return 'dms'
      case CMD.tenPower:
        return 'tenPower'
      case CMD.twoPower:
        return 'twoPower'
      case CMD.powE:
        return 'exp'
      case CMD.abs:
        return 'abs'
      case CMD.floor:
        return 'floor'
      case CMD.ceil:
        return 'ceil'
      default:
        return null
    }
  }
}
