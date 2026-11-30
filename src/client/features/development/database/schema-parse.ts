import type { ParsedColumn, ParsedReference, ParsedTable, TableIndexInfo } from '@shared/development/database/types'
import { quoteIdent, splitSqlStatements } from '@shared/development/database/sql-utils'

export interface Token {
  type: 'ident' | 'string' | 'number' | 'punct'
  text: string
  raw: string
  quoted: boolean
  start: number
  end: number
  source?: string
}

const COLUMN_CONSTRAINTS = new Set([
  'PRIMARY',
  'NOT',
  'NULL',
  'UNIQUE',
  'DEFAULT',
  'CHECK',
  'REFERENCES',
  'COLLATE',
  'GENERATED',
  'AUTOINCREMENT',
  'CONSTRAINT',
])

const WORD_CHAR = /[\p{L}\p{N}_$]/u
const DIGIT = /[0-9]/
const OPERATORS = new Set(['||', '->', '->>', '<=', '>=', '!=', '==', '<>', '<<', '>>'])
const SQL_KEYWORDS = new Set([
  'ABORT', 'ACTION', 'ADD', 'AFTER', 'ALL', 'ALTER', 'ALWAYS', 'ANALYZE', 'AND', 'AS', 'ASC',
  'ATTACH', 'AUTOINCREMENT', 'BEFORE', 'BEGIN', 'BETWEEN', 'BY', 'CASCADE', 'CASE', 'CAST',
  'CHECK', 'COLLATE', 'COLUMN', 'COMMIT', 'CONFLICT', 'CONSTRAINT', 'CREATE', 'CROSS',
  'CURRENT', 'CURRENT_DATE', 'CURRENT_TIME', 'CURRENT_TIMESTAMP', 'DATABASE', 'DEFAULT',
  'DEFERRABLE', 'DEFERRED', 'DELETE', 'DESC', 'DETACH', 'DISTINCT', 'DO', 'DROP', 'EACH',
  'ELSE', 'END', 'ESCAPE', 'EXCEPT', 'EXCLUDE', 'EXCLUSIVE', 'EXISTS', 'EXPLAIN', 'FAIL',
  'FILTER', 'FIRST', 'FOLLOWING', 'FOR', 'FOREIGN', 'FROM', 'FULL', 'GENERATED', 'GLOB',
  'GROUP', 'GROUPS', 'HAVING', 'IF', 'IGNORE', 'IMMEDIATE', 'IN', 'INDEX', 'INDEXED',
  'INITIALLY', 'INNER', 'INSERT', 'INSTEAD', 'INTERSECT', 'INTO', 'IS', 'ISNULL', 'JOIN',
  'KEY', 'LAST', 'LEFT', 'LIKE', 'LIMIT', 'MATCH', 'MATERIALIZED', 'NATURAL', 'NO', 'NOT',
  'NOTHING', 'NOTNULL', 'NULL', 'NULLS', 'OF', 'OFFSET', 'ON', 'OR', 'ORDER', 'OTHERS',
  'OUTER', 'OVER', 'PARTITION', 'PLAN', 'PRAGMA', 'PRECEDING', 'PRIMARY', 'QUERY', 'RAISE',
  'RANGE', 'RECURSIVE', 'REFERENCES', 'REGEXP', 'REINDEX', 'RELEASE', 'RENAME', 'REPLACE',
  'RESTRICT', 'RETURNING', 'RIGHT', 'ROLLBACK', 'ROW', 'ROWS', 'SAVEPOINT', 'SELECT', 'SET',
  'TABLE', 'TEMP', 'TEMPORARY', 'THEN', 'TIES', 'TO', 'TRANSACTION', 'TRIGGER', 'UNBOUNDED',
  'UNION', 'UNIQUE', 'UPDATE', 'USING', 'VACUUM', 'VALUES', 'VIEW', 'VIRTUAL', 'WHEN',
  'WHERE', 'WINDOW', 'WITH', 'WITHOUT',
])

