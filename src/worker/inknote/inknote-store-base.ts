
import type { InknoteLockBody, InknoteUnlockBody } from '@shared/inknote/api'
import type { InknoteLibrary, InknoteNoteMeta, InknoteNotebook, InknotePage, InknoteSettings, InknoteSubject } from '@shared/inknote/types'
import type { Env } from '../env'
import { type InknoteNoteVersionSummary } from './versions'
import type { LeaseRelease } from '../lib/lease'
import type { InknotePageDto } from './inknote-store-support'
export abstract class InknoteStoreBase {

  constructor(readonly db: D1Database, readonly userId: string) {}

  protected static readonly LIBRARY_PAGE_MAX = 500
  abstract noteLease(noteId: string): Promise<LeaseRelease>;
  abstract library(options?: { notesLimit?: number; notesCursor?: string }): Promise<InknoteLibrary & { counts: { subjects: number; notebooks: number; notes: number }; notesNextCursor?: string }>;
  abstract trash(): Promise<InknoteNoteMeta[]>;
  abstract readSettings(): Promise<InknoteSettings>;
  abstract writeSettings(raw: unknown, baseUpdatedAt?: number): Promise<{ config: InknoteSettings; updatedAt: number }>;
  abstract subjectCount(): Promise<number>;
  abstract notebookCount(): Promise<number>;
  abstract noteCount(): Promise<number>;
  abstract subjectExists(id: string): Promise<boolean>;
  abstract notebookCountForSubject(id: string): Promise<number>;
  abstract createSubject(input: string | { id?: string; name: string; position?: number }): Promise<{ subject: InknoteSubject; created: boolean }>;
  abstract updateSubject(id: string, patch: { name?: string; position?: number }): Promise<InknoteSubject>;
  abstract createNotebook(input: { id?: string; subjectId: string; name: string; coverColor?: string; emoji?: string; position?: number }): Promise<{ notebook: InknoteNotebook; created: boolean }>;
  abstract updateNotebook(id: string, patch: { name?: string; coverColor?: string; emoji?: string; position?: number }): Promise<InknoteNotebook>;
  abstract deleteNotebook(id: string): Promise<{ trashed: number; removed: number }>;
  abstract deleteSubject(id: string): Promise<{ trashed: number; removed: number }>;
  abstract pagesFor(noteId: string): Promise<InknotePageDto[]>;
  abstract getNoteWithPages(id: string, mode?: 'all' | 'none'): Promise<{ note: InknoteNoteMeta; pages: InknotePageDto[] } | null>;
  abstract lockNote(id: string, input: InknoteLockBody, env: Env): Promise<{ note: InknoteNoteMeta; pages: InknotePageDto[] }>;
  abstract unlockNote(id: string, input: InknoteUnlockBody): Promise<{ note: InknoteNoteMeta; pages: InknotePageDto[] }>;
  abstract createNote(input: { id?: string; notebookId: string; title?: string; paper?: unknown; pageWidth?: number; pageHeight?: number }): Promise<{ note: InknoteNoteMeta; pages: InknotePage[]; created: boolean }>;
  abstract updateNote(id: string, patch: { title?: string; notebookId?: string; paper?: unknown; pageWidth?: number; pageHeight?: number; colorTag?: string | null; pinned?: boolean; baseRev?: number }): Promise<InknoteNoteMeta>;
  abstract updateNoteUnlocked(id: string, patch: { title?: string; notebookId?: string; paper?: unknown; pageWidth?: number; pageHeight?: number; colorTag?: string | null; pinned?: boolean; baseRev?: number }): Promise<InknoteNoteMeta>;
  abstract replaceNote(id: string, input: {
    baseRev: number
    title?: string
    notebookId?: string
    paper?: unknown
    pageWidth?: number
    pageHeight?: number
    colorTag?: string | null
    pinned?: boolean
    pages: Array<{ id: string; content: string }>
  }): Promise<{ note: InknoteNoteMeta; pages: InknotePage[] }>;
  abstract replaceNoteUnlocked(id: string, input: {
    baseRev: number
    title?: string
    notebookId?: string
    paper?: unknown
    pageWidth?: number
    pageHeight?: number
    colorTag?: string | null
    pinned?: boolean
    pages: Array<{ id: string; content: string }>
  }): Promise<{ note: InknoteNoteMeta; pages: InknotePage[] }>;
  abstract trashNote(id: string): Promise<number>;
  abstract trashNoteUnlocked(id: string): Promise<number>;
  abstract restoreNote(id: string): Promise<InknoteNoteMeta>;
  abstract restoreNoteUnlocked(id: string): Promise<InknoteNoteMeta>;
  abstract purgeNote(id: string, env: Env, options?: { rollback?: boolean }): Promise<void>;
  abstract deleteNote(id: string): Promise<{ deletedAt: number }>;
  abstract duplicateNote(id: string, requestedTitle?: string): Promise<{ note: InknoteNoteMeta; pages: InknotePageDto[] }>;
  abstract setNoteSourcePdf(id: string, assetId: string, pageCount: number): Promise<void>;
  abstract listNoteVersions(id: string): Promise<InknoteNoteVersionSummary[]>;
  abstract createNoteVersion(id: string, label?: string): Promise<InknoteNoteVersionSummary>;
  abstract deleteNoteVersion(id: string, versionId: string): Promise<void>;
  abstract restoreNoteVersion(id: string, versionId: string): Promise<{ note: InknoteNoteMeta; pages: InknotePageDto[] }>;
  abstract createPage(noteId: string, input?: { id?: string; afterPageId?: string; content?: string }): Promise<{ page: InknotePageDto; created: boolean }>;
  abstract createPageUnlocked(noteId: string, input?: { id?: string; afterPageId?: string; content?: string }): Promise<{ page: InknotePageDto; created: boolean }>;
  abstract savePageContent(noteId: string, pageId: string, raw: string, baseRev: number): Promise<{ rev: number; updatedAt: number; searchText: string; dropped: number }>;
  abstract duplicatePage(noteId: string, pageId: string): Promise<InknotePage>;
  abstract duplicatePageUnlocked(noteId: string, pageId: string): Promise<InknotePage>;
  abstract deletePage(noteId: string, pageId: string): Promise<{ deleted: true }>;
  abstract deletePageUnlocked(noteId: string, pageId: string): Promise<{ deleted: true }>;
  abstract reorderPages(noteId: string, pageIds: string[]): Promise<{ pageIds: string[] }>;
  abstract reorderPagesUnlocked(noteId: string, pageIds: string[]): Promise<{ pageIds: string[] }>;
  abstract copyPage(targetNoteId: string, sourceNoteId: string, pageId: string): Promise<InknotePage>;
  abstract copyPageUnlocked(targetNoteId: string, sourceNoteId: string, pageId: string): Promise<InknotePage>;
  abstract assertAsset(id: string): Promise<void>;
}
