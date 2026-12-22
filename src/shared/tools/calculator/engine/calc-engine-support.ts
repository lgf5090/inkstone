/** Calculator engine shared types and formatting helpers. */
import { CMD } from '../contract'
import type { Radix } from '../contract'
import { Rational } from './rational'

export type SciToken =
  | { kind: 'number'; value: Rational; text: string; commandIndex: number }
  | { kind: 'operator'; value: string; commandIndex: number }
  | { kind: 'lparen'; commandIndex: number }
  | { kind: 'rparen'; commandIndex: number }
  | { kind: 'function'; value: string; commandIndex: number }

export type AstNode =
  | { kind: 'number'; value: Rational }
  | { kind: 'unary'; op: string; value: AstNode }
  | { kind: 'binary'; op: string; left: AstNode; right: AstNode }
  | { kind: 'call'; name: string; arg: AstNode }

export type EngineErrorKey =
  | 'divide_by_zero'
  | 'overflow'
  | 'undefined'
  | 'invalid_input'
  | 'max_digits'

export const OP_TEXT: Record<number, string> = {
  [CMD.add]: '+',
  [CMD.subtract]: '-',
  [CMD.multiply]: '×',
  [CMD.divide]: '÷',
  [CMD.mod]: 'Mod',
  [CMD.power]: '^',
  [CMD.root]: 'yroot',
  [CMD.and]: 'AND',
  [CMD.or]: 'OR',
  [CMD.xor]: 'XOR',
  [CMD.nand]: 'NAND',
  [CMD.nor]: 'NOR',
  [CMD.leftShift]: 'Lsh',
  [CMD.rightShift]: 'Rsh',
  [CMD.leftShiftLogical]: 'Lsh',
  [CMD.rotateLeft]: 'RoL',
  [CMD.rotateRight]: 'RoR',
  [CMD.rotateLeftCarry]: 'RoLC',
  [CMD.rotateRightCarry]: 'RoRC',
  [CMD.logBaseY]: 'LogBaseY',
}

export function isDigitCommand(command: number): boolean {
  return command >= CMD.digit0 && command <= CMD.digit9
}

export function digitFromCommand(command: number): string {
  return String(command - CMD.digit0)
}

export function hexDigitFromCommand(command: number): string {
  return String.fromCharCode(65 + command - CMD.a)
}

export function opText(command: number): string | null {
  return OP_TEXT[command] ?? null
}

export function scientificNumberText(value: Rational): string {
  return value.toDecimalString({ maxSignificant: 32 })
}

export function groupProgrammerDigits(text: string, radix: Radix): string {
  if (radix === 10 || !text) return text
  const size = radix === 16 || radix === 2 ? 4 : 3
  const negative = text.startsWith('-')
  const digits = negative ? text.slice(1) : text
  let grouped = ''
  for (let index = 0; index < digits.length; index++) {
    if (index > 0 && (digits.length - index) % size === 0) grouped += ' '
    grouped += digits[index]
  }
  return `${negative ? '-' : ''}${grouped}`
}

