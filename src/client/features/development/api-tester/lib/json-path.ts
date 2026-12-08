/**
 * A small read-only JSON path, sized for the response panel.
 *
 * It answers "where is the value I am looking at" without pulling a query language into the bundle:
 * dotted keys, numeric indexes, bracket keys and a `*` wildcard are enough to land on any node of a
 * response, and every other spelling is reported as a syntax error rather than guessed at.
 */
type Token = { kind: 'key'; key: string } | { kind: 'index'; index: number } | { kind: 'wildcard' }

export interface JsonPathResult {
  /** The value the path landed on; a path with a wildcard always answers with an array. */
  value: unknown
  found: boolean
  /** Whether the expression asked for several nodes, so callers can present an array rather than one. */
  many: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function tokenize(expression: string): Token[] {
  const source = expression.trim()
  let index = 0
  if (source.startsWith('$')) index = 1
  const tokens: Token[] = []

  // A path may start at a key (`data.items`) rather than at the root (`$.data.items`).
  if (index < source.length && source[index] !== '.' && source[index] !== '[') {
    const start = index
    while (index < source.length && source[index] !== '.' && source[index] !== '[') index += 1
    tokens.push({ kind: 'key', key: source.slice(start, index) })
  }

  while (index < source.length) {
    const char = source[index]
    if (char === '.') {
      index += 1
      if (source[index] === '*') {
        tokens.push({ kind: 'wildcard' })
        index += 1
        continue
      }
      const start = index
      while (index < source.length && source[index] !== '.' && source[index] !== '[') index += 1
      if (index === start) throw new SyntaxError(expression)
      tokens.push({ kind: 'key', key: source.slice(start, index) })
      continue
    }
    if (char === '[') {
      const end = source.indexOf(']', index)
      if (end === -1) throw new SyntaxError(expression)
      const inner = source.slice(index + 1, end).trim()
      if (inner === '*') tokens.push({ kind: 'wildcard' })
      else if (/^\d+$/.test(inner)) tokens.push({ kind: 'index', index: Number(inner) })
      else if (/^(['"]).*\1$/.test(inner)) tokens.push({ kind: 'key', key: inner.slice(1, -1) })
      else throw new SyntaxError(expression)
      index = end + 1
      continue
    }
    throw new SyntaxError(expression)
  }

  if (tokens.length === 0) throw new SyntaxError(expression)
  return tokens
}

/** Reads one path out of a parsed JSON value. Throws `SyntaxError` for a path it cannot read. */
export function readJsonPath(root: unknown, expression: string): JsonPathResult {
  const tokens = tokenize(expression)
  const many = tokens.some((token) => token.kind === 'wildcard')
  let current: unknown[] = [root]

  for (const token of tokens) {
    const next: unknown[] = []
    for (const node of current) {
      if (token.kind === 'key') {
        if (isRecord(node) && Object.prototype.hasOwnProperty.call(node, token.key)) next.push(node[token.key])
        continue
      }
      if (token.kind === 'index') {
        if (Array.isArray(node) && token.index < node.length) next.push(node[token.index])
        continue
      }
      if (Array.isArray(node)) next.push(...node)
      else if (isRecord(node)) next.push(...Object.values(node))
    }
    if (next.length === 0) return { value: undefined, found: false, many }
    current = next
  }

  return { value: many ? current : current[0], found: true, many }
}
