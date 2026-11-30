import { NoteLockSession } from '@shared/crypto'
import type { InknoteNoteMeta, InknotePage, InknotePageContent } from '@shared/inknote/types'
import { parseInknotePageContent, serializePageContent } from '@shared/inknote/parse'

interface SealedInknotePayload {
  title: string
  pages: Array<{ id: string; content: string }>
}

export interface OpenedInknotePayload {
  title: string
  pages: Array<{ id: string; content: InknotePageContent; serialized: string }>
}

const sessions = new Map<string, NoteLockSession>()

export function retainInknoteSession(noteId: string, session: NoteLockSession): void {
  sessions.set(noteId, session)
}

export function hasInknoteSession(noteId: string): boolean {
  return sessions.has(noteId)
}

export function clearInknoteSession(noteId: string): void {
  sessions.delete(noteId)
}

export function inknoteAssetIds(note: InknoteNoteMeta, pages: InknotePage[]): string[] {
  const ids = new Set<string>()
  if (note.coverAssetId) ids.add(note.coverAssetId)
  if (note.sourcePdf?.assetId) ids.add(note.sourcePdf.assetId)
  for (const page of pages) {
    for (const image of page.content.images) ids.add(image.assetId)
    if (page.content.bg?.assetId) ids.add(page.content.bg.assetId)
  }
  return [...ids]
}

export async function sealInknotePayload(session: NoteLockSession, noteId: string, title: string, pages: InknotePage[]): Promise<string> {
  const payload: SealedInknotePayload = {
    title,
    pages: pages.map((page) => ({ id: page.id, content: serializePageContent(page.content) })),
  }
  return session.sealNoteField(noteId, 'content', JSON.stringify(payload))
}

export async function openInknotePayload(session: NoteLockSession, noteId: string, payload: string): Promise<OpenedInknotePayload> {
  const plaintext = await session.openNoteField(noteId, 'content', payload)
  const parsed = JSON.parse(plaintext) as Partial<SealedInknotePayload>
  if (typeof parsed.title !== 'string' || !Array.isArray(parsed.pages)) throw new Error('The encrypted note payload is invalid')
  const pages: OpenedInknotePayload['pages'] = []
  for (const page of parsed.pages) {
    if (!page || typeof page.id !== 'string' || typeof page.content !== 'string') throw new Error('The encrypted note payload is invalid')
    const content = parseInknotePageContent(page.content)
    if (!content.ok) throw new Error('The encrypted note payload is invalid')
    pages.push({ id: page.id, content: content.content, serialized: page.content })
  }
  return { title: parsed.title, pages }
}
