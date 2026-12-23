/**
 * The reader's shelf, on the server.
 *
 * A book is two things: the bytes, which go to R2 under `reader/<user>/<id>.<ext>`, and the account's
 * reading of it — the shelf row, the position, the highlights — which go to the `reader_*` tables. The
 * browser keeps its own copy of both (IndexedDB, so a plane reads offline), and this route is what makes
 * a second device and a cleared browser find the same shelf.
 *
 * Two rules hold it together. A client names a book by id only: the R2 key is derived here from the
 * authenticated user and the row, so no request can read or overwrite another account's file. And each
 * synced record carries its own `updatedAt`, so a stale snapshot cannot erase a newer change from another
 * device. Deletion is explicit and versioned; omission never means deletion.
 */
import { Hono, type Context } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { requireAuth } from '../middleware/auth'
import { readJson } from '../lib/request'
import { readerBookKey, readerCoverKey } from '../db/reader-schema'
import { ReaderLibraryStore, type ReaderSyncEntity, type ShelfBookInput, type ShelfDeletedInput, type ShelfGroupInput, type ShelfHighlightInput, type ShelfMarkInput, type ShelfNoteInput, type ShelfProgressInput, type ShelfStatInput } from '../reader/store'
import { pruneExpiredReaderUploads, readerUsage, releaseReaderUpload, reserveReaderUpload } from '../db/quota'
import { LIMITS, READER_COVER_TYPES } from '@shared/constants'
import { MAX_ROWS, type DeletedEntity, requireId, asRecord, idOf, textOf, numberOf, updatedAtOf, requiredUpdatedAt, isPosition, positionJsonOf, requireBookReference, parseDeleted, downloadFilename, contentDisposition } from './reader-library-support'

type BookFormat = 'epub' | 'pdf' | 'cbz'

export const readerLibraryRoutes = new Hono<AppBindings>()
readerLibraryRoutes.use('*', requireAuth)

/** A novel is megabytes; a scanned art book is tens. Above this the reader should carry the file by hand. */
const MAX_BOOK_BYTES = LIMITS.readerBookMaxBytes
const MAX_COVER_BYTES = LIMITS.readerCoverMaxBytes
/** Which image types a cover may be, and the extension the key gets. Anything else is refused. */
const COVER_EXTENSIONS = READER_COVER_TYPES
const COVER_MIME_BY_EXTENSION: Record<string, string> = Object.fromEntries(
  Object.entries(READER_COVER_TYPES).map(([type, extension]) => [extension, type]),
)
function bookMetadataOf(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '{}'
  const row = value as Record<string, unknown>
  return JSON.stringify({
    series: typeof row.series === 'string' ? row.series.slice(0, 200) : '',
    rating: typeof row.rating === 'number' && Number.isFinite(row.rating) ? Math.max(0, Math.min(5, row.rating)) : 0,
    tags: Array.isArray(row.tags) ? row.tags.filter((tag): tag is string => typeof tag === 'string').slice(0, 20).map((tag) => tag.slice(0, 40)) : [],
  })
}

/** A group's name, trimmed the way the device trims it, or nothing if it is not usable. */
function groupNameOf(row: Record<string, unknown>): string {
  return typeof row.name === 'string' ? row.name.trim().replace(/\s+/g, ' ').slice(0, GROUP_NAME_MAX) : ''
}

/** The whole shelf's reading state, which is text and small. */
const MAX_LIBRARY_BYTES = 6 * 1024 * 1024
const GROUPS_MAX = 60
const GROUP_NAME_MAX = 40
const GROUP_BOOKS_MAX = 500
const HIGHLIGHT_COLORS = new Set(['yellow', 'green', 'blue', 'pink', 'red', 'purple'])

const EXTENSIONS: Record<BookFormat, string> = { epub: 'epub', pdf: 'pdf', cbz: 'cbz' }
const CONTENT_TYPES: Record<BookFormat, string> = {
  epub: 'application/epub+zip',
  pdf: 'application/pdf',
  cbz: 'application/vnd.comicbook+zip',
}

function store(c: Context<AppBindings>, userId: string): ReaderLibraryStore {
  return new ReaderLibraryStore(c.env.DB, userId)
}