export function tokenize(sql: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  const length = sql.length

  while (i < length) {
    const ch = sql[i]!
    const next = sql[i + 1]

    if (/\s/.test(ch)) {
      i++
      continue
    }

    if (ch === '-' && next === '-') {
      while (i < length && sql[i] !== '\n') i++
      continue
    }

    if (ch === '/' && next === '*') {
      i += 2
      while (i < length && !(sql[i] === '*' && sql[i + 1] === '/')) i++
      i = Math.min(length, i + 2)
      continue
    }

    if (ch === "'") {
      let j = i + 1
      let raw = "'"
      while (j < length) {
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") {
            raw += "''"
            j += 2
            continue
          }
          raw += "'"
          j++
          break
        }
        raw += sql[j]
        j++
      }
      tokens.push({ type: 'string', text: raw, raw, quoted: false, start: i, end: j, source: sql })
      i = j
      continue
    }

    if (ch === '"' || ch === '`') {
      const quote = ch
      let j = i + 1
      let text = ''
      while (j < length) {
        if (sql[j] === quote) {
          if (sql[j + 1] === quote) {
            text += quote
            j += 2
            continue
          }
          j++
          break
        }
        text += sql[j]
        j++
      }
      tokens.push({ type: 'ident', text, raw: sql.slice(i, j), quoted: true, start: i, end: j, source: sql })
      i = j
      continue
    }

    if (ch === '[') {
      const end = sql.indexOf(']', i + 1)
      const stop = end < 0 ? length : end + 1
      tokens.push({
        type: 'ident',
        text: end < 0 ? sql.slice(i + 1) : sql.slice(i + 1, end),
        raw: sql.slice(i, stop),
        quoted: true,
        start: i,
        end: stop,
        source: sql,
      })
      i = stop
      continue
    }

    if (DIGIT.test(ch) || (ch === '.' && DIGIT.test(next ?? ''))) {
      let j = i
      if (ch === '0' && (next === 'x' || next === 'X')) {
        j += 2
        while (j < length && /[0-9A-Fa-f]/.test(sql[j]!)) j++
      } else {
        let seenDot = false
        let seenExponent = false
        while (j < length) {
          const current = sql[j]!
          if (DIGIT.test(current)) {
            j++
            continue
          }
          if (current === '.' && !seenDot && !seenExponent) {
            seenDot = true
            j++
            continue
          }
          if ((current === 'e' || current === 'E') && !seenExponent) {
            seenExponent = true
            j++
            if (sql[j] === '+' || sql[j] === '-') j++
            continue
          }
          break
        }
      }
      const raw = sql.slice(i, j)
      tokens.push({ type: 'number', text: raw, raw, quoted: false, start: i, end: j, source: sql })
      i = j
      continue
    }

    if (WORD_CHAR.test(ch)) {
      let j = i
      while (j < length && WORD_CHAR.test(sql[j]!)) j++
      const raw = sql.slice(i, j)
      tokens.push({ type: 'ident', text: raw, raw, quoted: false, start: i, end: j, source: sql })
      i = j
      continue
    }

    const three = sql.slice(i, i + 3)
    if (OPERATORS.has(three)) {
      tokens.push({ type: 'punct', text: three, raw: three, quoted: false, start: i, end: i + 3, source: sql })
      i += 3
      continue
    }
    const two = sql.slice(i, i + 2)
    if (OPERATORS.has(two)) {
      tokens.push({ type: 'punct', text: two, raw: two, quoted: false, start: i, end: i + 2, source: sql })
      i += 2
      continue
    }

    tokens.push({ type: 'punct', text: ch, raw: ch, quoted: false, start: i, end: i + 1, source: sql })
    i++
  }

  return tokens
}

export function upper(token: Token | undefined): string {
  if (!token || token.type !== 'ident' || token.quoted) return ''
  return token.text.toUpperCase()
}

export function isKeyword(token: Token | undefined, keyword: string): boolean {
  return upper(token) === keyword
}

export function renderTokens(tokens: Token[]): string {
  const first = tokens[0]
  const last = tokens[tokens.length - 1]
  if (first?.source && last?.source === first.source && tokens.every((token) => token.source === first.source)) {
    return first.source.slice(first.start, last.end)
  }

  let out = ''
  let needsSpace = false
  for (const token of tokens) {
    if (token.type === 'punct') {
      if (token.text === '(') {
        if (needsSpace && out && !out.endsWith(' ') && !out.endsWith('(') && !out.endsWith('.')) out += ' '
        out += '('
        needsSpace = false
        continue
      }
      if (token.text === ')') {
        out = out.replace(/\s+$/, '')
        out += ')'
        needsSpace = true
        continue
      }
      if (token.text === '.') {
        out += '.'
        needsSpace = false
        continue
      }
      if (token.text === ',') {
        out = `${out.replace(/\s+$/, '')}, `
        needsSpace = false
        continue
      }
      out = `${out.replace(/\s+$/, '')} ${token.text} `
      needsSpace = false
      continue
    }
    if (needsSpace && out && !out.endsWith(' ') && !out.endsWith('(') && !out.endsWith('.')) {
      out += ' '
    }
    out += token.raw
    needsSpace = true
  }
  return out.trim()
}

export function splitTopLevel(tokens: Token[]): Token[][] {
  const parts: Token[][] = []
  let depth = 0
  let current: Token[] = []
  for (const token of tokens) {
    if (token.type === 'punct' && token.text === '(') depth++
    if (token.type === 'punct' && token.text === ')') depth--
    if (token.type === 'punct' && token.text === ',' && depth === 0) {
      parts.push(current)
      current = []
      continue
    }
    current.push(token)
  }
  if (current.length > 0) parts.push(current)
  return parts
}

export function findMatchingParen(tokens: Token[], start: number): number {
  let depth = 0
  for (let i = start; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token.type === 'punct' && token.text === '(') depth++
    else if (token.type === 'punct' && token.text === ')') {
      depth--
      if (depth <= 0) return i
    }
  }
  return tokens.length - 1
}

function skipOnConflict(tokens: Token[], start: number): number {
  if (isKeyword(tokens[start], 'ON') && isKeyword(tokens[start + 1], 'CONFLICT')) {
    return Math.min(tokens.length, start + 3)
  }
  return start
}

export function simpleIndexColumn(term: Token[]): string | null {
  const first = term[0]
  if (!first || first.type !== 'ident') return null
  let i = 1
  while (i < term.length) {
    const keyword = upper(term[i])
    if (keyword === 'COLLATE' && term[i + 1]?.type === 'ident') {
      i += 2
      continue
    }
    if (keyword === 'ASC' || keyword === 'DESC') {
      i++
      continue
    }
    if (keyword === 'NULLS' && (isKeyword(term[i + 1], 'FIRST') || isKeyword(term[i + 1], 'LAST'))) {
      i += 2
      continue
    }
    return null
  }
  return first.text
}

