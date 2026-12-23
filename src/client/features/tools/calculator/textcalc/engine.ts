import {
  format,
  isBigNumber,
  isComplex,
  isMatrix,
  isUnit,
  cos,
  parse,
  sin,
  tan,
} from 'mathjs'
import type { AssignmentNode, FunctionAssignmentNode, MathNode, SymbolNode } from 'mathjs'

/** How much text one document may hold before the engine refuses to evaluate it. */
export const TEXTCALC_MAX_LINES = 500
export const TEXTCALC_MAX_CHARS = 20000

export type TextCalcAngleMode = 'deg' | 'rad'

export interface TextCalcSettings {
  angleMode: TextCalcAngleMode
  precision: number
  thousands: boolean
  bases: boolean
}

export const DEFAULT_TEXTCALC_SETTINGS: TextCalcSettings = {
  angleMode: 'rad',
  precision: 10,
  thousands: true,
  bases: true,
}

export type TextCalcLineKind = 'empty' | 'comment' | 'expression' | 'assignment' | 'function'

export type TextCalcErrorCode =
  | 'syntax'
  | 'undefined_symbol'
  | 'undefined_function'
  | 'cycle'
  | 'unit_mismatch'
  | 'result_too_large'
  | 'evaluate'

export interface TextCalcError {
  code: TextCalcErrorCode
  /** The raw identifier or mathjs message, shown after the localized label. */
  detail?: string
}

export interface TextCalcLineResult {
  /** Zero-based source line, so the gutter and the result rail share one index. */
  index: number
  source: string
  kind: TextCalcLineKind
  /** The formatted value for an expression or an assignment. */
  value?: string
  /** Extra base/unit detail for the result rail. */
  detail?: string
  error?: TextCalcError
  /** The name a line defines, when it defines one. */
  definedName?: string
  /** The parameters of a function definition, in source order. */
  definedParams?: string[]
}

export interface TextCalcLimit {
  kind: 'lines' | 'chars'
  actual: number
  max: number
}

export interface TextCalcEvaluation {
  lines: TextCalcLineResult[]
  /** The last line that produced a value, used by the summary bar. */
  lastValue: { line: number; text: string } | null
  limit: TextCalcLimit | null
  evaluatedCount: number
}

interface ParsedLine {
  index: number
  source: string
  code: string
  kind: TextCalcLineKind
  node: MathNode | null
  parseError: TextCalcError | null
}

interface Definition {
  index: number
  name: string
  node: MathNode
  bound?: string[]
}

