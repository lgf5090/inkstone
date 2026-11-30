import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, LockKeyhole, Unlock } from 'lucide-react'
import type { InknoteNoteMeta, InknotePage } from '@shared/inknote/types'
import { Button, IconButton } from '../../components/primitives'
import { Tooltip } from '../../components/overlay'
import { t } from '../../lib/i18n'
import { renderPageToCanvas } from './engine/renderer'

export function InknoteLockedView({ note, pages, unlocked, busy, onUnlock, onUnlockEdit, onLock }: {
  note: InknoteNoteMeta
  pages: InknotePage[]
  unlocked: boolean
  busy: boolean
  onUnlock: () => void
  onUnlockEdit: () => void
  onLock: () => void
}) {
  const [index, setIndex] = useState(0)
  const host = useRef<HTMLDivElement>(null)
  const page = pages[index] ?? pages[0] ?? null

  useEffect(() => { setIndex(0) }, [note.id])
  useEffect(() => {
    const element = host.current
    if (!element || !page || !unlocked) return
    const canvas = renderPageToCanvas(page.content, note.paper, {
      width: note.pageWidth,
      height: note.pageHeight,
      contentWidth: note.contentWidth,
      contentHeight: note.contentHeight,
    }, Math.max(320, element.clientWidth), 'system-ui')
    if (!canvas) return
    canvas.className = 'block h-auto w-full'
    canvas.setAttribute('role', 'img')
    canvas.setAttribute('aria-label', `${note.title} · ${t('inknote.share.page', { index: String(index + 1), total: String(pages.length) })}`)
    element.replaceChildren(canvas)
    return () => { element.replaceChildren() }
  }, [note, page, index, pages.length, unlocked])

  return (
    <main className="flex min-h-0 flex-1 flex-col items-center overflow-auto bg-[var(--bg-base)] p-3">
      <div className="mb-3 flex w-full max-w-[900px] flex-wrap items-center justify-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
        <LockKeyhole size={16} aria-hidden="true"/>
        <span className="min-w-0 flex-1 text-[length:var(--text-12)]">{t(unlocked ? 'inknote.lock.unlocked_hint' : 'inknote.lock.hint')}</span>
        {unlocked ? (
          <>
            <Button size="sm" variant="secondary" icon={<Unlock size={13}/>} onClick={onUnlockEdit} disabled={busy}>{t('inknote.lock.unlock_edit')}</Button>
            <Button size="sm" variant="ghost" onClick={onLock} disabled={busy}>{t('inknote.lock.relock')}</Button>
          </>
        ) : (
          <Button size="sm" icon={<Unlock size={13}/>} onClick={onUnlock} disabled={busy}>{t('inknote.lock.unlock_view')}</Button>
        )}
      </div>
      <div ref={host} className="w-full max-w-[900px] overflow-hidden rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-white shadow-[var(--shadow-pop)]" />
      {unlocked && (
        <div className="mt-3 flex items-center gap-3">
          <Tooltip label={t('inknote.share.prev')}><IconButton label={t('inknote.share.prev')} size="sm" onClick={() => setIndex((value) => Math.max(0, value - 1))} disabled={index <= 0}><ChevronLeft size={15}/></IconButton></Tooltip>
          <span className="min-w-20 text-center text-[length:var(--text-12)] tabular-nums">{t('inknote.share.page', { index: String(index + 1), total: String(pages.length) })}</span>
          <Tooltip label={t('inknote.share.next')}><IconButton label={t('inknote.share.next')} size="sm" onClick={() => setIndex((value) => Math.min(pages.length - 1, value + 1))} disabled={index >= pages.length - 1}><ChevronRight size={15}/></IconButton></Tooltip>
        </div>
      )}
    </main>
  )
}
