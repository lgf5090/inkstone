import { useEffect, useMemo, useState } from 'react'
import { BookOpen, ExternalLink, Eye, Plus, Trash2 } from 'lucide-react'
import { INKNOTE_LIMITS } from '@shared/inknote/constants'
import { dueStudyCards } from '@shared/inknote/study'
import type { InknoteStudyCard, InknoteStudyRating } from '@shared/inknote/types'
import { Button, IconButton } from '../../../components/primitives'
import { Textarea } from '../../../components/form'
import { confirm, Modal, Tooltip } from '../../../components/overlay'
import { MarkdownBody } from "@/features/preview/MarkdownBody"
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { inknoteApi } from '../api'

export function StudyDialog({ open, onClose, noteId, pageId, onOpenNote }: {
  open: boolean
  onClose: () => void
  noteId: string
  pageId: string
  onOpenNote: (noteId: string, pageId: string) => void
}) {
  const toast = useUi((state) => state.toast)
  const [cards, setCards] = useState<InknoteStudyCard[]>([])
  const [front, setFront] = useState('')
  const [back, setBack] = useState('')
  const [showAnswer, setShowAnswer] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const due = useMemo(() => dueStudyCards(cards), [cards])
  const current = due[0] ?? null

  const load = async () => {
    setLoading(true)
    try {
      setCards((await inknoteApi.studyCards(noteId)).cards)
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!open) return
    setShowAnswer(false)
    void load()
  }, [open, noteId])

  const create = async () => {
    const nextFront = front.trim()
    const nextBack = back.trim()
    if (!nextFront || !nextBack || cards.length >= INKNOTE_LIMITS.studyCardsMax) return
    setBusy(true)
    try {
      const card = await inknoteApi.createStudyCard(noteId, pageId, nextFront, nextBack)
      setCards((items) => [...items, card])
      setFront('')
      setBack('')
      setShowAnswer(false)
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const rate = async (rating: InknoteStudyRating) => {
    if (!current) return
    setBusy(true)
    try {
      const scheduled = await inknoteApi.rateStudyCard(current.id, rating)
      setCards((items) => items.map((card) => card.id === current.id ? scheduled : card))
      setShowAnswer(false)
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string) => {
    if (!await confirm({ title: t('inknote.study.delete'), description: t('inknote.study.delete_confirm'), confirmLabel: t('inknote.delete'), tone: 'danger' })) return
    setBusy(true)
    try {
      await inknoteApi.deleteStudyCard(id)
      setCards((items) => items.filter((card) => card.id !== id))
      setShowAnswer(false)
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={t('inknote.study.title')} width={640}>
      <div className="space-y-4">
        <div className="flex items-center gap-2 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
          <BookOpen size={14} aria-hidden="true"/>
          <span>{t('inknote.study.due', { due: String(due.length), total: String(cards.length) })}</span>
        </div>
        {loading ? <p className="py-6 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('inknote.study.loading')}</p> : current ? (
          <section className="rounded-[var(--r-lg)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-4" aria-label={t('inknote.study.review')}>
            <div className="mb-3 flex items-center gap-2">
              <span className="min-w-0 flex-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('inknote.study.question')}</span>
              <Tooltip label={t('inknote.study.open_note')}><IconButton label={t('inknote.study.open_note')} size="sm" onClick={() => onOpenNote(current.noteId, current.pageId)}><ExternalLink size={13}/></IconButton></Tooltip>
              <Tooltip label={t('inknote.study.delete')}><IconButton label={t('inknote.study.delete')} size="sm" onClick={() => void remove(current.id)} disabled={busy}><Trash2 size={13}/></IconButton></Tooltip>
            </div>
            <MarkdownBody source={current.front}/>
            {showAnswer && <div className="mt-3 border-t border-[var(--border-subtle)] pt-3"><MarkdownBody source={current.back}/></div>}
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {!showAnswer ? (
                <Button size="sm" icon={<Eye size={13}/>} onClick={() => setShowAnswer(true)}>{t('inknote.study.show_answer')}</Button>
              ) : (
                (['again', 'hard', 'good', 'easy'] as const).map((rating) => (
                  <Button key={rating} size="sm" variant={rating === 'again' ? 'danger' : 'secondary'} onClick={() => void rate(rating)} disabled={busy}>{t(`inknote.study.${rating}`)}</Button>
                ))
              )}
            </div>
          </section>
        ) : (
          <p className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] py-6 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('inknote.study.empty')}</p>
        )}
        <section className="space-y-2 border-t border-[var(--border-subtle)] pt-4" aria-label={t('inknote.study.create')}>
          <label className="block text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {t('inknote.study.front')}
            <Textarea value={front} onChange={(event) => setFront(event.target.value)} maxLength={INKNOTE_LIMITS.studyTextMax} rows={2} className="mt-1 w-full" placeholder={t('inknote.study.front_placeholder')}/>
          </label>
          <label className="block text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {t('inknote.study.back')}
            <Textarea value={back} onChange={(event) => setBack(event.target.value)} maxLength={INKNOTE_LIMITS.studyTextMax} rows={2} className="mt-1 w-full" placeholder={t('inknote.study.back_placeholder')}/>
          </label>
          <Button size="sm" icon={<Plus size={13}/>} onClick={() => void create()} disabled={busy || !front.trim() || !back.trim() || cards.length >= INKNOTE_LIMITS.studyCardsMax}>{t('inknote.study.create')}</Button>
        </section>
      </div>
    </Modal>
  )
}
