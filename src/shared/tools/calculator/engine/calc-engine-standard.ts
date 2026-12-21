
import { Rational } from './rational'
import { opText } from './calc-engine-support'
import type { SciToken } from './calc-engine-support'
import { CalculatorEngineInput } from './calc-engine-input'
export abstract class CalculatorEngineStandard extends CalculatorEngineInput {

  applyStandardBinary(command: number): void {
    const op = opText(command)
    if (!op) return
    if (this.justEvaluated) {
      this.tokens = []
      this.justEvaluated = false
    }
    if (!this.input && this.pendingOperator) {
      const last = this.tokens[this.tokens.length - 1]
      if (last && last.kind === 'operator') {
        last.value = op
        last.commandIndex = command
      }
      this.pendingOperator = op
      this.lastOperator = op
      return
    }
    const operand = this.currentStandardOperand()
    if (operand === null) return
    const operandText = this.expressionNumberText(operand)
    if (this.tokens.length === 0 || this.tokens[this.tokens.length - 1]?.kind === 'operator') {
      this.tokens.push({ kind: 'number', value: operand, text: operandText, commandIndex: -1 })
    }
    if (this.pendingOperator && this.hasAccumulator) {
      const result = this.evaluateBinary(this.accumulator, operand, this.pendingOperator)
      if (result === null) return
      this.recordStandardHistory(result)
      this.accumulator = result
      this.tokens = [{ kind: 'number', value: result, text: this.expressionNumberText(result), commandIndex: -1 }]
    } else {
      this.accumulator = operand
      this.hasAccumulator = true
    }
    this.value = this.accumulator
    this.input = ''
    this.pendingOperator = op
    this.lastOperator = op
    this.lastOperand = operand
    this.tokens.push({ kind: 'operator', value: op, commandIndex: command })
  }

  currentStandardOperand(): Rational | null {
    if (this.input) {
      try {
        return Rational.fromDecimalString(this.input)
      } catch {
        this.errorKey = 'invalid_input'
        return null
      }
    }
    return this.value
  }

  standardEquals(): void {
    this.displayEquals = false
    const operand = this.currentStandardOperand()
    if (operand === null) return
    const hadInput = Boolean(this.input)
    if (this.input) {
      this.tokens.push({ kind: 'number', value: operand, text: this.expressionNumberText(operand), commandIndex: -1 })
    } else if (this.tokens.length === 0) {
      this.tokens.push({ kind: 'number', value: operand, text: this.expressionNumberText(operand), commandIndex: -1 })
    }
    let result = operand
    if (this.pendingOperator && this.hasAccumulator) {
      const computed = this.evaluateBinary(this.accumulator, operand, this.pendingOperator)
      if (computed === null) {
        if (hadInput) this.tokens.pop()
        return
      }
      result = computed
      this.lastOperator = this.pendingOperator
      this.lastOperand = operand
    } else if (!this.pendingOperator && this.lastOperator && this.lastOperand) {
      const computed = this.evaluateBinary(operand, this.lastOperand, this.lastOperator)
      if (computed === null) {
        if (hadInput) this.tokens.pop()
        return
      }
      result = computed
      this.tokens = [
        { kind: 'number', value: operand, text: this.expressionNumberText(operand), commandIndex: -1 },
        { kind: 'operator', value: this.lastOperator, commandIndex: -1 },
        { kind: 'number', value: this.lastOperand, text: this.expressionNumberText(this.lastOperand), commandIndex: -1 },
      ]
    }
    const expression = this.expressionText(this.tokens, true)
    const shouldRecord = !(this.justEvaluated && !this.pendingOperator && !this.lastOperator)
    this.value = result
    this.input = ''
    this.pendingOperator = null
    this.accumulator = result
    this.hasAccumulator = true
    this.justEvaluated = true
    this.displayEquals = true
    this.lastDisplayTokens = this.renderExpressionTokens(this.tokens, true)
    if (shouldRecord) this.recordHistory(result, expression)
  }

  applyStandardPercent(): void {
    const operand = this.currentStandardOperand()
    if (operand === null) return
    let percentValue: Rational
    if (this.pendingOperator === '+' || this.pendingOperator === '-') {
      percentValue = this.accumulator.multiply(operand).divide(Rational.fromInt(100))
    } else if (this.pendingOperator === '×' || this.pendingOperator === '÷') {
      percentValue = operand.divide(Rational.fromInt(100))
    } else {
      percentValue = Rational.zero()
    }
    this.tokens.push({ kind: 'number', value: percentValue, text: this.expressionNumberText(percentValue), commandIndex: -1 })
    this.value = percentValue
    this.input = ''
    this.justEvaluated = true
  }

  applyStandardUnary(fn: string, command: number): void {
    let operand: Rational
    if (this.input) {
      try {
        operand = Rational.fromDecimalString(this.input)
      } catch {
        this.errorKey = 'invalid_input'
        this.input = ''
        return
      }
    } else {
      operand = this.value
    }
    try {
      const result = this.evaluateUnary(operand, fn)
      const group: SciToken[] = this.input
        ? [
            { kind: 'function', value: fn, commandIndex: command },
            { kind: 'number', value: operand, text: this.expressionNumberText(operand), commandIndex: -1 },
            { kind: 'rparen', commandIndex: command },
          ]
        : this.tokens.length > 0
          ? [
              { kind: 'function', value: fn, commandIndex: command },
              ...this.tokens,
              { kind: 'rparen', commandIndex: command },
            ]
          : [
              { kind: 'function', value: fn, commandIndex: command },
              { kind: 'number', value: operand, text: this.expressionNumberText(operand), commandIndex: -1 },
              { kind: 'rparen', commandIndex: command },
            ]
      const expression = this.expressionText(group, true)
      this.recordHistory(result, expression)
      this.tokens = group
      this.lastDisplayTokens = this.renderExpressionTokens(group, true)
      this.value = result
      this.accumulator = result
      this.hasAccumulator = true
      this.input = ''
      this.justEvaluated = true
    } catch (error) {
      this.failFromError(error)
    }
  }

  recordStandardHistory(result: Rational): void {
    if (this.mode !== 'standard') return
    const expression = this.expressionText(this.tokens, true)
    if (!expression.trim()) return
    this.recordHistory(result, expression)
  }

  standardExpression(result: Rational): string {
    if (this.tokens.length === 0 && this.lastDisplayTokens.length > 0) {
      return `${this.lastDisplayTokens.map((token) => token.text).join(' ')} = ${this.formatValue(result)}`
    }
    return `${this.expressionTokens().map((token) => token.text).join(' ')} = ${this.formatValue(result)}`
  }

  insertConstant(value: Rational): void {
    if (this.input) this.commitInputToken()
    this.tokens = []
    this.value = value
    this.justEvaluated = true
  }

  randomValue(): Rational {
    this.randomSeed = (this.randomSeed + 1) % 1000000
    const value = Math.random()
    return Rational.fromDecimalString(value.toPrecision(16))
  }
}
