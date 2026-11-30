import { useCallback, useEffect, useState } from 'react'
import type { InknoteNoteLinksResponse, InknotePageBookmark } from '@shared/inknote/api'
import type { InknoteNoteMeta, InknotePage } from '@shared/inknote/types'
import { Button, IconButton } from '../../../components/primitives'
import { Input, Select } from '../../../components/form'
import { Modal, confirm } from '../../../components/overlay'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { inknoteApi } from '../api'
import { useInknoteStore } from '../store'

interface LinksDialogProps {
  open: boolean
  onClose: () => void
  note: InknoteNoteMeta
  activePageId: string | null
}

export function LinksDialog({ open, onClose, note, activePageId }: LinksDialogProps) {
  const toast = useUi((state) => state.toast)
  const notes = useInknoteStore((state) => state.library?.notes ?? [])
  const openNote = useInknoteStore((state) => state.openNote)
  const setActivePage = useInknoteStore((state) => state.setActivePage)
  const [data, setData] = useState<InknoteNoteLinksResponse>({ outgoing: [], backlinks: [], bookmarks: [] })
  const [targetPages, setTargetPages] = useState<InknotePage[]>([])
  const [targetNoteId, setTargetNoteId] = useState('')
  const [targetPageId, setTargetPageId] = useState('')
  const [label, setLabel] = useState('')
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setData(await inknoteApi.links(note.id))
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
    } finally {
      setLoading(false)
    }
  }, [note.id, toast])

  useEffect(() => {
    if (open) void load()
  }, [open, load])

  useEffect(() => {
    if (!targetNoteId) {
      setTargetPages([])
      setTargetPageId('')
      return
    }
    let cancelled = false
    void inknoteApi.note(targetNoteId).then((response) => {
      if (!cancelled) setTargetPages(response.pages)
    }).catch((error) => {
      if (!cancelled) toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
    })
    return () => { cancelled = true }
  }, [targetNoteId, toast])

  const createLink = async () => {
    if (!targetNoteId) return
    setBusy(true)
    try {
      await inknoteApi.createLink(note.id, { targetNoteId, targetPageId: targetPageId || undefined, label: label.trim() || undefined })
      setTargetNoteId('')
      setTargetPageId('')
      setLabel('')
      await load()
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const removeLink = async (linkId: string) => {
    const ok = await confirm({ title: t('inknote.links.delete'), description: t('inknote.links.delete_confirm'), confirmLabel: t('inknote.delete'), tone: 'danger' })
    if (!ok) return
    setBusy(true)
    try {
      await inknoteApi.deleteLink(note.id, linkId)
      await load()
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const addBookmark = async () => {
    if (!activePageId) return
    setBusy(true)
    try {
      await inknoteApi.bookmarkPage(note.id, activePageId)
      await load()
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const removeBookmark = async (bookmark: InknotePageBookmark) => {
    setBusy(true)
    try {
      await inknoteApi.deleteBookmark(note.id, bookmark.pageId)
      await load()
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const jump = async (noteId: string, pageId?: string | null) => {
    await openNote(noteId)
    if (pageId) setActivePage(pageId)
    onClose()
  }

  return (
    <Modal open={open} onClose={onClose} title={t('inknote.links.title')} width={620}>
      <div className="space-y-4">
        <section className="space-y-2">
          <h3 className="text-[length:var(--text-13)] font-semibold">{t('inknote.links.add')}</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            <Select aria-label={t('inknote.links.target_note')} value={targetNoteId} onChange={(event) => setTargetNoteId(event.target.value)}>
              <option value="">{t('inknote.links.choose_note')}</option>
              {notes.filter((entry) => entry.id !== note.id).map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
            </Select>
            <Select aria-label={t('inknote.links.target_page')} value={targetPageId} onChange={(event) => setTargetPageId(event.target.value)} disabled={!targetNoteId}>
              <option value="">{t('inknote.links.note_start')}</option>
              {targetPages.map((page) => <option key={page.id} value={page.id}>{t('inknote.links.page_number', { page: String(page.position + 1) })}</option>)}
            </Select>
          </div>
          <div className="flex gap-2">
            <Input value={label} onChange={(event) => setLabel(event.target.value)} placeholder={t('inknote.links.label')} aria-label={t('inknote.links.label')} maxLength={120}/>
            <Button size="sm" onClick={() => void createLink()} disabled={busy || !targetNoteId}>{t('inknote.links.create')}</Button>
          </div>
        </section>

        <section className="space-y-2">
          <h3 className="text-[length:var(--text-13)] font-semibold">{t('inknote.links.outgoing')}</h3>
          {data.outgoing.length === 0 ? <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('inknote.links.empty')}</p> : data.outgoing.map((link) => (
            <div key={link.id} className="flex items-center gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] p-2">
              <button type="button" className="min-w-0 flex-1 truncate text-left text-[length:var(--text-12)] hover:underline" onClick={() => void jump(link.targetNoteId, link.targetPageId)}>
                {link.label || link.targetTitle}{link.targetPagePosition !== null ? ` · ${t('inknote.links.page_number', { page: String(link.targetPagePosition + 1) })}` : ''}
              </button>
              <IconButton label={t('inknote.links.delete')} size="xs" onClick={() => void removeLink(link.id)} disabled={busy}>×</IconButton>
            </div>
          ))}
        </section>

        <section className="space-y-2">
          <h3 className="text-[length:var(--text-13)] font-semibold">{t('inknote.links.backlinks')}</h3>
          {data.backlinks.length === 0 ? <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('inknote.links.empty')}</p> : data.backlinks.map((link) => (
            <button key={link.id} type="button" className="block w-full rounded-[var(--r-sm)] border border-[var(--border-subtle)] p-2 text-left text-[length:var(--text-12)] hover:bg-[var(--bg-hover)]" onClick={() => void jump(link.sourceNoteId)}>
              {link.label || link.sourceTitle}
            </button>
          ))}
        </section>

        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[length:var(--text-13)] font-semibold">{t('inknote.links.bookmarks')}</h3>
            <Button size="sm" variant="secondary" onClick={() => void addBookmark()} disabled={busy || !activePageId}>{t('inknote.links.bookmark_current')}</Button>
          </div>
          {data.bookmarks.length === 0 ? <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('inknote.links.empty')}</p> : data.bookmarks.map((bookmark) => (
            <div key={bookmark.pageId} className="flex items-center gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] p-2">
              <button type="button" className="min-w-0 flex-1 truncate text-left text-[length:var(--text-12)] hover:underline" onClick={() => void jump(note.id, bookmark.pageId)}>
                {bookmark.label || t('inknote.links.page_number', { page: String(bookmark.pagePosition + 1) })}
              </button>
              <IconButton label={t('inknote.links.delete_bookmark')} size="xs" onClick={() => void removeBookmark(bookmark)} disabled={busy}>×</IconButton>
            </div>
          ))}
        </section>
        {loading && <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('inknote.versions.loading')}</p>}
      </div>
    </Modal>
  )
}