const NUMBER_PREFIX = /^(-?)(\d+)(\.\d+)?(e[+-]?\d+)?(.*)$/i
const MAX_AST_NODES = 400
const MAX_RESULT_TEXT = 240
const MAX_STRING_LITERAL = 256
const RESERVED_NAMES = new Set(['import', 'createUnit', 'evaluate', 'parse', 'compile', 'simplify', 'derivative', 'resolve', 'help', 'format', 'print', 'range', 'ones', 'zeros', 'matrix', 'sparse', 'identity', 'diag', 'resize', 'reshape', 'concat', 'flatten', 'kron'])
const ALLOWED_FUNCTIONS = new Set(['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'sinh', 'cosh', 'tanh', 'asinh', 'acosh', 'atanh', 'sec', 'csc', 'cot', 'asec', 'acsc', 'acot', 'sech', 'csch', 'coth', 'asech', 'acsch', 'acoth', 'sqrt', 'cbrt', 'nthRoot', 'abs', 'sign', 'exp', 'log', 'ln', 'log10', 'log2', 'pow', 'mod', 'floor', 'ceil', 'round', 'fix', 'gcd', 'lcm', 'min', 'max', 'sum', 'mean', 'median', 'factorial', 'gamma', 'combinations', 'permutations', 'number', 'boolean', 'complex', 're', 'im', 'arg', 'conj', 'unit', 'to', 'isNaN', 'isInteger', 'isPositive', 'isNegative', 'equal', 'larger', 'smaller'])
const ALLOWED_NODE_TYPES = new Set(['ConstantNode', 'SymbolNode', 'OperatorNode', 'ParenthesisNode', 'FunctionNode', 'AssignmentNode', 'FunctionAssignmentNode', 'ConditionalNode', 'RelationalNode'])
const IDENTIFIER_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/

interface AstValidation {
  symbol: Set<string>
  functions: Set<string>
}

function validateNode(node: MathNode, definedFunctions: Set<string>, state: AstValidation, budget: { count: number }): string | null {
  budget.count++
  if (budget.count > MAX_AST_NODES) return 'Expression is too complex'
  if (!ALLOWED_NODE_TYPES.has(node.type)) return `Unsupported syntax: ${node.type}`
  if (node.type === 'ConstantNode') {
    const constant = node as unknown as { value?: unknown }
    if (typeof constant.value === 'number' && !Number.isFinite(constant.value)) return 'Numeric literal is out of range'
    if (typeof constant.value === 'string' && constant.value.length > MAX_STRING_LITERAL) return 'String literal is too long'
  }
  if (node.type === 'SymbolNode') {
    const symbol = (node as SymbolNode).name
    if (!IDENTIFIER_PATTERN.test(symbol)) return `Invalid symbol: ${symbol}`
    if (RESERVED_NAMES.has(symbol)) return `Function is not allowed: ${symbol}`
    state.symbol.add(symbol)
  }
  if (node.type === 'FunctionNode') {
    const fn = node as unknown as { fn?: unknown; name?: string; args?: MathNode[] }
    const fnNode = typeof fn.fn === 'object' && fn.fn !== null ? fn.fn as MathNode : null
    if (!fnNode || fnNode.type !== 'SymbolNode') return 'Unsupported function call'
    const name = (fnNode as SymbolNode).name
    if (!ALLOWED_FUNCTIONS.has(name) && !definedFunctions.has(name)) return `Function is not allowed: ${name}`
    state.functions.add(name)
    for (const arg of fn.args ?? []) {
      const issue = validateNode(arg, definedFunctions, state, budget)
      if (issue) return issue
    }
    return null
  }
  if (node.type === 'AssignmentNode') {
    const assignment = node as unknown as AssignmentNode
    const target = assignment.name
    if (!IDENTIFIER_PATTERN.test(target) || RESERVED_NAMES.has(target) || ALLOWED_FUNCTIONS.has(target)) return `Invalid assignment target: ${target}`
    return validateNode(assignment.value, definedFunctions, state, budget)
  }
  if (node.type === 'FunctionAssignmentNode') {
    const definition = node as unknown as FunctionAssignmentNode
    if (!IDENTIFIER_PATTERN.test(definition.name) || RESERVED_NAMES.has(definition.name) || ALLOWED_FUNCTIONS.has(definition.name)) return `Invalid function name: ${definition.name}`
    return validateNode(definition.expr, definedFunctions, state, budget)
  }
  let issue: string | null = null
  node.forEach((child) => {
    if (!issue) issue = validateNode(child, definedFunctions, state, budget)
  })
  return issue
}

function splitLines(text: string): string[] {
  return text.split(/\r?\n/)
}

/** Remove a trailing comment while keeping `#` and `//` inside a quoted literal. */
function stripComment(line: string): string {
  let quote: string | null = null
  for (let position = 0; position < line.length; position++) {
    const char = line[position]
    const next = line[position + 1]
    if (quote) {
      if (char === quote && line[position - 1] !== '\\') quote = null
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === '#' || (char === '/' && next === '/')) return line.slice(0, position)
  }
  return line
}

function classify(node: MathNode): { kind: TextCalcLineKind; name?: string; params?: string[] } {
  if (node.type === 'AssignmentNode') {
    return { kind: 'assignment', name: (node as unknown as AssignmentNode).name }
  }
  if (node.type === 'FunctionAssignmentNode') {
    const definition = node as unknown as FunctionAssignmentNode
    return { kind: 'function', name: definition.name, params: definition.params }
  }
  return { kind: 'expression' }
}

function collectDependencies(node: MathNode, bound: Set<string>, names: Set<string>): void {
  if (node.type === 'FunctionNode') {
    const call = node as { fn?: MathNode; args?: MathNode[] }
    if (call.fn?.type === 'SymbolNode') names.add((call.fn as SymbolNode).name)
    for (const argument of call.args ?? []) collectDependencies(argument, bound, names)
    return
  }
  if (node.type === 'SymbolNode') {
    const symbol = node as SymbolNode
    if (!bound.has(symbol.name)) names.add(symbol.name)
    return
  }
  node.forEach((child) => collectDependencies(child, bound, names))
}

function readDependencies(node: MathNode, bound: string[] = []): Set<string> {
  const names = new Set<string>()
  collectDependencies(node, new Set(bound), names)
  return names
}

/** A line-node graph, so a forward reference can still be told apart from a real cycle. */
function detectCycles(parsed: ParsedLine[]): Set<number> {
  const definitions: Definition[] = []
  for (const line of parsed) {
    if (!line.node) continue
    if (line.kind === 'assignment') {
      definitions.push({
        index: line.index,
        name: (line.node as unknown as AssignmentNode).name,
        node: (line.node as unknown as AssignmentNode).value,
      })
    } else if (line.kind === 'function') {
      const definition = line.node as unknown as FunctionAssignmentNode
      definitions.push({
        index: line.index,
        name: definition.name,
        node: definition.expr,
        bound: definition.params,
      })
    }
  }

  const byName = new Map<string, number[]>()
  for (const definition of definitions) {
    const lines = byName.get(definition.name) ?? []
    lines.push(definition.index)
    byName.set(definition.name, lines)
  }

  const edges = new Map<number, number[]>()
  for (const definition of definitions) {
    const reads = readDependencies(definition.node, definition.bound)
    for (const name of reads) {
      const candidates = byName.get(name)
      if (!candidates?.length) continue
      const previous = candidates.filter((index) => index < definition.index).at(-1)
      const next = candidates.find((index) => index > definition.index)
      const target = previous ?? next ?? (candidates.includes(definition.index) ? definition.index : null)
      if (target === null) continue
      const list = edges.get(definition.index) ?? []
      list.push(target)
      edges.set(definition.index, list)
    }
  }

  const state = new Map<number, 0 | 1 | 2>()
  const stack: number[] = []
  const inCycle = new Set<number>()
  const visit = (index: number) => {
    state.set(index, 1)
    stack.push(index)
    for (const target of edges.get(index) ?? []) {
      if (state.get(target) === 1) {
        const start = stack.indexOf(target)
        for (let position = start; position < stack.length; position++) inCycle.add(stack[position]!)
        continue
      }
      if (!state.has(target)) visit(target)
    }
    stack.pop()
    state.set(index, 2)
  }
  for (const definition of definitions) {
    if (!state.has(definition.index)) visit(definition.index)
  }
  return inCycle
}

/** Degree mode wraps only plain numbers; a value carrying its own unit keeps its own angle. */
function degreesScope(): Record<string, unknown> {
  const toRadians = (value: unknown) => (
    typeof value === 'number' ? (value * Math.PI) / 180 : value
  )
  const fromRadians = (value: number) => (value * 180) / Math.PI
  const inverse = (fn: (value: number) => number) => (value: number) => {
    const result = fn(value)
    return typeof result === 'number' ? fromRadians(result) : result
  }
  return {
    sin: (value: unknown) => sin(toRadians(value) as number),
    cos: (value: unknown) => cos(toRadians(value) as number),
    tan: (value: unknown) => tan(toRadians(value) as number),
    sec: (value: unknown) => 1 / cos(toRadians(value) as number),
    csc: (value: unknown) => 1 / sin(toRadians(value) as number),
    cot: (value: unknown) => 1 / tan(toRadians(value) as number),
    asin: inverse((value) => Math.asin(value)),
    acos: inverse((value) => Math.acos(value)),
    atan: inverse((value) => Math.atan(value)),
    atan2: (y: number, x: number) => fromRadians(Math.atan2(y, x)),
    asec: inverse((value) => Math.acos(1 / value)),
    acsc: inverse((value) => Math.asin(1 / value)),
    acot: inverse((value) => Math.atan2(1, value)),
  }
}

function groupInteger(text: string): string {
  if (text.includes('e') || text.includes('E')) return text
  const match = NUMBER_PREFIX.exec(text)
  if (!match) return text
  const [, sign, integer, fraction, exponent, rest] = match
  if (!integer || exponent) return text
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${sign}${grouped}${fraction ?? ''}${rest}`
}

function baseDetail(value: number): string | undefined {
  if (!Number.isSafeInteger(value)) return undefined
  const magnitude = Math.abs(value)
  const sign = value < 0 ? '-' : ''
  return `HEX ${sign}0x${magnitude.toString(16).toUpperCase()} · BIN ${sign}0b${magnitude.toString(2)} · OCT ${sign}0o${magnitude.toString(8)}`
}

function formatValue(value: unknown, settings: TextCalcSettings): { text: string; detail?: string } {
  if (typeof value === 'number') {
    // `auto` notation switches even a seven-digit integer to `1.234567e+6`; an integer keeps its
    // decimal spelling, which is also what the thousands separator and the base detail expect.
    const text = Number.isInteger(value)
      ? format(value, { notation: 'fixed', precision: 0 })
      : format(value, { precision: settings.precision })
    return {
      text: settings.thousands ? groupInteger(text) : text,
      detail: settings.bases ? baseDetail(value) : undefined,
    }
  }
  if (isUnit(value)) {
    const text = format(value, { precision: settings.precision })
    return { text: settings.thousands ? groupInteger(text) : text }
  }
  return { text: format(value, { precision: settings.precision }) }
}

function classifyError(error: unknown): TextCalcError {
  const message = error instanceof Error ? error.message : String(error)
  const undefinedSymbol = /Undefined symbol (\w+)/.exec(message)
  if (undefinedSymbol) return { code: 'undefined_symbol', detail: undefinedSymbol[1] }
  const undefinedFunction = /Undefined function (\w+)/.exec(message)
  if (undefinedFunction) return { code: 'undefined_function', detail: undefinedFunction[1] }
  if (/Units do not match|Unit .* does not match|Cannot convert/i.test(message)) {
    return { code: 'unit_mismatch', detail: message }
  }
  if (/Unexpected|Syntax|Parenthesis|Expected|Invalid|Value expected/i.test(message)) {
    return { code: 'syntax', detail: message }
  }
  return { code: 'evaluate', detail: message }
}

export function evaluateDocument(
  text: string,
  settings: TextCalcSettings = DEFAULT_TEXTCALC_SETTINGS,
): TextCalcEvaluation {
  const sources = splitLines(text)
  if (text.length > TEXTCALC_MAX_CHARS) {
    return {
      lines: [],
      lastValue: null,
      limit: { kind: 'chars', actual: text.length, max: TEXTCALC_MAX_CHARS },
      evaluatedCount: 0,
    }
  }
  if (sources.length > TEXTCALC_MAX_LINES) {
    return {
      lines: [],
      lastValue: null,
      limit: { kind: 'lines', actual: sources.length, max: TEXTCALC_MAX_LINES },
      evaluatedCount: 0,
    }
  }

  const parsed: ParsedLine[] = sources.map((source, index) => {
    const code = stripComment(source).trim()
    if (!code) {
      return { index, source, code, kind: source.trim().startsWith('#') || source.trim().startsWith('//') ? 'comment' : 'empty', node: null, parseError: null }
    }
    try {
      const node = parse(code)
      const kind = classify(node).kind
      return { index, source, code, kind, node, parseError: null }
    } catch (error) {
      return { index, source, code, kind: 'expression', node: null, parseError: classifyError(error) }
    }
  })

  const definedFunctions = new Set<string>()
  for (const line of parsed) {
    if (line.node?.type === 'FunctionAssignmentNode') definedFunctions.add((line.node as FunctionAssignmentNode).name)
  }
  for (const line of parsed) {
    if (!line.node || line.parseError) continue
    const issue = validateNode(line.node, definedFunctions, { symbol: new Set(), functions: new Set() }, { count: 0 })
    if (issue) {
      line.parseError = { code: 'syntax', detail: issue }
      line.node = null
    }
  }
  const cycles = detectCycles(parsed)
  const scope: Record<string, unknown> = settings.angleMode === 'deg' ? degreesScope() : {}
  const lines: TextCalcLineResult[] = []
  let lastValue: TextCalcEvaluation['lastValue'] = null
  let evaluatedCount = 0

  for (const line of parsed) {
    if (line.kind === 'empty' || line.kind === 'comment') {
      lines.push({ index: line.index, source: line.source, kind: line.kind })
      continue
    }
    if (line.parseError) {
      lines.push({ index: line.index, source: line.source, kind: 'expression', error: line.parseError })
      continue
    }
    if (cycles.has(line.index)) {
      lines.push({
        index: line.index,
        source: line.source,
        kind: line.kind,
        error: { code: 'cycle' },
      })
      continue
    }

    try {
      if (!line.node) throw new Error('Missing expression')
      const assignmentName = line.kind === 'assignment' ? (line.node as AssignmentNode).name : null
      const hadPrevious = assignmentName !== null && Object.hasOwn(scope, assignmentName)
      const previousValue = hadPrevious && assignmentName !== null ? scope[assignmentName] : undefined
      const value = line.node.compile().evaluate(scope)
      const classification = classify(line.node)
      if (classification.kind === 'function') {
        const definition = line.node as FunctionAssignmentNode
        const rendered = `${definition.name}(${definition.params.join(', ')})`
        lines.push({
          index: line.index,
          source: line.source,
          kind: 'function',
          value: rendered,
          definedName: definition.name,
          definedParams: definition.params,
        })
        lastValue = { line: line.index, text: rendered }
        evaluatedCount += 1
        continue
      }
      const complexFinite = isComplex(value) && Number.isFinite(value.re) && Number.isFinite(value.im)
      const bigNumberFinite = isBigNumber(value) && value.isFinite()
      const scalar = typeof value === 'number'
        ? Number.isFinite(value)
        : typeof value === 'string'
          ? value.length <= MAX_STRING_LITERAL
          : typeof value === 'boolean' || complexFinite || bigNumberFinite || isUnit(value)
      const invalidResult = !scalar || isMatrix(value) || Array.isArray(value)
      if (invalidResult) {
        if (assignmentName !== null) {
          if (hadPrevious) scope[assignmentName] = previousValue
          else delete scope[assignmentName]
        }
        lines.push({
          index: line.index,
          source: line.source,
          kind: classification.kind,
          definedName: classification.name,
          error: { code: 'result_too_large' },
        })
        continue
      }
      const formatted = formatValue(value, settings)
      if (formatted.text.length > MAX_RESULT_TEXT) {
        lines.push({
          index: line.index,
          source: line.source,
          kind: classification.kind,
          definedName: classification.name,
          error: { code: 'result_too_large' },
        })
        continue
      }
      lines.push({
        index: line.index,
        source: line.source,
        kind: classification.kind,
        value: formatted.text,
        detail: formatted.detail,
        definedName: classification.name,
      })
      lastValue = { line: line.index, text: formatted.text }
      evaluatedCount += 1
    } catch (error) {
      lines.push({
        index: line.index,
        source: line.source,
        kind: line.kind,
        error: classifyError(error),
      })
    }
  }

  return { lines, lastValue, limit: null, evaluatedCount }
}
