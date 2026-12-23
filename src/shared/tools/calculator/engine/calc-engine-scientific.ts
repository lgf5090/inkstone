/** Scientific calculator expression parsing and evaluation methods. */
import { CMD } from '../contract'
import { acosValue, acoshValue, asinValue, asinhValue, atanValue, atanhValue, cosValue, coshValue, cbrtValue, dmsValue, expValue, factorialValue, lnValue, log10Value, logBaseValue, MAX_RESULT_DIGITS, powerValue, rootValue, secValue, cscValue, cotValue, sinValue, sinhValue, sqrtValue, tanValue, tanhValue } from './bigmath'
import { Rational } from './rational'
import { opText, scientificNumberText } from './calc-engine-support'
import type { AstNode, SciToken } from './calc-engine-support'
import { CalculatorEngineStandard } from './calc-engine-standard'
export abstract class CalculatorEngineScientific extends CalculatorEngineStandard {

  pushScientificOperator(command: number): void {
    const op = opText(command)
    if (!op) return
    if (this.input) this.commitInputToken()
    if (this.tokens.length === 0 && this.justEvaluated) {
      this.tokens.push({ kind: 'number', value: this.value, text: scientificNumberText(this.value), commandIndex: -1 })
    }
    const last = this.tokens[this.tokens.length - 1]
    if (last && last.kind === 'operator') {
      last.value = op
      last.commandIndex = command
      return
    }
    if (this.tokens.length === 0) return
    this.tokens.push({ kind: 'operator', value: op, commandIndex: command })
    this.justEvaluated = false
  }

  pushPercent(): void {
    if (!this.input) return
    let operand: Rational
    try {
      operand = Rational.fromDecimalString(this.input)
    } catch {
      this.errorKey = 'invalid_input'
      this.input = ''
      return
    }
    const left = this.lastNumberValue() ?? this.value
    const percentValue = this.pendingOperator === '+' || this.pendingOperator === '-'
      ? left.multiply(operand).divide(Rational.fromInt(100))
      : operand.divide(Rational.fromInt(100))
    this.tokens.push({ kind: 'number', value: percentValue, text: this.expressionNumberText(percentValue), commandIndex: -1 })
    this.value = percentValue
    this.input = ''
  }

  lastNumberValue(): Rational | null {
    for (let index = this.tokens.length - 1; index >= 0; index--) {
      const token = this.tokens[index]
      if (token.kind === 'number') return token.value
      if (token.kind === 'operator') return null
    }
    return null
  }

  commitInputToken(): void {
    if (!this.input) return
    let value: Rational
    try {
      value = Rational.fromDecimalString(this.input)
    } catch {
      this.errorKey = 'invalid_input'
      this.input = ''
      return
    }
    this.tokens.push({ kind: 'number', value, text: this.expressionNumberText(value), commandIndex: -1 })
    this.input = ''
  }

  scientificEquals(): void {
    this.displayEquals = false
    if (this.input) this.commitInputToken()
    if (this.tokens.length === 0) {
      if (this.lastOperator && this.lastOperand) {
        const computed = this.evaluateBinary(this.value, this.lastOperand, this.lastOperator)
        if (computed !== null) {
          this.value = computed
          this.justEvaluated = true
          this.recordHistory(computed)
        }
      }
      return
    }
    const parsed = this.parseTokens(this.tokens)
    if (!parsed) return
    let result: Rational
    try {
      result = this.evaluateAst(parsed)
    } catch (error) {
      this.failFromError(error)
      return
    }
    const expression = this.expressionText(this.tokens, true)
    this.value = result
    this.lastDisplayTokens = this.renderExpressionTokens(this.tokens, true)
    this.tokens = []
    this.input = ''
    this.parenCount = 0
    this.justEvaluated = true
    this.lastOperator = null
    this.lastOperand = null
    this.recordHistory(result, expression)
  }

  applyUnary(command: number, scientific: boolean): void {
    const fn = this.unaryName(command)
    if (!fn) {
      if (command === CMD.fe) this.fToE = !this.fToE
      return
    }
    if (scientific) {
      this.applyScientificUnary(fn, command)
      return
    }
    this.applyStandardUnary(fn, command)
  }

