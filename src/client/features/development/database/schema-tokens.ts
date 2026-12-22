/** SQL schema parser token types, keywords, and tokenizer helpers. */
export interface Token {
  type: 'ident' | 'string' | 'number' | 'punct'
  text: string
  raw: string
  quoted: boolean
  start: number
  end: number
  source?: string
}

export const COLUMN_CONSTRAINTS = new Set([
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

export const WORD_CHAR = /[\p{L}\p{N}_$]/u

export const DIGIT = /[0-9]/

export const OPERATORS = new Set(['||', '->', '->>', '<=', '>=', '!=', '==', '<>', '<<', '>>'])

export const SQL_KEYWORDS = new Set([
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
