/**
 * Reading the three snippet formats a reader is likely to arrive with.
 *
 * The parsers are pure and deliberately lenient about the wrapper — masscode has shipped more than
 * one top-level shape, and a VS Code snippet is an object keyed by title rather than a list — but
 * strict about what a snippet must have: a title and at least one non-empty file. A file that cannot
 * be named is given one from its language, and a file that cannot be read is skipped rather
 * than invented.
 */

import { defaultFileNames, isScriptLanguage, languageFromFileName, type ScriptLanguageId } from './languages'
import type { ScriptImportEntry, ScriptImportFile, ScriptImportSource } from './types'

export const MAX_IMPORT_ENTRIES = 500
export const MAX_FILES_PER_ENTRY = 32
export const MAX_IMPORT_CONTENT_CHARS = 512_000

const VS_CODE_SCOPES: Record<ScriptLanguageId, string> = {
  shell: 'shellscript',
  powershell: 'powershell',
  python: 'python',
  javascript: 'javascript',
  typescript: 'typescript',
  json: 'jsonc',
  yaml: 'yaml',
  toml: 'toml',
  sql: 'sql',
  markdown: 'markdown',
  ruby: 'ruby',
  go: 'go',
  rust: 'rust',
  php: 'php',
  lua: 'lua',
  batch: 'bat',
  dockerfile: 'dockerfile',
  text: 'plaintext',
}

const SCRIPT_LANGUAGES_BY_SCOPE = new Map(
  Object.entries(VS_CODE_SCOPES).map(([language, scope]) => [scope, language as ScriptLanguageId]),
)

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function tagsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    const tag = typeof item === 'string'
      ? item
      : typeof record(item)?.name === 'string'
        ? String(record(item)!.name)
        : ''
    const clean = tag.trim().replace(/^#+/, '').slice(0, 64)
    if (clean && !out.includes(clean) && out.length < 12) out.push(clean)
  }
  return out
}

function languageOf(value: unknown, fileName: string): ScriptLanguageId {
  if (isScriptLanguage(value)) return value
  if (typeof value === 'string') {
    const fromScope = SCRIPT_LANGUAGES_BY_SCOPE.get(value.split(',')[0]?.trim().toLowerCase() ?? '')
    if (fromScope) return fromScope
  }
  return languageFromFileName(fileName).id
}

function fileOf(name: string | null, language: unknown, content: unknown): ScriptImportFile | null {
  const body = text(content)
  if (!body.trim()) return null
  if (body.length > MAX_IMPORT_CONTENT_CHARS) {
    throw new Error(`A file may hold at most ${MAX_IMPORT_CONTENT_CHARS} characters`)
  }
  const languageId = languageOf(language, name ?? '')
  const fileName = (name?.trim() || defaultFileNames(languageId)[0]!).slice(0, 128)
  return { name: fileName, language: languageId, content: body }
}

function entryOf(
  title: string,
  description: string,
  files: Array<ScriptImportFile | null>,
  tags: string[],
  metadata: Partial<Pick<ScriptImportEntry, 'folder' | 'sourceUrl' | 'notes' | 'isFavorite' | 'isPinned' | 'isDeprecated'>> = {},
): ScriptImportEntry | null {
  const cleanTitle = title.trim().slice(0, 160)
  const usable = files.filter((file): file is ScriptImportFile => file !== null)
  if (usable.length > MAX_FILES_PER_ENTRY) {
    throw new Error(`A snippet may hold at most ${MAX_FILES_PER_ENTRY} files`)
  }
  if (!cleanTitle || !usable.length) return null
  return {
    title: cleanTitle,
    description: description.trim().slice(0, 400),
    tags,
    files: usable,
    ...metadata,
  }
}

function assertEntryCount(value: unknown[]): void {
  if (value.length > MAX_IMPORT_ENTRIES) {
    throw new Error(`An import may hold at most ${MAX_IMPORT_ENTRIES} snippets`)
  }
}

