/** Note list query, row mapping, and lookup helper methods. */
import { likePattern, normalizeLinkKey } from '@shared/markdown-utils'
import type { NotePropertyTablePage, NotePropertyTableSort } from '@shared/types'
import { ApiError } from '../lib/errors'
import { NOTE_COLUMNS, NOTE_COLUMNS_FULL, NOTE_COLUMNS_NOTAGS, attachNoteTags, noteTagsQueryForPage, tagScopePredicate, toNoteSummary, type NoteRow, type NoteTagRow } from '../db/rows'
import { decodeCursor, encodeCursor, sortExpression } from './note-views'
import type { NotesListPage, NotesListQuery } from './notes-types'
import { NotesStoreBase } from './notes-store-base'
export abstract class NotesStoreReading extends NotesStoreBase {

  /**
   * One page of a note view, with its tags and (for a first page) its total.
   *
   * The page and its tags are two statements in one batch because a listing of 500 notes cannot pay
   * 500 correlated `GROUP_CONCAT` walks; see `noteTagsQueryForPage`. The count rides in the same
   * batch only when the caller actually needs a fresh one.
   */
  async list(query: NotesListQuery): Promise<NotesListPage> {
    const { view, sort, order, limit, cursor } = query
    const binds: unknown[] = [this.userId]
    let where = 'n.user_id = ?1'

    if (view === 'trash') {
      where += ' AND n.deleted_at IS NOT NULL'
    } else {
      where += ' AND n.deleted_at IS NULL'
      where += view === 'archived' ? ' AND n.is_archived = 1' : ' AND n.is_archived = 0'
    }

    if (view === 'starred') where += ' AND n.is_starred = 1'
    if (view === 'pinned') where += ' AND n.is_pinned = 1'
    if (view === 'unfiled') where += ' AND n.folder_id IS NULL'
    if (view === 'untagged') {
      where += ' AND NOT EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = n.id)'
    }

    if (view === 'folder') {
      binds.push(query.folderId!)
      where += ` AND n.folder_id = ?${binds.length}`
    }

    // Several `tag` params combine with AND, and each one also matches its whole subtree so the
    // rolled-up count in the sidebar and the result set agree. Both halves have to stay in step
    // with tagInScope(), which spells the same rule in TypeScript for the offline shell.
    for (const scope of query.excludeTags ?? []) {
      binds.push(scope, likePattern(`${scope}/`))
      const nameBind = binds.length - 1
      const prefixBind = binds.length
      where += ` AND NOT EXISTS (SELECT 1 FROM note_tags nt JOIN tags t ON t.id = nt.tag_id
                   WHERE nt.note_id = n.id AND t.user_id = n.user_id
                     AND ${tagScopePredicate('t.name', `?${nameBind}`, `?${prefixBind}`)})`
    }

    if (view === 'tag') {
      for (const tag of query.tags ?? []) {
        binds.push(tag, likePattern(`${tag}/`))
        const nameBind = binds.length - 1
        const prefixBind = binds.length
        where += ` AND EXISTS (SELECT 1 FROM note_tags nt JOIN tags t ON t.id = nt.tag_id
                   WHERE nt.note_id = n.id AND t.user_id = n.user_id
                     AND ${tagScopePredicate('t.name', `?${nameBind}`, `?${prefixBind}`)})`
      }
    }

    const countWhere = where
    const countBinds = [...binds]

    const dir = order === 'asc' ? 'ASC' : 'DESC'
    const valueColumn = view === 'trash'
      ? 'n.deleted_at'
      : sort === 'created'
        ? 'n.created_at'
        : sort === 'title'
          ? 'n.title'
          : 'n.updated_at'
    const valueCollation = sort === 'title' && view !== 'trash' ? ' COLLATE NOCASE' : ''
    const orderBy =
      view === 'trash'
        ? `n.deleted_at ${dir}, n.id ASC`
        : ({
            updated: `n.is_pinned DESC, n.updated_at ${dir}, n.id ASC`,
            created: `n.is_pinned DESC, n.created_at ${dir}, n.id ASC`,
            title: `n.is_pinned DESC, n.title COLLATE NOCASE ${dir}, n.id ASC`,
          }[sort] ?? `n.is_pinned DESC, n.updated_at ${dir}, n.id ASC`)

    if (cursor.kind === 'keyset') {
      const comparison = order === 'asc' ? '>' : '<'
      if (view === 'trash') {
        binds.push(cursor.cursor.value, cursor.cursor.value, cursor.cursor.id)
        const valueBind = binds.length - 2
        const repeatedValueBind = binds.length - 1
        const idBind = binds.length
        where += ` AND (${valueColumn}${valueCollation} ${comparison} ?${valueBind}
          OR (${valueColumn}${valueCollation} = ?${repeatedValueBind} AND n.id > ?${idBind}))`
      } else {
        binds.push(
          cursor.cursor.pinned,
          cursor.cursor.pinned,
          cursor.cursor.value,
          cursor.cursor.value,
          cursor.cursor.id,
        )
        const firstPinnedBind = binds.length - 4
        const repeatedPinnedBind = binds.length - 3
        const valueBind = binds.length - 2
        const repeatedValueBind = binds.length - 1
        const idBind = binds.length
        where += ` AND (n.is_pinned < ?${firstPinnedBind}
          OR (n.is_pinned = ?${repeatedPinnedBind} AND (
            ${valueColumn}${valueCollation} ${comparison} ?${valueBind}
            OR (${valueColumn}${valueCollation} = ?${repeatedValueBind} AND n.id > ?${idBind})
          )))`
      }
    }

    const pageFrom = cursor.kind === 'legacy'
      ? `FROM notes n WHERE ${where} ORDER BY ${orderBy}
         LIMIT ?${binds.length + 1} OFFSET ?${binds.length + 2}`
      : `FROM notes n WHERE ${where} ORDER BY ${orderBy}
         LIMIT ?${binds.length + 1}`
    const pageBinds = cursor.kind === 'legacy'
      ? [...binds, limit + 1, cursor.offset]
      : [...binds, limit + 1]
    const listStatement = this.db.prepare(`SELECT ${NOTE_COLUMNS_NOTAGS} ${pageFrom}`).bind(...pageBinds)
    const tagStatement = this.db.prepare(noteTagsQueryForPage(pageFrom)).bind(...pageBinds)
    // A keyset page continues a listing the client already counted; re-counting scans every
    // visible row (up to LIMITS.notesMaxPerUser) again on each page turn.
    const countTotal = cursor.kind !== 'keyset'
    const results = await this.db.batch(countTotal
      ? [
          this.db.prepare(`SELECT COUNT(*) AS total FROM notes n WHERE ${countWhere}`).bind(...countBinds),
          listStatement,
          tagStatement,
        ]
      : [listStatement, tagStatement])
    const [countResult, listResult, tagResult] = countTotal
      ? results
      : [undefined, results[0], results[1]]

    const total = countTotal
      ? Number((countResult?.results?.[0] as { total?: unknown } | undefined)?.total ?? 0)
      : null
    const rows = (listResult?.results as NoteRow[] | undefined) ?? []
    attachNoteTags(rows, (tagResult?.results as NoteTagRow[] | undefined) ?? [])
    return { rows, total }
  }