  applyScientificUnary(fn: string, command: number): void {
    const fnToken: SciToken = { kind: 'function', value: fn, commandIndex: command }
    let operand: Rational | null = null
    let tokens: SciToken[]
    if (this.input) {
      try {
        operand = Rational.fromDecimalString(this.input)
      } catch {
        this.errorKey = 'invalid_input'
        this.input = ''
        return
      }
      const group: SciToken[] = [fnToken, { kind: 'number', value: operand, text: this.expressionNumberText(operand), commandIndex: -1 }, { kind: 'rparen', commandIndex: command }]
      tokens = this.tokens.length > 0 ? [...this.tokens, ...group] : group
      this.input = ''
    } else if (this.tokens.length === 0) {
      operand = this.value
      tokens = [fnToken, { kind: 'number', value: operand, text: this.expressionNumberText(operand), commandIndex: -1 }, { kind: 'rparen', commandIndex: command }]
    } else {
      const last = this.tokens[this.tokens.length - 1]
      const start = last.kind === 'operator' ? this.tokens.length : this.lastOperandStart()
      const group = this.tokens.slice(start)
      operand = this.evaluateTokenGroup(group) ?? this.value
      tokens = [...this.tokens.slice(0, start), fnToken, ...group, { kind: 'rparen', commandIndex: command }]
    }
    try {
      const result = this.evaluateUnary(operand, fn)
      this.value = result
      this.tokens = tokens
      this.justEvaluated = true
    } catch (error) {
      this.failFromError(error)
    }
  }

  lastOperandStart(): number {
    let depth = 0
    for (let index = this.tokens.length - 1; index >= 0; index--) {
      const token = this.tokens[index]
      if (token.kind === 'rparen') depth++
      else if (token.kind === 'lparen') {
        depth--
        if (depth === 0) return index
      } else if (token.kind === 'function' && depth === 1) return index
      else if (token.kind === 'operator' && depth === 0) return index + 1
    }
    return 0
  }

  evaluateTokenGroup(group: SciToken[]): Rational | null {
    try {
      const parsed = this.parseTokens(group)
      return parsed ? this.evaluateAst(parsed) : null
    } catch {
      this.failFromError(new Error('Invalid input'))
      return null
    }
  }

  evaluateUnary(value: Rational, name: string): Rational {
    return this.guardResult(this.evaluateUnaryValue(value, name))
  }

  guardResult(value: Rational): Rational {
    if (value.n.toString().length > MAX_RESULT_DIGITS || value.d.toString().length > MAX_RESULT_DIGITS) throw new RangeError('Result too large')
    return value
  }

  evaluateUnaryValue(value: Rational, name: string): Rational {
    switch (name) {
      case 'sin':
        return sinValue(value, this.angleMode)
      case 'cos':
        return cosValue(value, this.angleMode)
      case 'tan':
        return tanValue(value, this.angleMode)
      case 'sec':
        return secValue(value, this.angleMode)
      case 'csc':
        return cscValue(value, this.angleMode)
      case 'cot':
        return cotValue(value, this.angleMode)
      case 'asin':
        return asinValue(value, this.angleMode)
      case 'acos':
        return acosValue(value, this.angleMode)
      case 'atan':
        return atanValue(value, this.angleMode)
      case 'asec':
        return acosValue(value.inverse(), this.angleMode)
      case 'acsc':
        return asinValue(value.inverse(), this.angleMode)
      case 'acot':
        return atanValue(value.inverse(), this.angleMode)
      case 'sinh':
        return sinhValue(value)
      case 'cosh':
        return coshValue(value)
      case 'tanh':
        return tanhValue(value)
      case 'sech':
        return coshValue(value).inverse()
      case 'csch':
        return sinhValue(value).inverse()
      case 'coth':
        return tanhValue(value).inverse()
      case 'asinh':
        return asinhValue(value)
      case 'acosh':
        return acoshValue(value)
      case 'atanh':
        return atanhValue(value)
      case 'asech':
        return acoshValue(value.inverse())
      case 'acsch':
        return asinhValue(value.inverse())
      case 'acoth':
        return atanhValue(value.inverse())
      case 'ln':
        return lnValue(value)
      case 'log':
        return log10Value(value)
      case 'sqrt':
        return sqrtValue(value)
      case 'square':
        return value.multiply(value)
      case 'cube':
        return value.multiply(value).multiply(value)
      case 'cbrt':
        return cbrtValue(value)
      case 'reciprocal':
        return value.inverse()
      case 'fact':
        return factorialValue(value)
      case 'dms':
        return dmsValue(value)
      case 'tenPower':
        return powerValue(Rational.fromInt(10), value)
      case 'twoPower':
        return powerValue(Rational.fromInt(2), value)
      case 'exp':
        return expValue(value)
      case 'abs':
        return value.abs()
      case 'floor':
        return value.floor()
      case 'ceil':
        return value.ceil()
      default:
        throw new RangeError('Unknown function')
    }
  }

  evaluateBinary(left: Rational, right: Rational, op: string): Rational | null {
    try {
      return this.guardResult(this.evaluateBinaryValue(left, right, op))
    } catch (error) {
      this.failFromError(error)
      return null
    }
  }

