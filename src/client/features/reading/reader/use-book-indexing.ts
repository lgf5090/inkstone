/**
 * Building a search index for the open book, with one job at a time and a way to cancel it.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '../../../lib/api'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'

interface IndexableStage {
  indexBook: (signal: AbortSignal, onProgress: (done: number, total: number) => void) => Promise<{ pages: number; chunks: number }>
}

export function useBookIndexing(stage: { current: IndexableStage | null }, unitCount: number) {
  const abort = useRef<AbortController | null>(null)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)

  useEffect(() => () => abort.current?.abort(), [])

  const start = useCallback(() => {
    if (progress) {
      abort.current?.abort()
      return
    }
    const controller = new AbortController()
    abort.current = controller
    setProgress({ done: 0, total: unitCount })
    void stage.current?.indexBook(controller.signal, (done, total) => setProgress({ done, total })).then((result) => {
      useUi.getState().toast({ title: t('reading.index_book_done', { pages: result.pages, chunks: result.chunks }), tone: 'success' })
    }).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'AbortError') {
        useUi.getState().toast({ title: t('reading.index_cancelled'), tone: 'warning' })
        return
      }
      useUi.getState().toast({
        title: t('reading.index_book_failed'),
        description: error instanceof ApiError ? error.serverMessage : error instanceof Error ? error.message : undefined,
        tone: 'danger',
      })
    }).finally(() => {
      if (abort.current === controller) {
        abort.current = null
        setProgress(null)
      }
    })
  }, [progress, stage, unitCount])

  return { progress, start }
}