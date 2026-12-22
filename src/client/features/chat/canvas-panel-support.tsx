/** Chat canvas panel helpers: width preference constants and draft-mode label component. */
import { useRef, type KeyboardEvent } from 'react'
import { cn } from '../../lib/cn'
import { t } from '../../lib/i18n'
import { CANVAS_DEFAULT_WIDTH, CANVAS_WIDTH_KEY, clampCanvasWidth } from './canvas-width'
/**
 * How many notes and tags the editor's completions may offer.
 *
 * The same ceiling the notebook's own editor uses: the completion list is filtered as the reader types, so
 * handing it the whole vault would only make the first keystroke slower to answer.
 */
export const COMPLETION_LIMIT = 300

/**
 * The width the panel docks beside the thread at — Tailwind's own `md`.
 *
 * UI2-03: below it, `w-[min(420px,42vw)]` is not a proportion of anything worth keeping. On a 390px phone
 * the canvas took 164px and the conversation was left with 226px, which is a thread you read in two
 * swipes. So the same content is handed to the drawer the notebook's outline already uses: full-height,
 * dismissed by Escape or its backdrop, and it takes no room from the thread at all.
 */
export const DOCK_QUERY = '(min-width: 768px)'

/** The dock's own ceiling, reused as the drawer's width so neither is wider than the panel was. */
export const CANVAS_MAX_WIDTH = 420

export function storedCanvasWidth(): number {
  const stored = Number(window.localStorage.getItem(CANVAS_WIDTH_KEY))
  return Number.isFinite(stored) && stored > 0
    ? clampCanvasWidth(stored, window.innerWidth)
    : clampCanvasWidth(CANVAS_DEFAULT_WIDTH, window.innerWidth)
}

/** What the panel shows a draft as: the editor the reader types into, or the document they read. */
export type DraftMode = 'write' | 'preview'

/**
 * The DOM names of one draft's two modes.
 *
 * A tab and the region it shows are only the same control to a screen reader when they name each other,
 * and two drafts open in this panel in sequence would collide on a bare `canvas-write` id.
 */
export const modeTabId = (artifactId: string, mode: DraftMode): string => `canvas-mode-tab-${artifactId}-${mode}`

export const modePanelId = (artifactId: string, mode: DraftMode): string => `canvas-mode-panel-${artifactId}-${mode}`

export const MODE_ORDER: readonly DraftMode[] = ['write', 'preview']

export const MODE_KEYS: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }

/**
 * The two modes, as the single control they are.
 *
 * A tab pair is one stop in the tab sequence — the mode that is showing — and the arrows move between the
 * two. Without that, Tab lands on a tab that is not selected and the reader has to activate it just to find
 * out what it does; and without the ids naming each other, `role="tab"` is a decoration: a screen reader
 * announces "selected, 1 of 2" and never says which region the selection belongs to.
 */
export function ModeTabs({ artifactId, mode, onSelect }: {
  artifactId: string
  mode: DraftMode
  onSelect: (mode: DraftMode) => void
}) {
  const refs = useRef(new Map<DraftMode, HTMLButtonElement | null>())

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = MODE_ORDER.indexOf(mode)
    const last = MODE_ORDER.length - 1
    const step = MODE_KEYS[event.key]
    if (step === undefined && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    const next = event.key === 'Home'
      ? MODE_ORDER[0]!
      : event.key === 'End'
        ? MODE_ORDER[last]!
        : MODE_ORDER[(index + step! + MODE_ORDER.length) % MODE_ORDER.length]!
    if (next !== mode) onSelect(next)
    refs.current.get(next)?.focus()
  }

  return (
    <div role="tablist" aria-label={t('assistant.canvas.modes')} className="flex items-center gap-1" onKeyDown={onKeyDown}>
      {MODE_ORDER.map((id) => {
        const active = id === mode
        return (
          <button
            key={id}
            ref={(node) => { refs.current.set(id, node) }}
            type="button"
            role="tab"
            id={modeTabId(artifactId, id)}
            aria-selected={active}
            aria-controls={modePanelId(artifactId, id)}
            tabIndex={active ? 0 : -1}
            onClick={() => onSelect(id)}
            className={cn(
              'rounded-[var(--r-sm)] px-2 py-0.5 text-[length:var(--text-11)] transition-colors duration-[var(--dur-fast)] ease-[var(--ease-out)]',
              active ? 'bg-[var(--bg-inset)] text-[var(--text-primary)]' : 'text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]',
            )}
          >
            {t(id === 'write' ? 'assistant.canvas.write' : 'assistant.canvas.preview')}
          </button>
        )
      })}
    </div>
  )
}