function parseReferences(tokens: Token[], start: number): {
  references: ParsedReference
  next: number
} | null {
  let i = start + 1
  const nameParts: string[] = []
  while (i < tokens.length) {
    const token = tokens[i]!
    if (token.type !== 'ident') break
    nameParts.push(token.text)
    i++
    if (tokens[i]?.type === 'punct' && tokens[i]!.text === '.') {
      i++
      continue
    }
    break
  }
  if (nameParts.length === 0) return null

  let column: string | undefined
  if (tokens[i]?.type === 'punct' && tokens[i]!.text === '(') {
    const end = findMatchingParen(tokens, i)
    const columns = splitTopLevel(tokens.slice(i + 1, end))
      .map((part) => simpleIndexColumn(part))
      .filter((name): name is string => Boolean(name))
    column = columns.length > 0 ? columns.join(', ') : undefined
    i = end + 1
  }

  let onUpdate: string | undefined
  let onDelete: string | undefined
  for (;;) {
    const keyword = upper(tokens[i])
    if (keyword === 'ON' && (isKeyword(tokens[i + 1], 'DELETE') || isKeyword(tokens[i + 1], 'UPDATE'))) {
      const target = isKeyword(tokens[i + 1], 'DELETE') ? 'delete' : 'update'
      i += 2
      const action = parseReferenceAction(tokens, i)
      if (!action) break
      if (target === 'delete') onDelete = action.value
      else onUpdate = action.value
      i = action.next
      continue
    }
    if (keyword === 'MATCH') {
      i += 2
      continue
    }
    if (keyword === 'NOT' && isKeyword(tokens[i + 1], 'DEFERRABLE')) {
      i += 2
      continue
    }
    if (keyword === 'DEFERRABLE') {
      i++
      if (isKeyword(tokens[i], 'INITIALLY')) i += 2
      continue
    }
    break
  }

  return {
    references: {
      table: nameParts.join('.'),
      ...(column ? { column } : {}),
      ...(onUpdate ? { onUpdate } : {}),
      ...(onDelete ? { onDelete } : {}),
    },
    next: i,
  }
}

export function parseReferenceAction(
  tokens: Token[],
  start: number,
): { value: string; next: number } | null {
  const first = upper(tokens[start])
  if (first === 'NO') {
    if (!isKeyword(tokens[start + 1], 'ACTION')) return null
    return { value: 'NO ACTION', next: start + 2 }
  }
  if (first === 'SET') {
    const second = upper(tokens[start + 1])
    if (second !== 'NULL' && second !== 'DEFAULT') return null
    return { value: `SET ${second}`, next: start + 2 }
  }
  if (first === 'RESTRICT' || first === 'CASCADE') {
    return { value: first, next: start + 1 }
  }
  return null
}

function parseColumn(tokens: Token[]): ParsedColumn | null {
  const first = tokens[0]
  if (!first || first.type !== 'ident') return null

  const column: ParsedColumn = {
    name: first.text,
    type: '',
    notNull: false,
    pk: false,
    pkPosition: 0,
    default: null,
    unique: false,
    check: null,
    collate: null,
    generated: null,
    autoIncrement: false,
  }

  let i = 1
  const typeTokens: Token[] = []
  while (i < tokens.length) {
    const token = tokens[i]!
    if (token.type === 'ident' && !token.quoted && COLUMN_CONSTRAINTS.has(token.text.toUpperCase())) break
    typeTokens.push(token)
    i++
  }
  column.type = renderTokens(typeTokens)

  while (i < tokens.length) {
    const token = tokens[i]!
    if (token.type !== 'ident' || token.quoted) {
      i++
      continue
    }
    const keyword = token.text.toUpperCase()

    if (keyword === 'PRIMARY') {
      i++
      if (isKeyword(tokens[i], 'KEY')) {
        column.pk = true
        column.pkPosition = 1
        i++
      }
      if (isKeyword(tokens[i], 'ASC') || isKeyword(tokens[i], 'DESC')) i++
      continue
    }

    if (keyword === 'AUTOINCREMENT') {
      column.autoIncrement = true
      i++
      continue
    }

    if (keyword === 'NOT') {
      i++
      if (isKeyword(tokens[i], 'NULL')) {
        column.notNull = true
        i++
      }
      i = skipOnConflict(tokens, i)
      continue
    }

    if (keyword === 'NULL') {
      column.notNull = false
      i++
      i = skipOnConflict(tokens, i)
      continue
    }

    if (keyword === 'UNIQUE') {
      column.unique = true
      i++
      i = skipOnConflict(tokens, i)
      continue
    }

    if (keyword === 'DEFAULT') {
      i++
      const expression: Token[] = []
      let depth = 0
      let firstExpression = true
      while (i < tokens.length) {
        const current = tokens[i]!
        const isConstraint =
          current.type === 'ident'
          && !current.quoted
          && COLUMN_CONSTRAINTS.has(current.text.toUpperCase())
        if (depth === 0 && isConstraint && !(firstExpression && current.text.toUpperCase() === 'NULL')) break
        if (current.type === 'punct' && current.text === '(') depth++
        else if (current.type === 'punct' && current.text === ')') {
          depth--
          if (depth < 0) break
        }
        expression.push(current)
        i++
        firstExpression = false
      }
      column.default = expression.length > 0 ? renderTokens(expression) : null
      continue
    }

    if (keyword === 'CHECK') {
      i++
      if (tokens[i]?.type === 'punct' && tokens[i]!.text === '(') {
        const end = findMatchingParen(tokens, i)
        column.check = renderTokens(tokens.slice(i, end + 1))
        i = end + 1
      }
      continue
    }

    if (keyword === 'COLLATE') {
      i++
      if (tokens[i]?.type === 'ident') {
        column.collate = tokens[i]!.text
        i++
      }
      continue
    }

    if (keyword === 'REFERENCES') {
      const parsed = parseReferences(tokens, i)
      if (!parsed) {
        i++
        continue
      }
      column.references = parsed.references
      i = parsed.next
      continue
    }

    if (keyword === 'GENERATED') {
      i++
      if (isKeyword(tokens[i], 'ALWAYS')) i++
      if (isKeyword(tokens[i], 'AS')) i++
      if (tokens[i]?.type === 'punct' && tokens[i]!.text === '(') {
        const end = findMatchingParen(tokens, i)
        let generated = renderTokens(tokens.slice(i, end + 1))
        i = end + 1
        if (isKeyword(tokens[i], 'STORED') || isKeyword(tokens[i], 'VIRTUAL')) {
          generated += ` ${upper(tokens[i])}`
          i++
        }
        column.generated = generated
      }
      continue
    }

    if (keyword === 'CONSTRAINT') {
      i += 2
      continue
    }

    i++
  }

  return column
}

