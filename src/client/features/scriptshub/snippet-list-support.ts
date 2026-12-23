import { scriptInstallCommand } from '@shared/scriptshub/command'
import { publicationUrlPath } from '@shared/scriptshub/path'
import type { ScriptPublicationSummary } from '@shared/scriptshub/types'

export type Density = 'comfortable' | 'compact'
export type Layout = 'list' | 'grid'
export type PanelKind = 'history' | 'publish'

export function downloadTextFile(text: string, fileName: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  // A same-task revoke can cancel the download in Firefox and Safari.
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

export function downloadJson(text: string, fileName: string): void {
  downloadTextFile(text, fileName, 'application/json;charset=utf-8')
}

export function commandFor(path: string, fileName: string, language: string, token?: string): string {
  return scriptInstallCommand({ origin: window.location.origin, path, fileName, language, token })
}

/** The public address of a publication, carrying its access token when this session still holds it. */
export function publicationUrl(publication: Pick<ScriptPublicationSummary, 'path'>, token?: string): string {
  const base = `${window.location.origin}${publicationUrlPath(publication.path)}`
  return token ? `${base}?token=${encodeURIComponent(token)}` : base
}

/** A token-gated publication cannot be copied correctly without plaintext token still in memory. */
export function tokenCopyBlocked(publication: Pick<ScriptPublicationSummary, 'visibility'>, token?: string): boolean {
  return publication.visibility === 'token' && !token
}

/** Enabled and not past its expiry: the only state that counts as live in badges and dots. */
export function publicationLive(publication: Pick<ScriptPublicationSummary, 'isEnabled' | 'expiresAt'>): boolean {
  return publication.isEnabled && (publication.expiresAt === null || publication.expiresAt > Date.now())
}

export function activePublicationCount(publications: readonly ScriptPublicationSummary[]): number {
  return publications.filter(publicationLive).length
}

/** Local calendar date (`YYYY-MM-DD`) for a timestamp, matching what `<input type="date">` shows. */
export function localDateInput(ms: number): string {
  const date = new Date(ms)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/** Local end of the chosen day, so an expiry shown as 12-22 stays valid through 12-22 locally. */
export function parseLocalDayEnd(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 23, 59, 59)
  return Number.isNaN(date.getTime()) ? null : date.getTime()
}