  evaluateBinaryValue(left: Rational, right: Rational, op: string): Rational {
    switch (op) {
        case '+':
          return left.add(right)
        case '-':
          return left.subtract(right)
        case '×':
          return left.multiply(right)
        case '÷':
          if (right.isZero()) throw new RangeError(left.isZero() ? 'Result is undefined' : 'Cannot divide by zero')
          return left.divide(right)
        case 'Mod':
          return right.isZero() ? left : left.modulo(right)
        case '^':
          return powerValue(left, right)
        case 'yroot':
          return rootValue(left, right)
      case 'LogBaseY':
        return logBaseValue(right, left)
      default:
        throw new RangeError('Unknown operator')
    }
  }

  failFromError(error: unknown): void {
    const message = error instanceof Error ? error.message : ''
    if (/undefined/i.test(message)) this.errorKey = 'undefined'
    else if (/divide|zero/i.test(message)) this.errorKey = 'divide_by_zero'
    else if (/overflow|too large/i.test(message)) this.errorKey = 'overflow'
    else this.errorKey = 'invalid_input'
  }

  parseTokens(tokens: SciToken[]): AstNode | null {
    let index = 0
    const peek = (): SciToken | undefined => tokens[index]
    const consume = (): SciToken | undefined => tokens[index++]
    const parseExpression = (): AstNode => parseAddSub()
    const parseAddSub = (): AstNode => {
      let node = parseMulDiv()
      while (true) {
        const token = peek()
        if (!token || token.kind !== 'operator' || (token.value !== '+' && token.value !== '-')) break
        consume()
        node = { kind: 'binary', op: token.value, left: node, right: parseMulDiv() }
      }
      return node
    }
    const parseMulDiv = (): AstNode => {
      let node = parsePower()
      while (true) {
        const token = peek()
        if (!token || token.kind !== 'operator' || !['×', '÷', 'Mod'].includes(token.value)) break
        consume()
        node = { kind: 'binary', op: token.value, left: node, right: parsePower() }
      }
      return node
    }
    const parsePower = (): AstNode => {
      let node = parseUnary()
      while (true) {
        const token = peek()
        if (!token || token.kind !== 'operator' || (token.value !== '^' && token.value !== 'yroot' && token.value !== 'LogBaseY')) return node
        consume()
        node = { kind: 'binary', op: token.value, left: node, right: parseUnary() }
      }
    }
    const parseUnary = (): AstNode => {
      const token = peek()
      if (token && token.kind === 'operator' && token.value === '-') {
        consume()
        return { kind: 'unary', op: '-', value: parseUnary() }
      }
      return parsePrimary()
    }
    const parsePrimary = (): AstNode => {
      const token = consume()
      if (!token) throw new Error('Invalid input')
      if (token.kind === 'number') {
        return { kind: 'number', value: token.value }
      }
      if (token.kind === 'lparen') {
        const node = parseExpression()
        const close = consume()
        if (!close || close.kind !== 'rparen') throw new Error('Invalid input')
        return node
      }
      if (token.kind === 'function') {
        const arg = parsePrimary()
        const close = consume()
        if (!close || close.kind !== 'rparen') throw new Error('Invalid input')
        return { kind: 'call', name: token.value, arg }
      }
      throw new Error('Invalid input')
    }
    try {
      const node = parseExpression()
      if (index !== tokens.length) throw new Error('Invalid input')
      return node
    } catch (error) {
      this.failFromError(error)
      return null
    }
  }

  evaluateAst(node: AstNode): Rational {
    switch (node.kind) {
      case 'number':
        return node.value
      case 'unary':
        return this.evaluateAst(node.value).negate()
      case 'call':
        return this.evaluateUnary(this.evaluateAst(node.arg), node.name)
      case 'binary':
        return this.evaluateBinaryUnchecked(this.evaluateAst(node.left), this.evaluateAst(node.right), node.op)
    }
  }

  evaluateBinaryUnchecked(left: Rational, right: Rational, op: string): Rational {
    return this.guardResult(this.evaluateBinaryUncheckedValue(left, right, op))
  }

  evaluateBinaryUncheckedValue(left: Rational, right: Rational, op: string): Rational {
    switch (op) {
      case '+':
        return left.add(right)
      case '-':
        return left.subtract(right)
      case '×':
        return left.multiply(right)
      case '÷':
        if (right.isZero()) throw new RangeError(left.isZero() ? 'Result is undefined' : 'Cannot divide by zero')
        return left.divide(right)
      case 'Mod':
        return right.isZero() ? left : left.modulo(right)
      case '^':
        return powerValue(left, right)
      case 'yroot':
        return rootValue(left, right)
      case 'LogBaseY':
        return logBaseValue(right, left)
      default:
        throw new RangeError('Unknown operator')
    }
  }
}
