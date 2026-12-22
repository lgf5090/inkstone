import type { InertText, DocBlock, Range } from './user-script-scan-parse'

import { makeInert, splitTopLevel, skipSpace, identifierAt, matchingBracket } from './user-script-scan-parse'
export * from './user-script-scan-parse'

const DYNAMIC_REQUIRE = 'dynamic'

export interface UserScriptParamDoc {
  name: string
  description: string
}

export interface UserScriptDocs {
  summary: string
  params: UserScriptParamDoc[]
  returns: string
}

export interface UserScriptMember {
  name: string
  /** Whether the text says this value is callable. A member that cannot be seen to be a function is refused. */
  callable: boolean
  params: string[]
  docs: UserScriptDocs
}

export type UserScriptExportKind = 'function' | 'object' | 'class' | 'none'

export interface UserScriptSurface {
  kind: UserScriptExportKind
  /** Members of an object export, in source order; empty for any other kind. */
  members: UserScriptMember[]
  /** Parameters of a function export; empty for any other kind. */
  params: string[]
  docs: UserScriptDocs
  /**
   * False when a member list may be missing names — a spread, a computed key, an entry the scanner could not
   * read. Upstream gets these right by parsing with `acorn`; this app does not depend on it (plan §D8), so an
   * unseen name is a name that does not exist rather than a guess.
   */
  membersComplete: boolean
  /** Every `require(…)` specifier the body mentions, in source order, duplicates removed. */
  requires: string[]
}

export function scanUserScript(source: string): UserScriptSurface {
  const inert = makeInert(source)
  const requires = findRequires(inert, source)
  const chosen = chosenExport(findExportAssignments(inert))
  if (!chosen) return { kind: 'none', members: [], params: [], docs: emptyDocs(), membersComplete: true, requires }

  if (chosen.kind === 'members') {
    // `exports.a = …; exports.b = …`: the object is the sum of its writes, each documented by its own block.
    const read = chosen.sites.map((site) => readMemberSite(inert, source, site))
    const missing = read.some((one) => one === null)
    return {
      kind: 'object',
      members: dedupeMembers(read.filter((one): one is UserScriptMember => one !== null)),
      params: [],
      docs: docsAttachedTo(inert, earliestStatement(chosen.sites)),
      membersComplete: !missing,
      requires,
    }
  }

  const value = readValueAt(inert, source, chosen.site.valueAt, 0)
  // `module.exports = doSomething;` — the shape upstream's own guide teaches — is only readable through the
  // declaration the name refers to, and one hop is as far as this scanner chases. The block above *that*
  // declaration is the script's documentation, because that is where the reader wrote it.
  const declaration = value.kind === 'identifier' ? findDeclaration(inert.text, value.name) : null
  const surface = declaration ? resolveIdentifier(inert, source, value.name, 1) : value
  const docs = docsAttachedTo(inert, declaration ? declaration.statementAt : chosen.site.statementAt)
  if (surface.kind === 'class') {
    return { kind: 'class', members: [], params: [], docs, membersComplete: true, requires }
  }
  if (surface.kind === 'function') {
    return {
      kind: 'function',
      members: [],
      params: paramsFor(surface.params, surface.complete, docs),
      docs,
      membersComplete: true,
      requires,
    }
  }
  if (surface.kind === 'object') {
    return {
      kind: 'object',
      members: dedupeMembers(surface.members),
      params: [],
      docs,
      membersComplete: surface.complete,
      requires,
    }
  }
  // An export this scanner cannot classify — `module.exports = require('./x')`, a call expression, a chain of
  // re-exports — has no readable surface. Upstream would run it and find out; here the script is reported as
  // unreadable rather than called on a guess.
  return { kind: 'none', members: [], params: [], docs, membersComplete: false, requires }
}

