import { useCallback, type Dispatch, type SetStateAction } from 'react'
import { t } from '../../../lib/i18n'
import { useLibrary } from '../store/library'
import { hasLegacyLocalAiKey, lookupSelection, vocabularyEntry, type LookupOutcome } from '../lookup'
import { ensureVocabularyNote } from '../vocabulary'
import type { BookPosition } from '../position'
import type { Highlight } from '../types'
import type { StageSelection } from './epub-selection'

/** Once per session: the migration is news, not a modal that follows the reader around. */
let legacyAiKeyNoticeShown = false

export interface ReaderLookupState {
  rect: DOMRect
  pending: boolean
  outcome: LookupOutcome | null
  error: string | null
  collected: boolean
}

interface ReaderToast {
  (input: { title: string; description?: string; tone?: 'danger' | 'success' | 'warning' }): void
}

export function useReaderSelectionActions({
  selection,
  setSelection,
  setComment,
  bookId,
  chapter,
  addHighlight,
  refreshAutoNote,
  toast,
  defaultHighlightColor,
  getPosition,
}: {
  selection: StageSelection | null
  setSelection: Dispatch<SetStateAction<StageSelection | null>>
  setComment: Dispatch<SetStateAction<{ ids: string[]; rect: DOMRect } | null>>
  bookId: string
  chapter: number
  addHighlight: (input: {
    bookId: string
    chapter: number
    start: number
    end: number
    color: Highlight['color']
    quote: string
    prefix: string
    suffix: string
    comment: string
  }) => Highlight
  refreshAutoNote: () => void
  toast: ReaderToast
  defaultHighlightColor: Highlight['color']
  getPosition: () => BookPosition | null
}) {
  /**
   * Mark the current selection.
   *
   * The quote and its neighbours are captured from the stage's own text index, so what is stored is the
   * text the reader saw rather than whatever the markup happens to say.
   */
  function mark(color: Highlight['color']): void {
    if (!selection) return
    addHighlight({
      bookId,
      chapter: selection.chapter ?? chapter,
      start: selection.start,
      end: selection.end,
      color,
      quote: selection.text,
      prefix: selection.prefix ?? '',
      suffix: selection.suffix ?? '',
      comment: '',
    })
    setSelection(null)
    window.getSelection()?.removeAllRanges()
    toast({ title: t('reading.highlight_saved'), tone: 'success' })
    refreshAutoNote()
  }

  async function addMark(): Promise<void> {
    const position = getPosition()
    if (!position) return
    const { prompt } = await import('../../../components/overlay')
    const label = await prompt({
      title: t('reading.new_location_mark'),
      defaultValue: t('reading.mark_default_label_value0', { value0: position.kind === 'fixed' ? position.page : position.chapter + 1 }),
      confirmLabel: t('common.save'),
    })
    if (!label?.trim()) return
    useLibrary.getState().addMark({ bookId, label: label.trim().slice(0, 80), position })
    toast({ title: t('reading.mark_added'), tone: 'success' })
  }

  function copySelection(): void {
    if (!selection) return
    void navigator.clipboard?.writeText(selection.text).then(() => {
      toast({ title: t('reading.copied'), tone: 'success' })
    }, () => {
      toast({ title: t('reading.copy_failed'), tone: 'danger' })
    })
    setSelection(null)
  }

  function commentOnSelection(): void {
    if (!selection) return
    const created = addHighlight({
      bookId,
      chapter: selection.chapter ?? chapter,
      start: selection.start,
      end: selection.end,
      color: defaultHighlightColor,
      quote: selection.text,
      prefix: selection.prefix ?? '',
      suffix: selection.suffix ?? '',
      comment: '',
    })
    setSelection(null)
    setComment({ ids: [created.id], rect: selection.rect })
    refreshAutoNote()
  }

  return { mark, addMark, copySelection, commentOnSelection }
}

export function useReaderLookupActions({
  selection,
  setSelection,
  setLookup,
  bookId,
  bookTitle,
  translateTo,
  translateEngine,
  toast,
}: {
  selection: StageSelection | null
  setSelection: Dispatch<SetStateAction<StageSelection | null>>
  setLookup: Dispatch<SetStateAction<ReaderLookupState | null>>
  bookId: string
  bookTitle: string
  translateTo: string
  translateEngine: 'ai' | 'google'
  toast: ReaderToast
}) {
  const translateSelection = useCallback(async () => {
    if (!selection) return
    const rect = selection.rect
    const sentence = selection.text.length > 60 ? selection.text : ''
    setSelection(null)
    setLookup({ rect, pending: true, outcome: null, error: null, collected: false })
    if (!legacyAiKeyNoticeShown && hasLegacyLocalAiKey()) {
      legacyAiKeyNoticeShown = true
      toast({
        title: t('reading.ai_key_migration_title'),
        description: t('reading.ai_key_migration_body'),
        tone: 'warning',
      })
    }
    try {
      const outcome = await lookupSelection(selection.text, {
        to: translateTo,
        engine: translateEngine,
        bookTitle,
        sentence,
      })
      setLookup({ rect, pending: false, outcome, error: null, collected: false })
    } catch (err) {
      setLookup({ rect, pending: false, outcome: null, error: err instanceof Error ? err.message : String(err), collected: false })
    }
  }, [bookTitle, selection, setLookup, setSelection, toast, translateEngine, translateTo])

  const collectWord = useCallback(async (outcome: LookupOutcome) => {
    if (outcome.kind !== 'word') return
    const entry = vocabularyEntry({
      word: outcome.source,
      translation: [outcome.target, outcome.notes].filter(Boolean).join('\n'),
      sentence: selection?.text ?? outcome.source,
      bookTitle,
      link: `/reading/${encodeURIComponent(bookId)}`,
    })
    const id = await ensureVocabularyNote(entry)
    if (id) {
      setLookup((current) => (current ? { ...current, collected: true } : current))
      toast({ title: t('reading.word_collected'), tone: 'success' })
    } else {
      toast({ title: t('reading.vocabulary_failed'), tone: 'danger' })
    }
  }, [bookId, bookTitle, selection?.text, setLookup, toast])

  return { translateSelection, collectWord }
}