  // ------------------------------------------------------------------ reads

  /**
   * One note of this account, tags and body included.
   *
   * `null` means "not this account's or not there", which is the same 404 either way: the route must
   * not be able to tell another account's note id apart from a missing one.
   */
  async noteRow(id: string): Promise<NoteRow | null> {
    const row = await this.db
      .prepare(`SELECT ${NOTE_COLUMNS_FULL} FROM notes n WHERE n.id = ?1 AND n.user_id = ?2`)
      .bind(id, this.userId)
      .first<NoteRow>()
    return row ?? null
  }

  /**
   * One note's row without its body, for metadata-only writes that never compare, snapshot or
   * return `content`. The empty string stands in for the body so the row keeps the `NoteRow`
   * shape; callers must not hand this row to `toNote` or any path that reads the body.
   */
  async noteMetaRow(id: string): Promise<NoteRow | null> {
    const row = await this.db
      .prepare(`SELECT ${NOTE_COLUMNS} FROM notes n WHERE n.id = ?1 AND n.user_id = ?2`)
      .bind(id, this.userId)
      .first<Omit<NoteRow, 'content'>>()
    return row ? { ...row, content: '' } : null
  }

  async propertyTablePage(
    afterId: string,
    limit: number,
    query = '',
    sort?: NotePropertyTableSort,
  ): Promise<NotePropertyTablePage> {
    let page: Array<Omit<NoteRow, 'content'> & { s0?: unknown }>
    let nextCursor: string | null
    if (sort) {
      const params: unknown[] = [this.userId]
      const where = ['n.user_id = ?1', 'n.deleted_at IS NULL', 'n.is_encrypted = 0']
      if (query) {
        params.push(likePattern(query))
        where.push(`n.title LIKE ?${params.length} ESCAPE '\\'`)
      }
      const orderExpr = sortExpression(sort.key, params)
      const inner = `SELECT ${NOTE_COLUMNS}, ${orderExpr} AS s0 FROM notes n WHERE ${where.join(' AND ')}`
      let keyset = ''
      if (afterId) {
        const cursor = decodeCursor(afterId)
        if (cursor.v.length !== 1) throw ApiError.badRequest('cursor does not match property table sort')
        params.push(cursor.v[0])
        const valueParam = `?${params.length}`
        params.push(cursor.id)
        const idParam = `?${params.length}`
        const comparator = sort.dir === 'desc' ? '<' : '>'
        keyset = ` WHERE (q.s0 ${comparator} ${valueParam} OR (q.s0 = ${valueParam} AND q.id > ${idParam}))`
      }
      params.push(limit + 1)
      const fetched = (await this.db.prepare(
        `SELECT * FROM (${inner}) q${keyset}
          ORDER BY q.s0 ${sort.dir === 'desc' ? 'DESC' : 'ASC'}, q.id ASC LIMIT ?${params.length}`,
      ).bind(...params).all<Omit<NoteRow, 'content'> & { s0: unknown }>()).results
      page = fetched.slice(0, limit)
      const last = page[page.length - 1]
      nextCursor = fetched.length > limit && last ? encodeCursor({ id: last.id, v: [last.s0] }) : null
    } else {
      const binds: unknown[] = [this.userId, afterId, limit + 1]
      let titleFilter = ''
      if (query) {
        binds.push(likePattern(query))
        titleFilter = ` AND n.title LIKE ?${binds.length} ESCAPE '\\'`
      }
      const noteRows = (await this.db.prepare(
        `SELECT ${NOTE_COLUMNS} FROM notes n
          WHERE n.user_id = ?1 AND n.id > ?2 AND n.deleted_at IS NULL AND n.is_encrypted = 0${titleFilter}
          ORDER BY n.id ASC LIMIT ?3`,
      ).bind(...binds).all<Omit<NoteRow, 'content'>>()).results
      page = noteRows.slice(0, limit)
      nextCursor = noteRows.length > limit && page.length ? page[page.length - 1]!.id : null
    }
    if (!page.length) return { rows: [], nextCursor: null }
    const ids = page.map((row) => row.id)
    const placeholders = ids.map(() => '?').join(', ')
    const propertyRows = (await this.db.prepare(
      `SELECT note_id, key, key_key, ordinal, kind, is_array, value_text, value_number, value_boolean, value_date
         FROM note_properties WHERE user_id = ? AND note_id IN (${placeholders})
         ORDER BY note_id ASC, key_key ASC, ordinal ASC`,
    ).bind(this.userId, ...ids).all<{
      note_id: string
      key: string
      key_key: string
      ordinal: number
      kind: string
      is_array: number
      value_text: string | null
      value_number: number | null
      value_boolean: number | null
      value_date: number | null
    }>()).results
    const grouped = new Map<string, Map<string, typeof propertyRows>>()
    for (const row of propertyRows) {
      let note = grouped.get(row.note_id)
      if (!note) {
        note = new Map()
        grouped.set(row.note_id, note)
      }
      const values = note.get(row.key_key) ?? []
      values.push(row)
      note.set(row.key_key, values)
    }
    const rows = page.map((note) => {
      const properties: Record<string, unknown> = {}
      for (const values of grouped.get(note.id)?.values() ?? []) {
        const first = values[0]!
        const decoded = values.map((row) => row.kind === 'number'
          ? row.value_number
          : row.kind === 'boolean'
            ? row.value_boolean === 1
            : row.value_text ?? '')
        properties[first.key] = first.is_array === 1
          ? values.length === 1 && decoded[0] === '' ? [] : decoded
          : decoded[0]
      }
      return { note: toNoteSummary({ ...note, content: '' }), properties }
    })
    return { rows, nextCursor }
  }

