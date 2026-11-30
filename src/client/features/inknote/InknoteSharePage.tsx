import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Plus, RotateCcw, Save } from 'lucide-react'
import type { InknotePublicShareResponse, InknotePageSaveResponse } from '@shared/inknote/api'
import type { InknotePage, InknoteTextBox } from '@shared/inknote/types'
import { serializePageContent } from '@shared/inknote/parse'
import { Button, IconButton } from '../../components/primitives'
import { LoadingBlock } from '../../components/feedback'
import { PromptHost, prompt, Tooltip } from '../../components/overlay'
import { ApiError, request } from '../../lib/api'
import { t } from '../../lib/i18n'
import { randomLocalId } from '../../lib/random-id'
import { useUi } from '../../store/ui'
import { renderPageToCanvas } from './engine/renderer'

export function InknoteSharePage({ token }: { token: string }) {
  const toast = useUi((state) => state.toast)
  const [data, setData] = useState<InknotePublicShareResponse | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [error, setError] = useState(false)
  const [mediaVersion, setMediaVersion] = useState(0)
  const canvasHost = useRef<HTMLDivElement>(null)
  const activePage = data?.pages[activeIndex] ?? null

  const load = useCallback(async () => {
    setLoading(true)
    setError(false)
    try {
      const response = await request<InknotePublicShareResponse>(`/api/inknote/public/shares/${encodeURIComponent(token)}`)
      setData(response)
      setActiveIndex((index) => Math.min(index, Math.max(0, response.pages.length - 1)))
      setDirty(false)
      setConflict(false)
    } catch {
      setError(true)
      setData(null)
    } finally {
      setLoading(false)
    }
  }, [token])

  useEffect(() => { void load() }, [load])

  useEffect(() => {
    const host = canvasHost.current
    if (!host || !data || !activePage) return
    const canvas = renderPageToCanvas(activePage.content, data.note.paper, {
      width: data.note.pageWidth,
      height: data.note.pageHeight,
      contentWidth: data.note.contentWidth,
      contentHeight: data.note.contentHeight,
    }, Math.max(320, host.clientWidth), 'system-ui', () => setMediaVersion((version) => version + 1))
    if (!canvas) return
    canvas.className = 'block h-auto w-full'
    canvas.setAttribute('role', 'img')
    canvas.setAttribute('aria-label', `${data.note.title} · ${t('inknote.share.page', { index: String(activeIndex + 1), total: String(data.pages.length) })}`)
    host.replaceChildren(canvas)
    return () => { host.replaceChildren() }
  }, [data, activePage, activeIndex, mediaVersion])

  const updatePage = (page: InknotePage) => {
    setData((current) => current ? { ...current, pages: current.pages.map((entry) => entry.id === page.id ? page : entry) } : current)
    setDirty(true)
    setConflict(false)
  }

  const addText = async () => {
    if (!activePage || data?.share.role !== 'edit') return
    const value = await prompt({
      title: t('inknote.share.add_text'),
      placeholder: t('inknote.share.text_placeholder'),
      confirmLabel: t('inknote.share.add_text'),
    })
    if (!value?.trim()) return
    const text: InknoteTextBox = {
      id: randomLocalId('t'),
      x: 0.08,
      y: 0.08,
      w: 0.84,
      h: 0.12,
      text: value.trim(),
      fontSize: 26,
      color: '#1e293b',
      align: 'left',
      bold: false,
      italic: false,
      underline: false,
      hl: null,
      lh: 1.3,
      list: null,
    }
    updatePage({ ...activePage, content: { ...activePage.content, texts: [...activePage.content.texts, text] } })
  }

  const save = async () => {
    if (!activePage || !data || data.share.role !== 'edit') return
    setSaving(true)
    try {
      const saved = await request<InknotePageSaveResponse>(`/api/inknote/public/shares/${encodeURIComponent(token)}/pages/${activePage.id}`, {
        method: 'PUT',
        body: { content: serializePageContent(activePage.content), baseRev: activePage.rev },
      })
      updatePage({ ...activePage, rev: saved.rev, updatedAt: saved.updatedAt })
      setDirty(false)
      setConflict(false)
      toast({ title: t('inknote.share.saved'), tone: 'success' })
    } catch (saveError) {
      if (saveError instanceof ApiError && saveError.status === 409) setConflict(true)
      else toast({ title: saveError instanceof Error ? saveError.message : String(saveError), tone: 'danger' })
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <div className="flex min-h-full items-center justify-center p-6"><LoadingBlock /></div>
  if (error || !data) {
    return (
      <div role="alert" className="flex min-h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-[length:var(--text-14)] font-medium">{t('inknote.share.not_found')}</p>
        <Button size="sm" variant="secondary" icon={<RotateCcw size={13}/>} onClick={() => void load()}>{t('inknote.share.reload')}</Button>
      </div>
    )
  }

  return (
    <div className="flex min-h-full flex-col bg-[var(--bg-base)]">
      <header className="flex min-h-12 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-[env(safe-area-inset-top)]">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[length:var(--text-14)] font-semibold">{data.note.title}</h1>
          <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t(data.share.role === 'edit' ? 'inknote.share.edit' : 'inknote.share.view')}</p>
        </div>
        {data.share.role === 'edit' && (
          <>
            <Button size="sm" variant="secondary" icon={<Plus size={13}/>} onClick={() => void addText()} disabled={!activePage || saving}>{t('inknote.share.add_text')}</Button>
            <Button size="sm" icon={<Save size={13}/>} onClick={() => void save()} disabled={!dirty || saving}>{t('inknote.share.save')}</Button>
          </>
        )}
      </header>
      {conflict && (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-[var(--danger)] bg-[var(--danger-soft)] px-3 py-2 text-[length:var(--text-12)]">
          <span className="min-w-0 flex-1">{t('inknote.share.conflict')}</span>
          <Button size="sm" variant="secondary" onClick={() => void load()}>{t('inknote.share.reload')}</Button>
        </div>
      )}
      <main className="min-h-0 flex-1 overflow-auto p-3">
        <div ref={canvasHost} className="mx-auto w-full max-w-[900px] overflow-hidden rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-white shadow-[var(--shadow-pop)]" />
        {!activePage && <p className="py-8 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('inknote.share.empty')}</p>}
      </main>
      <footer className="flex h-12 shrink-0 items-center justify-center gap-3 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] pb-[env(safe-area-inset-bottom)]">
        <Tooltip label={t('inknote.share.prev')}><IconButton label={t('inknote.share.prev')} size="sm" onClick={() => setActiveIndex((index) => Math.max(0, index - 1))} disabled={activeIndex <= 0}><ChevronLeft size={15}/></IconButton></Tooltip>
        <span className="min-w-20 text-center text-[length:var(--text-12)] tabular-nums">{t('inknote.share.page', { index: String(activeIndex + 1), total: String(data.pages.length) })}</span>
        <Tooltip label={t('inknote.share.next')}><IconButton label={t('inknote.share.next')} size="sm" onClick={() => setActiveIndex((index) => Math.min(data.pages.length - 1, index + 1))} disabled={activeIndex >= data.pages.length - 1}><ChevronRight size={15}/></IconButton></Tooltip>
      </footer>
      <PromptHost />
    </div>
  )
}
