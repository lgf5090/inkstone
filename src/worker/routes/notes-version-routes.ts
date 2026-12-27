/** HTTP adapter for note version history. */
import { Hono } from 'hono'

import { summarizeNoteText } from '@shared/markdown-utils'
import type { AppBindings } from '../env'
import { toNote } from '../db/rows'
import { sha256Hex } from '../lib/encoding'
import { ApiError } from '../lib/errors'
import { broadcastCursor, scheduleFtsDrain } from '../lib/notify'
import { scheduleAiDrainForNote } from '../mcp/ai-search'
import { loadNoteTitleSyncSettings, syncedContentForTitle, syncedTitleAfterContentChange } from '../notes/note-title-sync'
import { rewriteInboundWikiLinks } from '../notes/store'
import { loadNote, loadNoteRow, restoredVersionTitle, resolveNoteTitle, store, syncBlogForNote } from './notes-route-support'

export const notesVersionRoutes = new Hono<AppBindings>()

notesVersionRoutes.get('/:id/versions', async (c) => {
  const versions = await store(c).versions(c.req.param('id'))

  return c.json({
    versions: versions.map((r) => ({
      id: r.id,
      noteId: r.note_id,
      title: r.title,
      size: r.size,
      createdAt: r.created_at,
    })),
  })
})

notesVersionRoutes.get('/:id/versions/:versionId', async (c) => {
  const row = await store(c).version(c.req.param('id'), c.req.param('versionId'))
  if (!row) throw ApiError.notFound('Version not found')
  return c.json({
    id: row.id,
    noteId: row.note_id,
    title: row.title,
    content: row.content,
    size: row.size,
    createdAt: row.created_at,
  })
})

notesVersionRoutes.delete('/:id/versions/:versionId', async (c) => {
  const deleted = await store(c).deleteVersion(c.req.param('id'), c.req.param('versionId'))
  if (!deleted) throw ApiError.notFound('Version not found')
  return c.json({ ok: true })
})

notesVersionRoutes.post('/:id/versions/:versionId/restore', async (c) => {
  const userId = c.get('userId')
  const id = c.req.param('id')
  const s = store(c)

  const version = await s.versionContent(id, c.req.param('versionId'))
  if (!version) throw ApiError.notFound('Version not found')

  const current = await loadNoteRow(s, id)
  if (current.deleted_at !== null) throw ApiError.notFound('The note does not exist or is in the trash')
  if (current.is_encrypted === 1) throw ApiError.conflict('This note is locked; unlock it before restoring a version')
  const now = Math.max(Date.now(), current.updated_at + 1)
  let title = restoredVersionTitle(version.title)
  let restoredContent = version.content
  if (restoredContent.startsWith('---')) {
    const settings = await loadNoteTitleSyncSettings(c.env.DB, userId)
    const declared = syncedTitleAfterContentChange('', restoredContent, settings)
    if (declared !== null) title = resolveNoteTitle(declared)
    restoredContent = syncedContentForTitle(restoredContent, title, settings) ?? restoredContent
  }
  const { excerpt, words, chars } = summarizeNoteText(restoredContent)
  const hash = await sha256Hex(restoredContent)
  const { applied, row, changeSeq } = await s.restoreVersion({
    noteId: id,
    current,
    title,
    content: restoredContent,
    excerpt,
    words,
    chars,
    contentHash: hash,
    now,
  })
  if (!applied) {
    throw ApiError.conflict('This note was modified elsewhere', { server: await loadNote(s, id) })
  }
  if (title !== current.title) {
    const oldTitleTaken = await s.hasOtherNoteWithTitle(current.title, id)
    if (!oldTitleTaken) {
      const rewrite = await rewriteInboundWikiLinks(
        c.env.DB, userId, id, current.title, title, c.get('database').ftsEnabled,
      )
      if (rewrite.skipped) {
        console.warn(`Could not update ${rewrite.skipped} wiki-link source notes after restoring note ${id}`)
      }
      if (rewrite.deferred) {
        console.info(`Deferred ${rewrite.deferred} wiki-link source note rewrites for restored note ${id} to the background queue`)
      }
    } else {
      await s.retargetAmbiguousLinks({ noteId: id, previousTitle: current.title, title, nextRev: row!.rev, now })
    }
  }
  await broadcastCursor(c, changeSeq)
  scheduleFtsDrain(c)
  scheduleAiDrainForNote(c, userId)
  await syncBlogForNote(c, row!)
  return c.json(toNote(row!))
})