interface ExportSite {
  /** Offset of the assigned expression: what a preceding `/** … *\/` block documents. */
  statementAt: number
  /** Offset of the first character after `=`, which is the value. */
  valueAt: number
  /** The member name for an `exports.<name> = …` write, or `''` for a whole-export assignment. */
  member: string
}

type ChosenExport =
  | { kind: 'single'; site: ExportSite }
  | { kind: 'members'; sites: ExportSite[] }

function findExportAssignments(inert: InertText): ExportSite[] {
  const found: ExportSite[] = []
  const pattern = /\b(?:(module)\s*\.\s*)?exports(?:\s*\.\s*([A-Za-z_$][\w$]*))?\s*=(?!=)/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(inert.text)) !== null) {
    // `.exports` reached through some other object (`state.exports = …`) is not the CJS binding.
    if (inert.text[match.index - 1] === '.') continue
    const member = match[2] ?? ''
    // A bare `exports = value` rebinds the wrapper's own parameter, which is not an export at all: upstream's
    // runtime keeps reading the object it was handed, so the only conservative reading is to ignore it.
    if (member === '' && match[1] === undefined) continue
    const equals = match.index + match[0].length - 1
    found.push({
      statementAt: match.index,
      valueAt: skipSpace(inert.text, equals + 1),
      member,
    })
  }
  return found
}

function chosenExport(sites: ExportSite[]): ChosenExport | null {
  const defaults = sites.filter((one) => one.member === 'default')
  const whole = sites.filter((one) => one.member === '')
  const members = sites.filter((one) => one.member !== '' && one.member !== 'default')
  const winner = defaults.length > 0 ? defaults[defaults.length - 1]! : whole.length > 0 ? whole[whole.length - 1]! : null
  if (winner) return { kind: 'single', site: winner }
  if (members.length === 0) return null
  // Keep the last write per name, the way the object would read at run time.
  const byName = new Map<string, ExportSite>()
  for (const site of members) byName.set(site.member, site)
  return { kind: 'members', sites: [...byName.values()] }
}

function docsAttachedTo(inert: InertText, statementAt: number): UserScriptDocs {
  const block = docBefore(inert, statementAt)
  return block ? parseDocBlock(block) : emptyDocs()
}

function earliestStatement(sites: ExportSite[]): number {
  return sites.reduce((earliest, site) => Math.min(earliest, site.statementAt), Number.POSITIVE_INFINITY)
}

interface ValueShape {
  kind: 'function' | 'object' | 'class' | 'identifier' | 'unknown'
  /** The local name a value was assigned from, for one level of `module.exports = name`. */
  name: string
  params: string[]
  members: UserScriptMember[]
  /** Whether `params`/`members` are the whole truth for this value. */
  complete: boolean
}

function unknownValue(): ValueShape {
  return { kind: 'unknown', name: '', params: [], members: [], complete: false }
}

function readValueAt(inert: InertText, source: string, at: number, depth: number): ValueShape {
  const start = skipSpace(inert.text, at)
  const word = identifierAt(inert.text, start)
  if (word === 'function') return readFunctionHeader(inert, start + word.length)
  if (word === 'async') {
    const inner = readValueAt(inert, source, start + word.length, depth)
    return inner.kind === 'function' ? inner : unknownValue()
  }
  if (word === 'class') return { ...unknownValue(), kind: 'class' }
  if (inert.text[start] === '{') return readObjectLiteral(inert, source, start, depth)
  if (inert.text[start] === '(') {
    const close = matchingBracket(inert.text, start, '(', ')')
    if (close < 0 || !arrowAfter(inert.text, close + 1)) return unknownValue()
    const params = readParams(inert.text, start, close)
    return { kind: 'function', name: '', params: params.names, members: [], complete: params.complete }
  }
  if (word) {
    const after = skipSpace(inert.text, start + word.length)
    if (inert.text.slice(after, after + 2) === '=>') {
      return { kind: 'function', name: '', params: [word], members: [], complete: true }
    }
    if (depth >= 1) return unknownValue()
    return { kind: 'identifier', name: word, params: [], members: [], complete: true }
  }
  return unknownValue()
}

