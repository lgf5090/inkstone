/**
 * One rule for keeping `notes.title` and a note's front matter `title` in step.
 *
 * The browser editor applies it while typing (through the same shared helpers in
 * `@shared/markdown-frontmatter`), and every server write path applies it here so a rename or a
 * body edit made from MCP, a template run, an API client or a version restore lands on the same
 * pair of values:
 *
 * - a body edit that changes the front matter `title` adopts that title as the note's title
 *   (while `syncFrontMatterTitle` is on, the default);
 * - a title change rewrites an existing front matter `title` property in the body (while
 *   `syncTitleToFrontMatter` is on, the default) and never creates a metadata block in a plain note;
 * - with either switch off the corresponding direction does nothing.
 */
import { mergeSettings } from '@shared/constants'
import { adoptedFrontMatterTitle, rewriteFrontMatterTitle } from '@shared/markdown-utils'
import { storedObject } from '../lib/json'

export interface NoteTitleSyncSettings {
  syncTitleToFrontMatter: boolean
  syncFrontMatterTitle: boolean
}

export function parseNoteTitleSyncSettings(raw: string | null | undefined): NoteTitleSyncSettings {
  const notes = mergeSettings(storedObject(raw ?? '')).notes
  return {
    syncTitleToFrontMatter: notes?.syncTitleToFrontMatter !== false,
    syncFrontMatterTitle: notes?.syncFrontMatterTitle !== false,
  }
}

/** Read the account's switches; a missing account row or legacy settings blob falls back to the defaults. */
export async function loadNoteTitleSyncSettings(db: D1Database, userId: string): Promise<NoteTitleSyncSettings> {
  const row = await db.prepare(`SELECT settings FROM users WHERE id = ?1`).bind(userId).first<{ settings: string }>()
  return parseNoteTitleSyncSettings(row?.settings)
}

/** The title a content edit declared through front matter, or null when the title should stay put. */
export function syncedTitleAfterContentChange(
  previousContent: string,
  nextContent: string,
  settings: NoteTitleSyncSettings,
): string | null {
  if (!settings.syncFrontMatterTitle) return null
  return adoptedFrontMatterTitle(previousContent, nextContent)
}

/** The body with its existing front matter `title` rewritten for a rename, or null when nothing changes. */
export function syncedContentForTitle(
  content: string,
  title: string,
  settings: NoteTitleSyncSettings,
): string | null {
  if (!settings.syncTitleToFrontMatter) return null
  return rewriteFrontMatterTitle(content, title)
}