  /**
   * Just the title, for the panels that show a note's surroundings rather than the note.
   *
   * Deliberately answers for trashed notes too: the backlink panel still has to explain links that
   * point at a note sitting in the trash. Callers that must refuse trashed notes check the row.
   */
  async noteTitle(id: string): Promise<string | null> {
    const row = await this.db
      .prepare(`SELECT title FROM notes WHERE id = ?1 AND user_id = ?2`)
      .bind(id, this.userId)
      .first<{ title: string }>()
    return row?.title ?? null
  }

  /**
   * Whether any account already owns this id.
   *
   * Deliberately the one statement here without a `user_id` filter: it answers a client-supplied id
   * collision, which is only meaningful across accounts. It reads a single column of a row the caller
   * cannot address any other way, and the caller has already failed the same id against its own note.
   */
  async idTakenByAnyone(id: string): Promise<boolean> {
    const row = await this.db
      .prepare(`SELECT user_id FROM notes WHERE id = ?1`)
      .bind(id)
      .first<{ user_id: string }>()
    return row !== null
  }

  /**
   * The newest `delete` change recorded for a note.
   *
   * Returned to a client that asked for a note it already deleted, so it can advance its cursor past
   * the deletion instead of refetching the note forever.
   */
  async latestDeletionSeq(id: string): Promise<number | null> {
    const row = await this.db
      .prepare(
        `SELECT MAX(seq) AS seq FROM changes
          WHERE user_id = ?1 AND entity = 'note' AND entity_id = ?2 AND op = 'delete'`,
      )
      .bind(this.userId, id)
      .first<{ seq: number | null }>()
    return row?.seq ?? null
  }

