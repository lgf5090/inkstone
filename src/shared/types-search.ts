/** Search result contracts. */
import type { NoteSummary } from './types-notes'
export type SearchMode = 'fts' | 'like'

export interface SearchHit {
  note: NoteSummary
  snippet: string
  score: number
}

/** One note as the client-side index wants it: the body plus enough metadata to build a document. */
export interface SearchDocumentItem {
  id: string
  title: string
  updatedAt: number
  archived: boolean
  starred: boolean
  folderId: string | null
  content: string
  /** The character count of the whole body, so a truncated one can be reported. */
  chars: number
}

export interface SearchDocumentsResponse {
  items: SearchDocumentItem[]
  /** Requested ids that are gone, archived by the caller's own rules, or over the page budget. */
  missing: string[]
}

export interface SearchResponse {
  results: SearchHit[]
  mode: SearchMode
  took: number
  query: {
    text: string
    tags: string[]
    excludedTags: string[]
    folder: string | null
    starred: boolean | null
    archived: boolean | null
  }
}