function readFunctionHeader(inert: InertText, at: number): ValueShape {
  let cursor = skipSpace(inert.text, at)
  if (inert.text[cursor] === '*') cursor = skipSpace(inert.text, cursor + 1)
  const name = identifierAt(inert.text, cursor)
  if (name) cursor = skipSpace(inert.text, cursor + name.length)
  if (inert.text[cursor] !== '(') return unknownValue()
  const close = matchingBracket(inert.text, cursor, '(', ')')
  if (close < 0) return unknownValue()
  const params = readParams(inert.text, cursor, close)
  return { kind: 'function', name, params: params.names, members: [], complete: params.complete }
}

function arrowAfter(text: string, at: number): boolean {
  const cursor = skipSpace(text, at)
  return text.slice(cursor, cursor + 2) === '=>'
}

function readObjectLiteral(inert: InertText, source: string, at: number, depth: number): ValueShape {
  const close = matchingBracket(inert.text, at, '{', '}')
  if (close < 0) return unknownValue()
  const members: UserScriptMember[] = []
  let complete = true
  for (const entry of splitTopLevel(inert.text, at + 1, close, ',')) {
    const parsed = readObjectEntry(inert, source, entry, depth)
    if (!parsed) {
      complete = false
      continue
    }
    if (parsed.spread) complete = false
    else if (!members.some((one) => one.name === parsed.member.name)) members.push(parsed.member)
  }
  return { kind: 'object', name: '', params: [], members, complete }
}

interface ObjectEntryResult {
  member: UserScriptMember
  /** True for `…shared`, which contributes names this scanner cannot know. */
  spread?: boolean
}

function readObjectEntry(inert: InertText, source: string, entry: Range, depth: number): ObjectEntryResult | null {
  const start = skipSpace(inert.text, entry.from)
  if (inert.text.startsWith('...', start)) return { member: unnamedMember(), spread: true }
  const key = readKey(inert, source, start)
  if (!key) return null
  const cursor = skipSpace(inert.text, key.after)
  if (inert.text[cursor] === ':') {
    return { member: readMember(inert, source, key.name, skipSpace(inert.text, cursor + 1), key.start, depth) }
  }
  if (inert.text[cursor] === '(') {
    // `{ two(a, b) {} }` — a shorthand method, which is a function by construction.
    const close = matchingBracket(inert.text, cursor, '(', ')')
    const params = close < 0 ? { names: [], complete: false } : readParams(inert.text, cursor, close)
    const docs = docsForEntry(inert, key.start, params.names)
    return { member: member(key.name, true, paramsFor(params.names, params.complete, docs), docs) }
  }
  if (BARE_IDENTIFIER.test(key.name) && skipSpace(inert.text, key.after) >= entry.to) {
    // `{ helper }` — the value is a local of the same name, so its declaration says what it is.
    return { member: readMemberFrom(inert, source, key.name, { ...unknownValue(), kind: 'identifier', name: key.name }, key.start) }
  }
  return null
}

function readKey(inert: InertText, source: string, at: number): { name: string; start: number; after: number } | null {
  const text = inert.text
  const start = skipSpace(text, at)
  const first = text[start]
  if (first === '[') return null
  const quote = first === '"' || first === "'" ? first : null
  if (quote) {
    const end = text.indexOf(quote, start + 1)
    if (end < 0) return null
    return { name: source.slice(start + 1, end), start, after: end + 1 }
  }
  const word = identifierAt(text, start)
  if (!word) return null
  if (word === 'get' || word === 'set') {
    // `{ get: fn }` is a key called `get`; `{ get() {} }` and `{ get x() {} }` are accessors.
    const afterWord = skipSpace(text, start + word.length)
    if (text[afterWord] !== ':') return null
    return { name: word, start, after: afterWord }
  }
  return { name: word, start, after: start + word.length }
}