async function drainStorageDeletions(c: Context<AppBindings>, userId: string): Promise<void> {
  const library = store(c, userId)
  // An upload that died mid-request left its reservation behind; past its lifetime the bytes are not
  // coming and the quota it holds has to go back to the reader.
  await pruneExpiredReaderUploads(c.env.DB, userId)
  for (const row of await library.storageDeletions()) {
    try {
      await c.env.FILES?.delete(row.object_key)
      await library.finishStorageDeletion(row.object_key)
    } catch (error) {
      console.warn('[reading] could not delete a stored book object', row.object_key, error)
      break
    }
  }
}

function hasBookMagic(format: BookFormat, bytes: Uint8Array): boolean {
  if (format === 'pdf') return bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04
}

interface LibraryTombstone {
  id: string
  bookId: string
  updatedAt: number
}

type LibraryDeletions = Record<Exclude<ReaderSyncEntity, 'vocabulary'>, LibraryTombstone[]> & {
  vocabulary: { deleted: true; updatedAt: number } | null
}

/** A stored JSON column that no longer parses degrades to its empty shape rather than failing the shelf read. */
function storedJsonArray(raw: string, what: string): unknown[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (Array.isArray(parsed)) return parsed
  } catch (error) {
    console.warn('[reading] stored reader JSON is invalid', what, error)
  }
  return []
}

function storedJsonObject(raw: string, what: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch (error) {
    console.warn('[reading] stored reader JSON is invalid', what, error)
  }
  return {}
}

