
import type { NotePropertyTablePage } from '@shared/types'
import { type NoteRow } from '../db/rows'
import type { NoteCreateInput, NoteDuplicateInput, NoteMergeInput, NoteMergeResult, NoteMutationResult, NotePatchInput, NotePatchResult, NoteRestoreInput, NotesListPage, NotesListQuery, NoteTrashInput, NoteVersionMetaRow, NoteVersionRow, NoteWriteResult, VersionRestoreInput } from './notes-types'
export abstract class NotesStoreBase {

  constructor(
    protected readonly db: D1Database,
    readonly userId: string,
    /**
     * Whether this database has the FTS index.
     *
     * It is a property of the connection, decided once per request by `db/fts.ts`, and every write
     * here queues an index update only when it is set.
     */
    readonly ftsEnabled: boolean,
  ) {}
  abstract list(query: NotesListQuery): Promise<NotesListPage>;
  abstract noteRow(id: string): Promise<NoteRow | null>;
  abstract noteMetaRow(id: string): Promise<NoteRow | null>;
  abstract propertyTablePage(
    afterId: string,
    limit: number,
    query?: string,
    sort?: { key: string; dir: 'asc' | 'desc' },
  ): Promise<NotePropertyTablePage>;
  abstract noteTitle(id: string): Promise<string | null>;
  abstract idTakenByAnyone(id: string): Promise<boolean>;
  abstract latestDeletionSeq(id: string): Promise<number | null>;
  abstract folderExists(folderId: string): Promise<boolean>;
  abstract create(input: NoteCreateInput): Promise<NoteWriteResult>;
  abstract duplicate(input: NoteDuplicateInput): Promise<NoteWriteResult>;
  abstract merge(input: NoteMergeInput): Promise<NoteMergeResult>;
  abstract versions(noteId: string): Promise<NoteVersionMetaRow[]>;
  abstract version(noteId: string, versionId: string): Promise<NoteVersionRow | null>;
  abstract versionContent(noteId: string, versionId: string): Promise<{ title: string; content: string } | null>;
  abstract deleteVersion(noteId: string, versionId: string): Promise<boolean>;
  abstract restoreVersion(input: VersionRestoreInput): Promise<NoteMutationResult>;
  abstract patch(input: NotePatchInput): Promise<NotePatchResult>;
  abstract retargetAmbiguousLinks(input: {
    noteId: string
    previousTitle: string
    title: string
    nextRev: number
    now: number
  }): Promise<void>;
  abstract hasOtherNoteWithTitle(title: string, exceptId: string): Promise<boolean>;
  abstract trashedNoteIdsAfter(afterId: string, limit: number, cutoff?: number): Promise<string[]>;
  abstract trashedNoteCountUpTo(cutoff: number): Promise<number>;
  abstract latestChangeSeq(): Promise<number | undefined>;
  abstract purgeTrashed(ids: string[], now: number): Promise<D1Result<unknown>[]>;
  abstract trash(input: NoteTrashInput): Promise<NoteMutationResult>;
  abstract restore(input: NoteRestoreInput): Promise<NoteMutationResult>;
  abstract purge(current: NoteRow): Promise<{ changeSeq: number | undefined; deleted: boolean }>;
}