const BARE_IDENTIFIER = /^[A-Za-z_$][\w$]*$/

function readMember(
  inert: InertText,
  source: string,
  name: string,
  valueAt: number,
  statementAt: number,
  depth: number,
): UserScriptMember {
  return readMemberFrom(inert, source, name, readValueAt(inert, source, valueAt, depth), statementAt)
}

function readMemberFrom(
  inert: InertText,
  source: string,
  name: string,
  value: ValueShape,
  statementAt: number,
): UserScriptMember {
  const shape = value.kind === 'identifier' ? resolveIdentifier(inert, source, value.name, 1) : value
  const docs = docsForEntry(inert, statementAt, shape.params)
  return member(name, shape.kind === 'function', paramsFor(shape.params, shape.complete, docs), docs)
}

function readMemberSite(inert: InertText, source: string, site: ExportSite): UserScriptMember | null {
  const value = readValueAt(inert, source, site.valueAt, 0)
  if (value.kind === 'unknown') return null
  return readMemberFrom(inert, source, site.member, value, site.statementAt)
}

function member(name: string, callable: boolean, params: string[], docs: UserScriptDocs): UserScriptMember {
  return { name, callable, params, docs }
}

function unnamedMember(): UserScriptMember {
  return { name: '', callable: false, params: [], docs: emptyDocs() }
}

function dedupeMembers(members: UserScriptMember[]): UserScriptMember[] {
  const seen = new Set<string>()
  return members.filter((one) => {
    if (seen.has(one.name)) return false
    seen.add(one.name)
    return true
  })
}

function resolveIdentifier(inert: InertText, source: string, name: string, depth: number): ValueShape {
  if (!name) return unknownValue()
  const declaration = findDeclaration(inert.text, name)
  if (!declaration) return unknownValue()
  if (declaration.kind === 'function') return readFunctionHeader(inert, declaration.at)
  if (declaration.kind === 'class') return { ...unknownValue(), kind: 'class' }
  return readValueAt(inert, source, declaration.at, depth)
}

interface Declaration {
  kind: 'function' | 'class' | 'value'
  /** Offset of what to read: the parameter list for a function, the value for an initialiser. */
  at: number
  /** Offset of the `function`/`class`/`const` keyword, which is what a documentation block sits above. */
  statementAt: number
}

function findDeclaration(text: string, name: string): Declaration | null {
  const escaped = name.replace(/\$/g, '\\$')
  const header = lastMatch(text, new RegExp(`\\bfunction\\s+(?:\\*\\s*)?${escaped}\\s*\\(`, 'g'))
  if (header) return { kind: 'function', at: header.index + header[0].length - 1, statementAt: header.index }
  const classHeader = lastMatch(text, new RegExp(`\\bclass\\s+${escaped}\\b`, 'g'))
  if (classHeader) return { kind: 'class', at: classHeader.index, statementAt: classHeader.index }
  const initialiser = lastMatch(text, new RegExp(`\\b(?:const|let|var)\\s+${escaped}\\s*=(?!=)`, 'g'))
  if (initialiser) {
    return { kind: 'value', at: skipSpace(text, initialiser.index + initialiser[0].length), statementAt: initialiser.index }
  }
  return null
}

function lastMatch(text: string, pattern: RegExp): RegExpExecArray | null {
  let match: RegExpExecArray | null
  let last: RegExpExecArray | null = null
  while ((match = pattern.exec(text)) !== null) last = match
  return last
}

function readParams(text: string, open: number, close: number): { names: string[]; complete: boolean } {
  const names: string[] = []
  let complete = true
  for (const part of splitTopLevel(text, open + 1, close, ',')) {
    const raw = text.slice(part.from, part.to).trim()
    if (!raw) continue
    const name = parameterName(raw)
    if (name === null) {
      complete = false
      continue
    }
    names.push(name)
  }
  return { names, complete }
}