/** One account's whole shelf, in the shape the local store holds it. */
async function loadLibrary(c: Context<AppBindings>, userId: string) {
  const rows = await store(c, userId).shelf()
  const vocabulary = rows.meta.find((row) => row.key === 'vocabulary')?.value ?? null
  const settingsRaw = rows.meta.find((row) => row.key === 'settings')?.value ?? null
  let settings: Record<string, unknown> = {}
  if (settingsRaw) {
    try {
      const parsed = JSON.parse(settingsRaw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) settings = parsed as Record<string, unknown>
    } catch (error) {
      console.warn('[reading] stored reader settings are invalid', error)
    }
  }
  const settingsUpdatedAt = rows.meta.find((row) => row.key === 'settings')?.updated_at ?? 0
  const vocabularyUpdatedAt = rows.meta.find((row) => row.key === 'vocabulary')?.updated_at
    ?? rows.syncVersions.find((row) => row.entity === 'vocabulary')?.updated_at
    ?? null
  const deleted: LibraryDeletions = {
    books: [], progress: [], highlights: [], marks: [], stats: [], notes: [], groups: [], vocabulary: null,
  }
  for (const version of rows.syncVersions) {
    if (version.deleted !== 1) continue
    if (version.entity === 'vocabulary') {
      deleted.vocabulary = { deleted: true, updatedAt: version.updated_at }
    } else {
      deleted[version.entity].push({
        id: version.entity_id,
        bookId: version.book_id,
        updatedAt: version.updated_at,
      })
    }
  }
  return {
    books: rows.books.map((row) => ({
      id: row.id,
      format: row.format,
      title: row.title,
      author: row.author,
      language: row.language,
      publisher: row.publisher,
      filename: row.filename,
      size: row.size,
      addedAt: row.added_at,
      updatedAt: row.updated_at,
      unitCount: row.unit_count,
      hasCover: row.has_cover === 1,
      hasBlob: row.has_blob === 1,
      // A path, not a secret: the route resolves it against the authenticated account.
      coverUrl: row.cover_key ? `/api/reader/books/${encodeURIComponent(row.id)}/cover` : null,
      toc: storedJsonArray(row.toc, `toc ${row.id}`),
      contentHash: row.content_hash,
      metadata: storedJsonObject(row.metadata, `metadata ${row.id}`),
    })),
    progress: Object.fromEntries(rows.progress.map((row) => [row.book_id, {
      bookId: row.book_id,
      position: JSON.parse(row.position) as unknown,
      fraction: row.fraction,
      updatedAt: row.updated_at,
      finishedAt: row.finished_at ?? null,
    }])),
    highlights: Object.fromEntries(group(rows.highlights, (row) => row.book_id, (row) => ({
      id: row.id, bookId: row.book_id, chapter: row.chapter, start: row.start_offset, end: row.end_offset,
      quote: row.quote, prefix: row.prefix, suffix: row.suffix, color: row.color, comment: row.comment,
      createdAt: row.created_at, updatedAt: row.updated_at,
    }))),
    marks: Object.fromEntries(group(rows.marks, (row) => row.book_id, (row) => ({
      id: row.id, bookId: row.book_id, label: row.label, position: JSON.parse(row.position) as unknown,
      createdAt: row.created_at, updatedAt: row.updated_at,
    }))),
    stats: Object.fromEntries(rows.stats.map((row) => [row.book_id, {
      bookId: row.book_id, seconds: row.seconds, days: JSON.parse(row.days || '{}') as Record<string, number>,
      updatedAt: row.updated_at,
    }])),
    notes: {
      byBook: Object.fromEntries(rows.notes.map((row) => [row.book_id, row.note_id])),
      updatedAt: Object.fromEntries(rows.notes.map((row) => [row.book_id, row.updated_at])),
      vocabulary: typeof vocabulary === 'string' ? vocabulary : null,
      vocabularyUpdatedAt: typeof vocabulary === 'string' ? vocabularyUpdatedAt : null,
    },
    groups: rows.groups.map((row) => ({
      id: row.id,
      name: row.name,
      bookIds: storedJsonArray(row.book_ids, `group ${row.id}`).filter((one): one is string => typeof one === 'string'),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
    settings,
    settingsUpdatedAt,
    deleted,
  }
}

/** Rows bucketed by the book they belong to, which is how the local store keys its maps. */
function group<TRow, TShape>(
  rows: readonly TRow[],
  bookIdOf: (row: TRow) => string,
  shape: (row: TRow) => TShape,
): [string, TShape[]][] {
  const out = new Map<string, TShape[]>()
  for (const row of rows) {
    const bookId = bookIdOf(row)
    const bucket = out.get(bookId) ?? []
    bucket.push(shape(row))
    out.set(bookId, bucket)
  }
  return [...out.entries()]
}

readerLibraryRoutes.get('/library', async (c) => {
  const userId = requireId(c.get('userId'), 'User id')
  await drainStorageDeletions(c, userId)
  return c.json({
    ok: true as const,
    library: await loadLibrary(c, userId),
    usage: await readerUsage(c.env.DB, userId),
  })
})

/**
 * Merge the account's reading state with what the device holds.
 *
 * Everything here is the trust boundary: an id, a format, a position or a length the client got wrong is
 * refused before the store is asked for anything. The store keeps the server's own facts and lands the
 * whole merge in one batch; see `reader/store.ts`.
 */
readerLibraryRoutes.put('/library', async (c) => {
  const userId = requireId(c.get('userId'), 'User id')
  const body = asRecord(await readJson<Record<string, unknown>>(c, MAX_LIBRARY_BYTES), 'Body')
  const library = asRecord(body.library, 'library')
  const fallbackUpdatedAt = Date.now()
  const current = await store(c, userId).shelf()
  const existingLiveBooks = new Set(current.books.map((row) => row.id))
  // Only books that are alive now or arrive in this snapshot can be referenced: a tombstoned id is
// gone from the shelf, and accepting new child rows for it would resurrect orphaned state.
  const knownBooks = new Set(current.books.map((row) => row.id))

  const books = Array.isArray(library.books) ? library.books.slice(0, MAX_ROWS) : []
  if (books.length > LIMITS.readerBooksMaxPerUser) {
    throw ApiError.badRequest(`A shelf holds at most ${LIMITS.readerBooksMaxPerUser} books`)
  }
  const bookIds = new Set<string>()
  const bookRows: ShelfBookInput[] = []
  for (const raw of books) {
    const row = asRecord(raw, 'book')
    const id = idOf(row, 'id', 'Book id')
    if (bookIds.has(id)) throw ApiError.badRequest(`Duplicate book id: ${id}`)
    bookIds.add(id)
    knownBooks.add(id)
    // The shelf says a book has a cover by naming the file inside it; `hasCover` is the same fact after
    // a round trip. Either shape counts, so a cover is never left behind because of a field name.
    const wantsCover = row.hasCover === true || (typeof row.coverPath === 'string' && row.coverPath.length > 0)
    const format = textOf(row, 'format', 8) as BookFormat
    if (!(format in EXTENSIONS)) throw ApiError.badRequest(`Unsupported book format: ${format}`)
    const toc = Array.isArray(row.toc) ? row.toc.slice(0, 800) : []
    for (const rawEntry of toc) {
      const entry = asRecord(rawEntry, 'toc entry')
      if (entry.position !== null && entry.position !== undefined && !isPosition(entry.position)) {
        throw ApiError.badRequest('toc entry position is invalid')
      }
    }
    bookRows.push({
      id,
      title: textOf(row, 'title', 300, 'Untitled'),
      author: textOf(row, 'author', 200),
      format,
      filename: textOf(row, 'filename', 240, `${id}.${EXTENSIONS[format]}`),
      language: textOf(row, 'language', 12),
      publisher: textOf(row, 'publisher', 200),
      size: Math.max(0, numberOf(row, 'size')),
      unitCount: Math.max(0, numberOf(row, 'unitCount')),
      wantsCover,
      tocJson: JSON.stringify(toc),
      addedAt: numberOf(row, 'addedAt', fallbackUpdatedAt),
      updatedAt: updatedAtOf(row, numberOf(row, 'addedAt')),
      fallbackKey: readerBookKey(userId, id, EXTENSIONS[format]),
      contentHash: typeof row.contentHash === 'string' && /^[0-9a-f]{64}$/.test(row.contentHash) ? row.contentHash : '',
      metadataJson: bookMetadataOf(row.metadata),
    })
  }

  const liveIds: Record<DeletedEntity, Set<string>> = {
    books: bookIds,
    progress: new Set(),
    highlights: new Set(),
    marks: new Set(),
    stats: new Set(),
    notes: new Set(),
    groups: new Set(),
  }

  const progressSource = asRecord(library.progress, 'progress')
  const progress: ShelfProgressInput[] = []
  for (const [bookId, raw] of Object.entries(progressSource).slice(0, MAX_ROWS)) {
    const id = requireId(bookId, 'Book id')
    requireBookReference(id, knownBooks, 'Progress')
    liveIds.progress.add(id)
    const row = asRecord(raw, 'progress')
    const rawFinishedAt = row.finishedAt
    if (rawFinishedAt !== undefined && rawFinishedAt !== null
      && (typeof rawFinishedAt !== 'number' || !Number.isFinite(rawFinishedAt) || rawFinishedAt < 0)) {
      throw ApiError.badRequest('finishedAt must be a non-negative timestamp')
    }
    progress.push({
      bookId: id,
      positionJson: positionJsonOf(row.position ?? null, 'Progress position', true),
      fraction: Math.min(1, Math.max(0, numberOf(row, 'fraction') || Number(row.fraction) || 0)),
      updatedAt: updatedAtOf(row, fallbackUpdatedAt),
      finishedAt: typeof rawFinishedAt === 'number' ? Math.trunc(rawFinishedAt) : null,
    })
  }

  const highlights: ShelfHighlightInput[] = []
  const highlightsSource = asRecord(library.highlights, 'reader_highlights')
  for (const [bookId, raw] of Object.entries(highlightsSource).slice(0, MAX_ROWS)) {
    const id = requireId(bookId, 'Book id')
    requireBookReference(id, knownBooks, 'Highlight')
    if (!Array.isArray(raw)) throw ApiError.badRequest('Highlights for a book must be an array')
    for (const item of raw.slice(0, MAX_ROWS)) {
      const row = asRecord(item, 'row')
      const rowId = idOf(row, 'id', 'Row id')
      if (liveIds.highlights.has(rowId)) throw ApiError.badRequest(`Duplicate highlight id: ${rowId}`)
      liveIds.highlights.add(rowId)
      const color = row.color === undefined ? 'yellow' : textOf(row, 'color', 12)
      if (!HIGHLIGHT_COLORS.has(color)) throw ApiError.badRequest(`Unsupported highlight color: ${color}`)
      const start = numberOf(row, 'start')
      const end = numberOf(row, 'end')
      if (start < 0 || end < start) throw ApiError.badRequest('Highlight offsets are invalid')
      highlights.push({
        id: rowId,
        bookId: id,
        chapter: Math.max(0, numberOf(row, 'chapter')),
        startOffset: start,
        endOffset: end,
        quote: textOf(row, 'quote', 20000),
        prefix: textOf(row, 'prefix', 200),
        suffix: textOf(row, 'suffix', 200),
        color,
        comment: textOf(row, 'comment', 4000),
        createdAt: numberOf(row, 'createdAt', fallbackUpdatedAt),
        updatedAt: updatedAtOf(row, fallbackUpdatedAt),
      })
    }
  }

  const marks: ShelfMarkInput[] = []
  const marksSource = asRecord(library.marks, 'reader_marks')
  for (const [bookId, raw] of Object.entries(marksSource).slice(0, MAX_ROWS)) {
    const id = requireId(bookId, 'Book id')
    requireBookReference(id, knownBooks, 'Mark')
    if (!Array.isArray(raw)) throw ApiError.badRequest('Marks for a book must be an array')
    for (const item of raw.slice(0, MAX_ROWS)) {
      const row = asRecord(item, 'row')
      const rowId = idOf(row, 'id', 'Row id')
      if (liveIds.marks.has(rowId)) throw ApiError.badRequest(`Duplicate mark id: ${rowId}`)
      liveIds.marks.add(rowId)
      marks.push({
        id: rowId,
        bookId: id,
        label: textOf(row, 'label', 200, 'Mark'),
        positionJson: positionJsonOf(row.position, 'Mark position', false),
        createdAt: numberOf(row, 'createdAt', fallbackUpdatedAt),
        updatedAt: updatedAtOf(row, fallbackUpdatedAt),
      })
    }
  }

  const statsSource = asRecord(library.stats, 'stats')
  const stats: ShelfStatInput[] = []
  for (const [bookId, raw] of Object.entries(statsSource).slice(0, MAX_ROWS)) {
    const id = requireId(bookId, 'Book id')
    requireBookReference(id, knownBooks, 'Stats')
    liveIds.stats.add(id)
    const row = asRecord(raw, 'stat')
    const days = asRecord(row.days, 'days')
    const clean: Record<string, number> = {}
    for (const [day, seconds] of Object.entries(days).slice(0, 4000)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(day) && typeof seconds === 'number' && seconds > 0) clean[day] = Math.trunc(seconds)
    }
    stats.push({
      bookId: id,
      seconds: Math.max(0, numberOf(row, 'seconds')),
      daysJson: JSON.stringify(clean),
      updatedAt: updatedAtOf(row, fallbackUpdatedAt),
    })
  }

  const notesSource = asRecord(library.notes ?? {}, 'notes')
  const byBook = asRecord(notesSource.byBook ?? {}, 'notes.byBook')
  const noteTimes = asRecord(notesSource.updatedAt ?? {}, 'notes.updatedAt')
  const notes: ShelfNoteInput[] = []
  for (const [bookId, noteId] of Object.entries(byBook).slice(0, MAX_ROWS)) {
    const id = requireId(bookId, 'Book id')
    requireBookReference(id, knownBooks, 'Note')
    if (typeof noteId !== 'string') throw ApiError.badRequest('A note id must be a string')
    liveIds.notes.add(id)
    notes.push({
      bookId: id,
      noteId: noteId.slice(0, 64),
      updatedAt: updatedAtOf({ updatedAt: noteTimes[id] }, fallbackUpdatedAt),
    })
  }
  const vocabulary = typeof notesSource.vocabulary === 'string' ? notesSource.vocabulary.slice(0, 64) : null
  const vocabularyUpdatedAt = vocabulary === null ? null : updatedAtOf({ updatedAt: notesSource.vocabularyUpdatedAt }, fallbackUpdatedAt)
  const settings = library.settings === undefined ? undefined : asRecord(library.settings, 'library.settings')
  if (settings && JSON.stringify(settings).length > 32 * 1024) throw ApiError.badRequest('Reader settings are too large')
  const settingsUpdatedAt = settings === undefined ? undefined : requiredUpdatedAt({ updatedAt: library.settingsUpdatedAt })

  // A group is only worth keeping if the shelf it points at still exists. Members may name an incoming
  // book or a book already live on the server, but never a tombstone.
  const groupBooks = new Set([...existingLiveBooks, ...bookIds])
  const seenGroups = new Set<string>()
  const groups: ShelfGroupInput[] = []
  for (const raw of (Array.isArray(library.groups) ? library.groups : []).slice(0, GROUPS_MAX)) {
    const row = asRecord(raw, 'group')
    const id = idOf(row, 'id', 'Group id')
    if (liveIds.groups.has(id)) throw ApiError.badRequest(`Duplicate group id: ${id}`)
    liveIds.groups.add(id)
    const name = groupNameOf(row)
    if (!name || seenGroups.has(name.toLowerCase())) continue
    seenGroups.add(name.toLowerCase())
    const members = Array.isArray(row.bookIds)
      ? [...new Set(row.bookIds.filter((one: unknown): one is string => typeof one === 'string' && groupBooks.has(one)))].slice(0, GROUP_BOOKS_MAX)
      : []
    groups.push({
      id,
      name,
      bookIds: members,
      createdAt: numberOf(row, 'createdAt', fallbackUpdatedAt),
      updatedAt: updatedAtOf(row, fallbackUpdatedAt),
    })
  }

  const deleted: ShelfDeletedInput = library.deleted === undefined
    ? {
        books: { items: [] }, progress: { items: [] },
        highlights: { items: [] }, marks: { items: [] },
        stats: { items: [] }, notes: { items: [] },
        groups: { items: [] }, vocabulary: null,
      }
    : parseDeleted(library.deleted, knownBooks, liveIds)
  // The cap is on the shelf after the merge, not on the snapshot alone: devices that each stay under
  // the cap must not be able to push the union over it.
  const removedBySnapshot = new Set(deleted.books.items.map((one) => one.id))
  const keptOnServer = current.books.filter((row) => !bookIds.has(row.id) && !removedBySnapshot.has(row.id)).length
  if (bookIds.size + keptOnServer > LIMITS.readerBooksMaxPerUser) {
    throw ApiError.badRequest(`A shelf holds at most ${LIMITS.readerBooksMaxPerUser} books`)
  }

  const { missingBlobs, missingCovers } = await store(c, userId).merge({
    books: bookRows, progress, highlights, marks, stats, notes, groups,
    vocabulary, vocabularyUpdatedAt, settings, settingsUpdatedAt, deleted,
  })
  await drainStorageDeletions(c, userId)
  return c.json({
    ok: true as const,
    updatedAt: Date.now(),
    missingBlobs,
    missingCovers,
    usage: await readerUsage(c.env.DB, userId),
  })
})

function bookUploadStream(body: ReadableStream<Uint8Array>, format: BookFormat, declared: number) {
  let size = 0
  const prefix: number[] = []
  const stream = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength
      if (size > declared || size > MAX_BOOK_BYTES) {
        controller.error(new ApiError(413, 'reader_book_too_large', 'The upload exceeded its declared size'))
        return
      }
      for (const byte of chunk.subarray(0, Math.max(0, 5 - prefix.length))) prefix.push(byte)
      controller.enqueue(chunk)
    },
    flush(controller) {
      if (!size) throw ApiError.badRequest('The upload was empty')
      if (size !== declared) throw ApiError.badRequest('The upload does not match its declared size')
      if (!hasBookMagic(format, Uint8Array.from(prefix))) throw ApiError.badRequest('The upload does not match the book format')
      controller.terminate()
    },
  })
  return { stream: body.pipeThrough(stream).pipeThrough(new FixedLengthStream(declared)), size: () => size }
}

