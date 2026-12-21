import { ApiError } from '../../lib/api'
import type { InknoteNoteMeta } from '../../../shared/inknote/types'
import type { InknoteState } from './store-types'

export function message(error: unknown): string {
  if (error instanceof ApiError) return error.serverMessage ?? error.message
  return error instanceof Error ? error.message : 'Something went wrong'
}

export function updateLibraryNote(
  library: InknoteState['library'],
  note: InknoteNoteMeta,
): InknoteState['library'] {
  if (!library) return library
  return { ...library, notes: library.notes.map((entry) => entry.id === note.id ? note : entry) }
}