function isTableConstraint(part: Token[]): boolean {
  const first = part[0]
  if (!first || first.type !== 'ident' || first.quoted) return false
  const keyword = first.text.toUpperCase()
  if (keyword === 'PRIMARY') return isKeyword(part[1], 'KEY')
  if (keyword === 'FOREIGN') return isKeyword(part[1], 'KEY')
  if (keyword === 'UNIQUE' || keyword === 'CHECK') {
    return part[1]?.type === 'punct' && part[1]!.text === '('
  }
  if (keyword === 'CONSTRAINT') {
    const kind = upper(part[2])
    return kind === 'PRIMARY' || kind === 'FOREIGN' || kind === 'UNIQUE' || kind === 'CHECK'
  }
  return false
}

function tableConstraintOffset(part: Token[]): number {
  return upper(part[0]) === 'CONSTRAINT' ? 2 : 0
}

function primaryKeyFromConstraint(part: Token[]): string[] {
  const offset = tableConstraintOffset(part)
  if (!isKeyword(part[offset], 'PRIMARY')) return []
  let open = offset + 1
  while (open < part.length && !(part[open]!.type === 'punct' && part[open]!.text === '(')) open++
  if (open >= part.length) return []
  const end = findMatchingParen(part, open)
  return splitTopLevel(part.slice(open + 1, end))
    .map((term) => simpleIndexColumn(term))
    .filter((name): name is string => Boolean(name))
}

export function parseCreateTable(sql: string): ParsedTable | null {
  try {
    const tokens = tokenize(sql)
    if (!isKeyword(tokens[0], 'CREATE')) return null

    let i = 1
    let sawTable = false
    while (i < tokens.length) {
      const keyword = upper(tokens[i])
      if (keyword === 'TABLE') {
        sawTable = true
        i++
        break
      }
      if (keyword === 'INDEX' || keyword === 'VIEW' || keyword === 'TRIGGER') return null
      i++
    }
    if (!sawTable) return null

    if (isKeyword(tokens[i], 'IF')) {
      if (!isKeyword(tokens[i + 1], 'NOT') || !isKeyword(tokens[i + 2], 'EXISTS')) return null
      i += 3
    }

    const nameParts: string[] = []
    while (i < tokens.length) {
      const token = tokens[i]!
      if (token.type !== 'ident') break
      nameParts.push(token.text)
      i++
      if (tokens[i]?.type === 'punct' && tokens[i]!.text === '.') {
        i++
        continue
      }
      break
    }
    if (nameParts.length === 0) return null
    const name = nameParts[nameParts.length - 1]!

    if (!(tokens[i]?.type === 'punct' && tokens[i]!.text === '(')) return null
    const close = findMatchingParen(tokens, i)
    if (close <= i) return null
    const body = tokens.slice(i + 1, close)
    i = close + 1

    let withoutRowid = false
    let strict = false
    while (i < tokens.length) {
      if (isKeyword(tokens[i], 'WITHOUT') && isKeyword(tokens[i + 1], 'ROWID')) {
        withoutRowid = true
        i += 2
        continue
      }
      if (isKeyword(tokens[i], 'STRICT')) {
        strict = true
        i++
        continue
      }
      i++
    }

    const columns: ParsedColumn[] = []
    const tableConstraints: string[] = []
    let tablePrimaryKey: string[] = []

    for (const part of splitTopLevel(body)) {
      if (part.length === 0) continue
      if (isTableConstraint(part)) {
        tableConstraints.push(renderTokens(part))
        const primaryKey = primaryKeyFromConstraint(part)
        if (primaryKey.length > 0) tablePrimaryKey = primaryKey
        continue
      }
      const column = parseColumn(part)
      if (column) columns.push(column)
    }

    if (tablePrimaryKey.length > 0) {
      tablePrimaryKey.forEach((columnName, position) => {
        const target = columns.find(
          (column) => column.name.toLowerCase() === columnName.toLowerCase(),
        )
        if (target) {
          target.pk = true
          target.pkPosition = position + 1
        }
      })
    }

    return {
      name,
      sql,
      columns,
      tableConstraints,
      withoutRowid,
      strict,
    }
  } catch {
    return null
  }
}

export interface CreateTableDefinitions {
  columns: Map<string, string>
  constraints: string[]
  primaryKey: string | null
}

