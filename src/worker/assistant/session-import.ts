/**
 * Session import: a chat log exported somewhere else, read in as threads of this account.
 *
 * This is a different input from the backup restore in `backup.ts`, and only in one way: the file was not
 * written by this app. A backup's rows are known column for known column, so that module can merge by id
 * and say nothing more. Here the reader hands over a ChatGPT or Claude export, a JSONL dump, or a Markdown
 * transcript somebody pasted out of a browser, and the only honest promise about the shape is the one this
 * module keeps — read what can be read, say what could not, and never invent a turn.
 *
 * The rules it borrows from the backup are the ones that still hold when the input is a stranger's file:
 *
 * — nothing is deleted: an import adds a thread and that thread's messages, and rewrites nothing;
 * — a record already in the account is never replaced by a copy out of a file, so a thread the reader
 * edited after importing it stays edited;
 * — every row goes through `importRows`, i.e. `INSERT OR IGNORE` in chunked batches, so a second pass over
 * the same file continues rather than doubling, and one chunk is one D1 transaction;
 * — a reference the account does not own is dropped and said out loud, never kept and hoped for.
 *
 * What the file is *not* allowed to do is choose the ids. A log carrying another deployment's row ids
 * cannot install them here: every write is user-scoped, so a stranger id would either collide with a row
 * that is already this reader's or be the one thing a repeat import could not recognise. Threads and
 * messages are keyed by a fingerprint of their own content instead — see {@link fingerprintId}.
 */

import { MAX_CONVERSATION_TITLE_CHARS, titleFromMessage } from '@shared/assistant'
import { utf8ByteLength } from '@shared/text-utils'
import { ApiError } from '../lib/errors'
import type { AssistantStore } from './store'
import type { SessionImportSummary, SessionThread, SessionTurn } from './session-import-parser'
import { MAX_SESSION_FILE_BYTES, MAX_SESSION_IMPORT_MESSAGES, MAX_SESSION_MESSAGES, MAX_SESSION_MESSAGE_CHARS, parseSessionFile } from './session-import-parser'
export { MAX_SESSION_FILE_BYTES, SESSION_IMPORT_BODY_BYTES, MAX_SESSION_THREADS, MAX_SESSION_MESSAGES, MAX_SESSION_IMPORT_MESSAGES, MAX_SESSION_MESSAGE_CHARS, parseSessionFile } from './session-import-parser'
export type { ParsedSession, SessionImportSummary } from './session-import-parser'

/**
 * The most file text one import reads.
 *
 * The number the backup restore accepts, for the same reason: this is a Worker with a request-size budget,
 * and a log past it is a file the reader splits rather than one the app quietly truncates. The client is
 * told the number so it can refuse before uploading, but the check here is the one that counts — a browser
 * is not a trust boundary.
 */
/**
 * The 32 symbols `newId` writes ids with.
 *
 * Spelled out here because `lib/id.ts` keeps its own copy private. The drift this could cause is bounded by
 * a test that feeds a derived id to `isValidId` — the same validator the routes answer a bad id with.
 */
const ID_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'

/**
 * A 26-character id out of a digest, in the id alphabet and nothing else.
 *
 * Idempotence without a column: the same content always gives the same primary key, so a second import of
 * the same file is an `INSERT OR IGNORE` that changes nothing rather than a second copy of a conversation —
 * and the fingerprint rides in the id instead of asking for a new table or a migration. The seed is the
 * *read* content (title, roles, text), deliberately not the file's bytes and not its timestamps: a
 * re-export of one conversation carries new row ids, a new `exportedAt` and different whitespace, and none
 * of those make it a different conversation. Two genuinely different threads still differ, because they
 * differ here. The cost of the same rule is that a file containing one identical conversation twice yields
 * one thread, which is reported rather than silently merged.
 */
