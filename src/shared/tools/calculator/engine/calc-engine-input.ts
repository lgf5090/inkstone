/** Calculator command input, mode dispatch, and reset methods. */
import { CMD } from '../contract'
import type { CalculatorCommand } from '../contract'
import { FIXED_E, FIXED_PI, fixedToRational } from './bigmath'
import { Rational } from './rational'
import { digitFromCommand, hexDigitFromCommand, isDigitCommand } from './calc-engine-support'
import { CalculatorEngineFormat } from './calc-engine-format'
export abstract class CalculatorEngineInput extends CalculatorEngineFormat {

  send(command: CalculatorCommand): void {
    if (this.errorKey) {
      if (command !== CMD.clear && command !== CMD.clearEntry) return
      this.commandLog.push(command)
      if (command === CMD.clear) this.resetAll()
      else this.resetExpression()
      this.errorKey = null
      return
    }
    this.commandLog.push(command)
    if (command !== CMD.equals) this.displayEquals = false
    if (this.mode === 'programmer') {
      this.sendProgrammer(command)
      return
    }
    if (this.mode === 'standard') {
      this.sendStandard(command)
      return
    }
    this.sendScientific(command)
  }

  sendStandard(command: CalculatorCommand): void {
    if (isDigitCommand(command)) {
      this.typeDigits(digitFromCommand(command))
      return
    }
    switch (command) {
      case CMD.decimal:
        this.typeDecimal()
        return
      case CMD.sign:
        this.toggleSign()
        return
      case CMD.back:
        this.backspace()
        return
      case CMD.clearEntry:
        this.input = ''
        this.value = Rational.zero()
        return
      case CMD.clear:
        this.resetAll()
        return
      case CMD.add:
      case CMD.subtract:
      case CMD.multiply:
      case CMD.divide:
      case CMD.mod:
      case CMD.power:
      case CMD.root:
      case CMD.logBaseY:
        this.applyStandardBinary(command)
        return
      case CMD.equals:
        this.standardEquals()
        return
      case CMD.percent:
        this.applyStandardPercent()
        return
      case CMD.fe:
        this.fToE = !this.fToE
        return
      case CMD.pi:
        this.setImmediateValue(fixedToRational(FIXED_PI))
        return
      case CMD.euler:
        this.setImmediateValue(fixedToRational(FIXED_E))
        return
      default:
        this.applyUnary(command, false)
    }
  }

  sendScientific(command: CalculatorCommand): void {
    if (isDigitCommand(command)) {
      this.typeDigits(digitFromCommand(command))
      return
    }
    switch (command) {
      case CMD.decimal:
        this.typeDecimal()
        return
      case CMD.sign:
        this.toggleSign()
        return
      case CMD.back:
        this.backspace()
        return
      case CMD.clearEntry:
        this.input = ''
        return
      case CMD.clear:
        this.resetAll()
        return
      case CMD.add:
      case CMD.subtract:
      case CMD.multiply:
      case CMD.divide:
      case CMD.mod:
      case CMD.power:
      case CMD.root:
      case CMD.logBaseY:
        this.pushScientificOperator(command)
        return
      case CMD.equals:
        this.scientificEquals()
        return
      case CMD.percent:
        this.pushPercent()
        return
      case CMD.openParen:
        if (this.input) {
          this.commitInputToken()
        }
        this.tokens.push({ kind: 'lparen', commandIndex: command })
        this.parenCount += 1
        return
      case CMD.closeParen:
        if (this.parenCount <= 0) return
        if (this.input) this.commitInputToken()
        this.tokens.push({ kind: 'rparen', commandIndex: command })
        this.parenCount -= 1
        return
      case CMD.fe:
        this.fToE = !this.fToE
        return
      case CMD.exp:
        if (this.input && !this.input.includes('e') && !this.input.includes('E')) this.input += 'e'
        return
      case CMD.deg:
        this.angleMode = 'deg'
        return
      case CMD.rad:
        this.angleMode = 'rad'
        return
      case CMD.grad:
        this.angleMode = 'grad'
        return
      case CMD.pi:
        this.insertConstant(fixedToRational(FIXED_PI))
        return
      case CMD.euler:
        this.insertConstant(fixedToRational(FIXED_E))
        return
      case CMD.rand:
        this.insertConstant(this.randomValue())
        return
      default:
        this.applyUnary(command, true)
    }
  }