export function parseCreateTableDefinitions(sql: string): CreateTableDefinitions | null {
  const tokens = tokenize(sql)
  if (!isKeyword(tokens[0], 'CREATE')) return null

  let i = 1
  let sawTable = false
  while (i < tokens.length) {
    const keyword = upper(tokens[i])
    if (keyword === 'TABLE') {
      sawTable = true
      i++
      break
    }
    if (keyword === 'INDEX' || keyword === 'VIEW' || keyword === 'TRIGGER') return null
    i++
  }
  if (!sawTable) return null
  if (isKeyword(tokens[i], 'IF')) i += 3
  while (i < tokens.length && !(tokens[i]!.type === 'punct' && tokens[i]!.text === '(')) i++
  if (i >= tokens.length) return null

  const close = findMatchingParen(tokens, i)
  const columns = new Map<string, string>()
  const constraints: string[] = []
  let primaryKey: string | null = null
  for (const part of splitTopLevel(tokens.slice(i + 1, close))) {
    if (part.length === 0) continue
    const raw = renderTokens(part)
    if (isTableConstraint(part)) {
      constraints.push(raw)
      if (isKeyword(part[tableConstraintOffset(part)], 'PRIMARY')) primaryKey = raw
      continue
    }
    const name = part[0]
    if (name?.type === 'ident') columns.set(name.text.toLowerCase(), raw)
  }
  return { columns, constraints, primaryKey }
}

export interface ParsedCreateIndex extends Omit<TableIndexInfo, 'name' | 'sql'> {
  declarationName: string
  declarationTable: string
  where: string | null
  preserveRaw: boolean
}

function readQualifiedName(tokens: Token[], start: number): { name: string; next: number } | null {
  const parts: string[] = []
  let i = start
  while (tokens[i]?.type === 'ident') {
    parts.push(tokens[i]!.text)
    i++
    if (tokens[i]?.type !== 'punct' || tokens[i]!.text !== '.') break
    i++
  }
  if (parts.length === 0 || parts.length > 2 || parts.some((part) => !part)) return null
  return { name: parts[parts.length - 1]!, next: i }
}

function hasBalancedParentheses(tokens: Token[]): boolean {
  let depth = 0
  for (const token of tokens) {
    if (token.type !== 'punct') continue
    if (token.text === '(') depth++
    else if (token.text === ')') {
      depth--
      if (depth < 0) return false
    }
  }
  return depth === 0
}

export function parseCreateIndex(sql: string): ParsedCreateIndex | null {
  try {
    if (splitSqlStatements(sql).length !== 1) return null
    const tokens = tokenize(sql)
    if (!isKeyword(tokens[0], 'CREATE') || !hasBalancedParentheses(tokens)) return null

    let i = 1
    let unique = false
    if (isKeyword(tokens[i], 'UNIQUE')) {
      unique = true
      i++
    }
    if (!isKeyword(tokens[i], 'INDEX')) return null
    i++

    if (isKeyword(tokens[i], 'IF')) {
      if (!isKeyword(tokens[i + 1], 'NOT') || !isKeyword(tokens[i + 2], 'EXISTS')) return null
      i += 3
    }

    const indexName = readQualifiedName(tokens, i)
    if (!indexName) return null
    i = indexName.next
    if (!isKeyword(tokens[i], 'ON')) return null
    const tableName = readQualifiedName(tokens, i + 1)
    if (!tableName) return null
    i = tableName.next

    if (!(tokens[i]?.type === 'punct' && tokens[i]!.text === '(')) return null
    const end = findMatchingParen(tokens, i)
    if (end <= i || tokens[end]?.text !== ')') return null

    const terms = splitTopLevel(tokens.slice(i + 1, end))
    if (terms.length === 0 || terms.some((term) => term.length === 0)) return null
    const columns = terms
      .map((term) => simpleIndexColumn(term))
      .filter((name): name is string => Boolean(name))

    let where: string | null = null
    i = end + 1
    if (isKeyword(tokens[i], 'WHERE')) {
      const expression = tokens.slice(i + 1).filter((token) => token.text !== ';')
      if (expression.length === 0) return null
      where = renderTokens(expression)
      i = tokens.length
    }
    if (tokens[i]?.text === ';') i++
    if (i !== tokens.length) return null

    return {
      unique,
      columns,
      origin: 'c',
      declarationName: indexName.name,
      declarationTable: tableName.name,
      where,
      preserveRaw: where !== null || terms.some((term) => term.length > 1),
    }
  } catch {
    return null
  }
}

export interface ParsedSchemaDefinition {
  kind: 'view' | 'trigger'
  name: string
  table?: string
}

export function parseSchemaDefinition(sql: string): ParsedSchemaDefinition | null {
  try {
    if (splitSqlStatements(sql).length !== 1) return null
    const tokens = tokenize(sql)
    if (!isKeyword(tokens[0], 'CREATE')) return null
    let i = 1
    if (isKeyword(tokens[i], 'TEMP') || isKeyword(tokens[i], 'TEMPORARY')) i++
    const kind = isKeyword(tokens[i], 'VIEW') ? 'view' : isKeyword(tokens[i], 'TRIGGER') ? 'trigger' : null
    if (!kind) return null
    i++
    if (isKeyword(tokens[i], 'IF')) {
      if (!isKeyword(tokens[i + 1], 'NOT') || !isKeyword(tokens[i + 2], 'EXISTS')) return null
      i += 3
    }
    const declaration = readQualifiedName(tokens, i)
    if (!declaration) return null
    i = declaration.next

    if (kind === 'view') {
      if (tokens[i]?.type === 'punct' && tokens[i]!.text === '(') {
        const end = findMatchingParen(tokens, i)
        if (tokens[end]?.text !== ')' || splitTopLevel(tokens.slice(i + 1, end)).some((part) => part.length === 0)) return null
        i = end + 1
      }
      if (!isKeyword(tokens[i], 'AS')) return null
      const body = tokens.slice(i + 1).filter((token) => token.text !== ';')
      return body.length > 0 ? { kind, name: declaration.name } : null
    }

    const begin = tokens.findIndex((token, index) => index >= i && isKeyword(token, 'BEGIN'))
    if (begin < 0) return null
    const on = tokens.findIndex((token, index) => index >= i && index < begin && isKeyword(token, 'ON'))
    if (on < 0) return null
    const table = readQualifiedName(tokens, on + 1)
    if (!table) return null
    const end = tokens.findLastIndex((token) => isKeyword(token, 'END'))
    const body = tokens.slice(begin + 1, end)
    return end > begin && body.length > 0 ? { kind, name: declaration.name, table: table.name } : null
  } catch {
    return null
  }
}

