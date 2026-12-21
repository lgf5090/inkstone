

export * from './notes-store-helpers'
export { trashPurgeStatements } from './notes-purge'
export { findLinkedBacklinks, findUnlinkedMentions, linkMentionInNote, rewriteInboundWikiLinks, type LinkMentionOutcome } from './notes-links'
export type { NoteCreateInput, NoteDuplicateInput, NoteMergeInput, NoteMergeResult, NoteMutationResult, NotePatchColumns, NotePatchInput, NotePatchResult, NoteRestoreInput, NotesListCursor, NotesListPage, NotesListQuery, NoteTrashInput, NoteVersionMetaRow, NoteVersionRow, NoteWriteResult, ParsedNotesListCursor, VersionRestoreInput } from './notes-types'

import { NotesStorePatch } from './notes-store-patch'

export class NotesStore extends NotesStorePatch {
}