/** masscode: `snippets: [{ name, content: [{ language, value }] }]`, or the older `content` string. */
function parseMasscode(value: unknown): ScriptImportEntry[] {
  const root = Array.isArray(value) ? value : record(value)?.snippets
  if (!Array.isArray(root)) return []
  assertEntryCount(root)
  const entries: ScriptImportEntry[] = []
  for (const item of root) {
    const snippet = record(item)
    if (!snippet) continue
    const title = text(snippet.name) || text(snippet.title)
    const description = text(snippet.description)
    const tags = tagsOf(snippet.tags)
    const files: Array<ScriptImportFile | null> = []
    if (Array.isArray(snippet.content)) {
      if (snippet.content.length > MAX_FILES_PER_ENTRY) {
        throw new Error(`A snippet may hold at most ${MAX_FILES_PER_ENTRY} files`)
      }
      for (const piece of snippet.content) {
        const part = record(piece)
        if (!part) continue
        const language = part.language
        const fileName = text(part.name) || defaultFileNames(languageOf(language, ''))[0]!
        files.push(fileOf(fileName, language, part.value ?? part.content))
      }
    } else if (typeof snippet.content === 'string') {
      const language = snippet.language
      files.push(fileOf(defaultFileNames(languageOf(language, ''))[0]!, language, snippet.content))
    }
    const entry = entryOf(title, description, files, tags)
    if (entry) entries.push(entry)
  }
  return entries
}

/** VS Code: an object keyed by title, each holding `body` as a string or a list of lines. */
function parseVsCode(value: unknown): ScriptImportEntry[] {
  const root = record(value)
  if (!root) return []
  const snippets = Object.entries(root)
  assertEntryCount(snippets)
  const entries: ScriptImportEntry[] = []
  for (const [title, item] of snippets) {
    const snippet = record(item)
    if (!snippet) continue
    const body = Array.isArray(snippet.body)
      ? snippet.body.filter((line): line is string => typeof line === 'string').join('\n')
      : text(snippet.body)
    const scope = text(snippet.scope)
    const language = scope.split(',')[0]?.trim() || undefined
    const files = [fileOf(title.includes('.') ? title : null, language, body)]
    const entry = entryOf(title, text(snippet.description), files, [])
    if (entry) entries.push(entry)
  }
  return entries
}

/** The generic shape this app's own export uses, and the reader-legible one a hand-written file uses. */
function parseGeneric(value: unknown): ScriptImportEntry[] {
  const root = Array.isArray(value) ? value : record(value)?.snippets
  if (!Array.isArray(root)) return []
  assertEntryCount(root)
  const entries: ScriptImportEntry[] = []
  for (const item of root) {
    const snippet = record(item)
    if (!snippet) continue
    const title = text(snippet.title) || text(snippet.name)
    const description = text(snippet.description)
    const tags = tagsOf(snippet.tags)
    const files: Array<ScriptImportFile | null> = []
    if (Array.isArray(snippet.files)) {
      if (snippet.files.length > MAX_FILES_PER_ENTRY) {
        throw new Error(`A snippet may hold at most ${MAX_FILES_PER_ENTRY} files`)
      }
      for (const piece of snippet.files) {
        const part = record(piece)
        if (!part) continue
        files.push(fileOf(text(part.name) || null, part.language, part.content))
      }
    } else {
      const language = snippet.language
      files.push(fileOf(null, language, snippet.content))
      const extra = record(snippet)
      if (Array.isArray(extra?.extraFiles)) {
        if (extra.extraFiles.length + 1 > MAX_FILES_PER_ENTRY) {
          throw new Error(`A snippet may hold at most ${MAX_FILES_PER_ENTRY} files`)
        }
        for (const piece of extra.extraFiles) {
          const part = record(piece)
          if (!part) continue
          files.push(fileOf(text(part.name) || null, part.language, part.content))
        }
      }
    }
    const entry = entryOf(title, description, files, tags, {
      folder: text(snippet.folder) || null,
      sourceUrl: text(snippet.sourceUrl),
      notes: text(snippet.notes),
      isFavorite: snippet.isFavorite === true,
      isPinned: snippet.isPinned === true,
      isDeprecated: snippet.isDeprecated === true,
    })
    if (entry) entries.push(entry)
  }
  return entries
}

export function parseScriptImport(source: ScriptImportSource, value: unknown): ScriptImportEntry[] {
  if (source === 'masscode') return parseMasscode(value)
  if (source === 'vscode') return parseVsCode(value)
  return parseGeneric(value)
}