export function parseIndexesFromSchema(
  objects: ReadonlyArray<{ type: string; name: string; tbl_name?: string; sql: string | null }>,
): TableIndexInfo[] {
  const indexes: TableIndexInfo[] = []
  for (const object of objects) {
    if (object.type !== 'index' || !object.sql) continue
    const parsed = parseCreateIndex(object.sql)
    indexes.push(
      parsed
        ? { name: object.name, sql: object.sql, ...parsed, ...(object.tbl_name ? { table: object.tbl_name } : {}) }
        : { name: object.name, sql: object.sql, unique: false, columns: [], origin: 'c', ...(object.tbl_name ? { table: object.tbl_name } : {}) },
    )
  }
  return indexes
}

export interface SqlIdentifierMaps {
  tables?: ReadonlyMap<string, string>
  columns?: ReadonlyMap<string, string>
  columnMaps?: ReadonlyMap<string, ReadonlyMap<string, string>>
  knownColumns?: ReadonlyMap<string, ReadonlySet<string>>
  defaultTable?: string
  onAmbiguous?: (identifier: string) => void
}

export type SqlIdentifierMapping = ReadonlyMap<string, string> | SqlIdentifierMaps

function isUnquotedKeyword(token: Token | undefined): boolean {
  return Boolean(token && token.type === 'ident' && !token.quoted && SQL_KEYWORDS.has(token.text.toUpperCase()))
}

function qualifiedNameIndices(tokens: Token[], start: number): number[] {
  const indices: number[] = []
  let i = start
  while (tokens[i]?.type === 'ident') {
    indices.push(i)
    i++
    if (tokens[i]?.type !== 'punct' || tokens[i]!.text !== '.') break
    i++
  }
  return indices
}

function declarationIndices(tokens: Token[]): Set<number> {
  const indices = new Set<number>()
  for (let i = 0; i < tokens.length; i++) {
    if (isKeyword(tokens[i], 'CONSTRAINT') && tokens[i + 1]?.type === 'ident') indices.add(i + 1)
    if (isKeyword(tokens[i], 'COLLATE') && tokens[i + 1]?.type === 'ident') indices.add(i + 1)
    if (isKeyword(tokens[i], 'AS') && tokens[i + 1]?.type === 'ident') indices.add(i + 1)
    if (!isKeyword(tokens[i], 'CREATE')) continue
    let j = i + 1
    if (isKeyword(tokens[j], 'TEMP') || isKeyword(tokens[j], 'TEMPORARY')) j++
    if (!['TABLE', 'INDEX', 'VIEW', 'TRIGGER'].some((kind) => isKeyword(tokens[j], kind))) continue
    j++
    if (isKeyword(tokens[j], 'IF')) j += 3
    const name = qualifiedNameIndices(tokens, j)
    if (name.length > 0) indices.add(name[name.length - 1]!)
  }
  for (const scope of collectTableScopes(tokens)) {
    if (scope.aliasIndex !== undefined && scope.aliasIndex !== scope.start) indices.add(scope.aliasIndex)
  }
  return indices
}

function tableReferenceIndices(tokens: Token[], kind?: 'view' | 'trigger'): Set<number> {
  const indices = new Set<number>()
  const activeFromDepths = new Set<number>()
  const triggerBegin = kind === 'trigger' ? tokens.findIndex((token) => isKeyword(token, 'BEGIN')) : -1
  const createIndex = tokens.findIndex((token) => isKeyword(token, 'CREATE'))
  const createsIndex = createIndex >= 0
    && (isKeyword(tokens[createIndex + 1], 'INDEX') || (isKeyword(tokens[createIndex + 1], 'UNIQUE') && isKeyword(tokens[createIndex + 2], 'INDEX')))
  let handledIndexOn = false
  let depth = 0

  const addReference = (start: number): void => {
    const parts = qualifiedNameIndices(tokens, start)
    const last = parts[parts.length - 1]
    if (last !== undefined) indices.add(last)
  }

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token.type === 'punct' && token.text === ')') depth--
    const keyword = upper(token)
    if (keyword === 'FROM') {
      activeFromDepths.add(depth)
      addReference(i + 1)
    } else if (keyword === 'JOIN' || keyword === 'INTO' || keyword === 'REFERENCES') {
      addReference(i + 1)
    } else if (keyword === 'UPDATE') {
      let j = i + 1
      while (['OR', 'ROLLBACK', 'ABORT', 'REPLACE', 'IGNORE', 'FAIL'].some((entry) => isKeyword(tokens[j], entry))) j++
      addReference(j)
    } else if (kind === 'trigger' && keyword === 'ON' && i < triggerBegin) {
      addReference(i + 1)
    } else if (createsIndex && keyword === 'ON' && !handledIndexOn) {
      handledIndexOn = true
      addReference(i + 1)
    } else if (token.type === 'punct' && token.text === ',' && activeFromDepths.has(depth)) {
      addReference(i + 1)
    } else if (['WHERE', 'GROUP', 'HAVING', 'WINDOW', 'ORDER', 'LIMIT', 'UNION', 'EXCEPT', 'INTERSECT', 'RETURNING'].includes(keyword)) {
      activeFromDepths.delete(depth)
    }
    if (token.type === 'punct' && token.text === '(') depth++
  }
  return indices
}

