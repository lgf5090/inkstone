import type { RefObject } from 'react'
import { calcT } from '../lib/calc-i18n'
import type { TextCalcEvaluation, TextCalcLineResult } from './engine'
import { lineText } from './format'

function RailRow({ line }: { line: TextCalcLineResult }) {
  if (line.kind === 'empty') return <div className="h-[22px]" />
  const content = lineText(line)
  const tone = line.error
    ? 'text-[var(--danger)]'
    : line.kind === 'comment'
      ? 'text-[var(--text-quaternary)]'
      : line.kind === 'function'
        ? 'text-[var(--text-tertiary)] italic'
        : 'text-[var(--text-primary)] font-medium'
  return (
    <div
      data-testid={`textcalc-line-${line.index}`}
      title={line.error?.detail ?? line.detail ?? content}
      className={`flex h-[22px] items-center justify-end gap-1 overflow-hidden border-b border-[var(--border-subtle)] px-2 text-right font-mono text-[length:var(--text-11)] tabular-nums ${tone}`}
    >
      <span className="truncate">{content}</span>
    </div>
  )
}

export function TextCalcResults({
  evaluation,
  railRef,
}: {
  evaluation: TextCalcEvaluation
  railRef: RefObject<HTMLDivElement | null>
}) {
  return (
    <div
      ref={railRef}
      data-testid="textcalc-results-rail"
      aria-label={calcT('tools.calculator.textcalc.results')}
      className="hidden w-[34%] max-w-[280px] shrink-0 overflow-hidden border-l border-[var(--border-subtle)] bg-[var(--bg-sunken)] py-2 md:block"
    >
      {evaluation.lines.map((line) => <RailRow key={line.index} line={line} />)}
    </div>
  )
}

export function TextCalcMobileResults({ evaluation }: { evaluation: TextCalcEvaluation }) {
  return (
    <div data-testid="textcalc-mobile-results" className="max-h-[45%] shrink-0 overflow-y-auto border-t border-[var(--border-subtle)] md:hidden">
      {evaluation.lines.every((line) => line.kind === 'empty') ? (
        <p className="px-3 py-4 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
          {calcT('tools.calculator.textcalc.none')}
        </p>
      ) : (
        evaluation.lines.filter((line) => line.kind !== 'empty').map((line) => (
          <div key={line.index} className="flex items-start gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5">
            <span className="w-6 shrink-0 text-right font-mono text-[length:var(--text-11)] tabular-nums text-[var(--text-quaternary)]">
              {line.index + 1}
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate font-mono text-[length:var(--text-11)] text-[var(--text-tertiary)]">{line.source}</div>
              <div className={`truncate font-mono text-[length:var(--text-12)] ${line.error ? 'text-[var(--danger)]' : 'text-[var(--text-primary)]'}`}>
                {lineText(line)}
              </div>
              {line.detail && (
                <div className="truncate font-mono text-[length:var(--text-10)] text-[var(--text-quaternary)]">{line.detail}</div>
              )}
            </div>
          </div>
        ))
      )}
    </div>
  )
}