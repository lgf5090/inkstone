/**
 * One rule for every newly written note link: how much of the target's path to spell and whether
 * the link is a wiki link or a Markdown link. The client's completions, paste handling and the
 * settings screen all read the same preference, so a reader's choice lands everywhere a new link
 * is written instead of only in one surface.
 */
import type { NoteLinkPathFormat, NoteLinkShape } from './types-editor-settings'

export interface NoteLinkPrefs {
  pathFormat: NoteLinkPathFormat
  shape: NoteLinkShape
}

export interface NoteLinkNote {
  title: string
  /** Vault-relative path without a leading slash. A trailing `.md` is accepted and ignored. */
  path?: string | null
}

export interface NoteLinkOptions {
  alias?: string
  embed?: boolean
  fragment?: string
}

export const NOTE_LINK_PATH_FORMATS: readonly NoteLinkPathFormat[] = ['shortest', 'relative', 'fullPath']
export const NOTE_LINK_SHAPES: readonly NoteLinkShape[] = ['wiki', 'markdown']

function normalizePath(value: string | null | undefined): string {
  return (value ?? '')
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/{2,}/g, '/')
    .replace(/\.md$/i, '')
}

function baseName(path: string, fallback: string): string {
  const segment = path.split('/').filter(Boolean).pop()
  return segment || fallback.trim()
}

/** The directory portion of a note path, or `''` for a note at the vault root. */
function dirName(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash < 0 ? '' : path.slice(0, slash)
}

function relativeFrom(fromNotePath: string, targetPath: string): string {
  const fromParts = dirName(fromNotePath).split('/').filter(Boolean)
  const targetParts = targetPath.split('/').filter(Boolean)
  let common = 0
  while (common < fromParts.length && common < targetParts.length && fromParts[common] === targetParts[common]) common += 1
  const up = fromParts.slice(common).map(() => '..')
  const rest = targetParts.slice(common)
  const joined = [...up, ...rest].join('/')
  return joined ? (joined.startsWith('.') ? joined : `./${joined}`) : ''
}

function targetPathFor(prefs: NoteLinkPrefs, target: NoteLinkNote, current: NoteLinkNote | null): string {
  const path = normalizePath(target.path)
  const title = target.title.trim()
  if (prefs.pathFormat === 'shortest') return baseName(path, title)
  if (!path) return title
  if (prefs.pathFormat === 'fullPath') return path
  const from = normalizePath(current?.path)
  if (!from) return path
  return relativeFrom(from, path)
}

function wikiSafe(value: string): boolean {
  return value.length > 0 && !/[\[\]|\n]/.test(value)
}

function escapeMarkdownLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/[[\]]/g, '\\$&')
}

function markdownDestination(value: string): string {
  const withExtension = /\.md$/i.test(value) ? value : `${value}.md`
  return /[\s<>()]/.test(withExtension) ? `<${withExtension}>` : withExtension
}

/**
 * The text a new link to `target` should be written as. A target that cannot live inside `[[...]]`
 * falls back to the Markdown shape rather than writing a link that would not resolve.
 */
export function formatNoteLink(
  target: NoteLinkNote,
  current: NoteLinkNote | null,
  prefs: NoteLinkPrefs,
  options: NoteLinkOptions = {},
): string {
  const title = target.title.trim()
  const alias = options.alias?.trim() ?? ''
  const embed = options.embed ? '!' : ''
  const fragment = options.fragment ? `#${options.fragment}` : ''
  const targetPath = targetPathFor(prefs, target, current)
  const display = alias || baseName(targetPath, title)
  if (prefs.shape === 'wiki') {
    const wikiTarget = `${targetPath}${fragment}`
    if (wikiSafe(wikiTarget)) {
      const wikiAlias = alias && alias !== baseName(targetPath, title) ? `|${alias}` : ''
      return `${embed}[[${wikiTarget}${wikiAlias}]]`
    }
  }
  const destination = `${markdownDestination(targetPath)}${fragment}`
  const label = escapeMarkdownLabel(display)
  return `${embed}[${label}](${destination})`
}