export function extractSqlTableReferences(sql: string, kind: 'view' | 'trigger'): string[] {
  const tokens = tokenize(sql)
  return [...tableReferenceIndices(tokens, kind)]
    .sort((left, right) => left - right)
    .map((index) => tokens[index]!.text)
}

export function extractSqlIdentifiers(sql: string): string[] {
  const tokens = tokenize(sql)
  const declarations = declarationIndices(tokens)
  return tokens
    .filter((token, index) => {
      if (token.type !== 'ident' || declarations.has(index) || isUnquotedKeyword(token)) return false
      if (upper(token) === 'COLLATE' && tokens[index + 1]?.type === 'ident') return false
      if (tokens[index + 1]?.type === 'punct' && tokens[index + 1]!.text === '(' && tokens[index - 1]?.text !== '.') {
        const references = tableReferenceIndices(tokens)
        if (!references.has(index)) return false
      }
      return true
    })
    .map((token) => token.text)
}

function isIdentifierMap(mapping: SqlIdentifierMapping): mapping is ReadonlyMap<string, string> {
  return typeof (mapping as ReadonlyMap<string, string>).get === 'function'
}

function splitIdentifierMapping(mapping: SqlIdentifierMapping): {
  generic?: ReadonlyMap<string, string>
  tables?: ReadonlyMap<string, string>
  columns?: ReadonlyMap<string, string>
  columnMaps?: ReadonlyMap<string, ReadonlyMap<string, string>>
  knownColumns?: ReadonlyMap<string, ReadonlySet<string>>
  defaultTable?: string
  onAmbiguous?: (identifier: string) => void
} {
  if (isIdentifierMap(mapping)) return { generic: mapping }
  return {
    tables: mapping.tables,
    columns: mapping.columns,
    columnMaps: mapping.columnMaps,
    defaultTable: mapping.defaultTable,
  }
}

interface TableScope {
  name: string
  alias: string
  aliasIndex?: number
  start: number
  depth: number
  relation: 'from' | 'target' | 'reference' | 'owner'
}

function collectTableScopes(tokens: Token[]): TableScope[] {
  const scopes: TableScope[] = []
  const createIndex = tokens.findIndex((token) => isKeyword(token, 'CREATE'))
  const createsTrigger = createIndex >= 0
    && (isKeyword(tokens[createIndex + 1], 'TRIGGER')
      || ((isKeyword(tokens[createIndex + 1], 'TEMP') || isKeyword(tokens[createIndex + 1], 'TEMPORARY')) && isKeyword(tokens[createIndex + 2], 'TRIGGER')))
  const triggerBegin = createsTrigger ? tokens.findIndex((token) => isKeyword(token, 'BEGIN')) : -1
  let depth = 0
  const addScope = (start: number, relation: TableScope['relation']): number => {
    const parts = qualifiedNameIndices(tokens, start)
    const nameIndex = parts[parts.length - 1]
    if (nameIndex === undefined) return start
    const name = tokens[nameIndex]!.text
    let alias = name
    let aliasIndex: number | undefined
    let end = nameIndex
    if (relation !== 'reference') {
      if (isKeyword(tokens[nameIndex + 1], 'AS') && tokens[nameIndex + 2]?.type === 'ident') {
        alias = tokens[nameIndex + 2]!.text
        aliasIndex = nameIndex + 2
        end = nameIndex + 2
      } else if (tokens[nameIndex + 1]?.type === 'ident' && !isUnquotedKeyword(tokens[nameIndex + 1]) && tokens[nameIndex + 1]!.text !== '(') {
        alias = tokens[nameIndex + 1]!.text
        aliasIndex = nameIndex + 1
        end = nameIndex + 1
      }
    }
    scopes.push({ name, alias, ...(aliasIndex !== undefined ? { aliasIndex } : {}), start: nameIndex, depth, relation })
    return end
  }

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!
    if (token.type === 'punct' && token.text === ')') depth--
    const keyword = upper(token)
    if (keyword === 'FROM' || keyword === 'JOIN') addScope(index + 1, 'from')
    else if (keyword === 'INTO') addScope(index + 1, 'target')
    else if (keyword === 'UPDATE') {
      let start = index + 1
      while (['OR', 'ROLLBACK', 'ABORT', 'REPLACE', 'IGNORE', 'FAIL'].some((entry) => isKeyword(tokens[start], entry))) start++
      addScope(start, 'target')
    } else if (keyword === 'REFERENCES') addScope(index + 1, 'reference')
    else if (keyword === 'ON' && createsTrigger && index < triggerBegin) addScope(index + 1, 'owner')
    else if (keyword === ',' && scopes.some((scope) => scope.depth === depth && scope.relation === 'from')) {
      let previous = index - 1
      while (previous >= 0 && !(tokens[previous]?.type === 'punct' && tokens[previous]!.text === ';')) previous--
      if (scopes.some((scope) => scope.depth === depth && scope.relation === 'from' && scope.start > previous)) {
        addScope(index + 1, 'from')
      }
    }
    if (token.type === 'punct' && token.text === '(') depth++
  }
  return scopes
}