/** Best guess at the format, for a reader who would rather not choose. */
export function detectScriptImportSource(value: unknown): ScriptImportSource {
  if (Array.isArray(value)) {
    const first = record(value[0])
    return first?.files !== undefined ? 'generic' : 'masscode'
  }
  const root = record(value)
  if (!root) return 'generic'
  if (Array.isArray(root.snippets)) {
    const first = record(root.snippets[0])
    return first?.files !== undefined ? 'generic' : 'masscode'
  }
  const values = Object.values(root)
  if (values.length && values.every((item) => record(item)?.body !== undefined)) return 'vscode'
  return 'generic'
}

function assertExportFits(entries: readonly ScriptImportEntry[]): void {
  if (entries.length > MAX_IMPORT_ENTRIES) {
    throw new Error(`An export may hold at most ${MAX_IMPORT_ENTRIES} snippets`)
  }
  for (const entry of entries) {
    if (entry.files.length > MAX_FILES_PER_ENTRY) {
      throw new Error(`A snippet may hold at most ${MAX_FILES_PER_ENTRY} files`)
    }
    for (const file of entry.files) {
      if (file.content.length > MAX_IMPORT_CONTENT_CHARS) {
        throw new Error(`A file may hold at most ${MAX_IMPORT_CONTENT_CHARS} characters`)
      }
    }
  }
}

/** The entries as this app's own export shape, so an export can be imported by the same parser. */
export function serializeGenericExport(entries: readonly ScriptImportEntry[]): string {
  assertExportFits(entries)
  return JSON.stringify({ format: 'inkstone-scriptshub', version: 1, snippets: entries }, null, 2)
}

/** masscode's native snippet array, including fragment names so file identity survives a round trip. */
export function serializeMasscodeExport(entries: readonly ScriptImportEntry[]): string {
  assertExportFits(entries)
  return JSON.stringify(entries.map((entry) => ({
    name: entry.title,
    description: entry.description,
    tags: entry.tags,
    content: entry.files.map((file) => ({ name: file.name, language: file.language, value: file.content })),
  })), null, 2)
}

/** VS Code snippets hold one body, so each source file becomes a distinctly named snippet. */
export function serializeVsCodeExport(entries: readonly ScriptImportEntry[]): string {
  assertExportFits(entries)
  const out: Record<string, { scope: string; body: string[]; description?: string }> = {}
  const put = (base: string, value: { scope: string; body: string[]; description?: string }) => {
    let title = base
    for (let index = 2; Object.hasOwn(out, title); index++) title = `${base} (${index})`
    out[title] = value
  }
  for (const entry of entries) {
    if (!entry.files.length) throw new Error(`"${entry.title}" has no files to export`)
    for (const [index, file] of entry.files.entries()) {
      const dot = file.name.lastIndexOf('.')
      const base = index === 0 ? entry.title : file.name.slice(0, dot > 0 ? dot : undefined)
      put(base, {
        scope: VS_CODE_SCOPES[file.language],
        body: file.content.split('\n'),
        ...(entry.description ? { description: entry.description } : {}),
      })
    }
  }
  return JSON.stringify(out, null, 2)
}

export function serializeScriptExport(
  entries: readonly ScriptImportEntry[],
  format: 'generic' | 'masscode' | 'vscode' = 'generic',
): string {
  if (format === 'masscode') return serializeMasscodeExport(entries)
  if (format === 'vscode') return serializeVsCodeExport(entries)
  return serializeGenericExport(entries)
}

export type ImportTitleDecision =
  | { action: 'keep'; title: string }
  | { action: 'skip' }
  | { action: 'rename'; title: string }
  | { action: 'overwrite'; title: string }

/**
 * What to do with a title that is already in the library.
 *
 * Kept pure and shared so the import dialog can explain the policy and the store can apply it with
 * one rule; the store still asks the database for the numbered name, because only it knows which
 * suffixes are already taken.
 */
export function importTitleDecision(title: string, conflict: 'skip' | 'rename' | 'overwrite', exists: boolean): ImportTitleDecision {
  if (!exists) return { action: 'keep', title }
  if (conflict === 'skip') return { action: 'skip' }
  if (conflict === 'overwrite') return { action: 'overwrite', title }
  return { action: 'rename', title }
}