/** Read a body that declared no length, refusing the moment it grows past the ceiling. */
async function readCappedBody(body: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> {
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > limit) {
      await reader.cancel().catch(() => {})
      throw new ApiError(413, 'reader_book_too_large', `A book may be at most ${limit} bytes`)
    }
    chunks.push(value)
  }
  if (!total) throw ApiError.badRequest('The upload was empty')
  const out = new Uint8Array(total)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.byteLength
  }
  return out
}

/**
 * The book's bytes. The row decides the extension, so the only thing a client can name is an id.
 */
readerLibraryRoutes.put('/books/:id/blob', async (c) => {
  const userId = requireId(c.get('userId'), 'User id')
  const id = requireId(c.req.param('id'), 'Book id')
  const library = store(c, userId)
  const row = await library.bookForBlob(id)
  if (!row) throw ApiError.notFound('Unknown book')
  const format = row.format as BookFormat
  const declared = Number(c.req.header('content-length') ?? 0)
  if (declared > MAX_BOOK_BYTES) throw ApiError.badRequest('That file is too large for the shelf')

  const r2 = c.env.FILES
  if (!r2) throw ApiError.notFound('R2 storage is not configured')
  const reservation = `blob:${id}`
  const key = readerBookKey(userId, id, EXTENSIONS[format])
  const body = c.req.raw.body
  if (!body) throw ApiError.badRequest('The upload was empty')
  // A request without Content-Length is still streamed through the same size ceiling instead of being
  // buffered whole first — a chunked client could otherwise make the Worker hold the full body before
  // the limit is checked.
  const streaming = declared > 0 && body ? bookUploadStream(body, format, declared) : null
  if (!streaming) {
    if (!body) throw ApiError.badRequest('The upload was empty')
    // A body with no declared length is read through the same ceiling chunk by chunk, so a chunked
    // client cannot make the Worker buffer past the limit before being refused. The reservation then
    // takes the real size, keeping the concurrent-upload accounting exact.
    const bytes = await readCappedBody(body, MAX_BOOK_BYTES)
    if (!hasBookMagic(format, new Uint8Array(bytes))) throw ApiError.badRequest('The upload does not match the book format')
    await reserveReaderUpload(c.env.DB, userId, reservation, bytes.byteLength, row.size ?? 0)
    try {
      await r2.put(key, bytes, { httpMetadata: { contentType: CONTENT_TYPES[format] } })
      await library.markBlobStored(id, key, bytes.byteLength)
      return c.json({ ok: true as const, size: bytes.byteLength, key })
    } finally {
      await releaseReaderUpload(c.env.DB, userId, reservation)
    }
  }
  await reserveReaderUpload(c.env.DB, userId, reservation, declared, row.size ?? 0)
  try {
    await r2.put(key, streaming.stream, { httpMetadata: { contentType: CONTENT_TYPES[format] } })
    const size = streaming.size()
    await library.markBlobStored(id, key, size)
    return c.json({ ok: true as const, size, key })
  } finally {
    // Released on every path: a failure after the bytes landed must not leave the reservation holding
    // the reader's quota until it expires.
    await releaseReaderUpload(c.env.DB, userId, reservation)
  }
})

