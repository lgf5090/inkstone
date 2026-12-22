import type { Refusal, Outcome, Success } from './page-host'
import type { Folder } from '@shared/types'
import { LIMITS } from '@shared/constants'
import { noteIndexEntry, virtualNoteName } from '../context/file-wrapper'
import { stripMarkdownExtension } from '../context/note-index'
import { folderPathsOf } from '../context/snapshot'

import { type HostMethod } from '../protocol'

import { type TemplaterErrorCode } from '../errors'

import { validateNotePath } from './write'

import type { PageHostWrite } from './page-host'

export function deferred(method: HostMethod, extra?: string): Refusal {
  return fail('not-supported', extra === undefined ? method : `${method}:${extra}`)
}

export function pathAt(args: unknown[], index: number): { ok: true; value: string } | { ok: false; failure: Refusal } {
  const value = args[index]
  if (typeof value !== 'string') return { ok: false, failure: fail('path-invalid', `arg:${index}:type`) }
  if (value.trim() === '') return { ok: false, failure: fail('path-invalid', `arg:${index}:empty`) }
  const checked = validateNotePath(value)
  if (!checked.ok) return { ok: false, failure: fail('path-invalid', checked.reason) }
  return { ok: true, value: checked.path }
}

export function stringAt(args: unknown[], index: number, method: HostMethod): { ok: true; value: string } | { ok: false; failure: Refusal } {
  const value = args[index]
  if (typeof value !== 'string') return { ok: false, failure: fail('render-failed', `${method}:arg:${index}:type`) }
  return { ok: true, value }
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

export const MAX_ARG_NESTING = 8

export function argChars(args: unknown[], depth = 0): number {
  let total = 0
  for (const arg of args) {
    if (typeof arg === 'string') total += arg.length
    else if (arg !== null && typeof arg === 'object') {
      if (depth >= MAX_ARG_NESTING) return Number.POSITIVE_INFINITY
      total += argChars(Object.values(arg), depth + 1)
    }
  }
  return total
}

export function parentOf(path: string): string {
  const cut = path.lastIndexOf('/')
  return cut === -1 ? '' : path.slice(0, cut)
}

export function titleOf(path: string): string | null {
  const title = stripMarkdownExtension(lastSegment(path))
  if (title.length === 0) return null
  // The app cuts a longer title to its own ceiling, and the note would not be where the path said.
  // Refusing is the honest answer, and `LIMITS` is the number the store applies, read rather than repeated.
  return title.length > LIMITS.titleMaxLength ? null : title
}

export function lastSegment(path: string): string {
  const cut = path.lastIndexOf('/')
  return cut === -1 ? path : path.slice(cut + 1)
}

export function joinParent(fromPath: string, name: string): string {
  const parent = parentOf(fromPath)
  const next = virtualNoteName(name)
  return parent ? `${parent}/${next}` : next
}

export function folderPathIndex(folders: Folder[]): Map<string, string> {
  const paths = folderPathsOf(folders)
  const byPath = new Map<string, string>()
  for (const folder of folders) {
    const path = paths.get(folder.id)
    if (path !== undefined && !byPath.has(path)) byPath.set(path, folder.id)
  }
  return byPath
}

export function applied(result: PageHostWrite, action: 'write' | 'create' | 'update' | 'delete', path: string): Outcome {
  if (result.ok) return succeed(noteIndexEntry(result.note, path))
  if (result.reason === 'not-found') return fail('note-not-found', path)
  if (result.reason === 'conflict') return fail('note-conflict', path)
  return fail('render-failed', `${action}:${path}`)
}

export function succeed(value: unknown): Success {
  return { ok: true, value }
}

export function fail(code: TemplaterErrorCode, detail: string): Refusal {
  return { ok: false, code, detail }
}
