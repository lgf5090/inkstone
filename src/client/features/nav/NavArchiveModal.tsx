import { useCallback, useEffect, useRef, useState } from 'react'
import { BookOpen, Highlighter, Trash2 } from 'lucide-react'
import type { NavArchive, NavLink } from '@shared/nav/model'
import { ApiError } from '../../lib/api'
import { Modal } from '../../components/overlay'
import { Button, IconButton } from '../../components/primitives'
import { Field, Input, Textarea } from '../../components/form'
import { LoadingBlock } from '../../components/feedback'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import { navApi } from './api'
import { navErrorToast } from './errors'
import { requestTokens, useNavStore } from './nav-store'

export function NavArchiveModal({ link, onClose }: { link: NavLink | null; onClose: () => void }) {
  const toast = useUi((state) => state.toast)
  const [archive, setArchive] = useState<NavArchive | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [quote, setQuote] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const textRef = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => {
    if (!link) return
    setLoading(true)
    setError(null)
    try {
      const result = await navApi.readArchive(link.id, requestTokens(useNavStore.getState().unlocks))
      setArchive(result.archive)
      useNavStore.setState((state) => ({ links: state.links.map((item) => item.id === link.id ? { ...item, archived: true } : item) }))
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 404) setArchive(null)
      else setError(reason instanceof Error ? reason.message : 'load_failed')
    } finally {
      setLoading(false)
    }
  }, [link])

  useEffect(() => {
    setArchive(null)
    setQuote('')
    setNote('')
    setError(null)
    if (link) void load()
  }, [link, load])

  async function capture(): Promise<void> {
    if (!link) return
    setBusy(true)
    setError(null)
    try {
      const result = await navApi.archiveLink(link.id, requestTokens(useNavStore.getState().unlocks))
      setArchive(result.archive)
      useNavStore.setState((state) => ({ links: state.links.map((item) => item.id === link.id ? { ...item, archived: true } : item) }))
      toast({ title: t('nav.archive.saved'), tone: 'success' })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'archive_failed')
    } finally {
      setBusy(false)
    }
  }

  function rememberSelection(): void {
    const selection = window.getSelection()
    const text = selection?.toString().trim() ?? ''
    if (!text || !textRef.current?.contains(selection?.anchorNode ?? null)) return
    setQuote(text.slice(0, 2000))
  }

  async function saveHighlight(): Promise<void> {
    if (!link || !quote.trim()) return
    setBusy(true)
    try {
      const result = await navApi.addHighlight({ linkId: link.id, quote: quote.trim(), note: note.trim() }, requestTokens(useNavStore.getState().unlocks))
      setArchive((current) => current ? { ...current, highlights: [...current.highlights, result.highlight] } : current)
      setQuote('')
      setNote('')
    } catch (reason) {
      toast({ ...navErrorToast(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function removeHighlight(id: string): Promise<void> {
    setBusy(true)
    try {
      await navApi.deleteHighlight(id, requestTokens(useNavStore.getState().unlocks))
      setArchive((current) => current ? { ...current, highlights: current.highlights.filter((highlight) => highlight.id !== id) } : current)
    } catch (reason) {
      toast({ ...navErrorToast(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={Boolean(link)} onClose={onClose} title={archive?.title ?? link?.title ?? t('nav.archive.title')} width={760} footer={<Button variant="ghost" onClick={onClose}>{t('nav.close')}</Button>}>
      <div className="flex flex-col gap-3">
        {error && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p>}
        {loading && !archive ? <LoadingBlock label={t('common.loading')} /> : !archive ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <BookOpen size={28} className="text-[var(--text-tertiary)]" />
            <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('nav.archive.empty')}</p>
            <Button icon={<BookOpen size={13} />} loading={busy} onClick={() => void capture()}>{t('nav.archive.capture')}</Button>
          </div>
        ) : (
          <>
            <div ref={textRef} tabIndex={0} role="region" aria-label={t('nav.archive.reader')} onMouseUp={rememberSelection} onKeyUp={rememberSelection} className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-[length:var(--text-13)] leading-relaxed text-[var(--text-secondary)]">
              {archive.text}
            </div>
            <Field label={t('nav.archive.quote')}>
              <Textarea value={quote} onChange={(event) => setQuote(event.target.value)} rows={2} placeholder={t('nav.archive.select_hint')} />
            </Field>
            <Field label={t('nav.archive.note')}>
              <Input value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} />
            </Field>
            <div className="flex justify-end">
              <Button size="sm" icon={<Highlighter size={13} />} loading={busy} disabled={!quote.trim()} onClick={() => void saveHighlight()}>{t('nav.archive.save_highlight')}</Button>
            </div>
            {archive.highlights.length > 0 && (
              <section className="flex flex-col gap-2">
                <h3 className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">{t('nav.archive.highlights')}</h3>
                {archive.highlights.map((highlight) => (
                  <div key={highlight.id} className="rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2">
                    <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">“{highlight.quote}”</p>
                    {highlight.note && <p className="mt-1 text-[length:var(--text-11.5)] text-[var(--text-tertiary)]">{highlight.note}</p>}
                    <IconButton label={t('nav.delete')} size="sm" onClick={() => void removeHighlight(highlight.id)}><Trash2 size={13} /></IconButton>
                  </div>
                ))}
              </section>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
