import type { ProjectNoteCardLink } from '@shared/project/model'
import { request } from './api'

export async function fetchNoteProjectCards(noteId: string, signal?: AbortSignal): Promise<ProjectNoteCardLink[]> {
  const body = await request<{ cards: ProjectNoteCardLink[] }>(`/api/project/notes/${encodeURIComponent(noteId)}/cards`, { signal })
  return body.cards
}