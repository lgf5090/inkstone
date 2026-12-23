import type { RefObject } from 'react'
import { Textarea } from '../../../../components/form'
import { calcT } from '../lib/calc-i18n'

export function TextCalcEditor({
  editorRef,
  gutterRef,
  text,
  lineCount,
  onChange,
  onCursorChange,
  onScrollTop,
}: {
  editorRef: RefObject<HTMLTextAreaElement | null>
  gutterRef: RefObject<HTMLDivElement | null>
  text: string
  lineCount: number
  onChange: (value: string) => void
  onCursorChange: () => void
  onScrollTop: (top: number) => void
}) {
  return (
    <>
      <div
        ref={gutterRef}
        aria-hidden="true"
        className="hidden w-10 shrink-0 overflow-hidden border-r border-[var(--border-subtle)] bg-[var(--bg-sunken)] py-2 font-mono text-[length:var(--text-11)] leading-[22px] text-[var(--text-quaternary)] sm:block"
      >
        {Array.from({ length: lineCount }, (_unused, index) => (
          <div key={index} className="h-[22px] pr-2 text-right tabular-nums">
            {index + 1}
          </div>
        ))}
      </div>
      <Textarea
        ref={editorRef}
        data-testid="textcalc-editor"
        value={text}
        onChange={(event) => onChange(event.target.value)}
        onScroll={(event) => {
          if (gutterRef.current) gutterRef.current.scrollTop = event.currentTarget.scrollTop
          onScrollTop(event.currentTarget.scrollTop)
        }}
        onClick={onCursorChange}
        onKeyUp={onCursorChange}
        onSelect={onCursorChange}
        wrap="off"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        aria-label={calcT('tools.calculator.textcalc.editor')}
        placeholder={calcT('tools.calculator.textcalc.placeholder')}
        className="h-full min-h-0 w-full resize-none rounded-none border-0 bg-transparent px-2 py-2 font-mono text-[length:var(--text-13)] leading-[22px] whitespace-pre focus:border-0 focus:shadow-none"
      />
    </>
  )
}