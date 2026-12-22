

export interface DocBlock {
  /** Offset just past the closing `*\/`. */
  end: number
  /** The block's inner text, comment markers removed, lines as written. */
  body: string
}

export interface InertText {
  /**
   * The source with comments and regex literals replaced by spaces, and string and template bodies replaced by
   * spaces with their delimiters kept — so a specifier or a quoted key can still be sliced out of the original.
   * Length is preserved, which is what lets every offset found here be used against the source.
   */
  text: string
  /** Every `/** … *\/` block, in source order. */
  docs: DocBlock[]
}

export function makeInert(source: string): InertText {
  const out = source.split('')
  const docs: DocBlock[] = []

  const blank = (from: number, to: number): void => {
    for (let i = from; i < to && i < source.length; i++) if (source[i] !== '\n') out[i] = ' '
  }
  const lineEnd = (from: number): number => {
    const next = source.indexOf('\n', from)
    return next < 0 ? source.length : next
  }

  /**
   * Code, until the end of the file or until the `}` that closes the interpolation this was called from.
   *
   * `scanCode` and `scanLiteral` call each other, which is what gets `${ … }` right: an interpolation is code
   * again, so a template literal nested inside it is a literal, and a string inside *that* is a string. The
   * recursion follows the nesting the reader wrote, and nothing else.
   */
  function scanCode(at: number, insideInterpolation: boolean): number {
    let index = at
    let braceDepth = 0
    while (index < source.length) {
      const char = source[index]!
      const next = source[index + 1]
      if (insideInterpolation && char === '}' && braceDepth === 0) {
        // The brace belongs to the template's text, so it goes blank and the literal carries on.
        out[index] = ' '
        return index + 1
      }
      if (char === '/' && next === '/') {
        const stop = lineEnd(index)
        blank(index, stop)
        index = stop
        continue
      }
      if (char === '/' && next === '*') {
        const closing = source.indexOf('*/', index + 2)
        const stop = closing < 0 ? source.length : closing + 2
        // `/**` and nothing else before the next character is the doc form; `/***` is a comment that happens
        // to start with a star, and upstream's TSDoc parser would not read it as documentation either.
        if (source[index + 2] === '*' && source[index + 3] !== '/') {
          docs.push({ end: stop, body: source.slice(index + 3, closing < 0 ? stop : closing) })
        }
        blank(index, stop)
        index = stop
        continue
      }
      if (char === '"' || char === "'" || char === '`') {
        index = scanLiteral(index, char)
        continue
      }
      if (char === '/' && startsRegex(source, index)) {
        const end = blankRegex(source, out, index, lineEnd)
        index = end > index ? end : index + 1
        continue
      }
      if (char === '{') braceDepth++
      if (char === '}') braceDepth = Math.max(0, braceDepth - 1)
      index++
    }
    return index
  }

  /**
   * A string, single-quoted string or template literal, blanked between its quotes.
   *
   * The delimiters stay, because a module specifier and a quoted key have to be read out of the original text
   * afterwards. A quoted string that meets a newline stops there: in JavaScript it cannot span lines, so
   * stopping is both the correct reading and the reason a mis-detected quote cannot blank a whole file. A
   * template literal keeps its newlines, because it may genuinely span them.
   */
  function scanLiteral(at: number, quote: string): number {
    const template = quote === '`'
    let index = at + 1
    while (index < source.length) {
      const char = source[index]!
      if (char === '\\') {
        out[index] = ' '
        if (index + 1 < source.length && source[index + 1] !== '\n') out[index + 1] = ' '
        index += 2
        continue
      }
      if (char === quote) {
        out[index] = quote
        return index + 1
      }
      if (char === '\n') return template ? index + 1 : index
      if (template && char === '$' && source[index + 1] === '{') {
        blank(index, index + 2)
        index = scanCode(index + 2, true)
        continue
      }
      out[index] = ' '
      index++
    }
    return index
  }

  scanCode(0, false)
  return { text: out.join(''), docs }
}

export function blankRegex(source: string, out: string[], at: number, lineEnd: (from: number) => number): number {
  const stop = lineEnd(at)
  let index = at + 1
  let inClass = false
  while (index < stop) {
    const char = source[index]!
    if (char === '\\') {
      index += 2
      continue
    }
    if (char === '[') inClass = true
    else if (char === ']') inClass = false
    else if (char === '/' && !inClass) {
      for (let i = at; i < index + 1; i++) out[i] = ' '
      return index + 1
    }
    index++
  }
  return at
}

export function startsRegex(source: string, at: number): boolean {
  let cursor = at - 1
  while (cursor >= 0 && /\s/.test(source[cursor]!)) cursor--
  if (cursor < 0) return true
  const previous = source[cursor]!
  if (/[A-Za-z0-9_$]/.test(previous)) {
    const end = cursor
    while (cursor >= 0 && /[\w$]/.test(source[cursor]!)) cursor--
    return REGEX_KEYWORDS.has(source.slice(cursor + 1, end + 1).toLowerCase())
  }
  return REGEX_AFTER.has(previous)
}

export const REGEX_AFTER = new Set(['(', ',', '=', ':', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '^', '<', '>', '~', '['])

export const REGEX_KEYWORDS = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'case',
  'do',
  'else',
  'yield',
  'await',
])

export interface Range {
  from: number
  to: number
}

export function splitTopLevel(text: string, from: number, to: number, separator: string): Range[] {
  const ranges: Range[] = []
  let depth = 0
  let start = from
  const push = (end: number): void => {
    if (text.slice(start, end).trim()) ranges.push({ from: start, to: end })
  }
  for (let index = from; index < to; index++) {
    const char = text[index]
    if (char === '(' || char === '[' || char === '{') depth++
    else if (char === ')' || char === ']' || char === '}') depth--
    else if (char === separator && depth === 0) {
      push(index)
      start = index + 1
    }
  }
  push(to)
  return ranges
}

export function skipSpace(text: string, at: number): number {
  let index = at
  while (index < text.length && /\s/.test(text[index]!)) index++
  return index
}

export function identifierAt(text: string, at: number): string {
  let index = at
  if (index >= text.length || !/[A-Za-z_$]/.test(text[index]!)) return ''
  while (index < text.length && /[\w$]/.test(text[index]!)) index++
  return text.slice(at, index)
}

export function matchingBracket(text: string, open: number, opening: string, closing: string): number {
  let depth = 0
  for (let index = open; index < text.length; index++) {
    const char = text[index]
    if (char === opening) depth++
    else if (char === closing) {
      depth--
      if (depth === 0) return index
    }
  }
  return -1
}