  /** Whether the account owns a live folder — the only check a note's `folderId` needs. */
  async folderExists(folderId: string): Promise<boolean> {
    const row = await this.db
      .prepare(`SELECT id FROM folders WHERE id = ?1 AND user_id = ?2 AND deleted_at IS NULL`)
      .bind(folderId, this.userId)
      .first<{ id: string }>()
    return row !== null
  }

  async hasOtherNoteWithTitle(title: string, exceptId: string): Promise<boolean> {
    const row = await this.db.prepare(
      `SELECT 1 AS found FROM notes
        WHERE user_id = ?1 AND id <> ?2 AND deleted_at IS NULL AND title_key = ?3
        LIMIT 1`,
    ).bind(this.userId, exceptId, normalizeLinkKey(title)).first()
    return Boolean(row)
  }

  // ------------------------------------------------------------ trash, restore

  /** The next page of trashed ids, keyset-paged: a bulk purge must never hold the whole trash. */
  async trashedNoteIdsAfter(afterId: string, limit: number, cutoff?: number): Promise<string[]> {
    const { results } = cutoff === undefined
      ? await this.db
        .prepare(
          `SELECT id FROM notes WHERE user_id = ?1 AND deleted_at IS NOT NULL AND id > ?2
            ORDER BY id ASC LIMIT ?3`,
        )
        .bind(this.userId, afterId, limit)
        .all<{ id: string }>()
      : await this.db
        .prepare(
          `SELECT id FROM notes WHERE user_id = ?1 AND deleted_at IS NOT NULL AND deleted_at <= ?2 AND id > ?3
            ORDER BY id ASC LIMIT ?4`,
        )
        .bind(this.userId, cutoff, afterId, limit)
        .all<{ id: string }>()
    return (results ?? []).map((row) => row.id)
  }

  /** Trashed notes at or before a frozen cutoff; used to report what remains after a bounded empty-trash run. */
  async trashedNoteCountUpTo(cutoff: number): Promise<number> {
    const row = await this.db
      .prepare(`SELECT COUNT(*) AS n FROM notes WHERE user_id = ?1 AND deleted_at IS NOT NULL AND deleted_at <= ?2`)
      .bind(this.userId, cutoff)
      .first<{ n: number }>()
    return Number(row?.n ?? 0)
  }

  /**
   * The newest change of any kind for this account.
   *
   * `undefined` when the account has none, which the caller passes on as "no cursor to report" —
   * not `0`, which would tell every other device to replay from the start of time.
   */
  async latestChangeSeq(): Promise<number | undefined> {
    const row = await this.db
      .prepare(`SELECT seq FROM changes WHERE user_id = ?1 ORDER BY seq DESC LIMIT 1`)
      .bind(this.userId)
      .first<{ seq: number }>()
    return row?.seq
  }
}