function tokenDepths(tokens: Token[]): number[] {
  const depths: number[] = []
  let depth = 0
  for (const token of tokens) {
    depths.push(depth)
    if (token.type !== 'punct') continue
    if (token.text === '(') depth++
    else if (token.text === ')') depth--
  }
  return depths
}

function rewrittenIdentifier(token: Token, replacement: string): string {
  if (token.quoted) {
    const quote = token.raw[0]
    if (quote === '`') return `\`${replacement.replace(/`/g, '``')}\``
    if (quote === '[' && !replacement.includes(']')) return `[${replacement}]`
    return quoteIdent(replacement)
  }
  return /^[A-Za-z_][A-Za-z0-9_$]*$/.test(replacement) && !SQL_KEYWORDS.has(replacement.toUpperCase())
    ? replacement
    : quoteIdent(replacement)
}

export function rewriteSqlIdentifiers(sql: string, mapping: SqlIdentifierMapping): string {
  const maps = splitIdentifierMapping(mapping)
  if (!maps.generic?.size && !maps.tables?.size && !maps.columns?.size && !maps.columnMaps?.size) return sql

  const tokens = tokenize(sql)
  const declarations = declarationIndices(tokens)
  const tableReferences = tableReferenceIndices(tokens)
  const scopes = collectTableScopes(tokens)
  const depths = tokenDepths(tokens)
  const replacements: Array<{ start: number; end: number; raw: string }> = []
  const columnMapFor = (name: string | undefined): ReadonlyMap<string, string> | undefined => (
    name ? maps.columnMaps?.get(name.toLowerCase()) ?? maps.columnMaps?.get(name.split('.').at(-1)!.toLowerCase()) : undefined
  )

  const scopedReplacement = (index: number): string | undefined => {
    if (!maps.columnMaps?.size) return maps.columns?.get(tokens[index]!.text.toLowerCase())
    const token = tokens[index]!
    const depth = depths[index] ?? 0
    const previous = tokens[index - 1]
    const qualifier = tokens[index - 2]
    if (previous?.text === '.') {
      if (upper(qualifier) === 'NEW' || upper(qualifier) === 'OLD') {
        return columnMapFor(maps.defaultTable)?.get(token.text.toLowerCase())
      }
      const scope = scopes.findLast((candidate) => (
        candidate.depth === depth
        && candidate.start < index
        && (candidate.alias.toLowerCase() === qualifier?.text.toLowerCase() || candidate.name.toLowerCase() === qualifier?.text.toLowerCase())
      ))
      return columnMapFor(scope?.name)?.get(token.text.toLowerCase())
    }

    for (const scope of scopes.toReversed()) {
      if (scope.depth !== depth || scope.start >= index || (scope.relation !== 'target' && scope.relation !== 'reference')) continue
      const open = scope.start + 1
      if (tokens[open]?.type !== 'punct' || tokens[open]!.text !== '(') continue
      const close = findMatchingParen(tokens, open)
      if (index > open && index < close) return columnMapFor(scope.name)?.get(token.text.toLowerCase())
    }

    let boundary = -1
    for (let cursor = index - 1; cursor >= 0; cursor--) {
      if (depths[cursor] !== depth) continue
      if (tokens[cursor]?.type === 'punct' && tokens[cursor]!.text === ';') {
        boundary = cursor
        break
      }
      if (isKeyword(tokens[cursor], 'BEGIN') || isKeyword(tokens[cursor], 'END')) {
        boundary = cursor
        break
      }
    }
    let statementEnd = tokens.length
    for (let cursor = index + 1; cursor < tokens.length; cursor++) {
      if (depths[cursor] !== depth) continue
      if ((tokens[cursor]?.type === 'punct' && tokens[cursor]!.text === ';')
        || isKeyword(tokens[cursor], 'BEGIN') || isKeyword(tokens[cursor], 'END')) {
        statementEnd = cursor
        break
      }
    }
    const visible = scopes.filter((scope) => scope.depth === depth && scope.start > boundary && scope.start < statementEnd)
    const defaultMap = columnMapFor(maps.defaultTable)
    const candidates = visible.map((scope) => columnMapFor(scope.name))
    if (defaultMap && !visible.some((scope) => scope.name.toLowerCase() === maps.defaultTable?.toLowerCase())) {
      candidates.push(defaultMap)
    }
    const replacements = new Set(candidates.map((columns) => columns?.get(token.text.toLowerCase())).filter((value): value is string => Boolean(value)))
    if (replacements.size === 1) return [...replacements][0]
    if (replacements.size > 1 || candidates.length === 1) return candidates[0]?.get(token.text.toLowerCase())
    return maps.columns?.get(token.text.toLowerCase())
  }

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!
    if (token.type !== 'ident' || declarations.has(index) || isUnquotedKeyword(token)) continue
    if (upper(tokens[index - 1]) === 'COLLATE') continue
    if (tokens[index + 1]?.type === 'punct' && tokens[index + 1]!.text === '(' && tokens[index - 1]?.text !== '.' && !tableReferences.has(index)) continue

    const replacement = maps.generic
      ? maps.generic.get(token.text.toLowerCase())
      : tableReferences.has(index) || tokens[index + 1]?.text === '.'
        ? maps.tables?.get(token.text.toLowerCase())
        : scopedReplacement(index)
    if (!replacement) continue
    replacements.push({ start: token.start, end: token.end, raw: rewrittenIdentifier(token, replacement) })
  }

  let rewritten = sql
  for (const replacement of replacements.toReversed()) {
    rewritten = `${rewritten.slice(0, replacement.start)}${replacement.raw}${rewritten.slice(replacement.end)}`
  }
  return rewritten
}