async function fingerprintId(seed: string, salt: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}\n${seed}`)))
  let out = ''
  for (let index = 0; index < 26; index++) {
    const bit = index * 5
    const byte = bit >> 3
    const shift = bit & 7
    const value = shift === 0
      ? digest[byte]! & 31
      : ((digest[byte]! << shift) | (digest[byte + 1]! >> (8 - shift))) & 31
    out += ID_ALPHABET[value]
  }
  return out
}

/** The seed one thread's content reduces to: its title, then each turn's role and text in order. */
function threadSeed(thread: SessionThread): string {
  return `${thread.title}\u0001${thread.turns.map((turn) => `${turn.role}\u0000${turn.content}`).join('\u0001')}`
}

/** How a thread is described in the report when it has no title to be described by. */
function threadLabel(thread: SessionThread, index: number): string {
  return thread.title ? `"${thread.title.slice(0, 60)}"` : `thread ${index + 1}`
}

/**
 * Import one exported session file as threads of this account.
 *
 * The order is the one the backup restore follows and for the same reasons: decide every row against this
 * account before writing anything, then write in batches, then count what the batches actually took. A file
 * is not allowed to put more into a row than a live turn may hold, so the ceilings the live writes use are
 * the ceilings here.
 */
export async function importSessionFile(
  store: AssistantStore,
  filename: string,
  text: string,
): Promise<SessionImportSummary> {
  const bytes = utf8ByteLength(text)
  if (bytes > MAX_SESSION_FILE_BYTES) {
    throw ApiError.tooLarge(
      `That file is ${(bytes / 1024 / 1024).toFixed(1)} MB of text, over the ${MAX_SESSION_FILE_BYTES / 1024 / 1024} MB a session import reads. Split it into fewer conversations and import them one at a time.`,
    )
  }
  const parsed = parseSessionFile(filename, text)
  const skipped = [...parsed.skipped]
  const summary: SessionImportSummary = { threads: 0, messages: 0, alreadyImported: 0, skipped }
  const note = (count: number, text: string) => {
    if (count > 0) skipped.push(`${count} ${text}.`)
  }

  // Every file id the threads name, proved against this account in one read. A ChatGPT log cannot carry one
  // of these, but an Inkstone export of a thread can, and an id that is not this reader's is refused for
  // the same reason every other route refuses it: it names another account's row.
  const wantedAttachments = [...new Set(parsed.threads.flatMap((thread) => thread.turns.flatMap((turn) => turn.attachments)))]
  const ownAttachments = new Set(
    wantedAttachments.length ? (await store.chatAttachments(wantedAttachments)).map((row) => row.id) : [],
  )
  note(wantedAttachments.length - ownAttachments.size, 'attachment id(s) the file named that are not files of this account were dropped')

  let totalTurns = 0
  const kept: SessionThread[] = []
  for (const [index, thread] of parsed.threads.entries()) {
    const turns: SessionTurn[] = []
    for (const turn of thread.turns) {
      if (turns.length >= MAX_SESSION_MESSAGES) {
        skipped.push(`${threadLabel(thread, index)} holds ${thread.turns.length} turns: only the first ${MAX_SESSION_MESSAGES} were imported.`)
        break
      }
      if (totalTurns >= MAX_SESSION_IMPORT_MESSAGES) {
        skipped.push(`The file holds more than the ${MAX_SESSION_IMPORT_MESSAGES} messages one import writes; the rest were left out.`)
        break
      }
      let content = turn.content
      if (content.length > MAX_SESSION_MESSAGE_CHARS) {
        skipped.push(`${threadLabel(thread, index)}: a turn of ${content.length} characters was cut to ${MAX_SESSION_MESSAGE_CHARS}.`)
        content = content.slice(0, MAX_SESSION_MESSAGE_CHARS)
      }
      turns.push({ ...turn, content, attachments: turn.attachments.filter((id) => ownAttachments.has(id)) })
      totalTurns++
    }
    if (!turns.length) {
      skipped.push(`${threadLabel(thread, index)} had nothing left to import and was not written.`)
      continue
    }
    kept.push({ ...thread, turns })
  }

  // The two notebook pointers a thread may carry, checked the way the create route checks them: kept when
  // this account owns them, dropped and named when it does not. An export from another deployment is full of
  // ids that mean nothing here, and a thread claiming to belong to a page this notebook does not hold would
  // go on showing a chip with nothing behind it.
  const knownNotes = new Set<string>()
  for (const id of new Set(kept.map((thread) => thread.noteId).filter((id): id is string => id !== null))) {
    if (await store.knownNote(id)) knownNotes.add(id)
    else skipped.push('A thread named a page this notebook does not hold, so it was imported unfiled.')
  }
  const knownFolders = new Set<string>()
  for (const id of new Set(kept.map((thread) => thread.folderId).filter((id): id is string => id !== null))) {
    if (await store.knownFolder(id)) knownFolders.add(id)
    else skipped.push('A thread named a folder this notebook does not hold, so it was imported unfiled.')
  }

  const at = Date.now()
  const threadRows: Record<string, unknown>[] = []
  const messageRows: Record<string, unknown>[] = []
  const completedThreads: { id: string, messageCount: number }[] = []
  const fingerprinted: { index: number, thread: SessionThread, fingerprint: string }[] = []
  for (const [index, thread] of kept.entries()) {
    fingerprinted.push({ index, thread, fingerprint: await fingerprintId(threadSeed(thread), 'inkstone-session-thread-v1') })
  }
  const completed = await store.importedSessionThreads(fingerprinted.map((entry) => entry.fingerprint))
  // Two threads of the same content are one thread: the fingerprint is the primary key, so the second copy
  // would be an ignored insert and a report that over-counted. Said out loud instead.
  const seenThreads = new Set<string>()
  for (const { index, thread, fingerprint } of fingerprinted) {
    if (seenThreads.has(fingerprint)) {
      skipped.push(`${threadLabel(thread, index)} is the same conversation as another one in this file, so it was imported once.`)
      continue
    }
    seenThreads.add(fingerprint)
    if (completed.has(fingerprint)) {
      summary.alreadyImported++
      continue
    }
    if (await store.getConversation(fingerprint)) {
      // The thread is here from an earlier pass. Its messages are still asked for below, because a pass that
      // stopped between two batches has to be able to finish rather than be told to start over.
      summary.alreadyImported++
    }
    const title = (thread.title || titleFromMessage(thread.turns.find((turn) => turn.role === 'user')?.content ?? ''))
      .slice(0, MAX_CONVERSATION_TITLE_CHARS)
    const createdAt = thread.turns[0]?.createdAt ?? at
    const lastTurnAt = thread.turns.reduce((latest, turn) => Math.max(latest, turn.createdAt ?? createdAt), createdAt)
    threadRows.push({
      id: fingerprint,
      title,
      // A summary is fed to the model and never shown, so an imported one is left out and recomputed from
      // the messages the reader can actually see — the same rule the backup restore applies.
      summary: null,
      summary_upto: null,
      // Every NOT NULL column of this table is named, because `importRow` binds a column it is not given as
      // NULL and `INSERT OR IGNORE` then drops the whole row without a word. The same reason for messages.
      pinned: 0,
      starred: 0,
      archived: 0,
      folder_id: thread.folderId && knownFolders.has(thread.folderId) ? thread.folderId : null,
      project_id: null,
      parent_id: null,
      note_id: thread.noteId && knownNotes.has(thread.noteId) ? thread.noteId : null,
      settings: '{}',
      origin: 'import',
      created_at: createdAt,
      updated_at: Math.max(lastTurnAt, at),
    })
    for (const [turnIndex, turn] of thread.turns.entries()) {
      messageRows.push({
        id: await fingerprintId(`${fingerprint}\n${turnIndex}\n${turn.role}\n${turn.content}`, 'inkstone-session-message-v1'),
        conversation_id: fingerprint,
        role: turn.role,
        content: turn.content,
        reasoning: '',
        tools: '[]',
        attachments: JSON.stringify(turn.attachments),
        status: 'complete',
        error: null,
        // A turn out of somebody else's model is data, never something to send back: the retry and the
        // continue routes already refuse to re-send a row written this way.
        source: 'import',
        input_tokens: 0,
        output_tokens: 0,
        duration_ms: 0,
        model_label: '',
        sources: '[]',
        feedback: '',
        scopes: '[]',
        created_at: turn.createdAt ?? at - (thread.turns.length - turnIndex),
      })
    }
    completedThreads.push({ id: fingerprint, messageCount: thread.turns.length })
  }

  try {
    await store.importRows('chat_conversations', threadRows, (landed) => { summary.threads += landed })
    await store.importRows('chat_messages', messageRows, (landed) => { summary.messages += landed })
    for (const thread of completedThreads) await store.markSessionThreadImported(thread.id, thread.messageCount)
  } catch (error) {
    // One batch is one transaction, and an import bigger than a batch is more than one batch, so a file
    // that stops here has gone in part way and nothing can un-write it. The answer says how far, and the way
    // on is the same file again: every row here is keyed by its own content, so a second pass writes what is
    // missing and leaves what landed alone.
    if (error instanceof ApiError) throw error
    throw new ApiError(
      500,
      'internal',
      `The import stopped part way: ${summary.threads} thread(s) and ${summary.messages} message(s) had already landed. Importing the same file again continues from there.`,
    )
  }
  if (summary.alreadyImported) {
    skipped.push(`${summary.alreadyImported} thread(s) of this file were already here and were left as they are.`)
  }
  return summary
}