  sendProgrammer(command: CalculatorCommand): void {
    if (isDigitCommand(command)) {
      this.typeDigits(digitFromCommand(command))
      return
    }
    if (command >= CMD.a && command <= CMD.f) {
      this.typeDigits(hexDigitFromCommand(command))
      return
    }
    if (command >= CMD.bitFlipStart && command <= CMD.bitFlipEnd) {
      this.toggleBit(command - CMD.bitFlipStart)
      return
    }
    switch (command) {
      case CMD.clear:
        this.resetAll()
        return
      case CMD.clearEntry:
        this.input = ''
        this.accumulator = Rational.zero()
        return
      case CMD.back:
        if (this.input) this.input = this.input.slice(0, -1)
        else this.accumulator = Rational.zero()
        return
      case CMD.sign:
        this.toggleProgrammerSign()
        return
      case CMD.equals:
        this.programmerEquals()
        return
      case CMD.rotateLeft:
        this.rotateProgrammer(1, false)
        return
      case CMD.rotateRight:
        this.rotateProgrammer(-1, false)
        return
      case CMD.rotateLeftCarry:
        this.rotateProgrammer(1, true)
        return
      case CMD.rotateRightCarry:
        this.rotateProgrammer(-1, true)
        return
      case CMD.add:
      case CMD.subtract:
      case CMD.multiply:
      case CMD.divide:
      case CMD.mod:
      case CMD.and:
      case CMD.or:
      case CMD.xor:
      case CMD.nand:
      case CMD.nor:
      case CMD.leftShift:
      case CMD.rightShift:
      case CMD.leftShiftLogical:
        this.applyProgrammerBinary(command)
        return
      case CMD.not:
        this.applyProgrammerNot()
        return
      case CMD.hex:
        this.setRadix(16)
        return
      case CMD.dec:
        this.setRadix(10)
        return
      case CMD.oct:
        this.setRadix(8)
        return
      case CMD.bin:
        this.setRadix(2)
        return
      case CMD.qword:
        this.setWordSize(64)
        return
      case CMD.dword:
        this.setWordSize(32)
        return
      case CMD.word:
        this.setWordSize(16)
        return
      case CMD.byte:
        this.setWordSize(8)
        return
      default:
        return
    }
  }

  typeDigits(digit: string): void {
    if (this.justEvaluated) this.resetExpression()
    if (this.mode === 'programmer') {
      const value = Number.parseInt(digit, this.radix)
      if (!Number.isInteger(value) || value >= this.radix) return
      if (this.radix === 10) {
        const base = this.input === '0' ? '' : this.input === '-0' ? '-' : this.input
        const candidate = `${base}${digit}`
        const numeric = BigInt(candidate || '0')
        const magnitude = numeric < 0n ? -numeric : numeric
        const limit = numeric < 0n ? 1n << BigInt(this.wordSize - 1) : (1n << BigInt(this.wordSize - 1)) - 1n
        if (magnitude > limit) return
      } else {
        const maxDigits = this.maxProgrammerDigits()
        if (this.input.replace('-', '').length >= maxDigits) return
      }
    } else {
      const maxDigits = this.mode === 'standard' ? 16 : 32
      if (this.input.replace('-', '').replace('.', '').length >= maxDigits) {
        return
      }
    }
    if (this.input === '0' && digit !== '') this.input = digit
    else if (this.input === '-0') this.input = `-${digit}`
    else this.input += digit
    this.errorKey = null
  }

  typeDecimal(): void {
    if (this.mode === 'programmer') return
    if (this.justEvaluated) this.resetExpression()
    if (this.input.includes('.')) return
    if (!this.input) this.input = '0.'
    else this.input += '.'
  }

  toggleSign(): void {
    if (this.mode === 'programmer') {
      this.toggleProgrammerSign()
      return
    }
    if (this.input) {
      this.input = this.input.startsWith('-') ? this.input.slice(1) : `-${this.input}`
    } else {
      this.value = this.value.negate()
    }
  }

  toggleProgrammerSign(): void {
    if (this.input) {
      const value = this.parseProgrammerInput(this.input)
      const negated = this.signedProgrammerValue(this.maskValue(-value))
      this.input = this.radix === 10 ? negated.toString() : this.maskValue(-value).toString(this.radix)
      const digits = this.input.replace('-', '')
      if (!digits) this.input = ''
      return
    }
    const value = this.programmerValue()
    const negated = this.maskValue(-value)
    this.accumulator = new Rational(this.signedProgrammerValue(negated))
    this.input = ''
    this.updateBinaryDigits()
  }

  backspace(): void {
    if (this.justEvaluated) {
      this.resetExpression()
    }
    if (this.input) {
      this.input = this.input.slice(0, -1)
      if (this.input === '-') this.input = ''
    } else if (this.mode === 'programmer') {
      this.accumulator = Rational.zero()
    } else {
      this.value = Rational.zero()
    }
  }

  resetExpression(): void {
    this.input = ''
    this.value = Rational.zero()
    this.tokens = []
    this.pendingOperator = null
    this.accumulator = Rational.zero()
    this.hasAccumulator = false
    this.lastOperator = null
    this.lastOperand = null
    this.justEvaluated = false
    this.parenCount = 0
    this.commandLog = []
    this.lastDisplayTokens = []
    this.displayEquals = false
  }

  resetAll(): void {
    this.resetExpression()
    this.errorKey = null
    this.carryBit = 0
    this.shift = false
    this.hyp = false
    if (this.mode === 'programmer') {
      this.accumulator = Rational.zero()
      this.updateBinaryDigits()
    }
  }

  setImmediateValue(value: Rational): void {
    this.input = ''
    this.value = value
    this.justEvaluated = true
  }
}
