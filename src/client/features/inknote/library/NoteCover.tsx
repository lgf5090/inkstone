/** Note cover thumbnail: uses the server cover when present, with one lazy local render as fallback. */
import { useEffect, useRef, useState } from 'react'
import type { InknoteNoteMeta } from '@shared/inknote/types'
import { paperForegroundFor, paperSurfaceFor } from '@shared/inknote/color'
import { inknoteApi } from '../api'
import { inknoteNoteTitle } from '../names'

const coverCache = new Map<string, string>()
const COVER_CACHE_LIMIT = 60
const COVER_CONCURRENCY = 2
/** A note without a server cover renders locally at most this often while its content keeps changing. */
const FALLBACK_REFRESH_MS = 15_000
const coverFallbackAt = new Map<string, number>()
const coverQueue: Array<() => Promise<void>> = []
let coverRunning = 0

function rememberCover(noteId: string, data: string): void {
  coverCache.delete(noteId)
  coverCache.set(noteId, data)
  while (coverCache.size > COVER_CACHE_LIMIT) {
    const oldest = coverCache.keys().next().value
    if (oldest === undefined) break
    coverCache.delete(oldest)
  }
}

/** Load covers only as they scroll into view, two at a time: the list used to fetch every note's
 * full page detail the moment the panel mounted. */
function queueCover(task: () => Promise<void>): void {
  coverQueue.push(task)
  pumpCovers()
}

function pumpCovers(): void {
  while (coverRunning < COVER_CONCURRENCY) {
    const task = coverQueue.shift()
    if (!task) return
    coverRunning += 1
    void task().finally(() => {
      coverRunning -= 1
      pumpCovers()
    })
  }
}

export function NoteCover({ note }: { note: InknoteNoteMeta }) {
  const surface = paperSurfaceFor(note.paper.color)
  const holder = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  const [src, setSrc] = useState<string | null>(note.coverUrl ?? coverCache.get(note.id) ?? null)
  useEffect(() => {
    // Server cover URLs carry their own version query, so a new upload changes the URL itself.
    // The local contentVersion counter used to invalidate the server cover and force a full note
    // detail fetch on every autosave of the first page — keep the server cover when there is one.
    if (note.coverUrl) { setSrc(note.coverUrl); return }
    const cached = coverCache.get(note.id)
    if (cached) setSrc(cached)
  }, [note.id, note.coverUrl])
  useEffect(() => {
    if (src || visible) return
    // An empty note has no cover yet and no ink to preview; fetching its detail only to render a blank
    // page was one request per new note.
    if (note.contentBytes <= 0 && !note.coverUrl) return
    const node = holder.current
    if (!node) return
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setVisible(true)
    }, { rootMargin: '160px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [src, visible, note.contentBytes, note.coverUrl])
  useEffect(() => {
    if (src || !visible || note.coverUrl) return
    const last = coverFallbackAt.get(note.id) ?? 0
    if (Date.now() - last < FALLBACK_REFRESH_MS) return
    coverFallbackAt.set(note.id, Date.now())
    let cancelled = false
    queueCover(async () => {
      if (cancelled) return
      try {
        const detail = await inknoteApi.note(note.id, 'all')
        if (cancelled || !detail.pages[0]) return
        const { renderPageToCanvas } = await import('../engine/renderer')
        const { fontStackFor } = await import('../../../lib/inknote/text-layout')
        if (cancelled) return
        const canvas = renderPageToCanvas(detail.pages[0].content, note.paper, { width: note.pageWidth, height: note.pageHeight, contentWidth: note.contentWidth, contentHeight: note.contentHeight }, 90, fontStackFor('system'))
        const data = canvas?.toDataURL('image/jpeg', 0.72) ?? null
        if (data && !cancelled) { rememberCover(note.id, data); setSrc(data) }
      } catch (error) {
        console.warn('[inkstone] The note cover could not be rendered:', error)
      }
    })
    return () => { cancelled = true }
  }, [note.id, note.paper, note.pageWidth, note.pageHeight, note.contentWidth, note.contentHeight, note.coverUrl, src, visible])
  return (
    <span ref={holder} className="relative flex h-12 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[3px] border border-[var(--border-subtle)] text-[length:var(--text-12)] font-semibold" style={{ background: surface.bg, color: paperForegroundFor(note.paper.color) }}>
      {src ? <img src={src} alt="" className="size-full object-cover" loading="lazy" /> : inknoteNoteTitle(note).slice(0, 1)}
    </span>
  )
}