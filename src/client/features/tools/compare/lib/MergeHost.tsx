/**
 * The CodeMirror surface behind both text views.
 *
 * `@codemirror/merge` does the aligning, the gutters, the folding and the inline marks; this host
 * only decides which of its two shapes to build and hands it the diff the screen actually counted.
 * The precomputed change ranges are always passed through `diffConfig.override`, so the answer the
 * statistics came from is always the one the reader sees — the package's own diff never gets a
 * chance to disagree. The right side is editable when a writer is supplied: copying a hunk over the
 * other side is how a reader turns a diff into an edit.
 */
import { useEffect, useImperativeHandle, useRef, type Ref } from 'react'
import { EditorSelection, type Extension } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { search } from '@codemirror/search'
import { MergeView, uncollapseUnchanged, unifiedMergeView } from '@codemirror/merge'
import { hunkRange } from '@shared/tools/compare/engine'
import { FOLD_MARGIN, FOLD_MIN_SIZE, type TextCompareOptions, type TextDiffResult, type TextViewMode } from '@shared/tools/compare/types'
import { compareBaseExtensions } from './editor'
import { editorChanges } from './merge-changes'
import type { CompareLanguage } from '../store'

export interface MergeHostHandle {
  jumpToHunk: (index: number, direction: 1 | -1) => void
  /** Selects every changed range in both editors; past the cap the answer says it was clipped. */
  selectAllDiffs: () => { selected: number; truncated: boolean }
}

export interface MergeHostProps {
  left: string
  right: string
  diff: TextDiffResult
  options: TextCompareOptions
  mode: TextViewMode
  collapseUnchanged: boolean
  wrap?: boolean
  language: CompareLanguage
  leftName: string
  rightName: string
  onEditRight?: (text: string) => void
  ref?: Ref<MergeHostHandle>
}

const MAX_SELECTED_RANGES = 500

function scrollSurface(host: HTMLElement): HTMLElement | null {
  return host.querySelector<HTMLElement>('.cm-mergeView') ?? host.querySelector<HTMLElement>('.cm-scroller')
}

export function MergeHost({ left, right, diff, options, mode, collapseUnchanged, wrap = false, language, leftName, rightName, onEditRight, ref }: MergeHostProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<MergeView | EditorView | null>(null)
  const rightRef = useRef(right)
  rightRef.current = right
  const onEditRightRef = useRef(onEditRight)
  onEditRightRef.current = onEditRight

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    // Rebuilding throws the old view away, which resets its scroll; hold the position across it.
    const previousScroll = scrollSurface(host)?.scrollTop ?? 0
    host.replaceChildren()
    const rightExtensions = compareBaseExtensions(language, rightName, { wrap, readOnly: false })
    const editable: Extension[] = [
      history(),
      keymap.of([...defaultKeymap, ...historyKeymap]),
      EditorView.updateListener.of((update) => {
        if (!update.docChanged) return
        const next = update.state.doc.toString()
        if (next === rightRef.current) return
        onEditRightRef.current?.(next)
      }),
      search({ top: true }),
    ]
    const base: Extension[] = [...compareBaseExtensions(language, leftName, { wrap, readOnly: true }), search({ top: true })]
    const shared = {
      collapseUnchanged: collapseUnchanged ? { margin: FOLD_MARGIN, minSize: FOLD_MIN_SIZE } : undefined,
      // `Chunk.build` calls `offset` on every change it receives, so a plain object would fail at
      // runtime even though it has the same four numbers. The offsets are mapped into CodeMirror's
      // normalised documents so CRLF comparisons do not point past the end of the text.
      diffConfig: { override: () => editorChanges(left, right, diff.changes) },
    }

    let cleanup: () => void
    if (mode === 'side_by_side') {
      const view = new MergeView({
        a: { doc: left, extensions: base },
        b: { doc: right, extensions: [...rightExtensions, ...editable] },
        parent: host,
        orientation: 'a-b',
        gutter: true,
        highlightChanges: true,
        ...shared,
      })
      viewRef.current = view
      cleanup = () => {
        view.destroy()
        viewRef.current = null
      }
    } else {
      const view = new EditorView({
        parent: host,
        doc: right,
        extensions: [
          ...rightExtensions,
          ...editable,
          unifiedMergeView({
            original: left,
            gutter: true,
            highlightChanges: true,
            allowInlineDiffs: true,
            mergeControls: false,
            ...shared,
          }),
        ],
      })
      viewRef.current = view
      cleanup = () => {
        view.destroy()
        viewRef.current = null
      }
    }
    const nextSurface = scrollSurface(host)
    if (nextSurface && previousScroll > 0) nextSurface.scrollTop = previousScroll
    return cleanup
  }, [left, right, diff, options, mode, collapseUnchanged, wrap, language, leftName, rightName])

  useImperativeHandle(ref, () => ({
    jumpToHunk: (index, direction) => {
      const view = viewRef.current
      const hunk = diff.hunks[index]
      if (!view || !hunk) return
      const side = mode === 'side_by_side' ? 'left' : 'right'
      const range = hunkRange(hunk, side)
      const editor = view instanceof MergeView ? view.a : view
      // A pure insertion on this side has an empty interval; its anchor is still a real line.
      const lineNumber = Math.min(Math.max(1, range.from), editor.state.doc.lines)
      const position = editor.state.doc.line(lineNumber).from
      editor.dispatch({
        selection: { anchor: position },
        effects: [
          uncollapseUnchanged.of(position),
          EditorView.scrollIntoView(position, { y: 'start', yMargin: 48 }),
        ],
      })
      editor.focus()
      void direction
    },
    selectAllDiffs: () => {
      const view = viewRef.current
      if (!view) return { selected: 0, truncated: false }
      const pair = view instanceof MergeView
        ? [{ editor: view.a, side: 'left' as const }, { editor: view.b, side: 'right' as const }]
        : [{ editor: view, side: 'right' as const }]
      const selected = Math.min(diff.hunks.length, MAX_SELECTED_RANGES)
      for (const { editor, side } of pair) {
        const ranges = diff.hunks.slice(0, MAX_SELECTED_RANGES).map((hunk) => {
          const range = hunkRange(hunk, side)
          const startLine = Math.min(Math.max(1, range.from), editor.state.doc.lines)
          const endLine = Math.min(Math.max(startLine, range.to), editor.state.doc.lines)
          const from = editor.state.doc.line(startLine).from
          const to = range.to < range.from ? from : editor.state.doc.line(endLine).to
          return EditorSelection.range(from, to)
        })
        if (ranges.length) editor.dispatch({ selection: EditorSelection.create(ranges, 0) })
      }
      return { selected, truncated: diff.hunks.length > MAX_SELECTED_RANGES }
    },
  }), [diff, mode])

  return <div ref={hostRef} data-testid="compare-merge-host" className="h-full min-h-0 w-full overflow-hidden" />
}