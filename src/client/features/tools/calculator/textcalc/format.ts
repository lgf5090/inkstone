import { calcT, type CalculatorMessageKey } from '../lib/calc-i18n'
import type { TextCalcError, TextCalcErrorCode, TextCalcEvaluation, TextCalcLineResult } from './engine'

const ERROR_KEYS: Record<TextCalcErrorCode, CalculatorMessageKey> = {
  syntax: 'tools.calculator.textcalc.error.syntax',
  undefined_symbol: 'tools.calculator.textcalc.error.undefined_symbol',
  undefined_function: 'tools.calculator.textcalc.error.undefined_function',
  cycle: 'tools.calculator.textcalc.error.cycle',
  unit_mismatch: 'tools.calculator.textcalc.error.unit_mismatch',
  result_too_large: 'tools.calculator.textcalc.error.result_too_large',
  evaluate: 'tools.calculator.textcalc.error.evaluate',
}

export function errorText(error: TextCalcError): string {
  const label = calcT(ERROR_KEYS[error.code])
  return error.detail ? `${label}: ${error.detail}` : label
}

export function lineText(line: TextCalcLineResult): string {
  if (line.error) return errorText(line.error)
  if (line.kind === 'comment') return calcT('tools.calculator.textcalc.comment')
  return line.value ?? ''
}

export function resultsText(evaluation: TextCalcEvaluation): string {
  return evaluation.lines
    .filter((line) => line.kind !== 'empty')
    .map((line) => {
      const text = lineText(line)
      return text ? `${line.index + 1}: ${text}` : ''
    })
    .filter(Boolean)
    .join('\n')
}