/** Pure ScriptsHub revision, import-file and diff helpers. */
import { languageFor } from '@shared/scriptshub/languages'
import { diffLines } from 'diff'
import { MAX_IMPORT_CONTENT_CHARS } from '@shared/scriptshub/import'
import type { ScriptImportEntry, ScriptPublicationVisibility, ScriptRevisionSnapshot, ScriptRevisionSource } from '@shared/scriptshub/types'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { NAME_MAX, TOTAL_CHARS_MAX, clip } from './scriptshub-store-support'
export function nextImportTitle(title: string, language: string, taken: ReadonlySet<string>): string {
  const key = (candidate: string) => `${language}\0${candidate.toLowerCase()}`
  for (let index = 2; index < 100; index++) {
    const candidate = `${title} (${index})`
    if (!taken.has(key(candidate))) return candidate
  }
  const stamp = Date.now()
  let candidate = `${title} (${stamp})`
  for (let index = 1; taken.has(key(candidate)); index++) candidate = `${title} (${stamp}-${index})`
  return candidate
}

export function cleanImportFiles(
  source: ScriptImportEntry['files'],
  existingIds: ReadonlyMap<string, string>,
): Array<{ id: string; name: string; language: string; content: string; position: number }> {
  const files = source.map((file, position) => {
    const name = clip(file.name, NAME_MAX).trim()
    if (!name) throw ApiError.badRequest('Every file needs a name')
    if (name.includes('/') || name.includes('\\')) throw ApiError.badRequest('A file name cannot contain a path separator')
    const content = typeof file.content === 'string' ? file.content : ''
    if (content.length > MAX_IMPORT_CONTENT_CHARS) throw ApiError.badRequest(`A file may hold at most ${MAX_IMPORT_CONTENT_CHARS} characters`)
    return {
      id: existingIds.get(name.toLowerCase()) ?? newId(),
      name,
      language: languageFor(file.language).id,
      content,
      position,
    }
  })
  if (new Set(files.map((file) => file.name.toLowerCase())).size !== files.length) {
    throw ApiError.badRequest('Two files in one snippet cannot share a name')
  }
  if (new Set(files.map((file) => file.id)).size !== files.length) {
    throw ApiError.badRequest('Two files in one snippet cannot share an id')
  }
  if (files.reduce((total, file) => total + file.content.length, 0) > TOTAL_CHARS_MAX) {
    throw ApiError.badRequest('This snippet is too large to import in one piece')
  }
  return files
}

export function publicationVisibility(value: unknown): ScriptPublicationVisibility {
  if (value === 'public' || value === 'token') return value
  throw ApiError.badRequest('A publication visibility must be public or token')
}

export function validExpiresAt(value: unknown): number | null {
  if (value === undefined || value === null || value === 0) return null
  if (typeof value !== 'number' || !Number.isFinite(value)) throw ApiError.badRequest('An expiry must be a timestamp')
  if (value < Date.now()) throw ApiError.badRequest('An expiry cannot be in the past')
  return Math.trunc(value)
}

/**
 * Whether a save would write the snapshot already at the head of the history.
 *
 * Only the fields a version owns are compared: title, description and the files themselves. Folder,
 * tags, source and notes live on the snippet and never made a version, so changing them alone must
 * not add an empty one.
 */
export function revisionMatches(
  latest: { title: string; description: string; files_json: string },
  next: {
    title: string
    description: string
    files: ReadonlyArray<{ id: string; name: string; language: string; content: string; position: number }>
  },
): boolean {
  if (latest.title !== next.title || latest.description !== next.description) return false
  let stored: unknown
  try {
    stored = JSON.parse(latest.files_json)
  } catch {
    return false
  }
  if (!Array.isArray(stored) || stored.length !== next.files.length) return false
  return next.files.every((file, index) => {
    const entry = stored[index] as Record<string, unknown> | null
    return Boolean(entry)
      && entry!.id === file.id
      && entry!.name === file.name
      && entry!.language === file.language
      && entry!.content === file.content
      && Number(entry!.position) === file.position
  })
}

export function sameIds(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  const set = new Set(left)
  return right.every((id) => set.has(id))
}

/**
 * The +x/−y a version is worth, counted per file identity rather than per name: renaming a file
 * changes no line, and a file deleted by this save removes every line it held.
 */
export function lineChanges(
  previousJson: string,
  files: ReadonlyArray<{ id: string; content: string }>,
): { added: number; removed: number } {
  let before: unknown
  try {
    before = JSON.parse(previousJson || '[]')
  } catch {
    before = []
  }
  const previous = new Map<string, string>()
  if (Array.isArray(before)) {
    for (const entry of before) {
      const file = entry as Record<string, unknown>
      if (typeof file.id === 'string' && typeof file.content === 'string') previous.set(file.id, file.content)
    }
  }
  let added = 0
  let removed = 0
  for (const file of files) {
    const old = previous.get(file.id)
    if (old === undefined) {
      added += countedLines(file.content)
      continue
    }
    previous.delete(file.id)
    for (const change of diffLines(old, file.content)) {
      if (change.added) added += countedLines(change.value)
      else if (change.removed) removed += countedLines(change.value)
    }
  }
  for (const content of previous.values()) removed += countedLines(content)
  return { added, removed }
}

export function countedLines(value: string): number {
  if (!value) return 0
  return value.replace(/\n$/, '').split('\n').length
}

export function revisionDiff(stat: string): { added: number; removed: number } {
  try {
    const parsed = JSON.parse(stat) as { added?: unknown; removed?: unknown }
    return {
      added: Number.isFinite(Number(parsed.added)) ? Math.max(0, Number(parsed.added)) : 0,
      removed: Number.isFinite(Number(parsed.removed)) ? Math.max(0, Number(parsed.removed)) : 0,
    }
  } catch {
    return { added: 0, removed: 0 }
  }
}

export function previewOf(files: readonly { content: string }[]): string {
  return (files[0]?.content ?? '').replace(/[\r\n]/g, ' ').slice(0, 200)
}

export function revisionSource(value: string): ScriptRevisionSource {
  return value === 'create' || value === 'restore' || value === 'import' || value === 'overwrite'
    ? value
    : 'save'
}

export function parseFilesJson(json: string): ScriptRevisionSnapshot['files'] {
  try {
    const value = JSON.parse(json) as unknown
    if (!Array.isArray(value)) return []
    return value.flatMap((item, index) => {
      if (!item || typeof item !== 'object') return []
      const file = item as Record<string, unknown>
      if (typeof file.name !== 'string' || typeof file.content !== 'string') return []
      return [{
        id: typeof file.id === 'string' ? file.id : newId(),
        name: file.name,
        language: languageFor(typeof file.language === 'string' ? file.language : 'text').id,
        content: file.content,
        position: typeof file.position === 'number' ? file.position : index,
        updatedAt: typeof file.updatedAt === 'number' ? file.updatedAt : Date.now(),
      }]
    })
  } catch {
    return []
  }
}

export function countRows(rows: Array<{ label: string; value: number }>): Array<{ label: string; value: number }> {
  return rows.map((row) => ({ label: row.label, value: Number(row.value) }))
}
