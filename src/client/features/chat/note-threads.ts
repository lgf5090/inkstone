/**
 * The threads a note is connected to, asked from the note.
 *
 * The backlink panel answers two assistant questions beside the note's own links: which conversations
 * were started from this page, and which ones wrote it. Both name the note rather than anything in its
 * text, so they follow the page and not the keystrokes, and they belong to the assistant's data rather
 * than to the notes route. The panel asks here instead of importing `lib/api`, so the shape of those
 * two routes stays in the chat module that owns them.
 */
import type { AssistantConversation } from '@shared/assistant'
import { api } from '../../lib/api'

/** A thread started from this page, newest first; the limit is the panel's, not the route's default. */
export async function conversationsStartedFrom(noteId: string, limit: number, signal?: AbortSignal): Promise<AssistantConversation[]> {
  const answer = await api.assistant.conversations({ noteId, limit: String(limit) }, signal)
  return answer.conversations
}

/** The threads whose answer was saved into this note. */
export async function conversationsThatWrote(noteId: string, signal?: AbortSignal): Promise<{ id: string, title: string, updatedAt: number }[]> {
  const answer = await api.assistant.noteWrites(noteId, signal)
  return answer.conversations
}