/** A single `bytes=` range, or null for an absent or unsatisfiable one (the caller answers 416). */
function parseByteRange(value: string | null, size: number): { offset: number; length: number } | null {
  if (!value) return null
  const match = /^bytes=(\d+)-(\d*)$/.exec(value.trim())
  if (!match) return null
  const offset = Number(match[1])
  const end = match[2] ? Number(match[2]) : size - 1
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(end) || offset < 0 || end < offset || offset >= size) return null
  return { offset, length: Math.min(end, size - 1) - offset + 1 }
}

/** The bytes back, with a length a download can measure itself against. */
readerLibraryRoutes.get('/books/:id/blob', async (c) => {
  const userId = requireId(c.get('userId'), 'User id')
  const id = requireId(c.req.param('id'), 'Book id')
  const row = await store(c, userId).bookForDownload(id)
  if (!row) throw ApiError.notFound('Unknown book')
  const r2 = c.env.FILES
  if (!r2) throw ApiError.notFound('R2 storage is not configured')
  const key = row.r2_key
  // `head` answers size and etag without reading the object: a range request used to read the whole
  // file once just to learn its length, then read the slice again.
  const head = await r2.head(key)
  if (!head) throw ApiError.notFound('The file is not in storage')
  const etag = head.etag
  if (etag && c.req.header('if-none-match') === etag) return new Response(null, { status: 304, headers: { ETag: etag } })
  const rangeHeader = c.req.header('range') ?? null
  const range = parseByteRange(rangeHeader, head.size)
  if (rangeHeader && !range) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${head.size}` } })
  }
  const body = await r2.get(key, range ? { range } : undefined)
  if (!body) throw ApiError.notFound('The file is not in storage')
  const format = row.format as BookFormat
  return new Response(body.body, {
    status: range ? 206 : 200,
    headers: {
      'Content-Type': CONTENT_TYPES[format] ?? 'application/octet-stream',
      'Content-Length': String(body.size),
      ...(range ? { 'Content-Range': `bytes ${range.offset}-${range.offset + range.length - 1}/${head.size}` } : {}),
      'Accept-Ranges': 'bytes',
      ...(etag ? { ETag: etag } : {}),
      'Content-Disposition': contentDisposition(downloadFilename(row.filename ?? '', id, EXTENSIONS[format])),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  })
})

/**
 * The cover on its own, so a device that has never held the book can still paint the shelf.
 *
 * Reading a 40 MB archive to find one 200 kB image is the wrong trade on a phone, and it is the reason
 * this is a separate object rather than a field on the book.
 */
/**
 * The header each accepted cover type must start with.
 *
 * The declared content type is the client's, and a client that is wrong about one has already been wrong
 * here: a book whose cover href was an XHTML page put 1 kB of markup behind a `.cover.png` key, and every
 * device that later pulled the shelf painted a broken tile. The type decides the R2 key and the response
 * header, so the bytes have to agree with it before anything is written.
 */
const COVER_MAGIC: Record<string, number[]> = {
  'image/png': [0x89, 0x50, 0x4e, 0x47],
  'image/jpeg': [0xff, 0xd8, 0xff],
  // WebP is `RIFF....WEBP`, so this one is read at offset 8.
  'image/webp': [0x57, 0x45, 0x42, 0x50],
}

function isDeclaredImage(type: string, bytes: Uint8Array): boolean {
  const magic = COVER_MAGIC[type]
  if (!magic) return false
  const at = type === 'image/webp' ? 8 : 0
  if (bytes.byteLength < at + magic.length) return false
  return magic.every((byte, index) => bytes[at + index] === byte)
}

readerLibraryRoutes.put('/books/:id/cover', async (c) => {
  const userId = requireId(c.get('userId'), 'User id')
  const id = requireId(c.req.param('id'), 'Book id')
  const library = store(c, userId)
  const row = await library.bookForCover(id)
  if (!row) throw ApiError.notFound('Unknown book')
  const type = (c.req.header('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  const extension = COVER_EXTENSIONS[type]
  if (!extension) throw ApiError.badRequest('A cover must be a PNG, JPEG or WebP image')
  const buffer = await c.req.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  if (!buffer.byteLength) throw ApiError.badRequest('The cover was empty')
  if (!isDeclaredImage(type, bytes)) throw ApiError.badRequest('The cover is not the image its type claims')
  if (buffer.byteLength > MAX_COVER_BYTES) throw ApiError.badRequest('That cover is too large')
  const r2 = c.env.FILES
  if (!r2) throw ApiError.notFound('R2 storage is not configured')
  const reservation = `cover:${id}`
  await reserveReaderUpload(c.env.DB, userId, reservation, buffer.byteLength, row.cover_size ?? 0)
  const key = readerCoverKey(userId, id, extension)
  try {
    await r2.put(key, buffer, { httpMetadata: { contentType: type } })
    await library.setCover(id, key, buffer.byteLength)
    if (row.cover_key && row.cover_key !== key) await library.queueStorageDeletion(row.cover_key, row.cover_size)
    await drainStorageDeletions(c, userId)
    return c.json({ ok: true as const, size: buffer.byteLength, key })
  } finally {
    // Released on every path, including a failure after the cover object landed.
    await releaseReaderUpload(c.env.DB, userId, reservation)
  }
})

readerLibraryRoutes.get('/books/:id/cover', async (c) => {
  const userId = requireId(c.get('userId'), 'User id')
  const id = requireId(c.req.param('id'), 'Book id')
  const row = await store(c, userId).coverKeyOf(id)
  if (!row?.cover_key) throw ApiError.notFound('No cover for that book')
  const object = await c.env.FILES?.get(row.cover_key)
  if (!object) throw ApiError.notFound('The cover is not in storage')
  return new Response(object.body, {
    headers: {
      // The type was recorded when the cover went up; the key's extension is what to say when it
      // predates that, and it beats claiming every unknown cover is a PNG.
      'Content-Type': object.httpMetadata?.contentType ?? COVER_MIME_BY_EXTENSION[row.cover_key.slice(row.cover_key.lastIndexOf('.') + 1)] ?? 'application/octet-stream',
      'Content-Length': String(object.size),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
})

readerLibraryRoutes.delete('/books/:id', async (c) => {
  const userId = requireId(c.get('userId'), 'User id')
  const id = requireId(c.req.param('id'), 'Book id')
  const library = store(c, userId)
  const row = await library.bookObjects(id)
  if (!row) return c.json({ ok: true as const, removed: false })
  await library.deleteBook(id)
  await drainStorageDeletions(c, userId)
  return c.json({ ok: true as const, removed: true })
})