function parameterName(raw: string): string | null {
  const text = raw.startsWith('...') ? raw.slice(3).trim() : raw
  if (!text || text.startsWith('{') || text.startsWith('[')) return null
  const head = text.split(/[=:]/, 1)[0]!.trim()
  return BARE_IDENTIFIER.test(head) ? head : null
}

function paramsFor(params: string[], complete: boolean, docs: UserScriptDocs): string[] {
  if (complete) return params
  return docs.params.length > 0 ? docs.params.map((one) => one.name) : params
}

function docsForEntry(inert: InertText, at: number, params: string[]): UserScriptDocs {
  const block = docBefore(inert, at)
  if (!block) return { ...emptyDocs(), params: params.map((one) => ({ name: one, description: '' })) }
  const docs = parseDocBlock(block)
  if (docs.params.length === 0 && params.length > 0) {
    return { ...docs, params: params.map((one) => ({ name: one, description: '' })) }
  }
  return docs
}

function docBefore(inert: InertText, at: number): DocBlock | null {
  for (let index = inert.docs.length - 1; index >= 0; index--) {
    const doc = inert.docs[index]!
    if (doc.end > at) continue
    return /^\s*$/.test(inert.text.slice(doc.end, at)) ? doc : null
  }
  return null
}

function emptyDocs(): UserScriptDocs {
  return { summary: '', params: [], returns: '' }
}

function parseDocBlock(block: DocBlock): UserScriptDocs {
  const summary: string[] = []
  const params: UserScriptParamDoc[] = []
  const returns: string[] = []
  let bucket: 'summary' | 'params' | 'returns' = 'summary'
  for (const raw of block.body.split('\n')) {
    const line = raw.replace(/^\s*\*?\s?/, '').trimEnd()
    for (const part of line.split(/(?=@\w+)/)) {
      if (!part) continue
      const tag = /^@(\w+)([\s\S]*)$/.exec(part)
      if (tag) {
        const rest = tag[2]!.trim()
        if (tag[1] === 'param') {
          bucket = 'params'
          params.push(parseParamTag(rest))
        } else if (tag[1] === 'returns' || tag[1] === 'return') {
          bucket = 'returns'
          if (rest) returns.push(rest)
        } else {
          // Any other tag (`@example`, `@author`) ends the summary and publishes nothing.
          bucket = 'summary'
        }
        continue
      }
      if (bucket === 'summary') summary.push(part)
      else if (bucket === 'returns') returns.push(part)
    }
  }
  return { summary: summary.join('\n').trim(), params, returns: returns.join(' ').trim() }
}

const PARAM_TAG = /^(?:\{[^}]*\}\s*)?(\[[^\]]*\]|[\w$.]+)\s*[-–—]?\s*([\s\S]*)$/

function parseParamTag(rest: string): UserScriptParamDoc {
  const parsed = PARAM_TAG.exec(rest)
  if (!parsed) return { name: rest, description: '' }
  const raw = parsed[1]!.replace(/^\[|\]$/g, '').split('=')[0]!.trim()
  const name = raw.includes('.') ? raw.slice(0, raw.indexOf('.')) : raw
  return { name, description: parsed[2]!.trim() }
}

function findRequires(inert: InertText, source: string): string[] {
  const found: string[] = []
  const pattern = /\brequire\s*\(\s*/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(inert.text)) !== null) {
    if (inert.text[match.index - 1] === '.') continue
    const at = match.index + match[0].length
    const specifier = quotedAt(inert.text, source, at)
    const value = specifier === null ? DYNAMIC_REQUIRE : specifier
    if (!found.includes(value)) found.push(value)
  }
  return found
}

function quotedAt(inertText: string, source: string, at: number): string | null {
  const quote = inertText[at]
  if (quote !== '"' && quote !== "'" && quote !== '`') return null
  const end = inertText.indexOf(quote, at + 1)
  if (end < 0) return null
  return source.slice(at + 1, end)
}
